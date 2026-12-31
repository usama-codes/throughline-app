// Connect `fetch` calls to the Next.js route handlers that answer them.
//
// Start at every `fetch`, work out its address, and while that address depends on a parameter, step out to the
// function's callers. A link is "proven" when the code leaves one possible route and method, and "likely" otherwise.
// A call that cannot be linked is reported as a gap.

import { openLookup } from "./lookup.mjs";
import { basename, dirname } from "./paths.mjs";
import { UNKNOWN } from "./values.mjs";

const ROUTE_FILE = /^((?:.*?\/)??)(?:src\/)?app\/((?:.*\/)?)route\.(?:ts|js|tsx|jsx)$/;
export const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec|stories)\.[jt]sx?$/;
const CLIENT_METHOD = /^(get|delete|head|options|post|put|patch)$/;
// Libraries that send requests like `fetch`: which option holds the address in front, and what makes a client with it.
const CLIENTS = {
  axios: { base: /^baseURL$/, makes: /^create$/ },
  ky: { base: /^(prefixUrl|prefix|baseUrl)$/, makes: /^(create|extend)$/ },
};
const CLIENT_NAME = /["'](axios|ky)["']/;
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const FETCH = /^(window\.|globalThis\.)?fetch$/;
const KEEPS_FUNCTION = /^(React\.)?(useCallback|cache|useEffectEvent)$/;
const HOLE = "\0";
const MAX_FITTING = 8; // an address that could be more routes than this says nothing

// Every route of the repo: { app: folder of the Next.js app, segments, file, methods, isRewritten }.
export function findRoutes(ts, files) {
  const routes = [];
  const rewritten = new Set();
  for (const [file, text] of Object.entries(files)) {
    if (/^next\.config\./.test(basename(file)) && /\b(rewrites|basePath)\b/.test(text)) rewritten.add(dirname(file));
    const match = file.match(ROUTE_FILE);
    if (!match) continue;
    const segments = match[2].split("/").filter((s) => s && !/^(\(.*\)$|@)/.test(s));
    const exported = exportedNames(ts, ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
    routes.push({ app: match[1], segments, file, methods: HTTP_METHODS.filter((m) => exported.has(m)) });
  }
  return routes.map((route) => ({ ...route, isRewritten: rewritten.has(route.app.replace(/\/$/, "")) }));
}

function exportedNames(ts, source) {
  const names = new Set();
  for (const n of source.statements) {
    if (ts.isExportDeclaration(n) && n.exportClause && ts.isNamedExports(n.exportClause)) {
      for (const e of n.exportClause.elements) names.add(e.name.text);
    } else if (n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (n.name) names.add(n.name.text);
      for (const d of n.declarationList?.declarations || []) collect(d.name);
    }
  }
  return names;

  function collect(name) {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const e of name.elements) if (e.name) collect(e.name);
  }
}

// The links from fetch calls to route handlers, and the calls left unlinked.
export function linkFetches(ts, code, routes, values, swr) {
  const { service, functionName, siteOf, nodeAt } = code;
  const { declarationOf, property } = openLookup(ts, code.checker);
  const callersOf = new Map(); // function -> the calls to it
  const links = new Map();
  const gaps = new Map();
  for (const request of requests()) keep(resolve(request));
  for (const request of sentByForms()) keep({ links: resolve(request).links, gaps: [] });
  for (const request of byKeyOnly()) {
    const { links, gaps } = resolve(request);
    keep({ links, gaps: gaps.filter((gap) => !gap.isUnreadable) });
  }
  return {
    links: [...links.values()],
    gaps: [...gaps.values()].filter((gap) => !isOtherChoice(gap)).map(({ guess, ...gap }) => gap),
  };

  function keep(outcome) {
    for (const link of outcome.links) {
      const key = JSON.stringify([link.handler, link.site.file, link.site.line]);
      if (!links.has(key) || link.confidence === "likely") links.set(key, link);
    }
    for (const gap of outcome.gaps) gaps.set(`${gap.site.file}:${gap.site.line}:${gap.reason}`, gap);
  }

  // A function that makes addresses can give several, by its settings. When one of them has a route, the others are not
  // calls that are broken.
  function isOtherChoice(gap) {
    if (!gap.guess) return false;
    const isIn = (place, places) => places.some((p) => p.file === place.file && p.line === place.line);
    return [...links.values()].some(
      (x) => isIn(x.site, [gap.site, ...gap.guess]) || isIn(gap.site, [x.site, ...x.via]),
    );
  }

  // SWR hooks whose fetcher sends its request in a way that is not read here, such as `got`. The key is still the
  // address by habit, so it is matched to the routes on its own.
  function byKeyOnly() {
    const isLinked = (fn) => {
      const { file, line } = siteOf(fn);
      const last = fn.getSourceFile().getLineAndCharacterOfPosition(fn.end).line + 1;
      const isInside = (at) => at.file === file && at.line >= line && at.line <= last;
      return [...links.values(), ...gaps.values()].some((x) => isInside(x.site) || x.via?.some(isInside));
    };
    return swr.hooks().flatMap((hook) => {
      const at = placeOf(hook.expression);
      if ([...links.values()].some((link) => link.hook?.file === at.file && link.hook.line === at.line)) return [];
      const fn = swr.fetchedBy(hook);
      if (!swr.fetcherOf(hook) || (fn && isLinked(fn))) return [];
      return swr.keysOf(hook.arguments[0]).flatMap(({ key, calls }) =>
        values.through(values.address(key), calls).map((url) => {
          return { at: hook.expression, url, method: ["GET"], via: [], passed: [], hook, key: url, isByKey: true };
        }),
      );
    });
  }

  // A request is a network call as seen from one function; `via` lists the wrapper lines it goes through and `passed`
  // the functions already stepped out of.
  function requests() {
    const found = [];
    const usesClient = code.ourSources().some((source) => CLIENT_NAME.test(source.text));
    for (const source of code.ourSources()) {
      if (!(usesClient || source.text.includes("fetch")) || TEST_FILE.test(siteOf(source).file)) continue;
      (function look(n) {
        if (ts.isCallExpression(n) && n.arguments.length) {
          const before = values.helped();
          const sent = FETCH.test(n.expression.getText())
            ? { urls: values.text(n.arguments[0]), methods: values.options(n.arguments[1]) }
            : usesClient && sentByClient(n);
          const isGuess = values.helped() > before;
          for (const url of sent?.urls || [])
            for (const method of sent.methods)
              found.push({ at: n.expression, url, method, via: [], passed: [], isGuess, client: sent.client });
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return found;
  }

  // `<form action="/api/sign-in" method="post">`, which the browser sends without any code. Without a route the address
  // is a page.
  function sentByForms() {
    const found = [];
    for (const source of code.ourSources()) {
      if (!source.text.includes("<form") || TEST_FILE.test(siteOf(source).file)) continue;
      (function look(n) {
        if (ts.isJsxOpeningLikeElement(n) && n.tagName.getText() === "form") {
          const given = (name) => n.attributes.properties.find((p) => p.name?.getText() === name)?.initializer;
          const [action, method] = [given("action"), given("method")];
          if (action && ts.isStringLiteral(action))
            for (const way of method ? values.text(method.expression || method) : [["GET"]])
              found.push({ at: action, url: [action.text], method: way, via: [], passed: [], isForm: true });
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return found;
  }

  // `axios.get(url)`, `axios({ url, method })`, `ky.post(url, { json })`, and the same on `axios.create({ baseURL })`.
  function sentByClient(n) {
    const isMember = ts.isPropertyAccessExpression(n.expression);
    const name = isMember ? n.expression.name.text : null;
    if (isMember && name !== "request" && !CLIENT_METHOD.test(name)) return null;
    const client = clientOf(isMember ? n.expression.expression : n.expression);
    if (!client) return null;
    const [first, second] = n.arguments;
    const isConfig = client.name === "axios" && ts.isObjectLiteralExpression(ts.skipOuterExpressions(first));
    const address = isConfig ? property(first, "url") : first;
    const paths = values.text(address);
    const urls = client.bases.flatMap((base) => paths.map((path) => values.put(base, path)));
    const isNamed = CLIENT_METHOD.test(name);
    return { client: client.name, urls, methods: isNamed ? [[name]] : values.options(isConfig ? first : second) };
  }

  // {name: the library, bases: the addresses it puts in front of what it is given}, or null when *n* is no client.
  function clientOf(n, depth = 0) {
    n = ts.skipOuterExpressions(n);
    if (depth > 5) return null;
    if (ts.isCallExpression(n)) {
      if (!ts.isPropertyAccessExpression(n.expression)) return null;
      const from = clientOf(n.expression.expression, depth + 1);
      if (!from || !CLIENTS[from.name].makes.test(n.expression.name.text)) return null;
      const options = n.arguments[0] && ts.skipOuterExpressions(n.arguments[0]);
      const fields = options && ts.isObjectLiteralExpression(options) ? options.properties : [];
      const base = fields.find((p) => p.name && CLIENTS[from.name].base.test(p.name.getText()));
      if (base) return { ...from, bases: values.text(property(options, base.name.getText())) };
      return n.expression.name.text === "extend" ? from : { ...from, bases: [[]] };
    }
    if (!ts.isIdentifier(n)) return null;
    const own = code.checker.getSymbolAtLocation(n)?.declarations?.[0];
    const from = own && ts.findAncestor(own, ts.isImportDeclaration)?.moduleSpecifier.text;
    if (Object.hasOwn(CLIENTS, from || "")) return { name: from, bases: [[]] };
    const d = declarationOf(n);
    if (d && ts.isExportAssignment(d)) return clientOf(d.expression, depth + 1);
    return d && ts.isVariableDeclaration(d) && d.initializer ? clientOf(d.initializer, depth + 1) : null;
  }

  // Link *request* where it is made if its own code settles the route, else from each caller.
  function resolve(request) {
    const params = [...new Set([...request.url, ...request.method])].filter((part) => part.node);
    const here = match(request);
    if (!params.length) return here;
    const { fn } = params.reduce((a, b) => (b.fn.pos > a.fn.pos ? b : a));
    const own = params.filter((p) => p.fn === fn);
    const name = nameOf(fn);
    if (!name && !swr.loadedWith(fn).length) return resolve(filled(request, new Map(own.map((p) => [p, [UNKNOWN]]))));
    const outcomes = request.passed.includes(fn) ? [] : fromCallers(request, fn, name, own).map(resolve);
    // Every caller passes something of another type, so this request is never made.
    if (!outcomes.length && !request.passed.includes(fn) && callers(fn, name).length) return { links: [], gaps: [] };
    if (!outcomes.length) {
      return here.links.length
        ? here
        : {
            links: [],
            gaps: [gap(request, `no call to ${name?.text || "the function"} was found, so its address is unknown`)],
          };
    }
    const [links, gaps] = [outcomes.flatMap((o) => o.links), outcomes.flatMap((o) => o.gaps)];
    const isSettled = here.links.length && !gaps.length && handlersIn(links) === handlersIn(here.links);
    return isSettled ? here : { links, gaps };
  }

  function handlersIn(links) {
    return [...new Set(links.map((x) => `${x.handler.file}#${x.handler.name}`))].sort().join();
  }

  function fromCallers(request, fn, name, params) {
    const found = [];
    for (const { args, at, hook, calls } of callers(fn, name)) {
      let choices = [new Map()];
      const before = values.helped();
      for (const p of params) {
        const given = values.through(values.argument(args, p), calls);
        // `/boards/${id || ""}`: with no id nothing is asked, so that is not another address.
        const isId = request.url.some((part, i) => part === p && String(request.url[i - 1]).endsWith("/"));
        const passed = isId && given.length > 1 ? given.filter((value) => value.some((part) => part !== "")) : given;
        choices = choices.flatMap((given) => passed.map((value) => new Map([...given, [p, value]])));
      }
      const outer = { ...request, at, via: [placeOf(request.at), ...request.via], passed: [...request.passed, fn] };
      if (values.helped() > before) outer.isGuess = true;
      if (hook) Object.assign(outer, { hook, key: values.through(values.text(args[0]), calls)[0] });
      for (const given of choices) found.push(filled(outer, given));
    }
    return found;
  }

  function filled(request, given) {
    return {
      ...request,
      url: values.fill(request.url, given, true),
      method: values.fill(request.method, given, false),
      key: request.key && values.fill(request.key, given, true),
    };
  }

  // The calls that run *fn*. A SWR hook runs its fetcher with the key.
  function callers(fn, name) {
    if (callersOf.has(fn)) return callersOf.get(fn);
    const found = swr
      .loadedWith(fn)
      .flatMap((hook) =>
        swr
          .keysOf(hook.arguments[0])
          .map(({ key, calls }) => ({ args: swr.argumentsFor(key, fn), at: hook.expression, hook, calls })),
      );
    callersOf.set(fn, found);
    if (!name) return found;
    const names = [name];
    for (const name of names)
      for (const { references } of service.findReferences(name.getSourceFile().fileName, name.getStart()) || []) {
        for (const { fileName, textSpan } of references) {
          const at = nodeAt(fileName, textSpan.start);
          if (!at || TEST_FILE.test(siteOf(at).file) || ts.findAncestor(at, (n) => n === fn)) continue;
          // `const { get } = useApi()` gives the function another name to look for.
          const taken = ts.isBindingElement(at.parent) && ts.isIdentifier(at.parent.name) && at.parent.name;
          if (taken && !names.includes(taken)) names.push(taken);
          const callee = ts.isPropertyAccessExpression(at.parent) && at.parent.name === at ? at.parent : at;
          if (ts.isCallExpression(callee.parent) && callee.parent.expression === callee)
            found.push({ args: [...callee.parent.arguments], at });
        }
      }
    return found;
  }

  // The name callers use; null for an unnamed callback.
  function nameOf(fn) {
    let n = fn;
    while (ts.isCallExpression(n.parent) && KEEPS_FUNCTION.test(n.parent.expression.getText())) n = n.parent;
    if (fn.name && ts.isIdentifier(fn.name)) return fn.name;
    if (n === fn && functionName(fn)) return functionName(fn);
    const holder = n.parent;
    const isNamed =
      (ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) &&
      ts.isIdentifier(holder.name);
    return isNamed ? holder.name : null;
  }

  // Match an address to routes, treating whatever is still unknown as a hole.
  function match(request) {
    const doubts = [];
    let parts = request.url.map((part) => (typeof part === "string" ? part : HOLE));
    if (parts[0] === HOLE && parts[1]?.startsWith("/")) {
      parts = parts.slice(1);
      doubts.push("the host is not known");
    }
    const address = parts.join("").split(/[?#]/)[0];
    const none = { links: [], gaps: [] };
    if (/^([a-zA-Z][\w+.-]*:|\/\/)/.test(address)) return none;
    if (!address.startsWith("/"))
      return { ...none, gaps: [{ ...gap(request, "the address cannot be read from the code"), isUnreadable: true }] };
    const segments = address.split("/").filter(Boolean);
    const shown = "/" + segments.map((s) => s.replaceAll(HOLE, "{…}")).join("/");
    if (segments.some((s) => s.includes(HOLE) && s !== HOLE)) doubts.push("part of the address is unknown");

    const { fitting, neighbours } = candidates(siteOf(request.at).file, segments);
    if (!fitting.length) return { ...none, gaps: [gap(request, `no route matches ${shown}`)] };
    if (fitting.length > MAX_FITTING)
      return { ...none, gaps: [gap(request, `${shown} could be any of ${fitting.length} routes`)] };
    if (fitting.length > 1) doubts.push(`${fitting.length} routes could match`);
    if (neighbours.length) doubts.push(`the unknown part could also be ${neighbours.join(" or ")}`);
    if (fitting.some((r) => r.isRewritten)) doubts.push("next.config changes addresses");

    if (request.isByKey) doubts.push("only the key was read, not how its data is loaded");

    const written = request.method.filter((part) => typeof part === "string");
    if (request.method.length && typeof request.method.at(-1) !== "string") {
      doubts.push("the method could be changed by options that are not known");
    }
    const method = written.length ? written.at(-1).toUpperCase() : request.method.length ? null : "GET";
    const links = [];
    for (const route of fitting) {
      for (const name of route.methods.filter((m) => method === null || m === method)) {
        const reason = `${name} ${shown} is answered by ${route.file}`;
        links.push({
          site: placeOf(request.at),
          handler: { file: route.file, name },
          request: `${name} ${shown}`,
          confidence: doubts.length ? "likely" : "proven",
          reason: reason + (doubts.length ? `, but ${doubts.join(" and ")}` : ""),
          via: request.via,
          ...(request.client && { client: request.client }),
          ...(request.isForm && { by: "form" }),
          ...(request.hook && { by: "swr", hook: placeOf(request.hook.expression), key: request.key.map(known) }),
        });
      }
    }
    return links.length ? { links, gaps: [] } : { links, gaps: [gap(request, `${shown} has no ${method} handler`)] };
  }

  // The routes Next.js could pick: a fixed name beats [id], which beats [...rest]. An unknown part is taken to be an id
  // when a route wants one there: `/api/goals/${x}` is goals/[id], not its neighbour goals/count. For the same reason
  // `count${x}` is count with a query after it. *neighbours*: the names passed over for an id.
  function candidates(caller, segments) {
    const apps = routes.map((r) => r.app).filter((app) => caller.startsWith(app));
    const app = apps.sort((a, b) => b.length - a.length)[0];
    const neighbours = new Set();
    let fitting = routes.filter((r) => (app === undefined || r.app === app) && fits(r.segments, segments));
    segments.forEach((segment, i) => {
      const fixed = fitting.filter((r) => rank(r, i) === 0);
      const best = Math.min(...fitting.map((r) => rank(r, i)).filter(Boolean));
      const open = fitting.filter((r) => rank(r, i) === best);
      const named = fixed.filter((r) => segment === r.segments[i] + HOLE);
      if (!segment.includes(HOLE)) fitting = fixed.length ? fixed : open;
      else if (segment === HOLE && open.length) {
        for (const r of fixed) neighbours.add(r.segments[i]);
        fitting = open;
      } else fitting = named.length ? named : [...fixed, ...open];
    });
    return { fitting, neighbours: [...neighbours] };
  }

  function known(part) {
    return typeof part === "string" ? part : UNKNOWN;
  }

  function placeOf(n) {
    const { line, character } = n.getSourceFile().getLineAndCharacterOfPosition(n.getStart());
    return { file: siteOf(n).file, line: line + 1, column: character + 1 };
  }

  function gap(request, reason) {
    return { site: placeOf(request.at), reason, ...(request.isGuess && { guess: request.via }) };
  }
}

function fits(route, address) {
  if (route[0]?.startsWith("[[...")) return true;
  if (!route.length || !address.length) return route.length === address.length;
  if (route[0].startsWith("[...")) return true;
  if (!route[0].startsWith("[")) {
    const pattern = address[0]
      .split(HOLE)
      .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    if (!new RegExp(`^${pattern}$`).test(route[0])) return false;
  }
  return fits(route.slice(1), address.slice(1));
}

function rank(route, i) {
  const segment = route.segments[Math.min(i, route.segments.length - 1)];
  return !segment.startsWith("[") ? 0 : segment.includes("...") ? 2 : 1;
}
