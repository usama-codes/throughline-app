// Ripple: follow what is on one line to everything it could affect.
//
// A change is a value plus a *path* to the part of it that changed: `["spent"]` after editing `spent: 1` in an object,
// `["[]", "spent"]` once that object is in a list, `[]` when all of it changed. Reading `row.limit` then drops the
// change, and reading `row.spent` uses it. Steps in a path:
//
//   "name"  a field          "[]"  any item of a list or map        "#1"  the item at one place in a list
//   "{any}" a field of a form whose name is not known
//   "()"    what calling it gives        "!"  what it does when called, not what it gives
//
// Going into a function remembers the call, so its result comes back to that call and not to every other one.

import { openForms } from "./forms.mjs";
import { openHookForm } from "./hook-form.mjs";
import { openLookup } from "./lookup.mjs";
import { full, short } from "./paths.mjs";

const MAX_EFFECTS = 300;
const MAX_WORK = 20000;
const MAX_PATH = 8;
const MAX_CALLS = 6;
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

// What library calls do with what they are called on, or given.
const SAME =
  /^(filter|sort|slice|reverse|concat|toSorted|toReversed|toSpliced|splice|flat|values|lean|exec|select|populate|toObject|toJSON|clone|json|withIndex|withSearchIndex|order|collect|take|limit|skip|catch|finally|parse|entries)$/;
const ONE_ITEM = /^(find|findLast|at|pop|shift|get|first|unique)$/;
const GIVES_ITEMS = /^(map|forEach|filter|find|findIndex|findLast|findLastIndex|some|every|flatMap|sort|toSorted)$/;
const FLATTENS = /^(join|toString|includes|indexOf)$/;
const ADDS_ITEM = /^(push|unshift|add|set)$/;
// Options of a library's hook that are functions giving the hook its data, as in `useQuery({ queryFn })`.
const GIVES_DATA = /fn$|fetcher|select|initial|default/i;
const HANDS_BACK =
  /^(useCallback|memo|forwardRef|cache|useEffectEvent|useDeferredValue|freeze|structuredClone|stringify|parse|resolve|json|from|query|internalQuery|mutation|internalMutation|action|internalAction)$/;
const RUNS_ONLY = /^(useEffect|useLayoutEffect|forEach|setTimeout|setInterval|describe|it|test)$/;
const HAS_DEPENDENCIES = /^(useEffect|useLayoutEffect|useMemo|useCallback|useImperativeHandle)$/;
// What `z.object({ title })` and the calls after it do with the rules in them: nothing to the fields' names.
const KEEPS_RULES =
  /^(object|strictObject|looseObject|extend|safeExtend|merge|strict|passthrough|partial|deepPartial|required|refine|superRefine|check|optional|nullable|nullish|default|describe|brand|readonly|pick|omit)$/;
const READS_LIST = /^(query|find|findMany)$/;
const READS_ONE = /^(get|findUnique(OrThrow)?|findFirst(OrThrow)?|findOne|findById|findOneAnd\w+|findByIdAnd\w+)$/;

export function openRipple(ts, code, facts, known) {
  const { service, program, checker, label, imported, functionName, siteOf, isOurs, isMade, nodeAt, callAt } = code;
  const { drizzle, swr, queries, trpc } = facts;
  const { returnsOf } = openLookup(ts, checker);
  const Kind = ts.SyntaxKind;
  const convexCalls = new Map(); // "convex/goals.ts#create" -> its uses
  for (const [use, target] of code.convexRefs()) convexCalls.set(target, [...(convexCalls.get(target) || []), use]);

  const looked = new Map(); // name -> its uses, kept between questions
  let isArrived = false; // whether what is being followed came to the screen from the server
  let reads = null; // table -> the calls that read it
  let asked, effects, followed, queue, complete; // "file:line" -> effect, and what the current question has followed

  const forms = openForms(ts, code, { ...known, componentOf }, facts.links);
  const hookForms = openHookForm(ts, code, known, componentOf);
  let sentInside = null; // call -> the requests that other calls send through it
  let onRead = null; // when only the places that read a field are wanted: what to do with one

  return { ripple, fields, hookFields };

  function ripple(file, line) {
    asked = { file, line };
    [effects, followed, queue, complete] = [new Map(), new Set(), [], true];
    isArrived = false;
    const { names, node, starts } = onLine();
    const from = { because: null, distance: 1, confidence: "proven" };
    for (const start of starts) follow({ ...start, isArrived: comesFromServer(start.name) }, from);
    run();
    const sorted = [...effects.values()].sort((a, b) => a.distance - b.distance);
    const written = node && node.getSourceFile().text.split("\n")[line - 1].trim();
    // A line such as `.set({ name })` is in the middle of the call it belongs to.
    const shown = node && (/^\??\./.test(written) ? written : node.getText().split("\n")[0].trim());
    const targets = names.length ? names.map(label) : node ? [shown] : [];
    return { targets, effects: sorted, complete };
  }

  function run() {
    for (let work = 0; queue.length && complete; work++) {
      if (work > MAX_WORK) complete = false;
      else spread(queue.shift());
    }
  }

  // ---- What is on the line ----

  function onLine() {
    const nothing = { names: [], node: null, starts: [] };
    const n = outermost();
    if (!n) return nothing;
    const named = (names) => ({ names, node: null, starts: names.map((name) => ({ name, path: [] })) });
    if (ts.isVariableStatement(n)) return named(n.declarationList.declarations.flatMap((d) => bound(d.name)));
    if (ts.isImportDeclaration(n)) return named(imported(n));
    if (ts.isParameter(n) || ts.isBindingElement(n)) return named(bound(n.name));
    if (ts.isPropertySignature(n) || ts.isPropertyDeclaration(n) || ts.isEnumMember(n))
      return { names: [n.name], node: null, starts: [{ member: n.name, path: [], setters: true }] };
    if (ts.isPropertyAssignment(n) && tableOfField(n.name))
      return { names: [n.name], node: n, starts: [{ member: n.name, path: [], setters: true }] };
    if (ts.isPropertyAssignment(n) && drizzle.isColumn(n))
      return { names: [n.name], node: n, starts: [{ member: n.name, path: [], setters: true }] };
    if (ts.isPropertyAssignment(n) && modelOfField(n))
      return { names: [n.name], node: n, starts: [{ table: modelOfField(n), path: [label(n.name)] }] };
    if (n.name && ts.isIdentifier(n.name) && isDeclaration(n) && !ts.isObjectLiteralExpression(n.parent))
      return named([n.name]);
    const names = ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) ? [n.name] : [];
    return { names, node: n, starts: [...changedBy(n), ...namedIn(n)].filter((start) => !start.isNothing) };
  }

  function outermost() {
    const source = program.getSourceFile(full(asked.file));
    if (!source || asked.line < 1 || asked.line > source.getLineStarts().length) return null;
    const from = source.getLineStarts()[asked.line - 1];
    const text = source.text.slice(from).split("\n")[0];
    if (!text.trim()) return null;
    const first = from + text.length - text.trimStart().length;
    let found = null;
    (function look(n) {
      if (found || n.end <= first) return;
      if (n.getStart(source) === first && !ts.isSourceFile(n) && n.kind !== Kind.SyntaxList && !ts.isJsxAttributes(n))
        found = n;
      else ts.forEachChild(n, look);
    })(source);
    if (found || !/^\??\./.test(text.trim())) return found;
    // `.filter(...)` on a line of its own.
    const name = nodeAt(source.fileName, first + text.trim().search(/\w/));
    const call = name?.parent.parent;
    return call && ts.isCallExpression(call) && call.expression === name.parent ? call : (name?.parent ?? null);
  }

  // What changes when the code of *n*, which is not a declaration, changes.
  function changedBy(n) {
    if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n))
      return climb(n.initializer || n.name, [], [], true).follow;
    if (ts.isMethodDeclaration(n)) return climb(n, [], [], true).follow;
    if (ts.isJsxAttribute(n))
      return n.initializer ? [...climb(n.initializer, [], [], true).follow, ...fieldsOn(n.parent.parent, n)] : [];
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))
      return [...climb(n, [], [], true).follow, ...fieldsOn(n.openingElement || n)];
    if (ts.isExpressionStatement(n)) {
      const inner = ts.isAwaitExpression(n.expression) ? n.expression.expression : n.expression;
      if (isAssignment(inner)) return climb(inner.right, [], [], true).follow;
      const args = ts.isCallExpression(inner) ? [...inner.arguments] : [];
      const given = drizzle.queryOf(inner)
        ? saved(inner)
        : args.filter((a) => !ts.isFunctionLike(a)).flatMap((a) => climb(a, [], [], true).follow);
      return [...given, ...behaviour(n)];
    }
    const added = addedBy(n);
    if (added.length) return added.flatMap((value) => climb(value, [], [], true).follow);
    if (ts.isReturnStatement(n)) return n.expression ? climb(n.expression, [], [], true).follow : behaviour(n);
    if (ts.isIfStatement(n)) return [...climb(n.expression, [], [], true).follow, ...behaviour(n)];
    if (ts.isStatement(n)) return behaviour(n);
    if (ts.isCallExpression(n) && trpc.inputTo(n).length) return climb(n.arguments[0], [], [], true).follow;
    if (drizzle.queryOf(n)) return [...saved(n), ...climb(n, [], [], true).follow];
    return climb(n, [], [], true).follow;
  }

  // For `return next({ ctx: { user } })`: what it adds for the procedures matters, not what comes back.
  function addedBy(n) {
    const last = ts.isReturnStatement(n) && n.expression && ts.skipOuterExpressions(n.expression);
    const given = last && ts.isCallExpression(last) && trpc.isNext(last) ? last.arguments[0] : null;
    const field = given && ts.isObjectLiteralExpression(given) && given.properties.find((p) => p.name?.text === "ctx");
    const ctx = field && ts.isPropertyAssignment(field) ? ts.skipOuterExpressions(field.initializer) : null;
    if (!ctx || !ts.isObjectLiteralExpression(ctx)) return [];
    return ctx.properties
      .map((p) => (ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null))
      .filter(Boolean);
  }

  // Every field written in one call of a query, such as `.set({ name, email })`.
  function saved(call) {
    const rows = call.arguments.flatMap((a) => (ts.isArrayLiteralExpression(a) ? [...a.elements] : [a]));
    const fields = rows.flatMap((row) => (ts.isObjectLiteralExpression(row) ? [...row.properties] : []));
    return fields
      .map((p) => (ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null))
      .flatMap((value) => (value ? climb(value, [], [], true).follow : []));
  }

  function isDeclaration(n) {
    return (
      ts.isFunctionLike(n) ||
      ts.isClassLike(n) ||
      ts.isInterfaceDeclaration(n) ||
      ts.isTypeAliasDeclaration(n) ||
      ts.isEnumDeclaration(n) ||
      ts.isEnumMember(n) ||
      ts.isPropertySignature(n) ||
      ts.isPropertyDeclaration(n) ||
      ts.isVariableDeclaration(n)
    );
  }

  function bound(pattern) {
    if (ts.isIdentifier(pattern)) return [pattern];
    return pattern.elements.filter(ts.isBindingElement).flatMap((e) => bound(e.name));
  }

  function isAssignment(n) {
    return (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  }

  // ---- Following ----

  // *next* is one of: {name} a variable or function, {member} a field or method wherever it is used, {call} a call whose
  // result changed, {table} stored data. *path* is the changed part of it.
  function follow(next, { because, distance, confidence }) {
    const path = next.path.slice(0, MAX_PATH);
    const calls = next.calls || [];
    const node = next.name || next.member || next.call || next.shown;
    const place = node ? node.getSourceFile().fileName + ":" + node.getStart() + ":" + node.end : next.table;
    const start = `${place} ${calls.map((c) => c.id ?? c.call.pos).join()} `;
    // Once all of something is known to change, its parts say nothing new.
    for (let i = 0; i <= path.length; i++) if (followed.has(start + path.slice(0, i).join("."))) return;
    followed.add(start + path.join("."));
    const item = { ...next, path, calls, because, distance, confidence: next.unsure ? "likely" : confidence };
    const later = queue.findIndex((other) => other.distance > distance);
    queue.splice(later < 0 ? queue.length : later, 0, item);
  }

  function spread(item) {
    const { path, setters } = item;
    if (item.table)
      return tableReads(item.table).forEach((read) =>
        read.pathsOf(path).forEach((inner) => reach(read.call, read.call, inner, item)),
      );
    if (item.shown) return void recordAt(item.shown, item, item.why);
    if (item.call) return reach(item.call, item.call, path, item, item.why);
    const name = item.name || item.member;
    if (item.member) {
      const uses = [...references(name), ...(setters ? schemaFieldUses(name) : [])];
      for (const used of uses) reachMember(used, item);
      return;
    }
    const symbol = symbolOf(name);
    for (const used of references(name))
      if (symbolOf(used) === symbol && !isBefore(used, item)) reach(used, used, path, item);
    if (!isTopLevel(name)) return;
    const owner = short(name.getSourceFile().fileName);
    for (const use of convexCalls.get(`${owner}#${label(name)}`) || [])
      reach(use, use, path, item, `${label(name)} is called here through Convex`);
    for (const link of facts.links) {
      if (link.handler.file !== owner || link.handler.name !== label(name)) continue;
      const call = callAt(link.site);
      // A route is a function, so what changed in it is its answer, also when a library's wrapper hides that.
      const result = path[0] === "!" ? path : take(path, "()") || path;
      const doubt = link.confidence === "likely" ? { ...item, confidence: "likely" } : item;
      if (queries.isOutside(link)) {
        // The address comes from outside the hook, so the answer goes to the hook as that place uses it.
        for (const { frames } of queries.requestsFor(link)) {
          const inner = callAt(link.via[frames.length - 1]);
          const calls = frames
            .toReversed()
            .reduce((calls, { call, fn }) => (fn && enter(calls, call, fn)) || calls, []);
          if (inner && result) reach(inner, inner, result, { ...doubt, calls }, link.reason);
        }
      } else if (link.by === "swr") {
        const { hook, calls } = hookOf(link, call);
        if (hook && result) reach(hook, hook, loadedInto(hook, result), { ...doubt, calls }, link.reason);
      } else if (call && result) {
        // axios puts the answer in `data` of what it gives.
        const isWrapped = link.client === "axios" && !link.via.length && result[0] !== "!";
        reach(call, call, isWrapped ? ["data", ...result] : result, doubt, link.reason);
      }
    }
  }

  // The hook a link goes through, and the calls from the place that gives the address down to it.
  function hookOf(link, call) {
    const hook = callAt(link.hook);
    let calls = [];
    for (const place of link.via) {
      if (!call || call === hook) break;
      const { fn } = known.target(call.expression);
      calls = (fn && enter(calls, call, fn)) || calls;
      call = callAt(place);
    }
    return { hook, calls };
  }

  // Where a hook puts an answer: in `data`, or in `error` when what changed is whether there is an answer at all.
  function loadedInto(hook, path) {
    if (path[0] === "!") return ["error"];
    return swr.kindOf(hook) === "useSWRInfinite" ? ["data", "[]", ...path] : ["data", ...path];
  }

  // A field or method found by its name: `x.field`, `{ field: 1 }`, `<Card field={1} />` or `{ field } = x`.
  function reachMember(used, item) {
    const parent = used.parent;
    const isSet =
      (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isJsxAttribute(parent)) &&
      parent.name === used;
    if (isSet) {
      if (item.setters)
        recordAt(
          used,
          item,
          `${label(used)} ${isMade(item.member.getSourceFile().fileName) ? inQuery(used) : "is set"}`,
        );
    } else if (ts.isBindingElement(parent)) {
      for (const next of bind(parent.name, item.path)) follow({ ...next, calls: [] }, item);
    } else if (ts.isPropertyAccessExpression(parent) && parent.name === used) {
      if (!isOverwritten(parent)) reach(used, parent, item.path, item);
    } else if (ts.isEnumMember(parent) || !isDeclaration(parent)) reach(used, used, item.path, item);
  }

  // What naming a column does in a Prisma call: `{ where: { title } }` or `{ select: { title: true } }`.
  function inQuery(used) {
    const isPart = (n) =>
      ts.isPropertyAssignment(n) && /^(where|cursor|orderBy|select|include|data)$/.test(label(n.name));
    const part = ts.findAncestor(used.parent.parent, isPart);
    if (!part || label(part.name) === "data") return "is set";
    if (/^(select|include)$/.test(label(part.name))) return "is asked for";
    return label(part.name) === "orderBy" ? "decides the order" : "decides which rows match";
  }

  // *node* gives a value whose *path* part changed: record what that does at *used*, then follow it further.
  function reach(used, node, path, item, why) {
    const parent = used.parent;
    if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return;
    if (ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) return;
    if (parent.name === used && isDeclaration(parent)) return;
    if (ts.isBindingElement(parent) && parent.initializer !== used) return;
    if (isOverwritten(node)) return;
    const last = item.calls.at(-1);
    const isKnown = last && ts.findAncestor(used, (n) => n === last.fn || (ts.isFunctionLike(n) && madeBy(last, n)));
    const calls = isKnown ? item.calls : [];
    isArrived = item.isArrived;
    const next = climb(node, path, calls);
    if (next.isNothing && !why) return;
    const isQuiet = next.isCarried && !why;
    const what = ts.isCallExpression(used)
      ? `the result of ${drizzle.queryOf(used) ? "this query" : calledText(used) || "this call"}`
      : next.part || label(used);
    // A result coming back to a call that is already listed is the same step, not one more.
    const isListed = item.call && effects.has(`${siteOf(used).file}:${siteOf(used).line}`);
    const here = isQuiet ? item.because : recordAt(used, item, why || `${what} ${next.text}`);
    if (!isQuiet && !here) return;
    // Stored data can be read anywhere, much later: name the places that use it, but do not go on from there.
    if (item.isStored && !isQuiet && !why && !next.isHandedOn) return;
    const from = {
      because: here,
      distance: item.distance + (isQuiet || isListed ? 0 : 1),
      confidence: item.confidence,
    };
    const arrived = item.isArrived || Boolean(why);
    for (const n of next.follow) follow({ isStored: item.isStored, isArrived: arrived, ...n }, from);
  }

  function recordAt(used, { because, distance, confidence }, reason) {
    const site = siteOf(used);
    if (site.file === asked.file && site.line === asked.line) return site;
    const key = `${site.file}:${site.line}`;
    if (effects.has(key)) return site;
    if (effects.size >= MAX_EFFECTS) {
      complete = false;
      return null;
    }
    const test = TEST_FILE.test(site.file);
    effects.set(key, { site, function: enclosingName(used), distance, confidence, reason, because, test });
    return site;
  }

  // Everything that names *name*. Changing an import touches only its own file. A name that belongs to a library is
  // shared by code that has nothing else in common, so it is not followed.
  function references(name) {
    if (looked.has(name)) return looked.get(name);
    const source = name.getSourceFile();
    const groups = service.findReferences(source.fileName, name.getStart()) || [];
    const isImport = Boolean(ts.findAncestor(name, ts.isImportDeclaration));
    const found = isImport
      ? groups.flatMap((group) => group.references).filter((reference) => reference.fileName === source.fileName)
      : groups.filter((group) => !isLibrary(group.definition.fileName)).flatMap((group) => group.references);
    // TypeScript's order depends on what it was asked before.
    found.sort((a, b) =>
      a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : a.textSpan.start - b.textSpan.start,
    );
    const uses = found.map((r) => nodeAt(r.fileName, r.textSpan.start)).filter((used) => used && used !== name);
    looked.set(name, uses);
    return uses;
  }

  function isLibrary(fileName) {
    return !isMade(fileName) && /\/node_modules\/|\/typescript\/lib\//.test(fileName);
  }

  // The variable a name stands for: in `{ spent }` that is the variable, not the field.
  function symbolOf(n) {
    const parent = n.parent;
    const symbol =
      ts.isShorthandPropertyAssignment(parent) && parent.name === n
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(n);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }

  // After `x.a = 1`, only later code sees the change, unless it runs in a loop or in another function.
  function isBefore(used, { since }) {
    if (!since || used.pos > since.pos || used.getSourceFile() !== since.getSourceFile()) return false;
    const around = (n) => ts.findAncestor(n, (a) => ts.isFunctionLike(a) || ts.isIterationStatement(a, false));
    return around(used) === around(since) && !(around(since) && ts.isIterationStatement(around(since), false));
  }

  // ---- Paths ----

  // The changed part of `value.key`, or null when the change is elsewhere in the value.
  function take(path, key) {
    if (!path.length) return path;
    const [head] = path;
    if (head === key || (isItem(head) && isItem(key) && (head === "[]" || key === "[]"))) return path.slice(1);
    return null;
  }

  function isItem(step) {
    return step === "[]" || /^#\d+$/.test(step);
  }

  // The names a pattern such as `{ a, b: [c] }` gives to the changed part.
  function bind(pattern, path) {
    if (ts.isIdentifier(pattern)) return [{ name: pattern, path }];
    const elements = pattern.elements.filter(ts.isBindingElement);
    if (ts.isArrayBindingPattern(pattern)) {
      return elements.flatMap((e) => {
        const inner = e.dotDotDotToken ? path : take(path, `#${pattern.elements.indexOf(e)}`);
        return inner ? bind(e.name, inner) : [];
      });
    }
    const taken = new Set(elements.filter((e) => !e.dotDotDotToken).map((e) => label(e.propertyName || e.name)));
    return elements.flatMap((e) => {
      const inner = e.dotDotDotToken ? (taken.has(path[0]) ? null : path) : take(path, label(e.propertyName || e.name));
      return inner ? bind(e.name, inner) : [];
    });
  }

  // Where `a.b.c = value` or `a.b.push(value)` puts the value: {name: a, path: ["b", "c"]}. When `a` was itself taken
  // out of something, that holds the value too.
  function holders(n, path, depth = 0) {
    n = ts.skipOuterExpressions(n);
    if (depth > 5) return [];
    if (ts.isPropertyAccessExpression(n)) {
      if (n.expression.kind === Kind.ThisKeyword) return [{ member: n.name, path }];
      return holders(n.expression, [label(n.name), ...path], depth);
    }
    if (ts.isElementAccessExpression(n)) return holders(n.expression, [keyOf(n.argumentExpression), ...path], depth);
    if (ts.isCallExpression(n) && ONE_ITEM.test(calledText(n)) && ts.isPropertyAccessExpression(n.expression))
      return holders(n.expression.expression, ["[]", ...path], depth);
    if (!ts.isIdentifier(n)) return [];
    const declaration = symbolOf(n)?.valueDeclaration;
    if (!declaration || !isOurs(declaration.getSourceFile().fileName)) return [];
    const own = declaration.name && ts.isIdentifier(declaration.name) ? [{ name: declaration.name, path }] : [];
    if (!path.length || !ts.isVariableDeclaration(declaration)) return own;
    const loop = declaration.parent.parent;
    if (ts.isForOfStatement(loop)) return [...own, ...holders(loop.expression, ["[]", ...path], depth + 1)];
    const { initializer } = declaration;
    return initializer ? [...own, ...holders(initializer, path, depth + 1)] : own;
  }

  function keyOf(n) {
    return ts.isStringLiteralLike(n) ? n.text : ts.isNumericLiteral(n) ? `#${n.text}` : "[]";
  }

  function isOverwritten(n) {
    let top = n;
    while (
      ts.isPropertyAccessExpression(top.parent) &&
      top.parent.expression === top &&
      !ts.isCallExpression(top.parent.parent)
    )
      top = top.parent;
    const parent = top.parent;
    return isAssignment(parent) && parent.left === top && parent.operatorToken.kind === Kind.EqualsToken;
  }

  // ---- What a value changes ----

  // Walk outwards from *from*, whose *path* part changed, to the first things that change with it.
  //   follow: what to look at next          text: what happens to the value, in words
  //   isNothing: the change has no effect   isCarried: the changed part is only moved along inside something larger
  // *isStart* is true for the line asked about, whose own code changed.
  function climb(from, path, calls, isStart = false) {
    let n = from;
    let part = null; // `row.spent`, once the changed part has been taken out
    const nothing = { isNothing: true, follow: [] };
    const done = (text, follow = [], more = {}) => ({
      text,
      part,
      follow: follow.map((next) => ({ calls, ...next })),
      ...more,
    });
    let isInside = true; // until the changed part itself is used
    let isUsed = false; // whether it has been
    const moved = (text, follow) => done(text, follow, { isCarried: isInside, isHandedOn: !isUsed });

    while (n.parent) {
      const parent = n.parent;
      isInside &&= path.length > 0;
      isUsed ||= !path.length;
      if (isWrapper(parent)) {
        n = parent;
        continue;
      }
      if (ts.isPropertyAccessExpression(parent) && parent.expression === n) {
        const call = parent.parent;
        const isCall = ts.isCallExpression(call) && call.expression === parent;
        const inner = path.length ? take(path, label(parent.name)) : null;
        if (inner) {
          path = inner;
          n = parent;
          part = brief(parent) || part;
          continue;
        }
        if (!isCall) {
          if (path.length) return nothing;
          part = brief(parent) || part;
          n = parent;
          continue;
        }
        const result = onReceiver(call, path, calls);
        part = result.part || part;
        if (result.stored) return done(result.text, result.stored);
        if (result.follow?.length && !result.path) return moved("is gone through", result.follow);
        if (!result.path) return nothing;
        if (result.isLoud) isInside = false;
        if (result.follow?.length) {
          const after = climb(call, result.path, calls);
          const isBoth = !after.isNothing;
          return {
            text: isBoth ? after.text : "is gone through",
            follow: [...result.follow.map((next) => ({ calls, ...next })), ...after.follow],
            isCarried: isInside && (!isBoth || after.isCarried),
          };
        }
        path = result.path;
        n = call;
        continue;
      }
      if (ts.isElementAccessExpression(parent)) {
        if (parent.expression === n) {
          const key = keyOf(parent.argumentExpression);
          const inner = take(path, key) ?? (key === "[]" ? path.slice(1) : null);
          if (!inner) return nothing;
          path = inner;
        } else if (path.length) return nothing;
        n = parent;
        continue;
      }

      // Put into something larger.
      if (ts.isPropertyAssignment(parent)) {
        path = parent.initializer === n ? [nameText(parent.name), ...path] : [];
        n = parent.parent;
        continue;
      }
      if (
        ts.isShorthandPropertyAssignment(parent) ||
        (ts.isMethodDeclaration(n) && ts.isObjectLiteralExpression(parent))
      ) {
        path = [nameText(n.name || n), ...path];
        n = ts.isMethodDeclaration(n) ? parent : parent.parent;
        continue;
      }
      if (ts.isSpreadAssignment(parent) || (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent))) {
        n = parent.parent;
        continue;
      }
      if (ts.isComputedPropertyName(parent)) {
        path = [];
        n = parent.parent.parent;
        continue;
      }
      if (ts.isArrayLiteralExpression(parent)) {
        const at = parent.elements.indexOf(n);
        path = [parent.elements.slice(0, at).some(ts.isSpreadElement) ? "[]" : `#${at}`, ...path];
        n = parent;
        continue;
      }

      // Worked with.
      if (ts.isBinaryExpression(parent)) {
        const operator = parent.operatorToken.kind;
        if (isAssignment(parent)) {
          if (parent.left === n) return path.length ? nothing : done("is added to");
          const isWhole = operator === Kind.EqualsToken;
          const into = holders(parent.left, isWhole ? path : []).map((next) => ({ ...next, since: parent }));
          return moved(`is stored in ${parent.left.getText()}`, into);
        }
        const keeps =
          operator === Kind.QuestionQuestionToken ||
          operator === Kind.BarBarToken ||
          ((operator === Kind.AmpersandAmpersandToken || operator === Kind.CommaToken) && parent.right === n);
        if (!keeps && path.length) return nothing;
        if (operator === Kind.AmpersandAmpersandToken && !keeps && !isPlain(parent)) return done(chooses(parent));
        n = parent;
        continue;
      }
      if (ts.isConditionalExpression(parent)) {
        if (parent.condition === n && path.length) return nothing;
        if (parent.condition === n && !isPlain(parent)) return done(chooses(parent));
        n = parent;
        continue;
      }

      // Given a name.
      if (
        (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) &&
        parent.initializer === n
      ) {
        const names = bind(parent.name, path);
        if (!names.length) return nothing;
        return moved(`is used to work out ${names.map((x) => label(x.name)).join(", ")}`, names);
      }
      if (ts.isForOfStatement(parent) && parent.expression === n) {
        const item = take(path, "[]");
        const isMap = typeName(n) === "Map"; // Going through a map gives pairs.
        const inner = item && isMap ? ["#1", ...item] : item;
        const list = parent.initializer;
        const pair = ts.isVariableDeclarationList(list) && isPairs(n, path) && list.declarations[0].name;
        if (pair && ts.isArrayBindingPattern(pair)) {
          const [key, value] = pair.elements.map((e) => e.name);
          const loop = onEachField(key, value, parent.statement, path);
          return done(loop.text, loop.follow);
        }
        if (!inner || !ts.isVariableDeclarationList(list)) return nothing;
        return moved(
          "is gone through",
          list.declarations.flatMap((d) => bind(d.name, inner)),
        );
      }

      // Called, or given to a call.
      if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === n) {
        if (path[0] === "!") return done("is called here");
        const inner = take(path, "()");
        if (!inner) return nothing;
        const waiting = waitingFor(parent, inner);
        if (waiting.length) {
          const after = climb(parent, inner, calls);
          return {
            text: after.isNothing ? "comes back here" : after.text,
            part,
            follow: [...waiting, ...after.follow],
          };
        }
        isInside = false; // Each function on the way is named, so the chain can be read without gaps.
        path = inner;
        n = parent;
        continue;
      }
      if (
        ts.isCallExpression(parent) ||
        ts.isNewExpression(parent) ||
        (ts.isSpreadElement(parent) && ts.isCallExpression(parent.parent))
      ) {
        const call = ts.isSpreadElement(parent) ? parent.parent : parent;
        const argument = ts.isSpreadElement(parent) ? parent : n;
        const result = onArgument(call, call.arguments.indexOf(argument), path, calls, isStart);
        if (result.isNothing) return nothing;
        if (!result.path) return done(result.text, result.follow || [], { isCarried: result.isCarried && isInside });
        path = result.path;
        if (result.isLoud) isInside = false;
        if (result.follow?.length) {
          const after = climb(call, path, calls);
          return {
            text: result.text || after.text,
            part,
            follow: [...result.follow.map((next) => ({ calls, ...next })), ...after.follow],
          };
        }
        n = call;
        continue;
      }

      // Shown.
      if (ts.isJsxAttribute(parent)) return onAttribute(parent, path, done);
      if (ts.isJsxSpreadAttribute(parent)) {
        const component = componentOf(parent.parent.parent.tagName);
        return done("is used on screen", component ? propsOf(component, path) : []);
      }
      if (ts.isJsxExpression(parent)) {
        if (ts.isJsxAttribute(parent.parent)) {
          n = parent;
          continue;
        }
        return path.every(isItem) ? done("is used on screen") : nothing;
      }
      if (ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) return done("is shown here");
      if ((ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent)) && parent.name === n) {
        n = parent;
        continue;
      }

      // Used as a type.
      if (ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent))
        return done(`is part of the type ${label(parent.name)}`, [{ name: parent.name, path: [] }]);
      if (ts.isTypeNode(parent) && !ts.isExpressionWithTypeArguments(parent)) {
        if (path.length && !(ts.isTypeQueryNode(parent) && isRules(n))) return nothing;
        const holder = ts.findAncestor(parent, (a) => ts.isInterfaceDeclaration(a) || ts.isTypeAliasDeclaration(a));
        if (holder) return done(`is part of the type ${label(holder.name)}`, [{ name: holder.name, path: [] }]);
        return done("is used as a type");
      }

      // Given back.
      if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === n)) {
        const fn = ts.findAncestor(parent, ts.isFunctionLike);
        if (!fn) return nothing;
        const out = leave(fn, path, calls, isStart);
        if (out.follow) return moved(out.text, out.follow);
        n = fn;
        path = out.path;
        continue;
      }
      if (
        ts.isIfStatement(parent) ||
        ts.isSwitchStatement(parent) ||
        ts.isCaseClause(parent) ||
        ts.isIterationStatement(parent, false)
      ) {
        if (path.length) return nothing;
        const fn = ts.findAncestor(parent, ts.isFunctionLike);
        const decides = fn && onlyNames(fn);
        return done("decides what happens next", decides ? result(fn, [], calls) : []);
      }
      if (ts.isStatement(parent)) return path.length ? nothing : done("is used here");
      if (path.length) {
        // Text, sums and the like are not changed by a part of an object.
        if (!ts.isExpression(parent)) return nothing;
        if (!ts.isFunctionLike(parent)) return nothing;
      }
      n = parent;
    }
    return path.length ? nothing : done("is used here");
  }

  function isWrapper(n) {
    return (
      ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n) ||
      ts.isAwaitExpression(n)
    );
  }

  function brief(n) {
    const text = n.getText();
    return text.length <= 40 && !text.includes("\n") ? text : null;
  }

  function nameText(name) {
    return ts.isComputedPropertyName(name) ? "[]" : label(name);
  }

  // `list.map(...)`, `response.json()`: what the call gives when the thing before the dot changed.
  function onReceiver(call, path, calls) {
    const name = calledText(call);
    if (drizzle.queryOf(call)) return { path: name === "get" ? take(path, "[]") : path };
    if (path[0] === "!" && trpc.isBuilding(call.expression.expression)) {
      const made = trpc.madeAt(call);
      return made ? { stored: fromProcedure(made, path), text: `runs before ${made.name}` } : { path };
    }
    const stored = known.stored(call, name);
    if (stored && name === "save") {
      return path.length
        ? {
            text: `is saved in ${stored[0].table}`,
            stored: stored.map((s) => ({ table: s.table, path, unsure: true, isStored: true })),
          }
        : {};
    }
    if (isField(path[0]) && /^(get|getAll|has)$/.test(name)) return onField(call, name, path, calls);
    if (path.length && isRules(call.expression.expression)) {
      // A rule for one field: what is checked with it, and what comes out, are that field.
      if (KEEPS_RULES.test(name)) return { path };
      if (/^parse(Async)?$/.test(name)) return { path, isLoud: true };
      if (/^safeParse(Async)?$/.test(name)) return onSafeParse(call, path);
    }
    const items = name === "then" ? path : take(path, "[]");
    const follow = [];
    const [given] = call.arguments;
    const callback = given && (ts.isFunctionLike(given) ? given : known.target(given).fn);
    if (callback && name === "forEach" && isField(path[0]) && forms.isFormData(call.expression.expression)) {
      const [value, key] = callback.parameters.map((p) => p.name);
      const loop = onEachField(key, value, callback.body, path);
      return { text: loop.text, stored: loop.follow };
    }
    if (callback && items && (GIVES_ITEMS.test(name) || name === "reduce" || name === "then")) {
      const at = name === "reduce" ? [1] : /[sS]ort/.test(name) ? [0, 1] : [0];
      const inside = ts.isFunctionLike(given) ? calls : enter(calls, call, callback);
      for (const i of at)
        if (inside && callback.parameters[i])
          follow.push(...bind(callback.parameters[i].name, items).map((next) => ({ ...next, calls: inside })));
    }
    if (GIVES_ITEMS.test(name) && !SAME.test(name) && !ONE_ITEM.test(name)) return { follow };
    if (name === "reduce" || name === "then") return { follow };
    if (!path.length) return { follow, path };
    if (SAME.test(name)) return { follow, path };
    if (ONE_ITEM.test(name)) return { follow, path: items };
    if (FLATTENS.test(name)) return { path: [] };
    return {};
  }

  // SWR: `useSWR(key, fetcher, options)`, and the calls that put something else in its place.
  function onLoading(call, i, path) {
    const kind = swr.kindOf(call);
    const given = path[0] === "()" ? path.slice(1) : path;
    if (kind && kind !== "mutate") {
      if (!/^(preload|useSWR(Infinite|Immutable|Mutation)?)$/.test(kind)) return { path };
      if (i === 0) return path.length ? { isNothing: true } : { text: "decides what is loaded" };
      const isFetcher = !ts.isObjectLiteralExpression(ts.skipOuterExpressions(call.arguments[i]));
      if (i === 1 && isFetcher) return { path: path.length ? loadedInto(call, given) : ["data"] };
      if (path[0] === "fallbackData") return { path: ["data", ...path.slice(1)] };
      return path.length ? { isNothing: true } : { text: "decides how data is loaded" };
    }
    const asked = known.loadedBy(call);
    if (!asked) return null;
    if (asked.kind === "trigger") {
      const read = i === 0 ? swr.linksOf(asked.hooks[0]).flatMap(bodyOf) : [];
      return { text: "is sent with this request", follow: read.map((n) => ({ call: n, path, calls: [] })) };
    }
    if (asked.kind === "setSize") return { text: "decides how much is loaded" };
    if (asked.isAll && i === 0) return path.length ? { isNothing: true } : { text: "decides what is loaded again" };
    if (i > (asked.isAll ? 1 : 0)) return { isNothing: true };
    if (path[0] === "!") return { isNothing: true };
    return {
      text: "is put in place of what was loaded",
      follow: asked.hooks.map((hook) => ({ call: hook, path: ["data", ...given], calls: [], unsure: !asked.isSure })),
    };
  }

  // React Query: `useQuery({ queryFn })`, `mutate(values)` and `setQueryData(key, value)`.
  function onQueries(call, i, path) {
    const kind = queries.kindOf(call);
    const nothing = { isNothing: true };
    if (!kind) return null;
    const use = trpc.useOf(call);
    if (use) {
      if (kind === "key") return { path: [] };
      if (kind === "filter") return { path: ["queryKey"] };
      if (kind === "get") return { text: "decides what is read" };
      if (kind === "again") return { text: "decides what is loaded again" };
      if (call.arguments[i] === use.input && kind !== "set") return toProcedure(call, use, path);
      if (kind === "made") return { path };
      if (kind === "ask") return nothing;
    }
    if (kind === "options") return { path };
    if (kind === "refetch") return nothing;
    if (kind === "again")
      return path.length && !/^(queryKey|predicate)$/.test(path[0])
        ? nothing
        : { text: "decides what is loaded again" };
    if (kind === "set") {
      if (i === 0) return path.length ? nothing : { text: "decides where this is kept" };
      if (i > 1 || path[0] === "!") return nothing;
      const given = path[0] === "()" ? path.slice(1) : path;
      const why = "shows what is put under this key";
      const hooks = queries.keptUnder(call).filter((entry) => entry.isHook);
      const follow = hooks.map(({ at }) => ({ call: at, path: ["data", ...given], calls: [], unsure: true, why }));
      return { text: "is put in place of what was loaded", follow };
    }
    if (kind === "send") return onSending(call, i, path);
    if (kind === "mutation") return onMutation(call, path);
    if (use) {
      const given = path[1] === "()" ? path.slice(2) : path.slice(1);
      if (/^(select|initialData|placeholderData)$/.test(path[0])) return { path: [...dataOf(call, use), ...given] };
      return path[0] === "enabled" ? { text: "decides when data is loaded" } : nothing;
    }
    // `useQuery(key, fn)`, as before version 5, reads like `useQuery({ queryKey: key, queryFn: fn })`.
    const isOld = call.arguments.length > 1 && !/^(queryKey|queryFn)$/.test(path[0]) && i < 2 && kind !== "queries";
    if (isOld) path = [i ? "queryFn" : "queryKey", ...path];
    let at = [];
    if (kind === "queries") {
      if (path[0] !== "queries") return path.length ? nothing : { text: "decides what is loaded" };
      [at, path] = [path.slice(1, 2), path.slice(2)];
    }
    const [option, ...rest] = path;
    if (!option || option === "queryKey") return { text: "decides what is loaded" };
    if (option === "enabled") return { text: "decides when data is loaded" };
    const given = rest[0] === "()" ? rest.slice(1) : rest;
    if (option === "queryFn") {
      if (given[0] === "!") return { path: [...at, "error"] };
      if (kind === "fetch") return { path: ["data", ...given].slice(1) };
      return { path: [...at, "data", ...(kind === "infinite" ? ["pages", "[]"] : []), ...given] };
    }
    if (/^(select|initialData|placeholderData)$/.test(option)) return { path: [...at, "data", ...given] };
    return nothing;
  }

  // `mutate(values)` gives the values to the functions of its mutation.
  function onSending(call, i, path) {
    if (i > 0) return { isNothing: true };
    const mutation = known.mutationOf(call);
    if (!mutation) return { text: "is sent with this mutation" };
    const takes = [
      [mutation.run, 0],
      [mutation.find("onMutate"), 0],
      [mutation.find("onSuccess"), 1],
      [mutation.find("onError"), 1],
      [mutation.find("onSettled"), 2],
    ];
    const { use } = mutation.run || {};
    const sent = use ? toProcedure(call, use, path).follow || [] : [];
    const follow = takes.flatMap(([t, at]) => {
      const parameter = t?.fn?.parameters[at];
      const inside = parameter && enter([], call, t.fn, { captured: t.captured, isShifted: true });
      return inside ? bind(parameter.name, path).map((next) => ({ ...next, calls: inside })) : [];
    });
    return { text: "is given to the mutation", follow: [...sent, ...follow] };
  }

  // `mutate(values, { onSuccess: (saved) => ... })`: the functions written at the call get the answer too.
  function waitingFor(call, path) {
    const [, later] = queries.kindOf(call) === "send" ? call.arguments : [];
    const options = later && ts.skipOuterExpressions(later);
    if (!options || !ts.isObjectLiteralExpression(options)) return [];
    return options.properties.flatMap((p) => {
      if (!p.name || !/^(onSuccess|onSettled)$/.test(label(p.name))) return [];
      const fn = ts.isMethodDeclaration(p) ? p : ts.isPropertyAssignment(p) ? known.target(p.initializer).fn : null;
      const [parameter] = fn?.parameters || [];
      return parameter ? bind(parameter.name, path).map((next) => ({ ...next, calls: [], isArrived: true })) : [];
    });
  }

  // ---- tRPC ----

  // What is given to a procedure reaches its checks and its function as `input`.
  function toProcedure(call, use, path) {
    const text = `is sent to ${use.path} on the server`;
    const made = trpc.procedureOf(use);
    // From the server to a form and back takes someone pressing save, so that is as far as this goes.
    if (!made || isArrived || path[0] === "!") return { text };
    const follow = [...made.before, made.fn].filter(Boolean).flatMap((fn) => {
      const inside = enter([], call, fn, { isShifted: true, isRequest: true, wrap: (path) => answerIn(call, path) });
      const [parameter] = fn.parameters;
      if (!inside || !parameter) return [];
      return bind(parameter.name, ["input", ...path]).map((next) => ({ ...next, calls: inside }));
    });
    return { text, follow };
  }

  // Where a hook of tRPC puts an answer.
  function dataOf(call, use) {
    return [...(use.isPair ? ["#0"] : ["data"]), ...(use.type === "infinite" ? ["pages", "[]"] : [])];
  }

  // The part of what *call* gives that an answer ends up in.
  function answerIn(call, path) {
    const use = trpc.useOf(call);
    if (!use || use.kind === "ask") return path;
    const isGone = path[0] === "!";
    if (use.kind === "made") {
      const isChange = trpc.procedureOf(use)?.isChange;
      return [isChange ? "mutationFn" : "queryFn", ...(isGone ? path : ["()", ...path])];
    }
    return isGone ? ["error"] : [...dataOf(call, use), ...path];
  }

  // *path* of what a procedure gives changed: it comes back wherever the procedure is used.
  function fromProcedure(made, path) {
    const given = path[0] === "()" ? path.slice(1) : path;
    const why = `gets the answer of ${made.name}`;
    return trpc
      .uses()
      .filter((use) => /^(query|infinite|mutation|made|ask)$/.test(use.kind) && trpc.procedureOf(use) === made)
      .flatMap(({ at, kind }) => {
        const own = { call: at, calls: [], isArrived: true, why };
        if (kind !== "mutation" || given[0] === "!") return [{ ...own, path: answerIn(at, given) }];
        const { follow } = onMutation(at, ["mutationFn", "()", ...given]);
        return follow.map((next) => (next.call ? { ...next, why } : next));
      });
  }

  // The code that a procedure is built from: its function, what runs before it, and what it accepts.
  function onBuilding(call, i, path) {
    if (!trpc.isUsed || i > 0) return null;
    const made = trpc.madeAt(call);
    if (made) return { text: `is the answer of ${made.name}`, follow: fromProcedure(made, path), isCarried: true };
    if (trpc.isNext(call)) {
      const given = path.length ? take(path, "ctx") : path;
      const own = ts.findAncestor(call, ts.isFunctionLike);
      if (!given || !own) return { isNothing: true };
      const follow = trpc
        .runsAfter(own)
        .flatMap((fn) => (fn.parameters[0] ? bind(fn.parameters[0].name, ["ctx", ...given]) : []));
      return { text: "is given to what runs after this check", follow: follow.map((next) => ({ ...next, calls: [] })) };
    }
    const checked = trpc.inputTo(call);
    if (checked.length) {
      const follow = checked
        .flatMap(({ fn }) => (fn?.parameters[0] ? bind(fn.parameters[0].name, ["input", ...path]) : []))
        .map((next) => ({ ...next, calls: [] }));
      return { text: `decides what ${checked.map((made) => made.name).join(" and ")} accepts`, follow };
    }
    const named = trpc.inRouter(call, path[0]);
    if (named) return { text: `is ${named.name}`, follow: fromProcedure(named, path[1] === "()" ? path.slice(1) : []) };
    // What `isAuthed` does changes everything that is built with it.
    const isPart = ts.isPropertyAccessExpression(call.expression) && trpc.isBuilding(call.expression.expression);
    return isPart && path[0] === "!" ? { path } : null;
  }

  // What the functions of a mutation give back: `mutationFn` its answer, `onMutate` what the later ones can put back.
  function onMutation(call, path) {
    const [option, ...rest] = path[0] === "()" || !path.length ? ["mutationFn", ...path] : path;
    const [first] = call.arguments;
    const options = trpc.useOf(first)
      ? trpc.useOf(first).options
      : call.arguments.find((a) => ts.isObjectLiteralExpression(ts.skipOuterExpressions(a)));
    if (rest[0] === "()" && /^on(Success|Error|Settled)$/.test(option))
      return { text: "is used when the answer comes back" };
    if (rest[0] !== "()" || !/^(mutationFn|onMutate)$/.test(option)) return { isNothing: true };
    const given = rest.slice(1);
    const isAnswer = option === "mutationFn";
    const take = (name, at) => {
      const p = options && ts.skipOuterExpressions(options).properties?.find((p) => p.name && label(p.name) === name);
      const fn =
        p && (ts.isMethodDeclaration(p) ? p : ts.isPropertyAssignment(p) ? known.target(p.initializer).fn : null);
      const parameter = fn?.parameters[at];
      return parameter ? bind(parameter.name, given).map((next) => ({ ...next, calls: [], isArrived: isAnswer })) : [];
    };
    if (!isAnswer)
      return {
        text: "is kept for when it is done",
        follow: [...take("onSuccess", 2), ...take("onError", 2), ...take("onSettled", 3)],
      };
    const back = [
      ["data", ...given],
      ["mutateAsync", "()", ...given],
      ["mutate", "()", ...given],
    ].map((path) => ({ call, path, calls: [], isArrived: true }));
    return {
      text: "comes back from the mutation here",
      follow: [...take("onSuccess", 0), ...take("onSettled", 0), ...back],
    };
  }

  // `cn(value)`, `save(value)`: what follows from argument number *i* of a call having changed.
  function onArgument(call, i, path, calls) {
    const name = calledText(call);
    const owner = ts.isPropertyAccessExpression(call.expression) ? call.expression.expression : null;
    const argument = call.arguments[i];
    if (HAS_DEPENDENCIES.test(name) && i > 0) return { isNothing: true };

    if (path[0] === "handler") return { path: path.slice(1) }; // Convex: `query({ handler })`

    const state = reactState(call.expression);
    if (state) {
      const value = ts.isFunctionLike(argument) ? take(path, "()") : path;
      if (!value) return { isNothing: true };
      return { text: `is stored in ${label(state)}`, follow: [{ name: state, path: value }] };
    }
    if (name === "useState") {
      const value = path[0] === "()" ? path.slice(1) : path;
      return { path: ["#0", ...value] };
    }
    if (name === "useRef") return { path: ["current", ...path] };
    if (name === "useMemo") return path[0] === "!" ? { isNothing: true } : { path: take(path, "()") || [] };
    const isUse = name === "use" && !(owner && trpc.isBuilding(owner)); // React's, not `procedure.use(check)`
    if (name === "useContext" || isUse)
      return path[0] === "{context}" ? { path: path.slice(1) } : path.length ? { isNothing: true } : { path };

    if (owner && /^(append|set)$/.test(name) && forms.isFormData(owner)) {
      const field = [knownText(call.arguments[0], calls) ?? "{any}", ...(i === 1 ? path : [])];
      const into = holders(owner, field).map((next) => ({ ...next, since: call }));
      return { text: `is put in ${owner.getText().split("\n")[0]}`, follow: into };
    }
    const filled = onHookForm(call, i, path, calls);
    if (filled) return filled;
    const loading = onLoading(call, i, path) || onQueries(call, i, path) || onBuilding(call, i, path);
    if (loading) return loading;

    // Stored.
    const query = drizzle.queryOf(call);
    if (query) return onQuery(call, name, i, path, query);
    if (drizzle.isSetUp(call)) return { text: "is part of how the database is set up" };
    const stored = known.stored(call, name);
    if (stored && stored[0].access === "write") return onWrite(call, i, path, stored);

    if (stored) {
      const shaped = path.findIndex((step) => /^\$(project|addFields|set|group)$/.test(step));
      if (stored[0].op === "aggregate" && shaped >= 0 && path.length > shaped + 1)
        return { path: ["[]", ...path.slice(shaped + 1)], isLoud: true };
      return { text: `decides what is read from ${stored[0].table}` };
    }

    // Sent over the network.
    if (known.refIn([argument])) return onReference(name, path);
    const convex = known.refIn(call.arguments) || known.target(call.expression).convex;
    if (convex && !/^use(Mutation|Action)$/.test(name)) {
      if (isArrived) return { text: `is sent to ${convex.split("#")[1]} on Convex` };
      const handler = known.handler(convex);
      const inside = handler && enter(calls, call, handler);
      const into = inside && handler.parameters[1] ? bind(handler.parameters[1].name, path) : [];
      if (path.length && !into.length) return { isNothing: true };
      return {
        text: `is sent to ${convex.split("#")[1]} on Convex`,
        follow: into.map((next) => ({ ...next, calls: inside })),
      };
    }
    const sent = sentBy(call, calls);
    const option = /(^|\.)fetch$/.test(call.expression.getText()) ? "body" : sent?.[0]?.client === "ky" ? "json" : null;
    const body = sent && i > 0 ? (option ? take(path, option) : path) : null;
    const requested = body
      ? sent.flatMap((link) => bodyOf(link)).map((read) => ({ call: read, path: body, calls: [] }))
      : [];

    // From the server to a form and back takes someone pressing save, so that is as far as this goes.
    if (requested.length && isArrived) return { text: "is sent with this request" };

    // Zod.
    if (/^safeParse(Async)?$/.test(name) && i === 0 && path.length) {
      const { stored: follow, ...checked } = onSafeParse(call, path);
      return follow ? { ...checked, follow } : checked;
    }
    if (path.length && i === 0 && KEEPS_RULES.test(name) && isRules(call)) return { path };
    if (known.actionHook(call)) return onActionHook(call, i, path);
    // `client.action(async () => ...)` of next-safe-action gives { data } with what the function gives.
    if (isSafeClient(call)) return { path: path[0] === "()" ? ["()", "data", ...path.slice(1)] : path };

    // Given to one of our own functions.
    const fns = calledFunctions(call, calls);
    const states = givenStates(call.expression, calls);
    const request = fns.find((f) => f.action && known.isInBrowser(call))?.action;
    const sending = request && `is sent to ${request.shown || "a function"} on the server`;
    if (request && isArrived) return { text: sending };
    if (fns.length || states.length) {
      const into = fns.flatMap(({ fn, sure, action, captured, skips = 0 }) => {
        const isSafe = action && known.isSafeAction(action);
        const at = i + skips;
        const parameter = fn.parameters[at] || (fn.parameters.at(-1)?.dotDotDotToken && fn.parameters.at(-1));
        const inside = enter(calls, call, fn, {
          captured,
          isRequest: Boolean(request),
          isShifted: isSafe || skips > 0,
        });
        if (!parameter || !inside) return [];
        const value = parameter.dotDotDotToken ? ["[]", ...path] : isSafe ? ["parsedInput", ...path] : path;
        return bind(parameter.name, value).map((next) => ({ ...next, calls: inside, unsure: !sure }));
      });
      const value = ts.isFunctionLike(argument) ? take(path, "()") : path;
      if (value)
        for (const state of states)
          into.push({ name: state, path: value, calls: [], unsure: states.length + fns.length > 1 });
      if (path.length && !into.length && !requested.length) return { isNothing: true };
      return { text: sending || `is passed to ${name || "a function"}`, follow: [...into, ...requested] };
    }
    if (requested.length || /(^|\.)fetch$/.test(call.expression.getText()))
      return { text: "is sent with this request", follow: requested };

    // Given to a library.
    if (owner && ADDS_ITEM.test(name) && (name !== "set" || i === 1) && isList(owner)) {
      const into = holders(owner, ["[]", ...path]).map((next) => ({ ...next, since: call }));
      if (into.length) return { text: `is put in ${owner.getText().split("\n")[0]}`, follow: into };
    }
    if (path[0] === "!") {
      if (HANDS_BACK.test(name)) return { path };
      return { text: `runs in ${name || "a call"}`, follow: behaviour(call), isCarried: true };
    }
    if (path[0] === "()" && !HANDS_BACK.test(name)) {
      const value = path.slice(1);
      if (RUNS_ONLY.test(name)) return { isNothing: true };
      if (name === "map") return { path: ["[]", ...value] };
      if (name === "reduce" && ts.isFunctionLike(argument) && argument.parameters[0])
        return { path: value, follow: bind(argument.parameters[0].name, value) };
      if (/^(sort|toSorted)$/.test(name)) return { text: "decides the order" };
      if (/^with\w*Index$/.test(name)) return { text: "decides what is read" };
      if (/^(filter|find\w*|some|every)$/.test(name))
        return isPlain(call) || name === "filter" ? { path: [] } : { text: "decides which one is used" };
      return { path: value };
    }
    if (owner?.getText() === "Promise" && /^(all|allSettled)$/.test(name)) return { path };
    if (owner?.getText() === "Object" && path.length) {
      if (name === "values") return { path: ["[]", ...path.slice(1)] };
      if (name === "entries") return { path: ["[]", "#1", ...path.slice(1)] };
      if (name === "assign") return { path };
      // A new key or value: which field it ends up in is not known, so the whole object counts as changed.
      if (name === "fromEntries" && isField(path[0]) && path[0] !== "{any}") {
        const isKept = !leavesOut(call.arguments[0], path[0]);
        if (isKept) onRead?.(call);
        return onRead || !isKept ? { isNothing: true } : { path };
      }
      if (name === "fromEntries") return { path: [] };
      return { isNothing: true };
    }
    if (ts.isNewExpression(call)) {
      if (name === "Map" && path[0] === "[]")
        return path[1] === "#0" ? { path: [] } : { path: ["[]", ...path.slice(2)] };
      if (path.length) return { path };
    }
    // `useChat({ onFinish: () => ... })`: the library runs this in its own time, and what it gives does not come back.
    const runs = path.indexOf("()");
    if (runs > 0 && /^use[A-Z]/.test(name) && !GIVES_DATA.test(path[runs - 1]))
      return { text: `is used in ${path[runs - 1]}, which ${name} runs` };
    if (HANDS_BACK.test(name)) {
      return i === 0 ? { path } : { isNothing: true };
    }
    return { path: [], text: path.length ? `is given to ${name || "a call"}` : null };
  }

  // The requests *call* sends. In `send({ url, body })`, a function of ours with the `fetch` in it, the address and so the
  // request belong to each call of that function: those on the way here, or all of them when none is.
  function sentBy(call, calls) {
    const own = known.links(call);
    if (own) return own;
    if (!sentInside) {
      sentInside = new Map();
      for (const link of facts.links) {
        const inner = link.via.length && callAt(link.via.at(-1));
        if (inner) sentInside.set(inner, [...(sentInside.get(inner) || []), link]);
      }
    }
    const all = sentInside.get(call);
    const mine = all?.filter((link) => calls.some((c) => c.call === callAt(link.site)));
    return mine?.length ? mine : all;
  }

  // What a server action gives comes back through the hook it was handed to.
  function onActionHook(call, i, path) {
    const isState = known.actionHook(call) === "state";
    const pattern = ts.isVariableDeclaration(call.parent) ? call.parent.name : null;
    const back = (...paths) => {
      if (!pattern) return { path: paths[0] };
      return paths.flatMap((p) => bind(pattern, p)).map((next) => ({ ...next, calls: [], isArrived: true }));
    };
    if (isState && i === 1) return { path: ["#0", ...path] };
    if (i > 0) return { text: "is used when the answer comes back" };
    if (path[0] === "!" || !path.length) {
      const runs = isState
        ? [["#1", ...path]]
        : [
            ["execute", ...path],
            ["executeAsync", ...path],
          ];
      const follow = back(...runs);
      return Array.isArray(follow) ? { text: "is prepared here", follow } : follow;
    }
    const given = take(path, "()");
    if (!given) return { isNothing: true };
    const follow = isState ? back(["#0", ...given]) : back(["result", ...given], ["executeAsync", "()", ...given]);
    if (!Array.isArray(follow)) return follow;
    const options = !isState && call.arguments[1];
    for (const p of options && ts.isObjectLiteralExpression(options) ? options.properties : []) {
      const what = p.name && label(p.name);
      const fn = ts.isMethodDeclaration(p) ? p : ts.isPropertyAssignment(p) ? known.target(p.initializer).fn : null;
      const value = what === "onSuccess" ? given : what === "onSettled" ? ["result", ...given] : null;
      if (!fn?.parameters[0] || !value) continue;
      follow.push(...bind(fn.parameters[0].name, value).map((next) => ({ ...next, calls: [], isArrived: true })));
    }
    return { text: "comes back from the server here", follow };
  }

  // Whether *call* is the `client.action(...)` that makes a server action with next-safe-action.
  function isSafeClient(call) {
    return (
      ts.isPropertyAccessExpression(call.expression) &&
      /^(action|stateAction)$/.test(label(call.expression.name)) &&
      known.isServerFile(call)
    );
  }

  function onReference(name, path) {
    if (/^use(Mutation|Action)$/.test(name)) return { path };
    if (path[0] === "!") return { text: "is called here" };
    const inner = take(path, "()");
    return inner ? { path: inner } : { isNothing: true };
  }

  function onWrite(call, i, path, stored) {
    if (stored[0].by === "prisma") return onPrismaWrite(path, stored);
    const isValue =
      i === call.arguments.length - 1 ||
      /^(create|insertMany)$/.test(stored[0].op) ||
      (i === 1 && /update/i.test(stored[0].op));
    const tables = [...new Set(stored.map((s) => s.table))].join(" or ");
    if (!isValue || !path.length)
      return { text: isValue ? `is saved in ${tables}` : `decides what is saved in ${tables}` };
    const value = path[0] === "$set" || path[0] === "[]" ? path.slice(1) : path;
    const follow = value.length
      ? stored.map((s) => ({ table: s.table, path: value, unsure: true, isStored: true }))
      : [];
    // Mongoose hands back what it saved.
    const isBack = /^(create|findOneAndUpdate|findByIdAndUpdate)$/.test(stored[0].op) && value.length;
    return { text: `is saved in ${tables}`, follow, path: isBack ? value : undefined };
  }

  // `db.post.create({ data: { title } })`: everything is in one argument, and only some of it is saved.
  function onPrismaWrite([part, ...rest], [{ table, op }]) {
    if (part && !/^(data|create|update)$/.test(part)) return { text: `decides what is saved in ${table}` };
    const value = isItem(rest[0]) ? rest.slice(1) : rest;
    const isBack = value.length && !/Many$/.test(op);
    return {
      text: `is saved in ${table}`,
      follow: value.length ? [{ table, path: value, unsure: true, isStored: true }] : [],
      path: isBack ? (/Return$/.test(op) ? ["[]", ...value] : value) : undefined,
    };
  }

  // One argument of one call in a Drizzle query, such as the filter in `db.select().from(users).where(filter)`.
  function onQuery(call, name, i, path, { op, access, tables, chain }) {
    const table = tables.join(" or ") || "the database";
    if (/^(select|selectDistinct|returning)$/.test(name) || (name === "selectDistinctOn" && i === 1))
      return { path: ["[]", ...path] };
    if (/^find(First|Many)$/.test(name) || access === "read") return { text: `decides what is read from ${table}` };
    const isRow = name === "values" || name === "set";
    const isConflict = /^on(ConflictDoUpdate|DuplicateKeyUpdate)$/.test(name);
    if (!isRow && !(isConflict && (!path.length || path[0] === "set")))
      return { text: `decides what is ${op === "delete" ? "deleted from" : "saved in"} ${table}` };
    const value = isConflict || path[0] === "[]" ? path.slice(1) : path;
    if (!value.length) return { text: `is saved in ${table}` };
    const follow = tables.map((name) => ({ table: name, path: value, unsure: true, isStored: true }));
    // `.returning()` gives back what was saved.
    const back = chain.find((c) => calledText(c) === "returning");
    if (back) follow.push(...given(back.arguments[0], tables, value).map((p) => ({ call: back, path: ["[]", ...p] })));
    return { text: `is saved in ${table}`, follow };
  }

  // Where a column of *tables* ends up in what a query asks for: `{ email: users.email }`, or everything when it names
  // no fields.
  function given(fields, tables, path) {
    if (!fields) return [path];
    if (!ts.isObjectLiteralExpression(fields)) return isTable(fields, tables) ? [path] : [];
    return fields.properties.flatMap((p) => {
      const value = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : null;
      if (!value) return [];
      const isColumn = ts.isPropertyAccessExpression(value) && isTable(value.expression, tables);
      const inner = !isColumn ? given(value, tables, path) : label(value.name) === path[0] ? [path.slice(1)] : [];
      return inner.map((rest) => [label(p.name), ...rest]);
    });
  }

  function isTable(n, tables) {
    return tables.some((table) => drizzle.tableNames(n).includes(table));
  }

  // ---- Forms ----

  // Each field of a form that a tag takes part in, or only those that *attribute* names or fills in.
  function fieldsOn(tag, attribute = null) {
    const name = attribute && label(attribute.name);
    const isMeant = ({ level: { names, values } }) =>
      name ? names.has(name) || values.has(name) : names.size + values.size > 0;
    return forms.sentBy(tag).filter(isMeant).flatMap(readersOf);
  }

  // What gets a field when its form is sent.
  function readersOf({ form, field }) {
    return form.readers.flatMap((reader, i) =>
      field.names.flatMap(({ text }) => {
        const unsure = !field.isSure || reader.sure === false;
        if (reader.made) return [{ call: reader.made, path: [text], calls: [], unsure }];
        if (reader.link) return bodyOf(reader.link).map((call) => ({ call, path: [text], calls: [], unsure }));
        const { fn, action, captured, skips = 0, hook, value } = reader;
        const isSafe = action && known.isSafeAction(action);
        const parameter = fn.parameters[isSafe ? 0 : skips];
        if (!parameter) return [];
        const calls = enter([], value, fn, { captured, isShifted: true, isForm: true, hook, id: `${value.pos}#${i}` });
        return bind(parameter.name, isSafe ? ["parsedInput", text] : [text]).map((next) => ({
          ...next,
          calls,
          unsure,
        }));
      }),
    );
  }

  // `form.get("title")`, with the name written there or given to the function it is in, as in `field(form, "title")`.
  function onField(call, name, [field, ...rest], calls) {
    const [asked] = call.arguments;
    if (!asked) return {};
    const path = name === "getAll" ? ["[]", ...rest] : name === "has" ? [] : rest;
    const own = parameterOf(asked);
    const given = own && givenIn(calls).get(own);
    const text = knownText(asked, calls);
    const unsure = { follow: [{ call, path, calls, unsure: true }] };
    if (text !== null) {
      if (field === "{any}") return onRead ? {} : unsure;
      if (text !== field) return {};
      onRead?.(given || asked);
      return onRead ? {} : { path, part: brief(call) };
    }
    if (own && !given && field !== "{any}") {
      // A function inside the one that has the form: the places that call it with this name.
      const at = own.parent.parameters.indexOf(own);
      const uses = known.usesOf(own.parent).filter((use) => knownText(use.at.arguments?.[at], calls) === field);
      if (onRead) uses.forEach((use) => onRead(use.at.arguments[at]));
      const follow = uses.map((use) => ({ call, path, calls: enter(calls, use.at, own.parent) }));
      return onRead ? {} : { follow: follow.filter((next) => next.calls) };
    }
    return !onRead && forms.isFormData(call.expression.expression) ? unsure : {};
  }

  // ---- React Hook Form ----

  // The code that gets the fields named in *n*, such as `{...register("title")}`.
  function namedIn(n) {
    if (!hookForms.isUsed) return [];
    return hookForms.namedIn(n).flatMap(({ form, name }) => (name ? takenFrom(form, name) : []));
  }

  // Each place that gets the *path* part of a form.
  function takenFrom(form, path) {
    return hookForms.readers(form, path).flatMap((reader) => {
      if (reader.isSubmit) return submitted(reader);
      if (!reader.callback) return [{ call: reader.at, path: reader.path, calls: [] }];
      const [values] = reader.callback.parameters;
      return values ? bind(values.name, reader.path).map((next) => ({ ...next, calls: [] })) : [];
    });
  }

  // `data` in the function given to `handleSubmit(save)`.
  function submitted({ at, path }) {
    const [value] = at.arguments;
    let found = value ? known.targets(value).filter((t) => t.fn) : [];
    if (!found.length && value)
      found = known
        .giversOf(value)
        .map(({ target }) => target)
        .filter((t) => t.fn);
    return found.flatMap(({ fn, captured, skips = 0 }, i) => {
      const parameter = fn.parameters[skips];
      if (!parameter) return [];
      const calls = enter([], at, fn, { captured, isShifted: true, isForm: true, id: `${at.pos}#${i}` });
      return bind(parameter.name, path).map((next) => ({ ...next, calls }));
    });
  }

  // What is put in a form is shown by its inputs, and goes to everything that gets the field. What came from the server
  // stops at the screen: going back takes someone pressing save.
  function putIn(form, path) {
    const inputs = hookForms.shownBy(form, path).map(({ at, name }) => ({
      shown: at,
      path: [],
      calls: [],
      why: `${name.filter((step) => !isItem(step)).join(".")} is shown in this field`,
    }));
    const taken = hookForms.readers(form, path).some((reader) => reader.isSubmit && isArrived);
    return [...inputs, ...takenFrom(form, path).filter((next) => !taken || !next.calls.at(-1)?.isForm)];
  }

  // `useForm({ defaultValues })`, `setValue("title", value)`, `reset(values)`, or null for any other call.
  function onHookForm(call, i, path, calls) {
    if (!hookForms.isUsed) return null;
    const name = calledText(call);
    if (/Resolver$/.test(name)) return i === 0 ? { path } : { isNothing: true };
    const puts = hookForms.putsOf(call).filter(({ way }) => isOnWay(way, calls));
    if (!puts.length) return null;
    if (hookForms.isUseForm(call)) {
      const [option, ...rest] = path;
      const isRule = option === "resolver" || option === "schema";
      if (isRule && !rest.length) return { text: "decides what the form accepts" };
      if (!isRule && !/^(defaultValues|values)$/.test(option)) return { text: "decides how the form works" };
      const [{ form }] = puts;
      if (!isRule) return { text: "is what the form starts with", follow: putIn(form, rest) };
      return { text: "decides what the form accepts", follow: takenFrom(form, rest), isCarried: true };
    }
    if (i !== (puts[0].at || 0)) return { isNothing: true };
    return { text: "is put in the form", follow: puts.flatMap((put) => putIn(put.form, [...put.name, ...path])) };
  }

  // Whether the places that *way* goes through are the ones that were followed to get here.
  function isOnWay(way, calls) {
    return way.every(({ fn, at }) => calls.every((c) => c.fn !== fn || c.call === at));
  }

  // Every field of these forms, with each line that gets it.
  function hookFields() {
    if (!hookForms.isUsed) return [];
    const rows = new Map();
    const add = (site, name, at) => {
      const read = siteOf(at);
      if (TEST_FILE.test(read.file) || (read.file === site.file && read.line === site.line)) return;
      rows.set(JSON.stringify([site, read]), { site, name, read });
    };
    [asked, effects, followed, queue, complete] = [{}, new Map(), new Set(), [], true];
    for (const { form, name, at } of hookForms.fields()) {
      const site = siteOf(at);
      if (!name || TEST_FILE.test(site.file)) continue;
      for (const next of takenFrom(form, name)) {
        if (next.call) {
          // `errors.rows[i].price` is not about another part of a row.
          if (!climb(next.call, next.path, next.calls).isNothing) add(site, name.join("."), next.call);
        } else if (!next.path.length) add(site, name.join("."), next.name);
        else
          for (const used of references(next.name)) {
            if (used.parent.name === used && isDeclaration(used.parent)) continue;
            if (!climb(used, next.path, next.calls).isNothing) add(site, name.join("."), used);
          }
      }
    }
    return [...rows.values()];
  }

  // The parameter that *n* names, or null.
  function parameterOf(n) {
    const d = ts.isIdentifier(n) && symbolOf(n)?.valueDeclaration;
    return d && ts.isParameter(d) ? d : null;
  }

  // The text *n* always is, or null.
  function knownText(n, calls) {
    if (!n) return null;
    n = ts.skipOuterExpressions(n);
    const own = parameterOf(n);
    const given = own && givenIn(calls).get(own);
    if (given) return knownText(given, []);
    if (ts.isStringLiteralLike(n)) return n.text;
    const type = checker.getTypeAtLocation(n);
    return type.isStringLiteral() ? type.value : null;
  }

  function isField(step) {
    return step !== undefined && !isItem(step) && !/^(\(\)|!|\{context\})$/.test(step);
  }

  // Whether *n* filters out the field called *field*: `.filter(([name]) => name !== "file")`.
  function leavesOut(n, field) {
    if (ts.isCallExpression(n) && calledText(n) === "filter" && n.arguments[0]) {
      const isOther = (test) =>
        ts.isBinaryExpression(test) &&
        /^!==?$/.test(test.operatorToken.getText()) &&
        [test.left, test.right].some((side) => ts.isStringLiteralLike(side) && side.text === field);
      const { body } = n.arguments[0];
      const isAll = (test) =>
        isOther(test) ||
        (ts.isBinaryExpression(test) &&
          test.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
          (isAll(ts.skipParentheses(test.left)) || isAll(ts.skipParentheses(test.right))));
      if (body && isAll(ts.skipParentheses(body))) return true;
    }
    return Boolean(ts.forEachChild(n, (child) => leavesOut(child, field)));
  }

  // Whether going through *n* gives each name and value of a form.
  function isPairs(n, path) {
    if (!isField(path[0])) return false;
    const isEntries =
      ts.isCallExpression(n) && calledText(n) === "entries" && ts.isPropertyAccessExpression(n.expression);
    return forms.isFormData(isEntries ? n.expression.expression : n);
  }

  // `form.forEach((value, name) => ...)` and `for (const [name, value] of form)`. A loop that looks at the name can be
  // for other fields than this one, so it is named but not followed.
  function onEachField(key, value, body, path) {
    if (onRead) return { follow: [] };
    let isPicked = false;
    (function look(n) {
      const isTest = ts.isIfStatement(n) || ts.isSwitchStatement(n) || ts.isConditionalExpression(n);
      const test = isTest && (n.expression || n.condition);
      isPicked ||= Boolean(test && key && ts.isIdentifier(key) && names(test, symbolOf(key)));
      ts.forEachChild(n, look);
    })(body);
    if (isPicked || !value) return { text: "is gone through by name", follow: [] };
    return { text: "is gone through", follow: bind(value, path.slice(1)).map((next) => ({ ...next, unsure: true })) };
  }

  function names(n, symbol) {
    if (ts.isIdentifier(n) && symbolOf(n) === symbol) return true;
    return Boolean(ts.forEachChild(n, (child) => names(child, symbol)));
  }

  // Every field of a form, and every `form.append("title", ...)`, with each place that reads it.
  function fields() {
    const rows = new Map();
    const add = (at, name, starts) => {
      const site = siteOf(at);
      [asked, effects, followed, queue, complete] = [{}, new Map(), new Set(), [], true];
      onRead = (n) => {
        const read = siteOf(n);
        if (!TEST_FILE.test(read.file)) rows.set(JSON.stringify([site, read]), { site, name, read });
      };
      for (const start of starts) follow(start, { because: null, distance: 1, confidence: "proven" });
      run();
      onRead = null;
    };
    for (const form of forms.forms())
      for (const field of form.fields)
        for (const name of field.names)
          add(name.at, name.text, readersOf({ form, field: { ...field, names: [name] } }));
    for (const source of code.ourSources()) {
      if (!source.text.includes("FormData") || TEST_FILE.test(siteOf(source).file)) continue;
      (function look(n) {
        const isPut = ts.isCallExpression(n) && /^(append|set)$/.test(calledText(n)) && n.arguments.length > 1;
        const owner = isPut && ts.isPropertyAccessExpression(n.expression) && n.expression.expression;
        const text = owner && forms.isFormData(owner) ? knownText(n.arguments[0], []) : null;
        if (text !== null) {
          const into = holders(owner, [text]).map((next) => ({ ...next, since: n }));
          add(n.arguments[0], text, into);
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return [...rows.values()];
  }

  function onAttribute(attribute, path, done) {
    const tag = attribute.parent.parent.tagName;
    const name = attribute.name.getText();
    const context = name === "value" && contextOf(tag);
    if (context)
      return done(`is shared through ${label(context)}`, [{ name: context, path: ["{context}", ...path], calls: [] }], {
        isCarried: path.length > 0,
      });
    if (name === "value" && swr.isConfig(tag)) return onConfig(path, done);
    // From the server to a form and back takes someone pressing save, so that is as far as this goes.
    const sent = path.length || isArrived ? [] : forms.sentWith(attribute).flatMap(readersOf);
    for (const put of hookForms.isUsed && !path.length ? hookForms.putsOf(attribute) : [])
      sent.push(...putIn(put.form, put.name));
    if (/^[a-z]/.test(tag.getText()))
      return done(
        path[0] === "!" ? "runs from here" : sent.length ? "is sent with this form" : "is used on screen",
        sent,
      );
    const component = componentOf(tag);
    return done(`is passed to ${tag.getText()}`, [...(component ? propsOf(component, [name, ...path]) : []), ...sent]);
  }

  // `<SWRConfig value={{ fetcher, fallback: { "/api/user": user } }}>` is for every hook inside it.
  function onConfig(path, done) {
    const [part, key, ...rest] = path;
    if (part === "fallback" && key) {
      const hooks = swr.hooksWithText(key);
      const follow = hooks.map((call) => ({
        call,
        path: ["data", ...rest],
        calls: [],
        why: `starts with this ${key}`,
      }));
      return done(`is what the screen shows until ${key} is loaded`, follow);
    }
    if (part !== "fetcher") return done("decides how data is loaded");
    const given = key === "()" ? rest : path.slice(1);
    const follow = swr
      .ownFetchers()
      .map((call) => ({ call, path: loadedInto(call, given), calls: [], why: "is loaded with this fetcher" }));
    return done("loads the data of every hook without its own fetcher", follow);
  }

  function propsOf(component, path) {
    const [props] = component.parameters;
    return props ? bind(props.name, path).map((next) => ({ ...next, calls: [] })) : [];
  }

  // The function behind `<Button />`, also when it is wrapped, as in `forwardRef(...)`.
  function componentOf(tag) {
    const { fn } = known.target(tag);
    if (fn) return fn;
    let made = symbolOf(tag)?.valueDeclaration;
    if (!made || !isOurs(made.getSourceFile().fileName) || !ts.isVariableDeclaration(made)) return null;
    made = made.initializer;
    while (made && ts.isCallExpression(made)) made = made.arguments[0];
    return made && ts.isFunctionLike(made) ? made : null;
  }

  // `Theme` for `<Theme.Provider>`, or `<Theme>` when it was made with createContext.
  function contextOf(tag) {
    const owner = ts.isPropertyAccessExpression(tag) && tag.name.text === "Provider" ? tag.expression : tag;
    const made = ts.isIdentifier(owner) && symbolOf(owner)?.valueDeclaration;
    const isContext =
      made && ts.isVariableDeclaration(made) && /createContext\b/.test(made.initializer?.getText() || "");
    return isContext ? made.name : null;
  }

  // ---- Going into and out of functions ----

  // The calls being followed after entering *fn* at *call*, or null when that would go round in circles.
  function enter(calls, call, fn, more = {}) {
    if (calls.length >= MAX_CALLS || calls.some((c) => c.call === call || c.fn === fn)) return null;
    return [...calls, { call, fn, ...more }];
  }

  // The call to *fn* that made the function *entered*: `useAction(save)` for the `execute` it gives back. What `useAction`
  // itself gives then goes to that call only, not to everyone who uses the hook.
  function madeBy(entered, fn) {
    for (const [parameter, value] of entered.captured || []) if (parameter.parent === fn) return value.parent;
    return null;
  }

  // Parameter -> the code that gives it, for the functions entered so far.
  function givenIn(calls) {
    const given = new Map();
    for (const { call, fn, captured, isShifted } of calls) {
      for (const [parameter, value] of captured || []) given.set(parameter, value);
      if (!isShifted)
        fn.parameters.forEach((parameter, i) => call.arguments?.[i] && given.set(parameter, call.arguments[i]));
    }
    return given;
  }

  // Our functions that *call* runs. A function handed down as a prop or argument is looked up where it was given.
  function calledFunctions(call, calls) {
    const given = givenIn(calls);
    const either = ts.isNewExpression(call) ? [] : known.targets(call.expression, given).filter((t) => t.fn);
    if (either.length) return either;
    const found = known.target(call.expression, ts.isNewExpression(call), given);
    if (found.fn) return [found];
    if (!found.passed) return [];
    const callee = ts.skipOuterExpressions(call.expression);
    const last = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    const root = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
    const declaration = ts.isIdentifier(root) && symbolOf(root)?.valueDeclaration;
    const parameter = declaration && ts.findAncestor(declaration, ts.isParameter);
    const fn = parameter?.parent;
    if (!fn) return [];
    const via = calls.find((c) => c.fn === fn);
    if (via) {
      const given = via.call.arguments?.[fn.parameters.indexOf(parameter)];
      const inner = given && declaration === parameter && last === root ? known.target(given).fn : null;
      return inner ? [{ fn: inner, sure: true }] : [];
    }
    const all = known.givers(call).map(({ target }) => target);
    return all.filter((t) => t.fn).map((t) => ({ ...t, sure: t.sure && all.length === 1 }));
  }

  // *path* of what *fn* gives back changed. Returns {follow, text}, or {path} to go on from the function itself.
  function leave(fn, path, calls, isStart = false) {
    const name = functionName(fn);
    const last = calls.at(-1);
    if (last?.fn === fn && last.isForm) {
      // What a form's function gives back is the new state of `useActionState`, when it has one.
      const isBack = last.hook && path[0] !== "!";
      const follow = isBack ? [{ call: last.hook, path: ["#0", ...path], calls: [], isArrived: true }] : [];
      return { text: `is returned by ${name ? label(name) : "this function"}`, follow };
    }
    if (last?.fn === fn) {
      const before = calls.slice(0, -1);
      const isSafe = ts.isCallExpression(fn.parent) && isSafeClient(fn.parent) && path[0] !== "!";
      const isBack = last.isRequest || isSent(last.call);
      return {
        text: `is returned by ${name ? label(name) : "this function"}`,
        follow: [
          {
            call: last.call,
            path: isSafe ? ["data", ...path] : last.wrap ? last.wrap(path) : path,
            calls: before,
            ...(isBack && { isArrived: true }),
          },
        ],
      };
    }
    const made = last && madeBy(last, fn);
    if (made)
      return {
        text: `is returned by ${name ? label(name) : "this function"}`,
        follow: [{ call: made, path, calls: calls.slice(0, -1), isArrived: isArrived || Boolean(last.isRequest) }],
      };
    const value = path[0] === "!" ? path : ["()", ...path];
    if (name) {
      // What a component shows is not used by the code around it, unless its own code changed.
      if (/^[A-Z]/.test(label(name)) && !/^(GET|POST|PUT|PATCH|DELETE)$/.test(label(name)) && !isStart)
        return { text: "is used on screen", follow: [] };
      return { text: `is returned by ${label(name)}`, follow: [{ name, path: value, calls: [] }] };
    }
    if (ts.isClassLike(fn.parent) && fn.name)
      return { text: `is returned by ${label(fn.name)}`, follow: [{ member: fn.name, path: value, calls: [] }] };
    if (ts.isFunctionDeclaration(fn) || ts.isClassLike(fn.parent)) return { text: "is returned", follow: [] };
    return { path: value };
  }

  function isSent(call) {
    if (known.links(call) || known.refIn(call.arguments) || /^useSWR/.test(swr.kindOf(call))) return true;
    if (/^(query|infinite|queries|ask)$/.test(queries.kindOf(call))) return true;
    const { convex, action } = known.target(call.expression);
    return Boolean(convex || (action && known.isInBrowser(call)));
  }

  function comesFromServer(name) {
    const declaration = name && ts.findAncestor(name, ts.isVariableDeclaration);
    let value = declaration?.initializer;
    while (value && isWrapper(value)) value = value.expression;
    return Boolean(value && ts.isCallExpression(value) && isSent(value));
  }

  function result(fn, path, calls) {
    const out = leave(fn, path, calls);
    return out.follow || climb(fn, out.path, calls).follow;
  }

  // Code that gives no value changed, such as a check or a write: whoever runs it is affected.
  function behaviour(n) {
    const fn = ts.findAncestor(n.parent, ts.isFunctionLike);
    if (!fn) return [];
    const out = leave(fn, ["!"], [], true);
    return out.follow || climb(fn, ["!"], [], true).follow;
  }

  // Whether *fn* only sorts things into kinds, such as "over" or "warning". Then what it checks is what it gives back.
  function onlyNames(fn) {
    const given = [];
    (function look(n) {
      if (ts.isReturnStatement(n)) given.push(n.expression);
      else if (!ts.isFunctionLike(n)) ts.forEachChild(n, look);
    })(fn.body);
    const isName = (n) =>
      n && (ts.isLiteralExpression(n) || n.kind === Kind.TrueKeyword || n.kind === Kind.FalseKeyword);
    return given.length > 1 && given.every(isName);
  }

  // Text, a number or a yes or no, rather than something with parts. Choosing between two objects is where a change
  // stops being followed: every part of either would count as changed.
  function isPlain(n) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(n));
    const plain =
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.BigIntLike |
      ts.TypeFlags.VoidLike |
      ts.TypeFlags.Null |
      ts.TypeFlags.Never;
    return (type.isUnion() ? type.types : [type]).every((t) => t.flags & plain);
  }

  function isList(n) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(n));
    if (type.flags & ts.TypeFlags.Any) return !/router|history|navigat/i.test(n.getText()); // `router.push("/home")`
    return checker.isArrayType(type) || /^(Array|Map|Set)$/.test(typeName(n));
  }

  function typeName(n) {
    return checker.getNonNullableType(checker.getTypeAtLocation(n)).symbol?.name || "";
  }

  function chooses(n) {
    return ts.findAncestor(n.parent, (a) => !isWrapper(a))?.kind === Kind.JsxExpression
      ? "decides what is shown"
      : "decides which value is used";
  }

  // The calls in a route handler that read the body of the request: `request.json()` or `request.formData()`.
  function bodyOf(link) {
    const found = [];
    for (const fn of known.handlersOf(link.handler.file, link.handler.name)) {
      const request = requestOf(fn.parameters[0]?.name);
      if (!request) continue;
      (function look(n) {
        if (ts.isCallExpression(n) && (readsBody(n, label(request)) || isBodyReader(n, label(request)))) found.push(n);
        ts.forEachChild(n, look);
      })(fn);
    }
    return found;
  }

  // The name a route has for the request: `(request) =>`, or `({ req, user }) =>` when a wrapper hands it over.
  function requestOf(given) {
    if (!given || !ts.isObjectBindingPattern(given)) return given;
    const part = given.elements.find((e) => /^req(uest)?$/.test(label(e.propertyName || e.name)));
    return part && ts.isIdentifier(part.name) ? part.name : null;
  }

  function readsBody(n, request) {
    return ts.isCallExpression(n) && [`${request}.json`, `${request}.formData`].includes(n.expression.getText());
  }

  // `readJson(request)`, one of our own functions that gives back `request.json()`.
  function isBodyReader(call, request) {
    const at = call.arguments.findIndex((a) => ts.isIdentifier(a) && label(a) === request);
    const { fn } = at >= 0 ? known.target(call.expression) : {};
    const parameter = fn?.parameters[at]?.name;
    if (!parameter || !ts.isIdentifier(parameter)) return false;
    return returnsOf(fn).some((given) => {
      given = ts.skipOuterExpressions(given);
      return readsBody(ts.isAwaitExpression(given) ? given.expression : given, label(parameter));
    });
  }

  function calledText(call) {
    const name = ts.skipOuterExpressions(call.expression);
    return ts.isIdentifier(name) ? label(name) : ts.isPropertyAccessExpression(name) ? label(name.name) : "";
  }

  // `items` for the `setItems` in `const [items, setItems] = useState(...)`.
  function reactState(callee) {
    if (!ts.isIdentifier(callee)) return null;
    const element = checker.getSymbolAtLocation(callee)?.valueDeclaration;
    if (!element || !ts.isBindingElement(element) || !ts.isArrayBindingPattern(element.parent)) return null;
    const pattern = element.parent;
    const made = pattern.parent.initializer;
    const isState = made && ts.isCallExpression(made) && /(^|\.)useState$/.test(made.expression.getText());
    const [value] = pattern.elements;
    return isState && pattern.elements[1] === element && ts.isBindingElement(value) && ts.isIdentifier(value.name)
      ? value.name
      : null;
  }

  // The same `items` where *callee* is a prop or parameter that another component gave its `setItems` for.
  function givenStates(callee, calls, seen = []) {
    const n = ts.skipOuterExpressions(callee);
    const isProp = ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression);
    const d = (isProp || ts.isIdentifier(n)) && symbolOf(isProp ? n.expression : n)?.valueDeclaration;
    const parameter = d && (ts.isBindingElement(d) && ts.isParameter(d.parent.parent) ? d.parent.parent : d);
    if (!parameter || !ts.isParameter(parameter) || seen.includes(parameter.parent)) return [];
    const fn = parameter.parent;
    const prop = isProp ? label(n.name) : d === parameter ? null : label(d.propertyName || d.name);
    const via = calls.find((c) => c.fn === fn);
    const found = new Set();
    for (const at of via ? [via.call] : known.usesOf(fn).map((use) => use.at)) {
      const given = ts.isJsxOpeningLikeElement(at)
        ? prop && at.attributes.properties.find((p) => ts.isJsxAttribute(p) && label(p.name) === prop)?.initializer
        : !prop && at.arguments?.[fn.parameters.indexOf(parameter)];
      const value = given && ts.isJsxExpression(given) ? given.expression : given;
      if (!value) continue;
      const state = reactState(value);
      for (const one of state ? [state] : givenStates(value, calls, [...seen, fn])) found.add(one);
    }
    return [...found];
  }

  // Whether *n* is a schema made with Zod: `z.object({ ... })`, or a name for one.
  function isRules(n, depth = 0) {
    while (ts.isCallExpression(n) || ts.isPropertyAccessExpression(n)) n = n.expression;
    if (!ts.isIdentifier(n) || depth > 5) return false;
    const line = checker
      .getSymbolAtLocation(n)
      ?.declarations?.map((d) => ts.findAncestor(d, ts.isImportDeclaration))[0];
    if (line && /^zod\b/.test(line.moduleSpecifier.text)) return true;
    const made = symbolOf(n)?.valueDeclaration;
    return Boolean(made && ts.isVariableDeclaration(made) && made.initializer && isRules(made.initializer, depth + 1));
  }

  // `schema.safeParse(value)` gives { data }, or why the value is not allowed.
  function onSafeParse(call, path) {
    const value = ["data", ...path];
    const holder = ts.findAncestor(call.parent, (n) => !isWrapper(n));
    if (!ts.isVariableDeclaration(holder)) return { path: value };
    return { text: "is checked", stored: [value, ["success"], ["error"]].flatMap((p) => bind(holder.name, p)) };
  }

  // ---- Stored data ----

  // The calls that read *table*, each with where in its result a changed part of a record is.
  function tableReads(table) {
    if (!reads) {
      reads = new Map();
      for (const source of code.ourSources()) {
        (function look(n) {
          const name = ts.isCallExpression(n) && calledText(n);
          const query = name && drizzle.queryOf(n);
          if (query && query.access === "read" && known.stored(n, name)) {
            for (const table of drizzle.tableNames(n))
              reads.set(table, [
                ...(reads.get(table) || []),
                { call: n, pathsOf: (path) => inQueryResult(n, query, table, path) },
              ]);
          }
          const isRead = name && !query && (READS_LIST.test(name) || READS_ONE.test(name));
          for (const { table } of (isRead && known.stored(n, name)) || []) {
            const pathsOf = (path) => [READS_LIST.test(name) ? ["[]", ...path] : path];
            reads.set(table, [...(reads.get(table) || []), { call: n, pathsOf }]);
          }
          ts.forEachChild(n, look);
        })(source);
      }
    }
    return reads.get(table) || [];
  }

  function inQueryResult(call, { chain }, table, path) {
    const name = calledText(call);
    if (name === "findFirst") return [path];
    if (name === "findMany") return [["[]", ...path]];
    if (name === "$count") return [];
    const select = chain.find((c) => /^select/.test(calledText(c)));
    const fields = select?.arguments[calledText(select) === "selectDistinctOn" ? 1 : 0];
    // Without fields, joined tables are kept apart under the names they have in the database.
    const isJoined = !fields && chain.some((c) => /Join(Lateral)?$/.test(calledText(c)));
    const own = isJoined && drizzle.storedName(call.arguments[0]);
    return given(fields, [table], own ? [own, ...path] : path).map((rest) => ["[]", ...rest]);
  }

  // "Item" for a field directly inside `new Schema({ ... })`, when the file registers that schema as Item.
  function modelOfField(field) {
    const made = field.parent.parent;
    if (!ts.isNewExpression(made) || !/(^|\.)Schema$/.test(made.expression.getText())) return null;
    const variable = ts.findAncestor(made, ts.isVariableDeclaration);
    const name = variable && variable.name.getText();
    const registered = new RegExp(`\\bmodel\\b[^;]*?\\(\\s*["'](\\w+)["']\\s*,\\s*${name}\\b`);
    return registered.exec(field.getSourceFile().text)?.[1] || null;
  }

  // "goals" for a field directly inside `goals: defineTable({ ... })`.
  function tableOfField(name) {
    const call = name.parent.parent?.parent;
    if (!ts.isPropertyAssignment(name.parent) || !call || !ts.isCallExpression(call)) return null;
    if (call.expression.getText() !== "defineTable") return null;
    const table = ts.findAncestor(call, ts.isPropertyAssignment);
    return table ? table.name.text : null;
  }

  // Convex builds document types in a way that loses the link to the schema, so match on the table instead.
  function schemaFieldUses(name) {
    const table = tableOfField(name);
    const uses = [];
    if (drizzle.isColumn(name.parent)) return drizzle.writtenTo(name.parent).flatMap((n) => [n, ...references(n)]);
    if (!table) return uses;
    for (const source of code.ourSources()) {
      if (!source.text.includes(label(name))) continue;
      (function look(n) {
        if (ts.isPropertyAccessExpression(n) && n.name.text === label(name)) {
          if (isDocumentOf(checker.getTypeAtLocation(n.expression), table, n)) uses.push(n.name);
        } else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
          const field = n.propertyName || n.name;
          if (field.text === label(name) && isDocumentOf(checker.getTypeAtLocation(n.parent), table, n))
            uses.push(field);
        } else if (ts.isCallExpression(n) && /(^|\.)db\.(insert|patch|replace)$/.test(n.expression.getText())) {
          const [first] = n.arguments;
          const value = n.arguments.at(-1);
          const isTable =
            first &&
            ((ts.isStringLiteralLike(first) && first.text === table) ||
              isIdOf(checker.getTypeAtLocation(first), table, n));
          if (isTable && ts.isObjectLiteralExpression(value)) {
            for (const p of value.properties) if (p.name?.text === label(name)) uses.push(p.name);
          }
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return uses;
  }

  function isDocumentOf(type, table, at) {
    return [checker.getNonNullableType(type)]
      .flatMap((t) => (t.isUnion() ? t.types : [t]))
      .some((t) => {
        const id = checker.getPropertyOfType(t, "_id");
        return id && isIdOf(checker.getTypeOfSymbolAtLocation(id, at), table, at);
      });
  }

  function isIdOf(type, table, at) {
    const tag = checker.getPropertyOfType(checker.getNonNullableType(type), "__tableName");
    const name = tag && checker.getTypeOfSymbolAtLocation(tag, at);
    return (
      Boolean(name) && (name.isUnion() ? name.types : [name]).some((t) => t.isStringLiteral() && t.value === table)
    );
  }

  // ---- Finding nodes ----

  function enclosingName(n) {
    for (let up = n.parent; up; up = up.parent) {
      if (ts.isFunctionLike(up) && functionName(up)) return label(functionName(up));
      if (ts.isVariableDeclaration(up) && ts.isSourceFile(up.parent.parent.parent)) return up.name.getText();
    }
    return null;
  }

  function isTopLevel(name) {
    return !ts.findAncestor(name.parent.parent, (n) => ts.isFunctionLike(n) || ts.isObjectLiteralExpression(n));
  }
}
