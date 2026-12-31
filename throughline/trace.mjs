// Trace: follow what runs, in order, from a function to the network and the database.
//
// *facts* holds the network links, database steps and gaps found by links.mjs and database.mjs.

import { basename, dirname, full } from "./paths.mjs";
import { openServerActions } from "./server-actions.mjs";
import { openUses } from "./uses.mjs";

const MAX_STEPS = 200;
const MAX_GIVERS = 8; // more places than this that give a component its function are not listed one by one
const ENOUGH = 60; // and looking for them stops here
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;
const PAGE = /^(?:.*?\/)??(?:src\/)?app\/((?:.*\/)?)(page|layout)\.[jt]sx?$/;
const ROUTE = /(^|\/)app\/(.*\/)?route\.[jt]sx?$/;
const NOT_IN_ADDRESS = /^(\(.*\)$|@)/; // folders such as (chat) and @modal
const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE)$/;
// These hand back the function they are given instead of running it.
const KEEPS_FUNCTION = /^(useCallback|memo|forwardRef|cache|useEffectEvent)$/;
const RUNS_LATER = /^(setTimeout|setInterval|after|addEventListener)$/;
// These are known to run what they are given. Anything else outside the repo only likely does.
const RUNS_IT =
  /^(forEach|map|flatMap|filter|find|findIndex|some|every|reduce|sort|then|catch|finally|startTransition|flushSync|Promise|from|useMemo|\$?transaction)$/;
const HANDLER = /^(on[A-Z]|action$|formAction$)/;
const AFTER_SHOWN = /^(useEffect|useLayoutEffect)$/;
// Library hooks that take a server action, and what they give back that runs it.
const ACTION_STATE = /^(useActionState|useFormState)$/; // [state, run]
const SAFE_ACTION = /^use(Action|OptimisticAction|StateAction)$/; // next-safe-action: { execute, executeAsync }
const LOADS = /^(useSWR|useSWRImmutable|useSWRInfinite|preload)$/;
const LOADS_LATER = /^use(SWR|SWRImmutable|SWRInfinite|SWRMutation)$/;
// What a hook of React Query gives back that sends something.
const FROM_QUERY = /^(mutate|mutateAsync|refetch|fetchNextPage|fetchPreviousPage)$/;
const RUNS_ACTION = /^execute(Async)?$/;

// "/api/vote" for "app/(chat)/api/vote/route.ts"
function addressOf(routeFile) {
  const folders = routeFile.match(/(?:^|\/)app\/(.*\/)?route\./)[1] || "";
  return `/${folders
    .split("/")
    .filter((folder) => folder && !NOT_IN_ADDRESS.test(folder))
    .join("/")}`;
}

export function openTrace(ts, sys, code, facts) {
  const { program, checker, label, functionName, siteOf, isOurs, callAt } = code;
  const convexRefs = code.convexRefs();
  const serverActions = openServerActions(ts, code);
  const { swr, queries, trpc } = facts;

  const links = new Map(); // call -> the requests it sends
  for (const link of facts.links) {
    const call = callAt(link.site);
    // `useUpdateQuery("/users")` only prepares a request: it is sent where the hook inside it sends it.
    if (call && !queries.isOutside(link)) links.set(call, [...(links.get(call) || []), link]);
  }
  const database = new Map(); // "file:line:operation" -> the tables it uses
  for (const step of facts.database) {
    const key = `${step.site.file}:${step.site.line}:${step.op}`;
    database.set(key, [...(database.get(key) || []), step]);
  }
  const gaps = new Map(facts.gaps.map((gap) => [`${gap.site.file}:${gap.site.line}`, gap]));

  const running = new Set(); // functions being followed right now, to stop loops
  const known = new Map(); // function -> its steps, when they do not depend on what was passed in
  const needsAll = new Set(); // functions that run what they are given, so they are followed again for each use
  const giversOf = new Map(); // code that runs a parameter -> what can be given for it
  const { usesOf, attributesOf } = openUses(ts, code, { target, ourFiles });
  let loops = 0;
  let passed = new Map(); // parameter -> the function given for it, or the code that gives it; null: nothing is given
  let asked = new Set(); // parameters whose function was needed to follow the current function
  let below = new Set(); // parameters nobody on the way here filled in, so every place that gives them was looked up
  // What `target` learned on the way to its answer.
  let sure = true;
  let isHarmless = false; // it is known and none of our code: nothing, or a library's, such as the setter of `useState`
  let action = null; // the server action it is
  let captured = new Map(); // parameter -> what was given for it, where one of our functions made the function
  let skips = 0; // how many of its first parameters are already filled in, as after `save.bind(null, id)`
  let choices = null; // for `a ? b : c`: which to take, and the condition once one is met

  return {
    trace: (file, line) => traceFrom(startAt(file, line)),
    actions,
    serverCalls,
    reloads,
    passedIn,
    pages: () => [...pagesShowing()].map(([source, pages]) => [siteOf(source).file, pages]),
    // What ripple.mjs needs to know about calls, so that both follow the same connections.
    known: {
      target: (n, isNew, given) => withGiven(given, () => target(n, isNew)),
      targets: (n, given) => withGiven(given, () => targets(n)),
      isSafeAction: (action) => Boolean(safeAction(action)),
      isInBrowser: (n) => serverActions.isInBrowser(n.getSourceFile()),
      isServerFile: (n) => serverActions.marked(n.getSourceFile()) === "server",
      actionHook,
      loadedBy,
      mutationOf,
      givers: (call) => givers(call.expression).found,
      giversOf: (n) => givers(n).found,
      usesOf,
      refIn,
      exported,
      handlersOf,
      stored: storedAt,
      links: (call) => links.get(call),
      handler: (ref) => convexHandler(exportedValue(...ref.split("#"))),
    },
  };

  // ---- The answer ----

  function traceFrom(begin) {
    if (!begin) return { steps: [], left_out: 0, complete: true };
    const { steps, leftOut } = begun(begin);
    const start = step("start", `${nameOf(begin)} runs`, siteOf(nameNode(begin) || begin), { children: steps });
    const flat = [];
    const loaded = new Set();
    (function flatten({ children, weak, action, answer, ...rest }, depth) {
      if (answer && loaded.has(answer)) {
        // SWR keeps the answer under its key, so a second hook with the same key does not ask again.
        rest.title = rest.title
          .replace(/^Sends/, "Shares the answer to")
          .replace(/^queryFn runs$/, "Shares the answer")
          .replace(/^Runs (\S+) on the server$/, "Shares the answer of $1");
        children = [];
      } else if (answer) loaded.add(answer);
      if (flat.length < MAX_STEPS) flat.push({ depth, ...rest });
      if (flat.length < MAX_STEPS || children.length) for (const child of children) flatten(child, depth + 1);
    })(start, 0);
    return { steps: flat, left_out: leftOut, complete: flat.length < MAX_STEPS };
  }

  function step(kind, title, site, more = {}) {
    return { kind, title, site, to: null, confidence: "proven", reason: "", when: [], children: [], ...more };
  }

  // A trace starts at a function, or at an attribute such as `action={save}` that names a server action.
  function begun(begin) {
    if (!ts.isJsxAttribute(begin)) return follow(begin);
    const steps = targets(begin.initializer.expression).flatMap((t) => {
      if (t.passed) return fromGivers(begin);
      if (t.action) return [serverStep(t.action, begin, t.when)];
      return t.fn ? [into(t.fn, `${nameOf(t.fn)} runs`, begin, t.when, t.captured, t.sure)] : [];
    });
    return { steps, leftOut: 0 };
  }

  // `onClick={onDelete}` where `onDelete` is itself given to the component.
  function fromGivers(attribute) {
    const { found } = givers(attribute.initializer.expression);
    if (found.length > MAX_GIVERS) return [];
    return found.flatMap(({ target: t, given, when }) =>
      withOnly(given, () => {
        if (t.convex) return [convexStep(t.convex, siteOf(attribute), when)];
        if (t.action) return [serverStep(t.action, attribute, when)];
        return t.fn ? [into(t.fn, `${nameOf(t.fn)} runs`, attribute, when, t.captured, t.sure)] : [];
      }),
    );
  }

  // Whether what an attribute runs depends on more than one function's own code.
  function isOwnStart(attribute) {
    return targets(attribute.initializer.expression).some(
      (t) => t.action || (t.fn && t.captured.size && follow(t.fn, t.captured).usesGiven),
    );
  }

  // The steps inside one function. Calls that never reach the network or the database are only counted.
  // *all* is everything this use of the function gives it, needed only when the function runs some of it.
  function follow(fn, given = new Map(), all = null) {
    if (all && needsAll.has(fn)) return followWith(fn, new Map([...all, ...given]));
    const result = followWith(fn, given);
    if (!all || !fn.parameters.some((parameter) => result.below.has(parameter))) return result;
    needsAll.add(fn);
    return followWith(fn, new Map([...all, ...given]));
  }

  function followWith(fn, given) {
    const before = known.get(fn);
    // What a function does can depend on the functions it is given, so then the answer is not shared between calls.
    if (before && !(given.size && before.usesGiven) && ![...before.below].some((parameter) => passed.has(parameter))) {
      below = new Set([...below, ...before.below]);
      return before;
    }
    if (running.has(fn) || !fn.body) {
      loops += running.has(fn) ? 1 : 0;
      return { steps: [], leftOut: 0, below: new Set() };
    }
    const [loopsBefore, outer, askedBefore, belowBefore] = [loops, passed, asked, below];
    passed = new Map([...passed, ...given]);
    asked = new Set();
    below = new Set();
    running.add(fn);
    const found = [];
    let leftOut = 0;
    walk(fn.body, [], (s) => {
      // `handleSubmit(save)(event)` is two calls, but `save` runs once.
      const about = (t) => [t.title, place(t.site), t.to && place(t.to), ...t.when].join("\n");
      if (/^(call|gap)$/.test(s.kind) && found.some((t) => about(t) === about(s))) return;
      if (s.kind !== "call" || s.children.some((c) => !c.weak)) found.push(s);
      else leftOut += 1;
    });
    running.delete(fn);
    passed = outer;
    const isOwn = (parameter) => Boolean(ts.findAncestor(parameter, (n) => n === fn));
    const outside = [...asked].filter((parameter) => !isOwn(parameter) && !given.has(parameter));
    const usesGiven = asked.size > outside.length;
    asked = new Set([...askedBefore, ...outside]);
    const result = { steps: found, leftOut, usesGiven, below };
    below = new Set([...belowBefore, ...below]);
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
        const all = shown.fn && attributesOf(n, shown.fn);
        if (shown.fn) add(into(shown.fn, `${n.tagName.getText()} is shown`, n, when, undefined, true, all));
      }
      return;
    }
    ts.forEachChild(n, (child) => walk(child, when, add));
  }

  // *chosen*: what runs here, when the call runs a parameter and the places that give it were looked up.
  function call(n, when, add, chosen = null) {
    const inside = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : n.expression;
    if (!chosen && (inside !== n.expression || !ts.isIdentifier(inside))) walk(inside, when, add);
    const args = [...(n.arguments || [])];
    const name = calledName(n);
    const text = name ? label(name) : "";
    const at = siteOf(name || n);
    if (swr.kindOf(n) && swr.kindOf(n) !== "mutate") return hook(n, name || n, when, add);
    if (queries.isLoading(n)) return query(n, name || n, when, add);
    const kind = queries.kindOf(n);
    if (queries.isHook(n) || /^(options|made)$/.test(kind)) return; // Only prepares what is sent later.
    if (kind === "ask") {
      for (const arg of args) walk(arg, when, add);
      return add(procedureStep(trpc.useOf(n), name || n, when));
    }
    const known = { sent: links.get(n), stored: storedAt(n, text), ref: refIn(args) };
    const isFact = known.sent || known.stored || known.ref;
    const either = chosen ? [chosen] : isFact || ts.isNewExpression(n) ? [] : targets(n.expression);
    const callee = isFact ? {} : either[0] || target(n.expression, true);
    const all = callee.by && !callee.isGiven ? givers(n.expression, callee.by) : null;
    if (all?.found.length && all.found.length <= MAX_GIVERS) return runGiven(n, callee, all, when, add);
    const isRequest = either.some((t) => t.action) && serverActions.isInBrowser(n.getSourceFile());
    const asked = loadedBy(n, callee);
    if (asked) return loadAgain(n, asked, name || n, when, add);
    if (callee.query || kind === "send") return useOfQuery(n, callee, name || n, when, add);
    if (kind === "again") return queryAgain(n, name || n, when, add);

    // A function written in the call, or named in it, runs here unless one of our own functions decides when.
    for (const arg of args) {
      if (!chosen) walk(arg, when, add);
      if (callee.fn || isRequest || KEEPS_FUNCTION.test(text) || known.sent) continue;
      const named = ts.isIdentifier(arg) ? target(arg) : {};
      const given = ts.isFunctionLike(arg) ? arg : named.fn;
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
      } else if (named.action && serverActions.isInBrowser(n.getSourceFile())) {
        // `useActionState(save)` only prepares the call.
        if (certain) found(serverStep(named.action, arg, moment));
      } else found(into(given, `${label(arg)} runs`, arg, moment, named.captured));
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
    const gap = gaps.get(`${at.file}:${at.line}`);
    if (facts.drizzle.queryOf(n) || facts.drizzle.isClient(n)) {
      // Only the call that names a table is a step; the rest of the query says more about it.
      if (gap?.op === text) add(step("gap", "Not followed: " + gap.reason, at, { when }));
      return;
    }
    if (callee.convex) return add(convexStep(callee.convex, at, when));
    if (isRequest) {
      for (const t of either) if (t.action) add(serverStep(t.action, name || n, [...when, ...t.when]));
      return;
    }
    if (callee.fn) {
      let written = n.expression;
      while (ts.isParenthesizedExpression(written)) written = written.expression;
      if (written === callee.fn) return walk(written.body, when, add);
      const given = new Map(callee.captured);
      callee.fn.parameters.forEach((parameter, i) => {
        const { fn, action, captured } = args[i] ? target(args[i]) : {};
        if (fn) given.set(parameter, action ? args[i] : fn);
        if (fn) for (const [inner, value] of captured) given.set(inner, value);
        // A hook of our own can be given an address, or options with the function that loads the data.
        if (
          !fn &&
          args[i] &&
          (queries.isUsed || trpc.isUsed) &&
          (isOptions(args[i]) || queries.takesAddress(callee.fn))
        )
          given.set(parameter, args[i]);
      });
      const isSpread = args.some(ts.isSpreadElement);
      const everything = isSpread
        ? null
        : new Map(callee.fn.parameters.map((parameter, i) => [parameter, args[i] || null]));
      return add(into(callee.fn, `${text || nameOf(callee.fn)} runs`, name || n, when, given, callee.sure, everything));
    }
    if (gap) return add(step("gap", "Not followed: " + gap.reason, at, { when }));
    if (/^run(Query|Mutation|Action)$/.test(text)) {
      return add(step("gap", "Runs a Convex function whose name cannot be read from the code", at, { when }));
    }
    const isNothing = callee.isGiven ? callee.isHarmless : all?.isNothing;
    if (all?.found.length) {
      const title = `${callee.passed} is passed in from more than ${MAX_GIVERS} places, so what runs depends on the place`;
      add(step("gap", title, at, { when, weak: true }));
    } else if (callee.passed && !isNothing) {
      add(step("gap", `${callee.passed} is passed in, so what it runs is not known here`, at, { when, weak: true }));
    }
  }

  // A call to something the component or hook was given: one step for each function that can be there.
  function runGiven(n, callee, { found, unread }, when, add) {
    for (const arg of n.arguments || []) walk(arg, when, add);
    const at = siteOf(calledName(n) || n);
    for (const giver of found)
      withOnly(giver.given, () => call(n, [...when, ...giver.when], add, { ...giver.target, when: [] }));
    const title = `${callee.passed} is passed in, so what it runs is not known here`;
    for (const where of unread) add(step("gap", title, at, { when: [...when, where], weak: true }));
  }

  // `useSWR(key, fetcher)` runs the fetcher with the key.
  function hook(n, at, when, add) {
    for (const arg of n.arguments) walk(arg, when, add);
    if (!LOADS.test(swr.kindOf(n))) return;
    const condition = swr.conditionOf(n);
    const text = condition && `${condition.isNot ? "not: " : ""}${brief(condition.given)}`;
    for (const s of stepsOf(n, at, text ? [...when, text] : when)) add(s);
  }

  // What a hook does to get its data: the request it sends, or else whatever its fetcher does.
  function stepsOf(n, at, when, { isAgain = false, wanted } = {}) {
    const sent = swr.linksOf(n, wanted);
    if (sent.length)
      return sent.map((link) =>
        step("network", `Sends ${link.request}${isAgain ? " again" : ""}`, siteOf(at), {
          ...routeHandler(link.handler.file, link.handler.name),
          when,
          confidence: link.confidence,
          reason: link.reason,
          answer: isAgain ? null : `${link.request} ${swr.literalKey(n) || place(siteOf(n))}`,
        }),
      );
    const fetcher = swr.fetcherOf(n);
    const found = fetcher ? target(fetcher.given) : {};
    if (found.action && serverActions.isInBrowser(n.getSourceFile())) return [serverStep(found.action, at, when)];
    if (!found.fn || running.has(found.fn)) return [];
    const title = `${ts.isFunctionLike(fetcher.given) ? "the fetcher" : nameOf(found.fn)} runs${isAgain ? " again" : ""}`;
    return [into(found.fn, title, at, when, found.captured, fetcher.isSure)];
  }

  // ---- React Query ----

  // `useQuery({ queryFn })` runs that function, unless it is switched off.
  function query(n, at, when, add) {
    const [first, second] = n.arguments;
    const use = trpc.useOf(n);
    for (const options of use ? [use.options] : queryOptions(n)) {
      const enabled = optionOf(options, "enabled");
      if (enabled?.kind === ts.SyntaxKind.FalseKeyword) continue;
      const isAsked = enabled && enabled.kind !== ts.SyntaxKind.TrueKeyword && !ts.isFunctionLike(enabled);
      const moment = isAsked ? [...when, brief(enabled)] : when;
      if (use) {
        add(procedureStep(use, at, moment));
        continue;
      }
      const s = sentBy(options, "queryFn", "queryFn runs", at, moment);
      if (s) add({ ...s, answer: s.answer || literalKey(optionOf(options, "queryKey")) });
    }
    if (use) return;
    // `useQuery(key, fn)`, as before version 5.
    if (second && !isOptions(first)) {
      const t = target(second);
      if (t.fn) add(asks(t, `${nameOf(t.fn)} runs`, at, when));
    }
  }

  // The options of a hook, one for each query of `useQueries({ queries: [...] })`.
  function queryOptions(n) {
    const [first] = n.arguments;
    if (!first) return [];
    if (queries.kindOf(n) !== "queries") return [first];
    const list = optionOf(first, "queries");
    if (list && ts.isArrayLiteralExpression(list)) return [...list.elements];
    // `queries: ids.map((id) => ({ queryKey, queryFn }))`
    const each = list && ts.isCallExpression(list) && list.arguments[0];
    const made = each && ts.isFunctionLike(each) && returned(each);
    return made ? [made] : [];
  }

  function isOptions(n) {
    n = n && ts.skipOuterExpressions(n);
    return Boolean(n && ((ts.isObjectLiteralExpression(n) && n.properties.length) || trpc.useOf(n)?.kind === "made"));
  }

  // An object with options, or the call of tRPC that makes one.
  function hasOptions(object) {
    return object && !object.passed && (ts.isObjectLiteralExpression(object) || trpc.useOf(object));
  }

  // A procedure of tRPC runs on the server, after the checks it is built with.
  function procedureStep(use, at, when, isAgain = false) {
    const made = trpc.procedureOf(use);
    const site = siteOf(at);
    const title = `Runs ${use.path} on the server${isAgain ? " again" : ""}`;
    if (!made?.fn) return step("gap", `${title}, but its code was not found`, site, { when });
    const first = made.before.flatMap((fn) => follow(fn).steps.filter((s) => !s.weak));
    const { to, children } = inside(made.fn);
    return step("network", title, site, {
      to,
      children: [...first, ...children],
      when,
      answer: isAgain || /^(ask|mutation)$/.test(use.kind) || !isPlainText(use.input) ? null : answerOf(use),
    });
  }

  // Hooks that ask the same with the same input share one answer.
  function answerOf({ path, type, input }) {
    return `trpc ${path} ${type} ${input ? input.getText().replace(/\s+/g, "") : ""}`;
  }

  function isPlainText(n) {
    if (!n || ts.isLiteralExpression(n)) return true;
    return (
      ts.isObjectLiteralExpression(n) &&
      n.properties.every((p) => ts.isPropertyAssignment(p) && isPlainText(ts.skipOuterExpressions(p.initializer)))
    );
  }

  // The code given for a field of *options*, through variables, spreads and our own functions.
  function optionOf(options, name) {
    const [, value] = asking(() => {
      const object = valueOf(options);
      return hasOptions(object) ? field(object, name, (m) => m, 0) : null;
    });
    return value && !value.passed && !value.use && value.kind ? ts.skipOuterExpressions(value) : null;
  }

  // A function among *options*, with what it needs to be followed.
  function optionTarget(options, name) {
    const [learned, fn] = asking(() => {
      const object = valueOf(options);
      return object && !object.passed ? field(object, name, (m) => valueOf(m), 0) : null;
    });
    if (fn?.use) return fn;
    if (!fn || fn.passed || !fn.kind || !ts.isFunctionLike(fn) || !fn.body) return null;
    return { ...learned, fn, action: learned.action };
  }

  // The step of sending what `queryFn` or `mutationFn` sends.
  function sentBy(options, name, title, at, when) {
    const t = optionTarget(options, name);
    if (!t) return null;
    if (t.use) return procedureStep(t.use, at, when);
    if (t.action && serverActions.isInBrowser(options.getSourceFile())) return serverStep(t.action, at, when);
    // Where the address comes from whoever uses the hook, the request is told apart by that place.
    const given = queries.requestsOf(t.fn).filter((r) => r.isOutside);
    if (!given.length) return asks(t, title, at, when);
    const isHere = given.filter((r) => r.frames.some(({ fn, call }) => isGivenBy(fn, call, t.captured)));
    if (!isHere.length) {
      const reason = "the address is given by whoever uses this hook";
      return step("gap", `Not followed: ${reason}`, siteOf(at), { when, weak: true });
    }
    const children = isHere.map(({ link, site }) => requestStep(link, site, []));
    return step("call", title, siteOf(at), { to: siteOf(t.fn), children, when });
  }

  // A function that is there to send a request. When none is seen in it, a library we do not read may send it.
  function asks(t, title, at, when) {
    const s = into(t.fn, title, at, when, t.captured, t.sure);
    if (s.children.length || running.has(t.fn)) return s;
    const reason = "no request that can be read was found in this function";
    return { ...s, children: [step("gap", `Not followed: ${reason}`, s.to, { when: [] })] };
  }

  // Whether the parameters of *fn* are filled in by *call* right now.
  function isGivenBy(fn, call, own) {
    return Boolean(
      fn?.parameters.some((parameter) => {
        if (!own.has(parameter)) asked.add(parameter);
        const given = own.get(parameter) || passed.get(parameter);
        return given && call.arguments.includes(given);
      }),
    );
  }

  function requestStep(link, site, when, isAgain = false) {
    return step("network", `Sends ${link.request}${isAgain ? " again" : ""}`, site, {
      ...routeHandler(link.handler.file, link.handler.name),
      when,
      confidence: link.confidence,
      reason: link.reason,
    });
  }

  // For a call to `mutate`: the hook it comes from, with its options and what was filled in on the way.
  function mutationOf(n, callee = target(n.expression)) {
    const made = callee.query;
    if (!made || queries.kindOf(made.hook) !== "mutation") return null;
    const own = trpc.useOf(made.hook); // `api.post.create.useMutation(options)`
    if (own) {
      const find = (name) => own.options && withGiven(callee.captured, () => optionTarget(own.options, name));
      return { hook: made.hook, options: own.options, run: { use: own }, find };
    }
    if (!made.hook.arguments[0]) return null;
    const [options, more] = made.hook.arguments;
    const find = (name) => withGiven(callee.captured, () => optionTarget(options, name));
    const isFirst = !isOptions(options) && target(options).fn; // `useMutation(fn, options)`
    const run = isFirst ? target(options) : find("mutationFn");
    return { hook: made.hook, options, run, find: isFirst ? (name) => more && optionTarget(more, name) : find };
  }

  // `mutate(values, { onSuccess })`, or `refetch()`.
  function useOfQuery(n, callee, at, when, add) {
    for (const arg of n.arguments) walk(arg, when, add);
    const children = [];
    const inner = (s) => s && (s.kind !== "call" || s.children.some((c) => !c.weak)) && children.push(s);
    const made = callee.query;
    if (made && !/^mutate(Async)?$/.test(made.name)) return query(made.hook, at, when, add);
    const mutation = mutationOf(n, callee);
    if (!mutation) {
      const why = "which mutation this runs cannot be read from the code";
      return add(step("gap", `Not followed: ${why}`, siteOf(at), { when, weak: true }));
    }
    const here = n.arguments[1];
    withGiven(callee.captured, () => {
      const run = (t, name, moment) => t && inner(into(t.fn, `${name} runs`, at, moment, t.captured, t.sure));
      const then = (name, moment) => {
        run(mutation.find(name), name, moment);
        if (here) run(optionTarget(here, name), name, moment);
      };
      run(mutation.find("onMutate"), "onMutate", []);
      if (mutation.run?.use) inner(procedureStep(mutation.run.use, at, []));
      else if (isOptions(mutation.options)) inner(sentBy(mutation.options, "mutationFn", "mutationFn runs", at, []));
      else if (mutation.run?.fn) inner(asks(mutation.run, "mutationFn runs", at, []));
      then("onSuccess", []);
      then("onError", ["something fails"]);
      then("onSettled", []);
    });
    if (children.length)
      add(step("call", `${label(at)} runs the mutation`, siteOf(at), { to: siteOf(mutation.hook), children, when }));
  }

  // `invalidateQueries({ queryKey })`: every query with that key loads again, when something on the screen uses it.
  function queryAgain(n, at, when, add) {
    for (const arg of n.arguments) walk(arg, when, add);
    const { found, why, isOnlyMarked } = queries.loadedAgain(n);
    if (isOnlyMarked) return;
    const seen = new Set();
    const more = { confidence: "likely", reason: "only if something on the screen uses this data" };
    for (const { entry, requests } of found) {
      const steps = requests.map(({ link }) => requestStep(link, siteOf(at), when, true));
      if (entry.use) steps.push(procedureStep(entry.use, at, when, true));
      if (!steps.length && entry.fn && !running.has(entry.fn)) {
        const s = into(entry.fn, "queryFn runs again", at, when);
        if (s.children.some((c) => !c.weak)) steps.push(s);
      }
      for (const s of steps) {
        const key = `${s.title} ${s.to && place(s.to)}`;
        if (seen.has(key)) continue; // hooks with one key send one request
        seen.add(key);
        add({ ...s, ...more });
      }
    }
    if (why) add(step("gap", `Not followed: ${why}`, siteOf(at), { when }));
  }

  // A key that is all plain text, so that two hooks can be known to share one answer.
  function literalKey(key) {
    if (!key || !ts.isArrayLiteralExpression(key) || !key.elements.every(ts.isStringLiteralLike)) return null;
    return `query ${key.getText()}`;
  }

  // For a call to SWR's `mutate`, `setSize` or `trigger`: {hooks} it makes load, and whether it may be none of them.
  // Null for any other call.
  function loadedBy(n, callee = target(n.expression)) {
    const made = callee.swr;
    if (made && /^(mutate|setSize|trigger)$/.test(made.name) && LOADS_LATER.test(swr.kindOf(made.hook))) {
      const isOnlyShown = made.name === "mutate" && !swr.isLoadedAgain(n.arguments[1]);
      return { hooks: [made.hook], kind: made.name, isSure: true, isOnlyShown };
    }
    if (swr.mutator(n) !== "all") return null;
    const isOnlyShown = !swr.isLoadedAgain(n.arguments[2]);
    return { ...swr.hooksWith(n.arguments[0]), kind: "mutate", isAll: true, isSure: false, isOnlyShown };
  }

  function loadAgain(n, asked, at, when, add) {
    for (const arg of n.arguments) {
      walk(arg, when, add);
      const isPicking = asked.isPicked && arg === n.arguments[0];
      // `mutate(key, async (old) => { ... })` runs what it is given.
      if (ts.isFunctionLike(arg) && !isPicking && !running.has(arg)) {
        running.add(arg);
        walk(arg.body, when, add);
        running.delete(arg);
      }
    }
    if (asked.isOnlyShown) return;
    const isAgain = asked.kind !== "trigger";
    const steps = asked.hooks.flatMap((made) => stepsOf(made, at, when, { isAgain, wanted: asked.wanted }));
    const seen = new Set();
    for (const s of steps) {
      if (seen.has(s.title)) continue; // several hooks with one key send one request
      seen.add(s.title);
      add(asked.isSure ? s : { ...s, confidence: "likely", reason: "only if something on the screen uses this data" });
    }
    if (!asked.isAll || asked.hooks.length) return;
    const why = asked.isPicked
      ? "a function picks what is loaded again"
      : asked.isUnknown
        ? "what is loaded again cannot be read from the code"
        : `no useSWR call has the key ${asked.shown}, so nothing is loaded again`;
    add(step("gap", `Not followed: ${why}`, siteOf(at), { when }));
  }

  // Every call that makes SWR ask a route again.
  function reloads() {
    const found = [];
    for (const source of ourFiles()) {
      (function look(n) {
        const asked = (swr.mutator(n) || swr.isUntyped(n)) && loadedBy(n);
        if (asked?.kind === "mutate" && !asked.isOnlyShown)
          for (const link of asked.hooks.flatMap((hook) => swr.linksOf(hook, asked.wanted)))
            found.push({ site: siteOf(calledName(n) || n), handler: link.handler, confidence: "likely" });
        ts.forEachChild(n, look);
      })(source);
    }
    return [...new Map(found.map((x) => [JSON.stringify([x.site, x.handler]), x])).values()];
  }

  function into(fn, title, at, when, given, isSure = true, all = null) {
    const confidence = isSure ? "proven" : "likely";
    return step("call", title, siteOf(at), { ...inside(fn, given, all), when, confidence });
  }

  function inside(fn, given, all) {
    return fn ? { to: siteOf(fn), children: follow(fn, given, all).steps } : {};
  }

  // A call from the browser to a function marked "use server".
  function serverStep(action, at, when) {
    const site = siteOf(at);
    if (action.fn) return step("network", "Runs this function on the server", site, { ...inside(action.fn), when });
    const handler = routeHandler(action.file, action.name);
    if (!handler.to)
      return step("gap", `Runs ${action.shown} on the server, but its code was not found`, site, { when });
    const first = safeAction(action)?.flatMap((fn) => follow(fn).steps.filter((s) => !s.weak)) || [];
    const children = [...first, ...handler.children];
    return step("network", `Runs ${action.shown} on the server`, site, { to: handler.to, children, when, action });
  }

  // For `client.use(checkUser).action(async () => ...)` of next-safe-action: what runs before the action itself, first
  // to last. Null for any other action.
  function safeAction({ file, name }) {
    const call = file && wrapping(file, name);
    if (!call || !ts.isPropertyAccessExpression(call.expression)) return null;
    if (!/^(action|stateAction)$/.test(label(call.expression.name))) return null;
    const before = [];
    let n = call.expression.expression;
    for (let hops = 0; n && hops < 30; hops++) {
      n = ts.skipOuterExpressions(n);
      if (ts.isIdentifier(n)) {
        const d = symbolOf(n)?.valueDeclaration;
        n = d && ts.isVariableDeclaration(d) ? d.initializer : null;
      } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const { fn } = label(n.expression.name) === "use" ? target(n.arguments[0]) : {};
        if (fn) before.unshift(fn);
        n = n.expression.expression;
      } else n = null;
    }
    return before;
  }

  // Every place in the browser's code that runs a server action. Where one of our own hooks makes the call, that is the
  // line that runs what the hook gave back.
  function serverCalls() {
    const direct = new Map(); // place -> { site, action }
    const indirect = [];
    const note = (found, at, { file, name }) => found.push({ site: siteOf(at), action: { file, name } });
    for (const source of ourFiles()) {
      (function look(n) {
        const isEvent = ts.isJsxAttribute(n) && HANDLER.test(n.name.getText()) && n.initializer?.expression;
        const isCall = ts.isCallExpression(n) && serverActions.isInBrowser(source);
        for (const t of isEvent ? targets(n.initializer.expression) : isCall ? targets(n.expression) : []) {
          const found = [];
          if (t.action?.file) note(found, isEvent ? n : calledName(n) || n, t.action);
          for (const f of found) direct.set(`${place(f.site)} ${f.action.file} ${f.action.name}`, f);
          if (t.action || !t.fn || !t.captured.size) continue;
          (function dig(steps) {
            for (const s of steps) {
              if (s.action) indirect.push({ inner: s, site: siteOf(isEvent ? n : calledName(n) || n) });
              dig(s.children);
            }
          })(follow(t.fn, t.captured).steps);
        }
        ts.forEachChild(n, look);
      })(source);
    }
    for (const { inner, site } of indirect) {
      const { file, name } = inner.action;
      if (!direct.has(`${place(inner.site)} ${file} ${name}`))
        direct.set(`${place(site)} ${file} ${name}`, { site, action: { file, name } });
    }
    return [...direct.values()];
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

  // {fn} for one of our functions, {convex} for a Convex function, {passed} for a parameter nobody filled in. A function
  // also comes with the server {action} it is, and what it {captured}.
  function target(n, isNew = false) {
    const [learned, found] = asking(() => named(n, isNew));
    return { ...found, ...learned, action: found.fn ? learned.action : null };
  }

  // The answer of *ask*, with what was learned on the way to it.
  function asking(ask) {
    const outer = [sure, action, captured, skips, isHarmless];
    [sure, action, captured, skips, isHarmless] = [true, null, new Map(), 0, false];
    const found = ask();
    const learned = { sure, action, captured, skips, isHarmless };
    [sure, action, captured, skips, isHarmless] = outer;
    return [learned, found];
  }

  // The same for `isNew ? create : update`: one answer for each, with the condition.
  function targets(n) {
    choices = { take: 0, condition: null };
    const first = target(n);
    const { condition } = choices;
    choices = condition && { take: 1, condition: null };
    const found = condition ? [first, target(n)] : [first];
    choices = null;
    return found.map((t, i) => ({ ...t, when: condition ? [i ? `not: ${condition}` : condition] : [] }));
  }

  function withGiven(given, ask) {
    if (!given?.size) return ask();
    const outer = passed;
    passed = new Map([...passed, ...given]);
    const found = ask();
    passed = outer;
    return found;
  }

  // Only what *given* says is filled in, for code that is read away from the place it runs.
  function withOnly(given, ask) {
    const outer = passed;
    passed = given;
    const found = ask();
    passed = outer;
    return found;
  }

  // ---- Functions given to a component or hook ----

  // What *n* can be when it is given to the component or hook around it. Every place that uses that one is looked up,
  // and where such a place only hands on what it was given itself, the places that use it in turn.
  // {found}: one for each different function. {unread}: the places that give something that cannot be read.
  // {isNothing}: every place was read, and none gives code of ours.
  function givers(n, parameter = null) {
    const outer = [asked, choices];
    choices = null;
    const own = giversOf.get(n)?.by || withOnly(new Map(), () => target(n)).by;
    const by = parameter || own;
    if (by) below.add(by);
    if (by === own && giversOf.has(n)) {
      [asked, choices] = outer;
      return giversOf.get(n);
    }
    const found = new Map();
    const unread = new Set();
    let isUsed = false;
    const look = (parameter, filled, trail, near = null) => {
      for (const use of usesOf(parameter.parent)) {
        // A component that shows itself only hands on what it was given.
        if (found.size > ENOUGH || ts.findAncestor(use.at, (up) => up === parameter.parent)) continue;
        const given = new Map([...filled, ...use.given]);
        isUsed = true;
        for (const t of withOnly(given, () => targets(n))) {
          const key = t.fn || t.convex || (t.swr || t.query)?.hook;
          if (t.passed && !t.isGiven && !trail.includes(t.by)) look(t.by, given, [...trail, t.by], near || use.at);
          else if (key)
            !isEmpty(t.fn) && !found.has(key) && found.set(key, { target: t, given, at: [near || use.at, use.at] });
          else if (!t.isHarmless) unread.add(usedIn(use.at));
        }
      }
    };
    if (by) look(by, by === own ? new Map() : passed, [by]);
    [asked, choices] = outer;
    // Told apart by the component that hands it over, else by the one it comes from, else by the line.
    const places = [...found.values()].map(({ at: [near, far] }) => [usedIn(near), usedIn(far), siteOf(far).line]);
    const isOnly = (i, k) => places.every((other, j) => j === i || other[k] !== places[i][k]);
    const all = [...found.values()].map((giver, i) => {
      const [near, far, line] = places[i];
      const where = isOnly(i, 0) ? near : isOnly(i, 1) ? far : `${far} (line ${line})`;
      return { ...giver, when: found.size > 1 ? [where, ...giver.target.when] : [] };
    });
    const isNothing = isUsed && !all.length && !unread.size;
    const result = { found: all, unread: [...unread], isNothing, by };
    if (by === own) giversOf.set(n, result);
    return result;
  }

  function usedIn(n) {
    return `used in ${componentOf(n) || basename(siteOf(n).file)}`;
  }

  function isEmpty(fn) {
    return Boolean(fn?.body && ts.isBlock(fn.body) && !fn.body.statements.length);
  }

  // Every call to something a component or hook was given, with each function that can be there.
  function passedIn() {
    const rows = [];
    for (const source of ourFiles()) {
      (function look(n) {
        if (ts.isCallExpression(n) && target(n.expression).by)
          for (const { target: t } of givers(n.expression).found)
            if (t.fn)
              rows.push({
                site: siteOf(calledName(n) || n),
                name: n.expression.getText(),
                runs: siteOf(nameNode(t.fn) || t.fn),
              });
        ts.forEachChild(n, look);
      })(source);
    }
    return rows;
  }

  function named(n, isNew) {
    const value = valueOf(n);
    if (!value) return {};
    if (value.passed || value.swr || value.query) return value;
    if (ts.isClassLike(value)) {
      const maker = isNew && value.members.find((m) => ts.isConstructorDeclaration(m) && m.body);
      return maker ? { fn: maker, sure } : {};
    }
    if (ts.isFunctionLike(value) && value.body && isOurs(value.getSourceFile().fileName)) return { fn: value, sure };
    if (ts.isCallExpression(value) && /^use(Mutation|Action)$/.test(label(calledName(value) || value))) {
      const ref = refIn(value.arguments);
      if (ref) return { convex: ref };
    }
    isHarmless ||= ts.isCallExpression(value);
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
    if (ts.isFunctionLike(n) && serverActions.isInline(n)) action ??= { fn: n };
    if (ts.isFunctionLike(n) || ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n) || ts.isClassLike(n))
      return n;
    if (ts.isJsxAttributes(n)) return n;
    if (ts.isConditionalExpression(n) && choices) {
      choices.condition = brief(n.condition);
      return next(choices.take ? n.whenFalse : n.whenTrue);
    }
    if (ts.isBinaryExpression(n)) {
      // What is called is the last part of `canEdit && save`, and either part of `onSave ?? save`.
      const isAnd = n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      const isOr = [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind);
      return (isOr && next(n.left)) || (isAnd || isOr ? next(n.right) : null);
    }
    if (ts.isIdentifier(n)) return declared(symbolOf(n), next, depth);
    if (ts.isPropertyAccessExpression(n)) {
      const owner = next(n.expression);
      if (owner && !owner.passed) {
        const found = field(owner, n.name.text, next, depth);
        if (found) return found;
        if (ts.isJsxAttributes(owner)) return unread(n.getText(), owner, n.name.text);
      }
      const found = declared(symbolOf(n.name), next, depth);
      if (found) return found;
      // `options.onDone()`: only for a field that our own types name, or every `items.map()` would be looked up.
      const isOwn =
        owner?.isWhole && (owner.passed === "props" || owner.isRest || isOurs(fileOf(symbolOf(n.name)) || ""));
      return isOwn ? { ...owner, passed: n.getText(), isWhole: false } : null;
    }
    if (!ts.isCallExpression(n)) return null;

    if (swr.kindOf(n) || queries.isHook(n) || trpc.useOf(n)) return n;
    if (queries.kindOf(n) === "options") return next(n.arguments[0]);
    const name = calledName(n);
    const text = name ? label(name) : "";
    if (KEEPS_FUNCTION.test(text)) return next(n.arguments[0]);
    if (text === "useContext" || text === "use") return next(provided(n.arguments[0]));
    if (text === "withOptimisticUpdate") return next(n.expression.expression);
    if (refIn(n.arguments)) return n;
    if (text === "useMemo") return next(returned(n.arguments[0]));
    if (text === "bind" && ts.isPropertyAccessExpression(n.expression)) {
      const bound = next(n.expression.expression);
      if (action) {
        skips += Math.max(0, n.arguments.length - 1);
        return bound;
      }
    }
    const later = loadedLater(n);
    if (later) return declared(later, next, depth);
    const before = [action, sure]; // Calling an action gives its answer, not the action.
    sure = true;
    const fn = next(n.expression);
    const isMade = !sure; // by an outside helper, as in `const useStore = create((set) => ({ ... }))`
    [action, sure] = [before[0], before[1] && sure];
    const [first] = n.arguments;
    if (fn && !fn.passed && ts.isFunctionLike(fn) && fn.body && isOurs(fn.getSourceFile().fileName)) {
      if (isMade && isSelector(first)) {
        captured.set(first.parameters[0], returned(fn));
        return next(first.body);
      }
      fn.parameters.forEach((parameter, i) => n.arguments[i] && captured.set(parameter, n.arguments[i]));
      return next(returned(fn));
    }
    // An outside helper given a function, such as debounce(save) or handleSubmit(save), most likely hands back that function.
    if (isSelector(first)) return null;
    const isNamed = first && (ts.isIdentifier(first) || ts.isCallExpression(first));
    const given = first && (ts.isFunctionLike(first) ? first : isNamed && next(first));
    if (given && !given.passed && ts.isFunctionLike(given)) {
      sure = false;
      return given;
    }
    return n;
  }

  // `(state) => state.save` picks something out of what it is given.
  function isSelector(n) {
    if (!n || !ts.isArrowFunction(n) || n.parameters.length !== 1 || !ts.isPropertyAccessExpression(n.body))
      return false;
    let root = n.body;
    while (ts.isPropertyAccessExpression(root)) root = root.expression;
    return ts.isIdentifier(root) && root.text === n.parameters[0].name.getText();
  }

  function declared(symbol, next, depth) {
    const declarations = symbol?.declarations || [];
    const d = declarations.find((x) => x.body) || symbol?.valueDeclaration || declarations[0];
    isHarmless ||= !d || !isOurs(d.getSourceFile().fileName);
    if (!d) return null;
    action ??= serverActions.of(d);
    // `Menu.Item = Item`
    if (ts.isPropertyAccessExpression(d) && ts.isBinaryExpression(d.parent)) return next(d.parent.right);
    if (ts.isFunctionLike(d)) return d.body ? next(d) : null;
    if (ts.isClassLike(d)) return d;
    if (ts.isExportAssignment(d)) return next(d.expression);
    if (ts.isShorthandPropertyAssignment(d))
      return declared(unalias(checker.getShorthandAssignmentValueSymbol(d)), next, depth);
    if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d))
      return next(d.initializer);
    if (ts.isParameter(d)) return givenFor(d, next) || unfilled(d, d);
    if (ts.isBindingElement(d)) {
      const holder = d.parent.parent;
      if (ts.isParameter(holder)) {
        const all = givenFor(holder, next);
        if (!all) return unfilled(holder, d);
        const isWhole = Boolean(d.dotDotDotToken);
        if (all.passed) return { ...all, passed: label(d.name), isWhole, isRest: isWhole };
        return pick(all, d, next, depth) || unread(label(d.name), all, label(d.propertyName || d.name));
      }
      const prepared = ts.isVariableDeclaration(holder) && preparedAction(d, holder.initializer);
      if (prepared) {
        if (ts.isArrayBindingPattern(d.parent)) skips += 1; // React gives the last state first
        return next(prepared);
      }
      const from = ts.isBindingElement(holder) ? declaredBinding(holder, next, depth) : next(holder.initializer);
      return from && !from.passed ? pick(from, d, next, depth) : from;
    }
    return null;
  }

  function givenFor(parameter, next) {
    if (captured.has(parameter)) return next(captured.get(parameter));
    asked.add(parameter);
    return passed.get(parameter) ? next(passed.get(parameter)) : null;
  }

  // A parameter, or a part *d* of it, that nothing readable was found for. *isGiven*: what it gets here is known, or
  // known to be nothing. Otherwise *by* is the parameter to look up. *isWhole*: it holds all that is given.
  function unfilled(parameter, d) {
    const isGiven = captured.has(parameter) || passed.has(parameter);
    isHarmless ||= passed.has(parameter) && !passed.get(parameter);
    const isRest = Boolean(d.dotDotDotToken);
    return { passed: label(d.name), by: parameter, isGiven, isRest, isWhole: d === parameter || isRest };
  }

  // The field *name* of *object*, which was given but holds nothing readable there.
  function unread(shown, object, name) {
    isHarmless ||= !mayHave(object, name);
    return { passed: shown, isGiven: true };
  }

  // Whether an object can have this field. A plain no needs everything that is spread into it to be readable.
  function mayHave(object, name) {
    if (!ts.isObjectLiteralExpression(object) && !ts.isJsxAttributes(object)) return true;
    return object.properties.some((p) => {
      if (p.name) return label(p.name) === name;
      const spread = valueOf(p.expression);
      return !spread || spread.passed || mayHave(spread, name);
    });
  }

  function fileOf(symbol) {
    return symbol?.declarations?.[0].getSourceFile().fileName;
  }

  // What `dynamic(() => import("./Card"))` or `lazy(() => import("./cards").then((m) => m.Card))` stands for.
  function loadedLater(n) {
    const [load] = n.arguments;
    if (!load || !ts.isArrowFunction(load) || ts.isBlock(load.body)) return null;
    let [loading, name] = [load.body, "default"];
    if (ts.isCallExpression(loading) && calledName(loading)?.text === "then") {
      const picked = returned(loading.arguments[0]);
      if (!picked || !ts.isPropertyAccessExpression(picked)) return null;
      [loading, name] = [loading.expression.expression, picked.name.text];
    }
    if (!ts.isCallExpression(loading) || loading.expression.kind !== ts.SyntaxKind.ImportKeyword) return null;
    const module = checker.getSymbolAtLocation(loading.arguments[0]);
    return unalias(module && checker.getExportsOfModule(module).find((s) => s.name === name)) || null;
  }

  // The action in `const [state, run] = useActionState(save, ...)` or `const { execute } = useAction(save)`.
  function preparedAction(element, made) {
    const kind = made && ts.isCallExpression(made) && actionHook(made);
    if (!kind) return null;
    const isRun = ts.isArrayBindingPattern(element.parent)
      ? kind === "state" && element.parent.elements.indexOf(element) === 1
      : kind === "safe" && RUNS_ACTION.test(label(element.propertyName || element.name));
    return isRun ? made.arguments[0] : null;
  }

  // Whether *call* is React's `useActionState` ("state") or `useAction` of next-safe-action ("safe").
  function actionHook(call) {
    const name = calledName(call);
    const kind =
      name &&
      call.arguments.length &&
      (ACTION_STATE.test(label(name)) ? "state" : SAFE_ACTION.test(label(name)) && "safe");
    if (!kind || refIn(call.arguments)) return null;
    const own = symbolOf(name)?.declarations?.find((d) => !ts.isImportSpecifier(d));
    return own && isOurs(own.getSourceFile().fileName) ? null : kind;
  }

  function declaredBinding(element, next, depth) {
    const holder = element.parent.parent;
    if (!ts.isVariableDeclaration(holder)) return null;
    const from = next(holder.initializer);
    return from && !from.passed ? pick(from, element, next, depth) : null;
  }

  // The part of an object or list that `{ save }` or `[, save]` takes out.
  function pick(from, element, next, depth) {
    isHarmless ||= ts.isCallExpression(from);
    if (element.dotDotDotToken && ts.isObjectBindingPattern(element.parent)) return from;
    if (ts.isArrayBindingPattern(element.parent)) {
      return ts.isArrayLiteralExpression(from) ? next(from.elements[element.parent.elements.indexOf(element)]) : null;
    }
    return field(from, label(element.propertyName || element.name), next, depth);
  }

  function field(object, name, next, depth) {
    if (swr.kindOf(object)) return { swr: { hook: object, name } };
    if (queries.isHook(object)) return FROM_QUERY.test(name) ? { query: { hook: object, name } } : null;
    const use = trpc.useOf(object);
    if (use?.kind === "made" && /^(queryFn|mutationFn)$/.test(name)) return { use };
    if (use) {
      const options = use.options && next(use.options);
      return options && !options.passed ? field(options, name, next, depth) : null;
    }
    if (!ts.isObjectLiteralExpression(object) && !ts.isJsxAttributes(object)) return null;
    let handedOn = null; // `<Button {...props} />`, unless the tag has the attribute itself
    for (const p of [...object.properties].reverse()) {
      if (ts.isSpreadAssignment(p) || ts.isJsxSpreadAttribute(p)) {
        const spread = next(p.expression);
        const found = spread && !spread.passed && field(spread, name, next, depth);
        if (found) return found;
        if (ts.isJsxSpreadAttribute(p) && spread?.by && !spread.isGiven) handedOn ??= spread;
      } else if (ts.isJsxAttribute(p)) {
        if (label(p.name) === name) return next(p.initializer?.expression || p.initializer);
      } else if (p.name && label(p.name) === name) {
        if (ts.isPropertyAssignment(p)) return next(p.initializer);
        if (ts.isShorthandPropertyAssignment(p))
          return declared(unalias(checker.getShorthandAssignmentValueSymbol(p)), next, depth);
        return p;
      }
    }
    return handedOn && { ...handedOn, passed: name, isWhole: false };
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
    let attribute = null;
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
      if (isEvent(n) && lineOf(n.getStart(source)) === line && (isOwnStart(n) || isHandedOn(n))) attribute ??= n;
      ts.forEachChild(n, look);
    })(source);
    return (
      begins ||
      attribute ||
      around ||
      (statement && convexHandler(statement.declarationList.declarations[0].initializer)) ||
      null
    );
  }

  // `onClick={onDelete}` where some place is known to give `onDelete`.
  function isHandedOn(attribute) {
    const given = attribute.initializer.expression;
    return Boolean(target(given).by) && givers(given).found.length > 0;
  }

  function isEvent(n) {
    return ts.isJsxAttribute(n) && HANDLER.test(n.name.getText()) && Boolean(n.initializer?.expression);
  }

  // What people do on screen, pages opening, and server code that nothing on screen reaches.
  function actions() {
    const found = new Map(); // function -> action
    const pages = pagesShowing();
    const handedOn = [];
    const add = (fn, about, shownIn) => {
      if (!fn || found.has(fn)) return;
      const reaches = [...reachedFrom(begun(fn).steps)];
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
        if (isEvent(n)) {
          const begin = isOwnStart(n) ? n : target(n.initializer.expression).fn;
          const about = {
            name: "",
            label: labelOf(n.parent.parent),
            trigger: n.name.getText(),
            component: componentOf(n),
          };
          const actions = begin === n ? targets(n.initializer.expression).map((t) => t.action?.shown) : [];
          const name = actions.filter(Boolean).join(" or ");
          // What another component gives, unless what it gives is already listed there.
          if (!begin && isHandedOn(n))
            handedOn.push(() => {
              const { found: all } = givers(n.initializer.expression);
              if (all.some(({ target: t }) => !found.has(t.fn))) add(n, { ...about, name: nameOf(n) }, source);
            });
          if (begin) add(begin, { ...about, name: name || nameOf(begin) }, source);
        }
        ts.forEachChild(n, look);
      })(source);
    }
    for (const add of handedOn) add();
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
    for (const begin of found.keys()) reachedFrom(begun(begin).steps, seen);
    for (const source of ourFiles()) {
      const file = siteOf(source).file;
      const inConvex = isConvexFile(file);
      if (!inConvex && !ROUTE.test(file)) continue;
      for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(source) || source.symbol)) {
        const value = exportedValue(file, symbol.name);
        const fn = inConvex ? convexHandler(value) : HTTP_METHOD.test(symbol.name) && exported(file, symbol.name);
        if (!fn || !ts.isFunctionLike(fn) || seen.has(place(siteOf(fn)))) continue;
        const module = basename(file).replace(/\.[jt]sx?$/, "");
        const name = inConvex ? `${module}.${symbol.name}` : `${symbol.name} ${addressOf(file)}`;
        add(fn, { name, label: "", trigger: "server", component: "" });
      }
    }
    for (const { name, fn } of trpc.procedures())
      if (fn && !seen.has(place(siteOf(fn)))) add(fn, { name, label: "", trigger: "server", component: "" });
    for (const { file, name } of serverActions.all()) {
      const fn = exported(file, name);
      if (fn && !seen.has(place(siteOf(fn)))) add(fn, { name, label: "", trigger: "server", component: "" });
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
    })(begun(fn).steps, runsOnServer(start) ? start : "");
    return [...servers].map(([file, tables]) => ({
      file,
      tables: [...tables].map(([name, changes]) => ({ name, changes })),
    }));
  }

  function isConvexFile(file) {
    return sys.directoryExists(full(dirname(file) + "/_generated"));
  }

  function runsOnServer(file) {
    const source = program.getSourceFile(full(file));
    if (trpc.procedures().some((made) => siteOf(made.call).file === file)) return true;
    return ROUTE.test(file) || isConvexFile(file) || Boolean(source && serverActions.marked(source) === "server");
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
        for (const from of serverActions.importsOf(source)) if (!PAGE.test(siteOf(from).file)) seen.add(from);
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

  // The same, with every function given to the wrapper: which one answers is up to the wrapper.
  function handlersOf(file, name) {
    const given = wrapping(file, name)?.arguments.map((arg) => target(arg).fn) || [];
    return [...new Set([exported(file, name), ...given])].filter(Boolean);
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
    if (ts.isJsxAttribute(fn)) return null;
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
    const attribute = ts.findAncestor(fn, ts.isJsxAttribute); // the attribute itself, when a trace starts there
    if (attribute) return `${attribute.name.getText()} on ${attribute.parent.parent.tagName.getText()}`;
    return "This function";
  }

  function brief(n) {
    const text = n.getText().replace(/\s+/g, " ");
    return text.length > 70 ? text.slice(0, 69) + "…" : text;
  }
}
