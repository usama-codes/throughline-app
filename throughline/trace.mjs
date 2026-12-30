// Trace: follow what runs, in order, from a function to the network and the database.
//
// *facts* holds the network links, database steps and gaps found by links.mjs and database.mjs.

import { basename, dirname, full } from "./paths.mjs";

const MAX_STEPS = 200;
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec|stories)\.[jt]sx?$/;
const PAGE = /^(?:.*?\/)??(?:src\/)?app\/((?:.*\/)?)(page|layout)\.[jt]sx?$/;
const ROUTE = /(^|\/)app\/(.*\/)?route\.[jt]sx?$/;
const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE)$/;
// These hand back the function they are given instead of running it.
const KEEPS_FUNCTION = /^(useCallback|memo|forwardRef|cache|useEffectEvent)$/;
const RUNS_LATER = /^(setTimeout|setInterval|after|addEventListener)$/;
// These are known to run what they are given. Anything else outside the repo only likely does.
const RUNS_IT =
  /^(forEach|map|flatMap|filter|find|findIndex|some|every|reduce|sort|then|catch|finally|startTransition|flushSync|Promise|from|useMemo|\$?transaction)$/;
const HANDLER = /^(on[A-Z]|action$|formAction$)/;
const AFTER_SHOWN = /^(useEffect|useLayoutEffect)$/;

export function openTrace(ts, sys, code, facts) {
  const { program, checker, label, functionName, siteOf, isOurs, callAt } = code;
  const convexRefs = code.convexRefs();

  const links = new Map(); // call -> the requests it sends
  for (const link of facts.links) {
    const call = callAt(link.site);
    if (call) links.set(call, [...(links.get(call) || []), link]);
  }
  const database = new Map(); // "file:line:operation" -> the tables it uses
  for (const step of facts.database) {
    const key = `${step.site.file}:${step.site.line}:${step.op}`;
    database.set(key, [...(database.get(key) || []), step]);
  }
  const gaps = new Map(facts.gaps.map((gap) => [`${gap.site.file}:${gap.site.line}`, gap]));

  const running = new Set(); // functions being followed right now, to stop loops
  const known = new Map(); // function -> its steps, when they do not depend on what was passed in
  let loops = 0;
  let passed = new Map(); // parameter -> the function given for it
  let asked = new Set(); // parameters whose function was needed to follow the current function
  let sure = true;

  return {
    trace: (file, line) => traceFrom(startAt(file, line)),
    actions,
    pages: () => [...pagesShowing()].map(([source, pages]) => [siteOf(source).file, pages]),
    // What ripple.mjs needs to know about calls, so that both follow the same connections.
    known: {
      target,
      refIn,
      exported,
      stored: storedAt,
      links: (call) => links.get(call),
      handler: (ref) => convexHandler(exportedValue(...ref.split("#"))),
    },
  };

  // ---- The answer ----

  function traceFrom(fn) {
    if (!fn) return { steps: [], left_out: 0, complete: true };
    const { steps, leftOut } = follow(fn);
    const start = step("start", `${nameOf(fn)} runs`, siteOf(nameNode(fn) || fn), { children: steps });
    const flat = [];
    (function flatten({ children, weak, ...rest }, depth) {
      if (flat.length < MAX_STEPS) flat.push({ depth, ...rest });
      if (flat.length < MAX_STEPS || children.length) for (const child of children) flatten(child, depth + 1);
    })(start, 0);
    return { steps: flat, left_out: leftOut, complete: flat.length < MAX_STEPS };
  }

  function step(kind, title, site, more = {}) {
    return { kind, title, site, to: null, confidence: "proven", reason: "", when: [], children: [], ...more };
  }

  // The steps inside one function. Calls that never reach the network or the database are only counted.
  function follow(fn, given = new Map()) {
    const before = known.get(fn);
    // What a function does can depend on the functions it is given, so then the answer is not shared between calls.
    if (before && !(given.size && before.usesGiven)) return before;
    if (running.has(fn) || !fn.body) {
      loops += running.has(fn) ? 1 : 0;
      return { steps: [], leftOut: 0 };
    }
    const [loopsBefore, outer, askedBefore] = [loops, passed, asked];
    passed = new Map([...passed, ...given]);
    asked = new Set();
    running.add(fn);
    const found = [];
    let leftOut = 0;
    walk(fn.body, [], (s) => {
      // `handleSubmit(save)(event)` is two calls, but `save` runs once.
      const isSame = (t) => t.title === s.title && place(t.site) === place(s.site) && t.to?.line === s.to?.line;
      if (/^(call|gap)$/.test(s.kind) && found.some(isSame)) return;
      if (s.kind !== "call" || s.children.some((c) => !c.weak)) found.push(s);
      else leftOut += 1;
    });
    running.delete(fn);
    passed = outer;
    const isOwn = (parameter) => Boolean(ts.findAncestor(parameter, (n) => n === fn));
    const outside = [...asked].filter((parameter) => !isOwn(parameter));
    const usesGiven = asked.size > outside.length;
    asked = new Set([...askedBefore, ...outside]);
    const result = { steps: found, leftOut, usesGiven };
    if (!outside.length && !(given.size && usesGiven) && loops === loopsBefore) known.set(fn, result);
    return result;
  }

  // ---- Reading a function in the order it runs ----

  function walk(n, when, add) {
    if (!n || ts.isFunctionLike(n) || ts.isTypeNode(n) || ts.isClassLike(n)) return;
    const on = (condition) => [...when, condition];
    if (ts.isIfStatement(n)) {
      walk(n.expression, when, add);
      walk(n.thenStatement, on(brief(n.expression)), add);
      return walk(n.elseStatement, on(`not: ${brief(n.expression)}`), add);
    }
    if (ts.isConditionalExpression(n)) {
      walk(n.condition, when, add);
      walk(n.whenTrue, on(brief(n.condition)), add);
      return walk(n.whenFalse, on(`not: ${brief(n.condition)}`), add);
    }
    if (
      ts.isBinaryExpression(n) &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
        n.operatorToken.kind,
      )
    ) {
      walk(n.left, when, add);
      const and = n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      return walk(n.right, on(and ? brief(n.left) : `not: ${brief(n.left)}`), add);
    }
    if (ts.isTryStatement(n)) {
      walk(n.tryBlock, when, add);
      walk(n.catchClause?.block, on("something fails"), add);
      return walk(n.finallyBlock, when, add);
    }
    if (ts.isCaseClause(n)) {
      const condition = `${brief(n.parent.parent.expression)} is ${brief(n.expression)}`;
      return n.statements.forEach((s) => walk(s, on(condition), add));
    }
    if (ts.isForOfStatement(n) || ts.isForInStatement(n)) {
      walk(n.expression, when, add);
      return walk(n.statement, on(`for each of ${brief(n.expression)}`), add);
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) return call(n, when, add);
    // `onSubmit={handleSubmit(save)}` prepares a handler; nothing in it runs until the event.
    if (ts.isJsxAttribute(n) && HANDLER.test(n.name.getText())) return;
    if (ts.isJsxOpeningLikeElement(n)) {
      walk(n.attributes, when, add);
      if (!/^[a-z]/.test(n.tagName.getText())) {
        const shown = target(n.tagName);
        if (shown.fn) add(into(shown.fn, `${n.tagName.getText()} is shown`, n, when));
      }
      return;
    }
    ts.forEachChild(n, (child) => walk(child, when, add));
  }

  function call(n, when, add) {
    walk(
      ts.isPropertyAccessExpression(n.expression)
        ? n.expression.expression
        : ts.isIdentifier(n.expression)
          ? null
          : n.expression,
      when,
      add,
    );
    const args = [...(n.arguments || [])];
    const name = calledName(n);
    const text = name ? label(name) : "";
    const at = siteOf(name || n);
    const known = { sent: links.get(n), stored: storedAt(n, text), ref: refIn(args) };
    const isFact = known.sent || known.stored || known.ref;
    const callee = isFact ? {} : target(n.expression, ts.isNewExpression(n));

    // A function written in the call, or named in it, runs here unless one of our own functions decides when.
    for (const arg of args) {
      walk(arg, when, add);
      if (callee.fn || KEEPS_FUNCTION.test(text) || known.sent) continue;
      const given = ts.isFunctionLike(arg) ? arg : ts.isIdentifier(arg) ? target(arg).fn : null;
      if (!given || running.has(given)) continue;
      const moment = RUNS_LATER.test(text)
        ? [...when, "later"]
        : AFTER_SHOWN.test(text)
          ? [...when, "after it is shown"]
          : when;
      const certain = [RUNS_IT, RUNS_LATER, AFTER_SHOWN].some((known) => known.test(text));
      const found = certain ? add : (s) => add({ ...s, confidence: "likely" });
      if (ts.isFunctionLike(arg)) {
        running.add(given);
        walk(given.body, moment, found);
        running.delete(given);
      } else found(into(given, `${label(arg)} runs`, arg, moment));
    }

    if (known.sent) {
      for (const link of known.sent) {
        const handler = routeHandler(link.handler.file, link.handler.name);
        add(
          step("network", `Sends ${link.request}`, at, {
            ...handler,
            when,
            confidence: link.confidence,
            reason: link.reason,
          }),
        );
      }
      return;
    }
    if (known.stored) {
      for (const s of known.stored) {
        add(step("database", databaseTitle(s), s.site, { when, confidence: s.confidence, reason: s.reason }));
      }
      return;
    }
    if (known.ref) {
      if (/^use(Mutation|Action)$/.test(text)) return; // Only prepares the call.
      const choice = args.find((arg) => ts.isConditionalExpression(arg) && refIn([arg]));
      if (choice) {
        // `useQuery(id ? api.a.b : "skip")`: each branch that names a function is a step of its own.
        const either = [
          [choice.whenTrue, brief(choice.condition)],
          [choice.whenFalse, `not: ${brief(choice.condition)}`],
        ];
        for (const [branch, condition] of either)
          if (refIn([branch])) add(convexStep(refIn([branch]), at, [...when, condition]));
        return;
      }
      return add(convexStep(known.ref, at, /^run(After|At)$/.test(text) ? [...when, "later, on a schedule"] : when));
    }
    if (callee.convex) return add(convexStep(callee.convex, at, when));
    if (callee.fn) {
      let written = n.expression;
      while (ts.isParenthesizedExpression(written)) written = written.expression;
      if (written === callee.fn) return walk(written.body, when, add);
      const given = new Map();
      callee.fn.parameters.forEach((parameter, i) => {
        const fn = args[i] && target(args[i]).fn;
        if (fn) given.set(parameter, fn);
      });
      return add(into(callee.fn, `${text || nameOf(callee.fn)} runs`, name || n, when, given, callee.sure));
    }
    const gap = gaps.get(`${at.file}:${at.line}`);
    if (gap) return add(step("gap", "Not followed: " + gap.reason, at, { when }));
    if (/^run(Query|Mutation|Action)$/.test(text)) {
      return add(step("gap", "Runs a Convex function whose name cannot be read from the code", at, { when }));
    }
    if (callee.passed) {
      add(step("gap", `${callee.passed} is passed in, so what it runs is not known here`, at, { when, weak: true }));
    }
  }

  function into(fn, title, at, when, given, isSure = true) {
    return step("call", title, siteOf(at), { ...inside(fn, given), when, confidence: isSure ? "proven" : "likely" });
  }

  function inside(fn, given) {
    return fn ? { to: siteOf(fn), children: follow(fn, given).steps } : {};
  }

  function convexStep(ref, at, when) {
    const [file, name] = ref.split("#");
    const module = file.replace(/\.ts$/, "").split("/").slice(1).join("/");
    const fn = convexHandler(exportedValue(file, name));
    if (!fn) return step("gap", `Runs ${module}.${name} on Convex, but its code was not found`, at, { when });
    return step("network", `Runs ${module}.${name} on Convex`, at, { ...inside(fn), when });
  }

  function storedAt(n, operation) {
    for (const place of [siteOf(n), siteOf(calledName(n) || n)]) {
      const found = database.get(`${place.file}:${place.line}:${operation}`);
      if (found) return found;
    }
    return null;
  }

  function databaseTitle({ op, access, table }) {
    if (/^(insert|create)/.test(op)) return `Adds to ${table}`;
    if (/delete|remove/i.test(op)) return `Deletes from ${table}`;
    if (/^(save|upsert)$/.test(op)) return `Saves ${table}`;
    if (access === "write") return `Updates ${table}`;
    return /count/i.test(op) ? `Counts ${table}` : `Reads ${table}`;
  }

  // ---- What a name stands for ----

  // {fn} for one of our functions, {convex} for a Convex function, {passed} for a parameter nobody filled in.
  function target(n, isNew = false) {
    sure = true;
    const value = valueOf(n);
    if (!value) return {};
    if (value.passed) return value;
    if (ts.isClassLike(value)) {
      const maker = isNew && value.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
      return maker ? { fn: maker, sure } : {};
    }
    if (ts.isFunctionLike(value) && value.body && isOurs(value.getSourceFile().fileName)) return { fn: value, sure };
    if (ts.isCallExpression(value) && /^use(Mutation|Action)$/.test(label(calledName(value) || value))) {
      const ref = refIn(value.arguments);
      if (ref) return { convex: ref };
    }
    return {};
  }

  function valueOf(n, depth = 0) {
    if (!n || depth > 25) return null;
    const next = (m) => valueOf(m, depth + 1);
    while (
      ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isNonNullExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isAwaitExpression(n)
    ) {
      n = n.expression;
    }
    if (ts.isFunctionLike(n) || ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n) || ts.isClassLike(n))
      return n;
    if (ts.isIdentifier(n)) return declared(symbolOf(n), next, depth);
    if (ts.isPropertyAccessExpression(n)) {
      const owner = next(n.expression);
      if (owner && !owner.passed) {
        const found = field(owner, n.name.text, next, depth);
        if (found) return found;
      }
      const found = declared(symbolOf(n.name), next, depth);
      if (found) return found;
      return owner?.passed === "props" ? { passed: n.getText() } : null;
    }
    if (!ts.isCallExpression(n)) return null;

    const name = calledName(n);
    const text = name ? label(name) : "";
    if (KEEPS_FUNCTION.test(text)) return next(n.arguments[0]);
    if (text === "useContext" || text === "use") return next(provided(n.arguments[0]));
    if (text === "withOptimisticUpdate") return next(n.expression.expression);
    if (refIn(n.arguments)) return n;
    if (text === "useMemo") return next(returned(n.arguments[0]));
    const fn = next(n.expression);
    if (fn && !fn.passed && ts.isFunctionLike(fn) && fn.body && isOurs(fn.getSourceFile().fileName))
      return next(returned(fn));
    // An outside helper given a function, such as debounce(save) or handleSubmit(save), most likely hands back that function.
    const first = n.arguments[0];
    const given = first && (ts.isFunctionLike(first) ? first : ts.isIdentifier(first) && next(first));
    if (given && !given.passed && ts.isFunctionLike(given)) {
      sure = false;
      return given;
    }
    return n;
  }

  function declared(symbol, next, depth) {
    const declarations = symbol?.declarations || [];
    const d = declarations.find((x) => x.body) || symbol?.valueDeclaration || declarations[0];
    if (!d) return null;
    if (ts.isFunctionLike(d)) return d.body ? d : null;
    if (ts.isClassLike(d)) return d;
    if (ts.isExportAssignment(d)) return next(d.expression);
    if (ts.isShorthandPropertyAssignment(d))
      return declared(unalias(checker.getShorthandAssignmentValueSymbol(d)), next, depth);
    if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d))
      return next(d.initializer);
    if (ts.isParameter(d)) {
      asked.add(d);
      return passed.get(d) || { passed: label(d.name) };
    }
    if (ts.isBindingElement(d)) {
      const holder = d.parent.parent;
      if (ts.isParameter(holder)) return { passed: label(d.name) };
      const from = ts.isBindingElement(holder) ? declaredBinding(holder, next, depth) : next(holder.initializer);
      return from && !from.passed ? pick(from, d, next, depth) : from;
    }
    return null;
  }

  function declaredBinding(element, next, depth) {
    const holder = element.parent.parent;
    if (!ts.isVariableDeclaration(holder)) return null;
    const from = next(holder.initializer);
    return from && !from.passed ? pick(from, element, next, depth) : null;
  }

  // The part of an object or list that `{ save }` or `[, save]` takes out.
  function pick(from, element, next, depth) {
    if (ts.isArrayBindingPattern(element.parent)) {
      return ts.isArrayLiteralExpression(from) ? next(from.elements[element.parent.elements.indexOf(element)]) : null;
    }
    return field(from, label(element.propertyName || element.name), next, depth);
  }

  function field(object, name, next, depth) {
    if (!ts.isObjectLiteralExpression(object)) return null;
    for (const p of [...object.properties].reverse()) {
      if (ts.isSpreadAssignment(p)) {
        const spread = next(p.expression);
        const found = spread && !spread.passed && field(spread, name, next, depth);
        if (found) return found;
      } else if (p.name && label(p.name) === name) {
        if (ts.isPropertyAssignment(p)) return next(p.initializer);
        if (ts.isShorthandPropertyAssignment(p))
          return declared(unalias(checker.getShorthandAssignmentValueSymbol(p)), next, depth);
        return p;
      }
    }
    return null;
  }

  // What a function returns, skipping `return null`.
  function returned(fn) {
    if (!fn || !ts.isFunctionLike(fn) || !fn.body) return null;
    if (!ts.isBlock(fn.body)) return fn.body;
    let found = null;
    (function look(n) {
      if (found || ts.isFunctionLike(n)) return;
      if (ts.isReturnStatement(n) && n.expression && !/^(null|undefined)$/.test(n.expression.getText()))
        found = n.expression;
      else ts.forEachChild(n, look);
    })(fn.body);
    return found;
  }

  // The value given to <X.Provider value={...}> or <X value={...}>.
  function provided(context) {
    const wanted = context && symbolOf(context);
    if (!wanted?.declarations) return null;
    for (const source of ourFiles()) {
      if (!source.text.includes(label(wanted.declarations[0].name || context))) continue;
      let found = null;
      (function look(n) {
        if (found) return;
        if (ts.isJsxOpeningLikeElement(n)) {
          const tag =
            ts.isPropertyAccessExpression(n.tagName) && n.tagName.name.text === "Provider"
              ? n.tagName.expression
              : n.tagName;
          if (ts.isIdentifier(tag) && symbolOf(tag) === wanted) {
            found = n.attributes.properties.find((p) => p.name?.getText() === "value")?.initializer?.expression;
          }
        }
        ts.forEachChild(n, look);
      })(source);
      if (found) return found;
    }
    return null;
  }

  function refIn(args) {
    for (let arg of args) {
      while (ts.isParenthesizedExpression(arg) || ts.isAsExpression(arg)) arg = arg.expression;
      if (convexRefs.has(arg)) return convexRefs.get(arg);
      if (ts.isConditionalExpression(arg)) {
        const either = refIn([arg.whenTrue]) || refIn([arg.whenFalse]);
        if (either) return either;
      }
    }
    return null;
  }

  function symbolOf(n) {
    return unalias(checker.getSymbolAtLocation(n));
  }

  function unalias(symbol) {
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }

  function calledName(n) {
    const { expression } = n;
    return ts.isIdentifier(expression)
      ? expression
      : ts.isPropertyAccessExpression(expression)
        ? expression.name
        : null;
  }

  // ---- Where a trace can start ----

  function startAt(file, line) {
    const source = program.getSourceFile(full(file));
    if (!source) return null;
    const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
    let begins = null;
    let around = null;
    let statement = null;
    (function look(n) {
      if (lineOf(n.getStart(source)) > line || lineOf(n.end) < line) return;
      if (ts.isVariableStatement(n) && n.parent === source) statement = n;
      if (ts.isFunctionLike(n) && n.body) {
        const name = nameNode(n);
        if (!begins && (lineOf(n.getStart(source)) === line || (name && lineOf(name.getStart(source)) === line)))
          begins = n;
        around = n;
      }
      ts.forEachChild(n, look);
    })(source);
    return (
      begins || around || (statement && convexHandler(statement.declarationList.declarations[0].initializer)) || null
    );
  }

  // What people do on screen, pages opening, and server code that nothing on screen reaches.
  function actions() {
    const found = new Map(); // function -> action
    const pages = pagesShowing();
    const add = (fn, about, shownIn) => {
      if (!fn || found.has(fn)) return;
      const reaches = [...reachedFrom(follow(fn).steps)];
      const more = {
        reaches: reaches.slice(0, 12),
        tables: tablesIn(reaches),
        servers: serversIn(fn),
        pages: pages.get(shownIn) || [],
      };
      if (reaches.length) found.set(fn, { ...about, site: siteOf(nameNode(fn) || fn), ...more });
    };
    for (const source of ourFiles()) {
      (function look(n) {
        if (ts.isJsxAttribute(n) && HANDLER.test(n.name.getText()) && n.initializer?.expression) {
          const { fn } = target(n.initializer.expression);
          const about = {
            name: "",
            label: labelOf(n.parent.parent),
            trigger: n.name.getText(),
            component: componentOf(n),
          };
          if (fn) add(fn, { ...about, name: nameOf(fn) }, source);
        }
        ts.forEachChild(n, look);
      })(source);
    }
    for (const source of ourFiles()) {
      const file = siteOf(source).file;
      const page = file.match(PAGE);
      if (!page) continue;
      const route =
        "/" +
        page[1]
          .split("/")
          .filter((part) => part && !/^\(.*\)$/.test(part))
          .join("/");
      const about = {
        name: page[2] === "page" ? `Open ${route}` : `Open any page under ${route}`,
        label: "",
        trigger: "page",
        component: "",
      };
      const value = exportedValue(file, "default");
      add(value && ts.isFunctionLike(value) ? value : null, about, source);
    }
    const seen = new Set();
    for (const fn of found.keys()) reachedFrom(follow(fn).steps, seen);
    for (const source of ourFiles()) {
      const file = siteOf(source).file;
      const inConvex = isConvexFile(file);
      if (!inConvex && !ROUTE.test(file)) continue;
      for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(source) || source.symbol)) {
        const value = exportedValue(file, symbol.name);
        const fn = inConvex ? convexHandler(value) : HTTP_METHOD.test(symbol.name) && exported(file, symbol.name);
        if (!fn || !ts.isFunctionLike(fn) || seen.has(place(siteOf(fn)))) continue;
        const module = basename(file).replace(/\.[jt]sx?$/, "");
        const name = inConvex
          ? `${module}.${symbol.name}`
          : `${symbol.name} /${dirname(file)
              .split("/app/")
              .pop()
              .replace(/^app\//, "")}`;
        add(fn, { name, label: "", trigger: "server", component: "" });
      }
    }
    return [...found.values()];
  }

  // The server files a function gets to, each with the tables used from there. Tables used without going to the server
  // first, as a page that reads the database itself does, are under "".
  function serversIn(fn) {
    const servers = new Map();
    const start = siteOf(fn).file;
    (function look(steps, server) {
      for (const s of steps) {
        const to = s.to?.file;
        // A helper in a server file is part of the function that calls it, not another place.
        const next = to && (s.kind === "network" || (!server && runsOnServer(to))) ? to : server;
        const known = servers.get(next) || new Map();
        if (next || s.kind === "database") servers.set(next, known);
        if (s.kind === "database")
          for (const t of tablesIn([s.title])) known.set(t.name, known.get(t.name) || t.changes);
        look(s.children, next);
      }
    })(follow(fn).steps, runsOnServer(start) ? start : "");
    return [...servers].map(([file, tables]) => ({
      file,
      tables: [...tables].map(([name, changes]) => ({ name, changes })),
    }));
  }

  function isConvexFile(file) {
    return sys.directoryExists(full(dirname(file) + "/_generated"));
  }

  function runsOnServer(file) {
    return ROUTE.test(file) || isConvexFile(file) || /^\s*["']use server["']/.test(sys.readFile(full(file)));
  }

  // Each source file -> the pages and layouts that import it, directly or through other files.
  function pagesShowing() {
    const shown = new Map();
    for (const start of ourFiles()) {
      const page = siteOf(start).file;
      if (!PAGE.test(page)) continue;
      const seen = new Set([start]);
      for (const source of seen) {
        // a Set also visits what is added while looping
        shown.set(source, [...(shown.get(source) || []), page]);
        for (const n of source.statements) {
          if (!n.moduleSpecifier || n.isTypeOnly || n.importClause?.isTypeOnly) continue;
          const from = checker.getSymbolAtLocation(n.moduleSpecifier)?.declarations?.[0]?.getSourceFile();
          if (from && isOurs(from.fileName) && !PAGE.test(siteOf(from).file)) seen.add(from);
        }
      }
    }
    return shown;
  }

  // From titles such as "Reads users" and "Adds to goals".
  function tablesIn(titles) {
    const tables = new Map();
    for (const title of titles) {
      const [, verb, name] = title.match(/^(\w+) (?:to |from )?(\S+)$/) || [];
      if (!name || verb === "Runs" || verb === "Sends") continue;
      tables.set(name, tables.get(name) || !/^(Reads|Counts)$/.test(verb));
    }
    return [...tables].map(([name, changes]) => ({ name, changes }));
  }

  // Titles of the network and database steps; also notes in *seen* where each step leads.
  function reachedFrom(steps, seen = new Set(), titles = new Set()) {
    for (const s of steps) {
      if (s.kind === "network" || s.kind === "database") titles.add(s.title);
      if (s.to) seen.add(place(s.to));
      reachedFrom(s.children, seen, titles);
    }
    return titles;
  }

  function place({ file, line }) {
    return `${file}:${line}`;
  }

  // The button that sends a form: the last one that does not say it is for something else.
  function submitOf(form) {
    let found = null;
    (function look(n) {
      const type = ts.isJsxOpeningLikeElement(n) && n.attributes.properties.find((p) => p.name?.getText() === "type");
      const isButton = ts.isJsxOpeningLikeElement(n) && /button$/i.test(n.tagName.getText());
      if (isButton && !/button|reset/.test(type?.initializer?.getText() || "")) found = n;
      ts.forEachChild(n, look);
    })(form);
    return found;
  }

  // The words on a button or field: its text, or the label it carries.
  function labelOf(element) {
    if (element.tagName.getText() === "form") element = submitOf(element.parent) || element;
    const words = [];
    (function look(n) {
      if (ts.isJsxText(n)) words.push(n.text.trim());
      else if (ts.isStringLiteralLike(n) && !ts.findAncestor(n, ts.isJsxAttribute)) words.push(n.text);
      else ts.forEachChild(n, look);
    })(ts.isJsxOpeningElement(element) ? element.parent : element);
    for (const p of element.attributes.properties) {
      if (/^(aria-label|title|placeholder|label)$/.test(p.name?.getText()) && p.initializer)
        words.push(p.initializer.getText().replace(/^[{"']+|["'}]+$/g, ""));
    }
    return words.filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 80);
  }

  function componentOf(n) {
    let name = "";
    for (let up = n.parent; up; up = up.parent)
      if (ts.isFunctionLike(up) && functionName(up)) name = label(functionName(up));
    return name;
  }

  function ourFiles() {
    return program
      .getSourceFiles()
      .filter((s) => isOurs(s.fileName) && !s.isDeclarationFile && !TEST_FILE.test(siteOf(s).file));
  }

  function exportedValue(file, name) {
    const source = program.getSourceFile(full(file)) || program.getSourceFile(full(file + "x"));
    const module = source && checker.getSymbolAtLocation(source);
    const symbol = unalias(module && checker.getExportsOfModule(module).find((s) => s.name === name));
    const d = symbol?.declarations?.[0];
    if (!d) return null;
    if (ts.isExportAssignment(d)) return valueOf(d.expression);
    if (ts.isVariableDeclaration(d)) return convexHandler(d.initializer) ? d.initializer : valueOf(d.initializer);
    return d;
  }

  // The function a route file exports, also when it is wrapped: `export const POST = withUser(async (req) => ...)`.
  function exported(file, name) {
    const value = exportedValue(file, name);
    const call = value && ts.isCallExpression(value) ? value : wrapping(file, name);
    if (call) return call.arguments.map((arg) => target(arg).fn).find(Boolean) || null;
    return value && ts.isFunctionLike(value) && value.body ? value : null;
  }

  // The call in `export const POST = withUser(...)`, also through `export const PUT = POST`.
  function wrapping(file, name) {
    const source = program.getSourceFile(full(file)) || program.getSourceFile(full(file + "x"));
    const module = source && checker.getSymbolAtLocation(source);
    let symbol = unalias(module && checker.getExportsOfModule(module).find((s) => s.name === name));
    for (let hops = 0; symbol && hops < 5; hops++) {
      const d = symbol.valueDeclaration;
      const value = d && ts.isVariableDeclaration(d) && d.initializer && ts.skipOuterExpressions(d.initializer);
      if (!value) return null;
      if (ts.isCallExpression(value)) return value;
      symbol = ts.isIdentifier(value) ? symbolOf(value) : null;
    }
    return null;
  }

  // The steps of a request that reaches this route. A wrapper such as `withUser` runs first and calls the route's own
  // function when it is ready, so its steps are read with that function filled in.
  function routeHandler(file, name) {
    const own = exported(file, name);
    const call = wrapping(file, name);
    if (!own || !call) return inside(own);
    const first = valueOf(call);
    const isWrapped = first && !first.passed && ts.isFunctionLike(first) && first.body && first !== own;
    if (isWrapped && isOurs(first.getSourceFile().fileName)) {
      const { steps } = follow(first, givenTo(call));
      const isOwn = (s) => (s.to && place(s.to) === place(siteOf(own))) || s.children.some(isOwn);
      if (steps.some(isOwn)) return { to: siteOf(own), children: steps };
    }
    return inside(own);
  }

  // Parameter -> function, for a wrapper and the wrappers it uses itself.
  function givenTo(call, given = new Map(), depth = 0) {
    const { fn } = depth < 5 && call && ts.isCallExpression(call) ? target(call.expression) : {};
    fn?.parameters.forEach((parameter, i) => {
      const value = call.arguments[i] && target(call.arguments[i]).fn;
      if (value) given.set(parameter, value);
    });
    return fn ? givenTo(returned(fn), given, depth + 1) : given;
  }

  // The function inside `mutation({ handler })` or `mutation(async (ctx) => ...)`.
  function convexHandler(n) {
    if (!n || !ts.isCallExpression(n) || !n.arguments[0]) return null;
    const [given] = n.arguments;
    if (ts.isFunctionLike(given)) return given;
    if (!ts.isObjectLiteralExpression(given)) return null;
    const handler = given.properties.find((p) => p.name?.getText() === "handler");
    const value = handler && (ts.isPropertyAssignment(handler) ? valueOf(handler.initializer) : handler);
    return value && !value.passed && ts.isFunctionLike(value) ? value : null;
  }

  // ---- Words ----

  // The name a person would use: the variable, also when the function is wrapped, as in `useCallback(...)`.
  function nameNode(fn) {
    const own = functionName(fn);
    if (own) return own;
    let n = fn.parent;
    while (
      n &&
      (ts.isCallExpression(n) ||
        ts.isObjectLiteralExpression(n) ||
        ts.isAsExpression(n) ||
        (ts.isPropertyAssignment(n) && n.name.getText() === "handler"))
    )
      n = n.parent;
    if (n && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) return n.name;
    if (n && ts.isPropertyAssignment(n)) return n.name;
    return fn.name && ts.isIdentifier(fn.name) && fn.name.text !== "handler" ? fn.name : null;
  }

  function nameOf(fn) {
    const name = nameNode(fn);
    if (name) return label(name);
    const attribute = ts.findAncestor(fn, ts.isJsxAttribute);
    if (attribute) return `${attribute.name.getText()} on ${attribute.parent.parent.tagName.getText()}`;
    return "This function";
  }

  function brief(n) {
    const text = n.getText().replace(/\s+/g, " ");
    return text.length > 70 ? text.slice(0, 69) + "…" : text;
  }
}
