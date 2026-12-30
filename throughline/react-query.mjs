// React Query: `useQuery({ queryKey, queryFn })` loads data for the screen, `useMutation({ mutationFn })` sends changes,
// and `invalidateQueries({ queryKey })` loads again what is kept under a key.
//
// Unlike SWR, the key says nothing about the address: the request is somewhere inside `queryFn`. So each object with a
// `queryFn` or `mutationFn` is followed to the hook it is given to, here called an *entry*, and each request is matched
// to the entry whose function sends it.

import { TEST_FILE } from "./links.mjs";
import { openLookup } from "./lookup.mjs";
import { TYPES } from "./react-query-types.mjs";
import { TRPC_KINDS } from "./trpc.mjs";

const PACKAGES = ["@tanstack/react-query", "react-query"];
const HOLE = "\0";
const MAX_DEPTH = 12;
const KINDS = {
  Tl_Query: "query",
  Tl_SuspenseQuery: "query",
  Tl_InfiniteQuery: "infinite",
  Tl_Queries: "queries",
  Tl_Mutation: "mutation",
  Tl_QueryOptions: "options",
  Tl_InfiniteOptions: "options",
  Tl_MutationOptions: "options",
  Tl_Fetch: "fetch", // `queryClient.prefetchQuery(...)`
  Tl_Again: "again", // `queryClient.invalidateQueries(...)`
  Tl_SetData: "set", // `queryClient.setQueryData(...)`
  Tl_Send: "send", // `mutate(...)`
  Tl_Refetch: "refetch",
  ...TRPC_KINDS,
};
// Functions of the query client. No other library has them, so the name is enough where the type of the client was lost.
const BY_NAME = [
  [/^((pre)?fetch(Infinite)?Query|ensure(Infinite)?QueryData)$/, "fetch"],
  [/^(invalidate|refetch|reset)Queries$/, "again"],
  [/^set(Query|Queries)Data$/, "set"],
];
const HOOK = /^(query|infinite|queries|mutation)$/;
const LOADS = /^(query|infinite|queries|fetch)$/;
const GIVES_EACH = /^(map|forEach|flatMap)$/;

// path -> text of each file to add, or nothing when the repo does not use React Query.
export function queryTypes(files) {
  const isUsed = Object.entries(files).some(
    ([file, text]) => /\.[cm]?[jt]sx?$/.test(file) && /["'](@tanstack\/)?react-query["']|["']@trpc\//.test(text),
  );
  if (!isUsed) return {};
  return Object.fromEntries(
    PACKAGES.flatMap((name) => [
      [`node_modules/${name}/package.json`, JSON.stringify({ name, types: "index.d.ts" })],
      [`node_modules/${name}/index.d.ts`, TYPES],
    ]),
  );
}

export function openQueries(ts, code, values, trpc) {
  const { service, program, checker, label, callAt, siteOf, nodeAt } = code;
  const { declarationOf, functionOf, shorthand, returnsOf } = openLookup(ts, checker);
  const isUsed = program
    .getSourceFiles()
    .some((source) => /\/node_modules\/(@tanstack\/)?react-query\//.test(source.fileName));
  const kinds = new Map(); // call -> its kind
  const names = new Map(); // name -> its uses
  const reached = new Map(); // function -> itself and our functions it calls
  let found = null; // every entry
  let requests = []; // {entry, link, site, isOutside, frames}: a link, and the entry that sends it

  return {
    isUsed,
    kindOf,
    isHook: (n) => HOOK.test(kindOf(n)),
    isLoading: (n) => LOADS.test(kindOf(n)),
    entries,
    learn,
    requestsOf: (fn) => requests.filter((r) => r.entry.fn === fn),
    isOutside: (link) => requests.some((r) => r.link === link && r.isOutside),
    requestsFor: (link) => requests.filter((r) => r.link === link),
    takesAddress: (fn) => requests.some((r) => r.isOutside && r.frames.some((frame) => frame.fn === fn)),
    loadedAgain,
    keptUnder,
    rows,
  };

  // "query", "mutation", "send" and so on, whatever name the function has here.
  function kindOf(n) {
    if (!isUsed || !n || !ts.isCallExpression(n)) return null;
    if (!kinds.has(n)) {
      const type = checker.getTypeAtLocation(n.expression);
      const isLost = type.flags & ts.TypeFlags.Any && ts.isPropertyAccessExpression(n.expression);
      const named = isLost && BY_NAME.find(([names]) => names.test(label(n.expression.name)));
      kinds.set(n, KINDS[type.symbol?.name] || (named ? named[1] : null));
    }
    return kinds.get(n);
  }

  // ---- Entries ----

  // {at: the call that is given the options, hook: whether that is a hook of the library, what: "loads" or "sends",
  //  options: the object, fn: the function that sends the request, key: the code of its key}. With tRPC there is no
  // function that sends a request, but *use*: what is asked, as in trpc.mjs.
  function entries() {
    if (found) return found;
    found = [];
    if (!isUsed) return found;
    for (const source of code.ourSources()) {
      const isLikely = trpc.isUsed || /queryFn|mutationFn|queryKey|react-query/.test(source.text);
      if (TEST_FILE.test(siteOf(source).file) || !isLikely) continue;
      (function look(n) {
        if (ts.isObjectLiteralExpression(n)) {
          const given = (name) => ownField(n, name);
          const [queryFn, mutationFn, key] = [given("queryFn"), given("mutationFn"), given("queryKey")];
          if (queryFn || mutationFn || key)
            for (const { at, isHook } of handedTo(n)) {
              const what = mutationFn ? "sends" : "loads";
              found.push({ at, isHook, what, options: n, fn: functionOf(queryFn || mutationFn), key });
            }
        }
        const use = trpc.useOf(n);
        if (use && (HOOK.test(use.kind) || use.kind === "made")) {
          const isSend = use.kind === "mutation" || Boolean(trpc.procedureOf(use)?.isChange);
          const about = {
            what: isSend ? "sends" : "loads",
            options: use.options,
            fn: null,
            key: isSend ? null : n,
            use,
          };
          for (const { at, isHook, isEarly } of use.kind === "made" ? madeFor(n) : [{ at: n, isHook: true }])
            found.push({ at, isHook, isEarly, ...about });
        }
        // `useQuery(key, fn)` and `useMutation(fn)`, as before version 5.
        else if (ts.isCallExpression(n) && /^(query|infinite|mutation|fetch)$/.test(kindOf(n))) {
          const [first, second] = n.arguments;
          const isSend = kindOf(n) === "mutation";
          const fn = functionOf(isSend ? first : second);
          if (fn && !(first && ts.isObjectLiteralExpression(ts.skipOuterExpressions(first))))
            found.push({
              at: n,
              isHook: true,
              what: isSend ? "sends" : "loads",
              options: null,
              fn,
              key: isSend ? null : first,
            });
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return found;
  }

  // Where options made by tRPC are used: `useQuery(trpc.post.all.queryOptions())`.
  function madeFor(n) {
    const handed = handedTo(n);
    if (handed.length) return handed;
    // `api.useQueries((t) => [t.post.all()])`
    const many = ts.findAncestor(n, (up) => ts.isCallExpression(up) && /^use\w*Queries$/.test(calledText(up)));
    return many ? [{ at: many, isHook: true }] : [];
  }

  function ownField(object, name) {
    const p = object.properties.find((p) => p.name && p.name.getText().replace(/["']/g, "") === name);
    if (!p) return null;
    return ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : p;
  }

  // The hooks, or our own functions around them, that options written at *n* end up in.
  function handedTo(n, seen = new Set()) {
    if (seen.has(n) || seen.size > 60) return [];
    seen.add(n);
    const next = (m) => handedTo(m, seen);
    const parent = n.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isConditionalExpression(parent)
    )
      return next(parent);
    if (ts.isCallExpression(parent)) {
      if (parent.expression === n) return [];
      const kind = kindOf(parent);
      if (HOOK.test(kind) || kind === "fetch") return [{ at: parent, isHook: true }];
      if (kind === "options") return next(parent);
      if (kind) return [];
      const fn = functionOf(parent.expression);
      if (!fn) return [];
      if (hooksIn(fn).length) return [{ at: parent, isHook: false }];
      return hooksIn(fn, /^fetch$/).length ? [{ at: parent, isHook: false, isEarly: true }] : [];
    }
    if (ts.isArrayLiteralExpression(parent) || ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent))
      return next(ts.isArrayLiteralExpression(parent) ? parent : parent.parent);
    if (ts.isPropertyAssignment(parent) && parent.initializer === n)
      return label(parent.name) === "queries" ? next(parent.parent) : used(parent.name).flatMap(next);
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return used(parent.name).flatMap(next);
    if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === n)) {
      const fn = ts.findAncestor(parent, ts.isFunctionLike);
      // `ids.map((id) => ({ queryKey, queryFn }))`
      if (ts.isCallExpression(fn.parent) && GIVES_EACH.test(calledText(fn.parent))) return next(fn.parent);
      const holder = fn.parent;
      const name = fn.name || ((ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder)) && holder.name);
      if (!name || !ts.isIdentifier(name)) return [];
      return used(name)
        .map((use) => (ts.isCallExpression(use.parent) && use.parent.expression === use ? use.parent : null))
        .filter(Boolean)
        .flatMap(next);
    }
    return [];
  }

  // Everywhere *name* is used, as the expression that uses it: `keys.all` for the field `all`.
  function used(name) {
    if (!names.has(name)) {
      const uses = [];
      for (const { references } of service.findReferences(name.getSourceFile().fileName, name.getStart()) || [])
        for (const { fileName, textSpan } of references) {
          const at = nodeAt(fileName, textSpan.start);
          if (!at || at === name || TEST_FILE.test(siteOf(at).file)) continue;
          const isMember = ts.isPropertyAccessExpression(at.parent) && at.parent.name === at;
          uses.push(isMember ? at.parent : at);
        }
      names.set(name, uses);
    }
    return names.get(name);
  }

  // The hooks of the library inside *fn*.
  function hooksIn(fn, wanted = HOOK) {
    const hooks = [];
    (function look(n) {
      if (wanted.test(kindOf(n))) hooks.push(n);
      ts.forEachChild(n, look);
    })(fn.body);
    return hooks;
  }

  function calledText(call) {
    const { expression } = call;
    const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
    return ts.isIdentifier(name) ? label(name) : "";
  }

  // ---- Which request belongs to which entry ----

  function learn(links) {
    if (!isUsed) return;
    const own = entries().filter((entry) => entry.fn);
    requests = links.flatMap((link) => {
      const calls = [link.site, ...link.via].map((place) => callAt(place));
      const inside = calls[0] ? functionsAround(calls[0]) : [];
      const direct = own.filter((entry) => inside.some((fn) => fn === entry.fn));
      const sent = direct.length ? direct : own.filter((entry) => inside.some((fn) => functionsFrom(entry.fn).has(fn)));
      if (sent.length)
        return sent.map((entry) => ({ entry, link, site: siteOf(entry.at), isOutside: false, frames: [] }));
      // The address is given further out: `useUpdateQuery("/users")`.
      for (let i = 1; i < calls.length; i++) {
        const around = calls[i] ? functionsAround(calls[i]) : [];
        const sent = own.filter((entry) => around.includes(entry.fn));
        if (!sent.length) continue;
        const frames = calls
          .slice(0, i)
          .map((call) => ({ fn: functionOf(call.expression), args: [...call.arguments], call }));
        const [hook] = handedTo(calls[0]);
        const site = siteOf(hook ? hook.at : calls[0]);
        return sent.map((entry) => ({ entry, link, site, isOutside: true, frames: frames.reverse() }));
      }
      return [];
    });
  }

  function functionsAround(n) {
    const around = [];
    for (let up = n; up; up = up.parent) if (ts.isFunctionLike(up)) around.push(up);
    return around;
  }

  function functionsFrom(fn) {
    if (reached.has(fn)) return reached.get(fn);
    const all = new Set([fn]);
    reached.set(fn, all);
    for (const from of all) {
      if (!from.body || all.size > 40) continue;
      (function look(n) {
        const callee = ts.isCallExpression(n) && !kindOf(n) && functionOf(n.expression);
        if (callee && code.isOurs(callee.getSourceFile().fileName)) all.add(callee);
        ts.forEachChild(n, look);
      })(from.body);
    }
    return all;
  }

  // ---- Values ----

  // What *n* can be, as {node, frames}: through variables, fields and our own functions. *frames* are the calls it went
  // into, innermost first, each with what it was given.
  function resolve(n, frames = [], depth = 0) {
    if (!n || depth > MAX_DEPTH) return [];
    if (ts.isMethodDeclaration(n)) return [{ node: n, frames }];
    n = ts.skipOuterExpressions(n);
    const next = (m, with_ = frames) => resolve(m, with_, depth + 1);
    const itself = [{ node: n, frames }];
    if (ts.isConditionalExpression(n)) return [...next(n.whenTrue), ...next(n.whenFalse)];
    if (ts.isBinaryExpression(n)) {
      const kind = n.operatorToken.kind;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return next(n.right);
      if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken)
        return [...next(n.left), ...next(n.right)];
    }
    if (ts.isIdentifier(n)) {
      const isShort = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n;
      return declared(isShort ? shorthand(n) : declarationOf(n), frames, depth) || itself;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const owners = next(n.expression).flatMap((owner) => fieldOf(owner, label(n.name), depth + 1));
      if (owners.length) return owners;
      const d = declarationOf(n.name);
      return d && ts.isPropertyAssignment(d) ? next(d.initializer) : itself;
    }
    if (ts.isCallExpression(n)) {
      if (kindOf(n) === "options") return next(n.arguments[0]);
      const fn = functionOf(n.expression);
      if (!fn || !code.isOurs(fn.getSourceFile().fileName) || frames.some((frame) => frame.fn === fn)) return itself;
      const inner = returnsOf(fn).flatMap((m) => next(m, [{ fn, args: [...n.arguments] }, ...frames]));
      return inner.length ? inner : itself;
    }
    return itself;
  }

  function declared(d, frames, depth) {
    if (!d) return null;
    const next = (m, with_ = frames) => resolve(m, with_, depth + 1);
    if (ts.isVariableDeclaration(d)) {
      const loop = d.parent.parent;
      if (ts.isForOfStatement(loop)) return itemsOf(loop.expression, frames, depth);
      return d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? next(d.initializer) : null;
    }
    if (ts.isParameter(d)) {
      const at = frames.findIndex((frame) => frame.fn === d.parent);
      const given = at >= 0 ? frames[at].args[d.parent.parameters.indexOf(d)] : null;
      if (given) return next(given, frames.slice(at + 1));
      const call = d.parent.parent;
      const isEach = ts.isCallExpression(call) && call.arguments[0] === d.parent && GIVES_EACH.test(calledText(call));
      if (isEach && d.parent.parameters[0] === d) return itemsOf(call.expression.expression, frames, depth);
      return at >= 0 && d.initializer ? next(d.initializer) : null;
    }
    if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && !d.dotDotDotToken) {
      const holder = d.parent.parent;
      const from = ts.isParameter(holder)
        ? declared(holder, frames, depth)
        : holder.initializer && next(holder.initializer);
      const inner = (from || []).flatMap((owner) => fieldOf(owner, label(d.propertyName || d.name), depth + 1));
      return inner.length ? inner : d.initializer ? next(d.initializer) : null;
    }
    return null;
  }

  function itemsOf(list, frames, depth) {
    const items = resolve(list, frames, depth + 1).flatMap(({ node, frames }) =>
      ts.isArrayLiteralExpression(node) ? node.elements.flatMap((e) => resolve(e, frames, depth + 1)) : [],
    );
    return items.length ? items : null;
  }

  function fieldOf({ node, frames }, name, depth = 0) {
    // `trpc.post.all.queryFilter(input, { exact: true })`
    if (isMade(node)) {
      if (name === "queryKey") return [{ node, frames }];
      const { options } = trpc.useOf(node);
      return options ? resolve(options, frames, depth + 1).flatMap((owner) => fieldOf(owner, name, depth + 1)) : [];
    }
    if (!ts.isObjectLiteralExpression(node)) return [];
    for (const p of [...node.properties].reverse()) {
      if (ts.isSpreadAssignment(p)) {
        const inner = resolve(p.expression, frames, depth + 1).flatMap((owner) => fieldOf(owner, name, depth + 1));
        if (inner.length) return inner;
      } else if (p.name && p.name.getText().replace(/["']/g, "") === name)
        return resolve(ownField(node, name), frames, depth + 1);
    }
    return [];
  }

  function isMade(n) {
    return /^(made|filter)$/.test(trpc.useOf(n)?.kind);
  }

  // ---- Keys ----

  // A key as a list of items: {texts} what it can say, {fields} for an object, {isRest} for items that are not known.
  // A key of tRPC is one item: {path, type, input}.
  function keysFrom(n, frames = []) {
    return resolve(n, frames).map(({ node, frames }) => {
      const use = trpc.useOf(node);
      if (use) return [trpcKey(use, frames)];
      return ts.isArrayLiteralExpression(node) ? itemsIn(node, frames) : [{ texts: textsOf(node, frames) }];
    });
  }

  function trpcKey({ path, type, input }, frames = []) {
    const isNone = !input || /^(undefined|skipToken)$/.test(input.getText());
    return { path: path ? path.split(".") : [], type, input: isNone ? null : itemOf(input, frames) };
  }

  // `post` is the start of `post.all`, and `{ limit: 9 }` is part of `{ limit: 9, sort: "new" }`.
  function matchesPath(wanted, key, isExact) {
    if (!wanted?.path || !key?.path) return false;
    if (wanted.path.some((name, i) => key.path[i] !== name)) return false;
    if (isExact && wanted.path.length !== key.path.length) return false;
    if (wanted.type && key.type && wanted.type !== key.type) return false;
    if (!wanted.input) return !isExact || !key.input;
    if (!key.input) return false;
    const [a, b] = [wanted.input, key.input];
    if (!a.fields || !b.fields) return isSame(a.texts || [HOLE], b.texts || [HOLE]);
    if (isExact && [...b.fields.keys()].some((name) => name !== "cursor" && !a.fields.has(name))) return false;
    return [...a.fields].every(([name, texts]) => b.fields.has(name) && isSame(texts, b.fields.get(name)));
  }

  function itemsIn(list, frames) {
    return list.elements.flatMap((e) => {
      if (!ts.isSpreadElement(e)) return [itemOf(e, frames)];
      const inner = resolve(e.expression, frames).find(({ node }) => ts.isArrayLiteralExpression(node));
      return inner ? itemsIn(inner.node, inner.frames) : [{ isRest: true }];
    });
  }

  function itemOf(n, frames) {
    const object = resolve(n, frames).find(({ node }) => ts.isObjectLiteralExpression(node));
    return object ? { fields: fieldsIn(object) } : { texts: textsOf(n, frames) };
  }

  function fieldsIn({ node, frames }) {
    const fields = new Map();
    for (const p of node.properties) {
      if (ts.isSpreadAssignment(p)) {
        const inner = resolve(p.expression, frames).find(({ node }) => ts.isObjectLiteralExpression(node));
        const more = inner
          ? fieldsIn(inner)
          : checker
              .getTypeAtLocation(p.expression)
              .getProperties()
              .map((field) => [field.name, [HOLE]]);
        for (const [name, texts] of more) fields.set(name, texts);
      } else if (p.name)
        fields.set(p.name.getText().replace(/["']/g, ""), textsOf(ownField(node, label(p.name)), frames));
    }
    return fields;
  }

  function textsOf(n, frames) {
    if (!n || ts.isMethodDeclaration(n)) return [HOLE];
    const read = ts.isShorthandPropertyAssignment(n.parent) ? resolve(n, frames)[0] : { node: n, frames };
    const texts = values.through(values.text(read.node), read.frames);
    return texts.map((parts) => parts.map((part) => (typeof part === "string" ? part : HOLE)).join(""));
  }

  // Whether *filter* is the start of *key*, as React Query compares them. An object matches one that has more fields.
  function matches(filter, key, isExact) {
    if (filter[0]?.path || key[0]?.path) return matchesPath(filter[0], key[0], isExact);
    if (isExact && filter.length !== key.length) return false;
    const isAlike = (wanted, i) => {
      const item = key[i];
      if (!item || item.isRest || wanted.isRest) return false;
      return wanted.fields ? Boolean(item.fields) : !isOpen(wanted) && !item.fields && !isOpen(item);
    };
    // Two ids say nothing: something that is written out has to be the same.
    if (isUnreadable(key) || !filter.some(isAlike)) return false;
    return filter.every((wanted, i) => {
      const rest = key.findIndex((item) => item.isRest);
      if (wanted.isRest || (rest >= 0 && rest <= i)) return true;
      const item = key[i];
      if (!item) return false;
      if (!wanted.fields) return !item.fields ? isSame(wanted.texts, item.texts) : wanted.texts.includes(HOLE);
      if (!item.fields) return item.texts.includes(HOLE);
      return [...wanted.fields].every(([name, texts]) => item.fields.has(name) && isSame(texts, item.fields.get(name)));
    });
  }

  function isUnreadable(key) {
    return !key.some((item) => !item.isRest && !isOpen(item));
  }

  function isOpen(item) {
    return Boolean(item.texts?.every((text) => !text.replaceAll(HOLE, "")));
  }

  function isSame(some, others) {
    return some.some((a) => others.some((b) => couldBe(a, b) || couldBe(b, a)));
  }

  // Whether the unknown parts of *shape* can be filled in to give *text*.
  function couldBe(shape, text) {
    const known = shape.split(HOLE).map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${known.join("[^]*")}$`).test(text);
  }

  // The key of an entry. For options given to one of our own hooks, the hook can add to it.
  function keysOf(entry, frames = []) {
    if (!entry.isHook) {
      const fn = functionOf(entry.at.expression);
      const inner = [{ fn, args: [...entry.at.arguments] }, ...frames];
      const made = hooksIn(fn).flatMap((hook) =>
        resolve(hook.arguments[0], inner).flatMap((options) => fieldOf(options, "queryKey")),
      );
      if (made.length) return made.flatMap(({ node, frames }) => keysFrom(node, frames));
    }
    if (!entry.key) return [];
    const [given] = frames.length ? [] : givenKeys(entry.key);
    return given ? given.flatMap((frame) => keysFrom(entry.key, [frame])) : keysFrom(entry.key, frames);
  }

  // For `useTweets({ queryKey })`, a hook of ours that is given its whole key: each call that gives it one.
  function givenKeys(key) {
    const name = ts.skipOuterExpressions(key);
    if (!ts.isIdentifier(name)) return [];
    const d = ts.isShorthandPropertyAssignment(name.parent) ? shorthand(name) : declarationOf(name);
    const parameter = d && ts.findAncestor(d, (n) => ts.isParameter(n) || ts.isFunctionLike(n) || ts.isBlock(n));
    if (!parameter || !ts.isParameter(parameter)) return [];
    const fn = parameter.parent;
    const holder = fn.name || (ts.isVariableDeclaration(fn.parent) && fn.parent.name);
    if (!holder || !ts.isIdentifier(holder)) return [];
    const calls = used(holder)
      .map((use) => use.parent)
      .filter((call) => ts.isCallExpression(call) && call.expression !== holder && functionOf(call.expression) === fn);
    return calls.length ? [calls.map((call) => ({ fn, args: [...call.arguments] }))] : [];
  }

  // The entries that load data and pass *isWanted*, with the requests each sends: [{entry, requests}].
  function loading(isWanted) {
    return entries()
      .filter((entry) => entry.what === "loads" && !entry.isEarly && kindOf(entry.at) !== "fetch")
      .map((entry) => {
        const own = requests.filter((r) => r.entry === entry);
        // With the address from outside, the key can be from there too, so each place counts on its own.
        const some = own.filter((r) => keysOf(entry, r.frames).some(isWanted));
        return some.length || (!own.length && keysOf(entry).some(isWanted)) ? { entry, requests: some } : null;
      })
      .filter(Boolean);
  }

  // What `invalidateQueries(...)` loads again: {found, shown, why}. *why* says what stopped it from being read.
  function loadedAgain(call) {
    const [given] = call.arguments;
    const everything = { found: [], why: "everything that is on the screen is loaded again" };
    const own = trpc.useOf(call); // `utils.post.all.invalidate(input)`
    if (own ? !own.path : !given) return everything;
    if (own) return whatLoads([[trpcKey(own)]], false);
    const options = resolve(given);
    const objects = options.filter(({ node }) => ts.isObjectLiteralExpression(node) || isMade(node));
    if (objects.some((o) => fieldOf(o, "refetchType").some(({ node }) => node.text === "none")))
      return { found: [], isOnlyMarked: true };
    const picks = objects.flatMap((o) => fieldOf(o, "predicate"));
    const isExact = objects.some((o) =>
      fieldOf(o, "exact").some(({ node }) => node.kind === ts.SyntaxKind.TrueKeyword),
    );
    const wanted = (objects.length ? objects.flatMap((o) => fieldOf(o, "queryKey")) : options)
      .flatMap(({ node, frames }) => keysFrom(node, frames))
      .filter((key) => !isUnreadable(key));
    if (picks.length) {
      const found = loading((key) =>
        // A function that cannot be read in full is no reason to pass over a query whose key fits.
        wanted.length
          ? wanted.some((w) => matches(w, key, isExact)) && picks.every(({ node }) => picksKey(node, key) !== false)
          : picks.every(({ node }) => picksKey(node, key) === true),
      );
      return { found, why: found.length ? null : "a function picks what is loaded again" };
    }
    if (!wanted.length) return { found: [], why: "what is loaded again cannot be read from the code" };
    if (wanted.some(([first]) => first.path && !first.path.length)) return everything;
    return whatLoads(wanted, isExact);
  }

  function whatLoads(wanted, isExact) {
    const found = loading((key) => wanted.some((w) => matches(w, key, isExact)));
    const shown = wanted[0].map((item) =>
      item.path
        ? item.path.join(".") + (item.input ? " with other input" : "")
        : item.fields
          ? "{…}"
          : item.isRest
            ? "…"
            : item.texts[0].replaceAll(HOLE, "{…}"),
    );
    return {
      found,
      why: found.length ? null : `no query has the key [${shown.join(", ")}], so nothing is loaded again`,
    };
  }

  // The entries that show what `setQueryData(key, ...)` puts under a key.
  function keptUnder(call) {
    const own = trpc.useOf(call);
    const wanted = own ? [[trpcKey(own)]] : keysFrom(call.arguments[0]).filter((key) => !isUnreadable(key));
    return loading((key) => wanted.some((w) => matches(w, key, true))).map(({ entry }) => entry);
  }

  // What `predicate: (query) => query.queryKey[0] === "messages"` says about a key: true, false, or null when that
  // cannot be told.
  function picksKey(fn, key, depth = 0) {
    if (!ts.isFunctionLike(fn)) return null;
    const answers = returnsOf(fn).map(decide);
    return answers.every((a) => a === answers[0]) ? (answers[0] ?? null) : null;

    function decide(n) {
      n = ts.skipOuterExpressions(n);
      if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
      if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
      // `filter.predicate(query) && ...`
      const other = ts.isCallExpression(n) && depth < 3 && functionOf(n.expression);
      if (other) return picksKey(other, key, depth + 1);
      if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
        const inner = decide(n.operand);
        return inner === null ? null : !inner;
      }
      if (ts.isBinaryExpression(n)) {
        const kind = n.operatorToken.kind;
        const isAnd = kind === ts.SyntaxKind.AmpersandAmpersandToken;
        if (isAnd || kind === ts.SyntaxKind.BarBarToken) {
          const both = [decide(n.left), decide(n.right)];
          if (both.includes(!isAnd)) return !isAnd;
          return both.includes(null) ? null : isAnd;
        }
        const isEqual = kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.EqualsEqualsToken;
        const isNot =
          kind === ts.SyntaxKind.ExclamationEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsToken;
        if (!isEqual && !isNot) return null;
        const [a, b] = [part(n.left), part(n.right)];
        if (a === null || b === null) return null;
        return (a === b) === isEqual;
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        if (n.expression.name.text === "includes" && isKey(n.expression.expression)) return holds(n.arguments[0]);
        const [owner, given] = [part(n.expression.expression), n.arguments[0] && part(n.arguments[0])];
        if (typeof owner !== "string" || typeof given !== "string") return null;
        if (n.expression.name.text === "startsWith") return owner.startsWith(given);
        if (n.expression.name.text === "includes") return owner.includes(given);
      }
      return null;
    }

    // `query.queryKey.includes("for-you")`. An id in the key is taken to be something else.
    function holds(n) {
      const wanted = n && part(n);
      if (typeof wanted !== "string") return null;
      return key.some((item) => item.texts?.includes(wanted)) || (key.some((item) => item.isRest) ? null : false);
    }

    // `query.queryKey[0]`, `query.queryKey.length` or a plain value; null when it is not known.
    function part(n) {
      n = ts.skipOuterExpressions(n);
      if (ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) return n.text;
      if (ts.isPropertyAccessExpression(n) && n.name.text === "length" && isKey(n.expression))
        return key.some((item) => item.isRest) ? null : String(key.length);
      if (ts.isElementAccessExpression(n) && isKey(n.expression) && ts.isNumericLiteral(n.argumentExpression)) {
        const i = Number(n.argumentExpression.text);
        if (key.slice(0, i + 1).some((item) => item.isRest)) return null;
        if (!key[i]) return undefined;
        const [text] = key[i].texts || [HOLE];
        return text.includes(HOLE) || key[i].texts.length > 1 ? null : text;
      }
      return null;
    }

    function isKey(n) {
      n = ts.skipOuterExpressions(n);
      if (ts.isPropertyAccessExpression(n)) return n.name.text === "queryKey";
      const d = ts.isIdentifier(n) && declarationOf(n);
      if (d && ts.isBindingElement(d)) return label(d.propertyName || d.name) === "queryKey";
      return Boolean(d && ts.isVariableDeclaration(d) && d.initializer && isKey(d.initializer));
    }
  }

  // ---- For the tests ----

  // Each hook with the route it asks, and each call that makes one ask again.
  function rows() {
    const all = requests.map(({ entry, link, site }) => ({
      what: entry.what,
      site,
      handler: link.handler,
      confidence: link.confidence,
    }));
    if (!isUsed && !trpc.isUsed) return all;
    const runs = (what, at, use, confidence = "proven") => {
      const made = trpc.procedureOf(use);
      if (made)
        all.push({ what, site: siteOf(at), handler: { file: siteOf(made.call).file, name: made.name }, confidence });
    };
    for (const { at, what, use } of entries()) if (use) runs(what, at, use);
    for (const use of trpc.uses())
      if (use.kind === "ask") runs(trpc.procedureOf(use)?.isChange ? "sends" : "loads", use.at, use);
    for (const source of code.ourSources()) {
      if (TEST_FILE.test(siteOf(source).file)) continue;
      (function look(n) {
        if (kindOf(n) === "again") {
          const { found } = loadedAgain(n);
          for (const { entry } of found) if (entry.use) runs("again", n.expression.name || n, entry.use, "likely");
          for (const { link } of found.flatMap((x) => x.requests))
            all.push({
              what: "again",
              site: siteOf(n.expression.name || n),
              handler: link.handler,
              confidence: "likely",
            });
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return [...new Map(all.map((x) => [JSON.stringify([x.what, x.site, x.handler]), x])).values()];
  }
}
