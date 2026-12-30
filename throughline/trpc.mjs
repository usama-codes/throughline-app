// tRPC: `api.post.create.useMutation()` in the browser runs `create: procedure.mutation(async () => ...)` on the server.
//
// Nothing names a route: the browser's object is typed after the router, so TypeScript knows which procedure is meant.
// trpc-types.mjs stands in for tRPC's own types and writes down the path on the way, which is read back here.

import { TEST_FILE } from "./links.mjs";
import { openLookup } from "./lookup.mjs";

// What react-query.mjs calls each function of tRPC, so that both read the same.
export const TRPC_KINDS = {
  Tl_AskQuery: "query",
  Tl_AskSuspense: "query",
  Tl_AskInfinite: "infinite",
  Tl_AskSuspenseInfinite: "infinite",
  Tl_AskMutation: "mutation",
  Tl_AskOptions: "made", // options for a hook, with the procedure as the function that asks
  Tl_MakeQuery: "made",
  Tl_MakeInfinite: "made",
  Tl_MakeMutation: "made",
  Tl_Ask: "ask", // asks right here: `caller.post.all()`, `utils.post.all.fetch()`
  Tl_AskHere: "ask",
  Tl_AskEarly: "ask",
  Tl_AskEarlyHere: "ask",
  Tl_AskAgain: "again",
  Tl_AskSet: "set",
  Tl_AskSetPages: "set",
  Tl_AskGet: "get",
  Tl_AskGetPages: "get",
  Tl_MakeKey: "key",
  Tl_MakeInfiniteKey: "key",
  Tl_MakePathKey: "key",
  Tl_KeyOf: "key",
  Tl_MakeFilter: "filter",
  Tl_MakeInfiniteFilter: "filter",
  Tl_MakePathFilter: "filter",
};
// The key says whether it is for one answer or for pages of answers.
const FOR_ONE = /^Tl_(AskQuery|AskSuspense|MakeQuery|MakeKey|MakeFilter|AskSet|AskGet)$/;
const FOR_PAGES = /Infinite|Pages/;
const BUILDS = /^Tl_(Builder|Root|Before)$/;
const MAX_HOPS = 30;

export function openTrpc(ts, code) {
  const { program, checker, label, siteOf } = code;
  const { declarationOf, functionOf } = openLookup(ts, checker);
  const isUsed = program.getSourceFiles().some((source) => /\/node_modules\/@trpc\//.test(source.fileName));
  const seen = new Map(); // call -> what it uses
  const chains = new Map(); // the call of `.query(...)` -> its procedure
  const byPath = new Map(); // root -> path -> procedure
  let all = null; // {uses, procedures}

  return { isUsed, useOf, procedureOf, madeAt, uses, procedures, isNext, isBuilding, inputTo, inRouter, runsAfter };

  function typeOf(n) {
    return checker.getTypeAtLocation(n);
  }

  function nameOf(type) {
    return type.symbol?.name || "";
  }

  // ---- Uses ----

  // For a call such as `api.post.all.useQuery(input, options)`:
  //   kind: as in TRPC_KINDS    path: "post.all"    root: the type of the router    type: "query", "infinite" or null
  //   input and options: the code given for each
  function useOf(n) {
    if (!isUsed || !n || !ts.isCallExpression(n)) return null;
    if (!seen.has(n)) seen.set(n, read(n));
    return seen.get(n);
  }

  function read(n) {
    const type = typeOf(n.expression);
    const name = nameOf(type);
    const kind = Object.hasOwn(TRPC_KINDS, name) ? TRPC_KINDS[name] : null;
    if (!kind) return null;
    // `getQueryKey(api.post.all, input)`
    const isGiven = name === "Tl_KeyOf";
    const at = placeOf(isGiven ? n.arguments[0] && typeOf(n.arguments[0]) : type);
    if (!at) return null;
    const args = isGiven ? n.arguments.slice(1) : n.arguments;
    const isBare = /^Tl_(AskMutation|MakeMutation|MakePath\w+)$/.test(name); // takes options only
    return {
      kind,
      ...at,
      type:
        isGiven || kind === "again" ? null : FOR_PAGES.test(name) ? "infinite" : FOR_ONE.test(name) ? "query" : null,
      isPair: /Suspense/.test(name), // gives [data, the rest]
      input: isBare ? null : args[0] || null,
      options: (isBare ? args[0] : args[1]) || null,
    };
  }

  function placeOf(type) {
    const at = type && type.objectFlags & ts.ObjectFlags.Reference && checker.getTypeArguments(type).at(-1);
    const path = at && checker.getPropertyOfType(at, "path");
    const root = at && checker.getPropertyOfType(at, "root");
    const text = path && checker.getTypeOfSymbol(path).value;
    return typeof text === "string" && root ? { path: text, root: checker.getTypeOfSymbol(root) } : null;
  }

  function gather() {
    if (all) return all;
    all = { uses: [], procedures: [] };
    if (!isUsed) return all;
    for (const source of code.ourSources()) {
      if (TEST_FILE.test(siteOf(source).file)) continue;
      (function look(n) {
        if (ts.isCallExpression(n)) {
          const use = useOf(n);
          if (use) all.uses.push({ at: n, ...use });
          else if (madeAt(n)) all.procedures.push(madeAt(n));
        }
        ts.forEachChild(n, look);
      })(source);
    }
    // Every router that is used knows the whole path of each of its procedures.
    for (const root of new Set(all.uses.map((use) => use.root))) nameAll(root, "");
    return all;
  }

  function nameAll(record, before, depth = 0) {
    if (depth > 8 || record.flags & ts.TypeFlags.Any) return;
    for (const field of checker.getPropertiesOfType(record)) {
      const path = before ? `${before}.${field.name}` : field.name;
      const made = chainOf(field);
      if (made) made.name = path;
      else if (field.declarations?.some((d) => code.isOurs(d.getSourceFile().fileName)))
        nameAll(recordOf(checker.getTypeOfSymbol(field)), path, depth + 1);
    }
  }

  // {at: the call, kind, path, ...}[]
  function uses() {
    return gather().uses;
  }

  // Every procedure of the repo.
  function procedures() {
    return gather().procedures;
  }

  // ---- Procedures ----

  // The procedure of a use: {name: "post.create", call: the call of `.mutation(...)`, fn: its function,
  // before: the functions of `.use(...)`, first to last, isChange}. Null when its code is not in the repo.
  function procedureOf({ root, path }) {
    if (!byPath.has(root)) byPath.set(root, new Map());
    const own = byPath.get(root);
    if (!own.has(path)) own.set(path, find(root, path));
    return own.get(path);
  }

  function find(root, path) {
    let type = root;
    let field = null;
    for (const name of path.split(".")) {
      field = type && checker.getPropertyOfType(recordOf(type), name);
      type = field && checker.getTypeOfSymbol(field);
    }
    const made = field && chainOf(field);
    return made ? Object.assign(made, { name: path }) : null;
  }

  // `{ post: postRouter }` for a router, whose own fields are its procedures too.
  function recordOf(type) {
    const def = checker.getPropertyOfType(type, "_def");
    const record = def && checker.getPropertyOfType(checker.getTypeOfSymbol(def), "record");
    return record ? checker.getTypeOfSymbol(record) : type;
  }

  // The procedure that a field of a router is, also when it is written somewhere else and only named here.
  function chainOf(field) {
    let d = field.declarations?.[0];
    for (let hops = 0; d && hops < MAX_HOPS; hops++) {
      if (ts.isExportAssignment(d)) d = d.expression;
      else if (ts.isShorthandPropertyAssignment(d)) d = shorthand(d);
      else if (ts.isPropertyAssignment(d) || ts.isVariableDeclaration(d)) d = d.initializer;
      else if (ts.isExpression(d)) {
        const n = ts.skipOuterExpressions(d);
        if (ts.isCallExpression(n)) return madeAt(n);
        d = declarationOf(ts.isPropertyAccessExpression(n) ? n.name : n);
      } else return null;
    }
    return null;
  }

  function shorthand(d) {
    let symbol = checker.getShorthandAssignmentValueSymbol(d);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  }

  // The procedure made by *n*, when that is the `.query(...)` or `.mutation(...)` at the end of its chain.
  function madeAt(n) {
    if (!isUsed || !ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return null;
    if (!chains.has(n)) {
      const isMade = nameOf(typeOf(n.expression)) === "Tl_Resolve";
      chains.set(n, isMade ? readChain(n) : null);
    }
    return chains.get(n);
  }

  function readChain(n) {
    const steps = [];
    collect(n.expression.expression, steps);
    const field = ts.findAncestor(n, (up) => ts.isPropertyAssignment(up) || ts.isVariableDeclaration(up));
    const router = field && ts.findAncestor(field.parent, ts.isVariableDeclaration);
    const owner = router && ts.isIdentifier(router.name) ? router.name.text.replace(/Router$/, "") : "";
    return {
      name: [owner, field && label(field.name)].filter(Boolean).join("."),
      call: n,
      fn: functionOf(n.arguments[0]),
      before: steps.flatMap((step) => (step.what === "use" ? beforeOf(step.given) : [])),
      schemas: steps.filter((step) => step.what === "input").map((step) => step.given),
      isChange: label(n.expression.name) === "mutation",
    };
  }

  // The `.use(...)` and `.input(...)` on the way to *n*, first to last, through the variables that hold a part.
  function collect(n, steps, hops = 0) {
    n = n && ts.skipOuterExpressions(n);
    if (!n || hops > MAX_HOPS) return;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      collect(n.expression.expression, steps, hops + 1);
      const what = label(n.expression.name);
      if (/concat$/.test(what)) collect(n.arguments[0], steps, hops + 1);
      else if (n.arguments[0]) steps.push({ what, given: n.arguments[0] });
    } else if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) {
      const d = declarationOf(ts.isIdentifier(n) ? n : n.name);
      if (d && (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d))) collect(d.initializer, steps, hops + 1);
    }
  }

  // The functions behind `isAuthed`, for `const isAuthed = t.middleware(fn)` and `isAuthed.unstable_pipe(fn)`.
  function beforeOf(n, hops = 0) {
    n = n && ts.skipOuterExpressions(n);
    if (!n || hops > MAX_HOPS) return [];
    if (ts.isIdentifier(n)) {
      const d = declarationOf(n);
      if (d && ts.isVariableDeclaration(d) && d.initializer) return beforeOf(d.initializer, hops + 1);
    }
    if (ts.isCallExpression(n)) {
      const owner = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : null;
      const isAdded = owner && nameOf(typeOf(owner)) === "Tl_Before";
      const own = n.arguments[0] ? beforeOf(n.arguments[0], hops + 1) : [];
      if (own.length) return isAdded ? [...beforeOf(owner, hops + 1), ...own] : own;
    }
    const fn = functionOf(n);
    if (!fn?.body) return [];
    // `limit(10)`, one of our own functions that makes one.
    const made = ts.isCallExpression(n) && !ts.isFunctionLike(fn.body) && !ts.isBlock(fn.body) ? fn.body : null;
    return [made ? functionOf(made) || fn : fn];
  }

  // ---- For Ripple ----

  // `next({ ctx })` in a function of `.use(...)`.
  function isNext(call) {
    return isUsed && nameOf(typeOf(call.expression)) === "Tl_Next";
  }

  // Whether *n* is something procedures are built from, such as `protectedProcedure`.
  function isBuilding(n) {
    return isUsed && BUILDS.test(nameOf(typeOf(n)));
  }

  // The functions that get what *fn* gives to `next`: the later checks and the procedures.
  function runsAfter(fn) {
    const after = procedures().flatMap(({ before, fn: last }) => {
      const at = before.indexOf(fn);
      return at < 0 ? [] : [...before.slice(at + 1), last];
    });
    return [...new Set(after)].filter(Boolean);
  }

  // The procedures that check what they are given with the schema in `.input(schema)`.
  function inputTo(call) {
    if (!isUsed || !ts.isPropertyAccessExpression(call.expression)) return [];
    if (label(call.expression.name) !== "input" || !isBuilding(call.expression.expression)) return [];
    return procedures().filter((made) => made.schemas.includes(call.arguments[0]));
  }

  // The procedure under *name* in the object that `router({ ... })` is given.
  function inRouter(call, name) {
    if (!isUsed || !name || !/^Tl_RouterOf$/.test(nameOf(typeOf(call).types?.[0] || typeOf(call)))) return null;
    const [record] = call.arguments;
    const field = record && checker.getPropertyOfType(typeOf(record), name);
    return field ? chainOf(field) : null;
  }
}
