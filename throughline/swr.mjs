// SWR: `useSWR("/api/user", fetcher)` loads data for the screen, and `mutate("/api/user")` loads it again.
//
// The hook runs the fetcher with the key, so for finding links it is one more call to the fetcher. Like Drizzle, SWR's
// own types are not in a repo that is read without node_modules, so a small version is added here.

import { TEST_FILE } from "./links.mjs";

const PACKAGE = "node_modules/swr";
const LOADS = /^(useSWR|useSWRImmutable|useSWRInfinite|preload)$/;
const HOLE = "\0";
// These hand back the function they are given.
const KEEPS_FUNCTION = /^(useCallback|cache|useEffectEvent)$/;

// path -> text of each file to add, or nothing when the repo does not use SWR.
export function swrTypes(files) {
  const isUsed = Object.entries(files).some(
    ([file, text]) => /\.[cm]?[jt]sx?$/.test(file) && /["']swr(\/\w+)?["']/.test(text),
  );
  if (!isUsed) return {};
  return {
    [`${PACKAGE}/package.json`]: JSON.stringify({
      name: "swr",
      types: "index.d.ts",
      exports: { ".": "./index.d.ts", "./*": "./*/index.d.ts" },
    }),
    [`${PACKAGE}/index.d.ts`]: TYPES,
    [`${PACKAGE}/_internal/index.d.ts`]: `export * from "..";\n`,
    [`${PACKAGE}/immutable/index.d.ts`]: IMMUTABLE,
    [`${PACKAGE}/infinite/index.d.ts`]: INFINITE,
    [`${PACKAGE}/mutation/index.d.ts`]: MUTATION,
  };
}

export function openSwr(ts, code, values) {
  const { program, checker, label } = code;
  const isUsed = program.getSourceFiles().some((source) => isSwr(source.fileName));
  const known = new Map(); // hook call -> the patterns of its keys
  let found = null; // every call that loads something, and the fetchers that are set with <SWRConfig>
  let givenTo = null; // function -> the calls that run it as their fetcher
  let linked = []; // the links that go through a hook

  return {
    kindOf,
    keysOf,
    fetcherOf,
    loadedWith,
    mutator,
    isUntyped,
    isLoadedAgain,
    hooksWith,
    hooksWithText,
    conditionOf,
    argumentsFor,
    isConfig,
    // The hooks that load something with what they are given as a key.
    hooks: () => all().hooks.filter((hook) => kindOf(hook) !== "useSWRMutation"),
    fetchedBy: (hook) => functionOf(fetcherOf(hook)?.given),
    ownFetchers: () => all().hooks.filter((hook) => !givenFetcher(hook)),
    learn: (links) => (linked = links.filter((link) => link.by === "swr")),
    linksOf,
    literalKey,
  };

  function isSwr(fileName) {
    return fileName.includes(`/${PACKAGE}/`);
  }

  // "useSWR", "useSWRInfinite", "mutate" and so on, whatever name it was imported under.
  function kindOf(call) {
    if (!isUsed || !ts.isCallExpression(call)) return null;
    return exportedAs(ts.skipOuterExpressions(call.expression));
  }

  function exportedAs(name) {
    const at = ts.isPropertyAccessExpression(name) ? name.name : name;
    if (!ts.isIdentifier(at)) return null;
    const d = declarationOf(at);
    return d?.name && isSwr(d.getSourceFile().fileName) && d.parent.kind !== ts.SyntaxKind.InterfaceDeclaration
      ? label(d.name)
      : null;
  }

  function declarationOf(name) {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol?.declarations || [];
    return declarations.find((d) => d.body) || symbol?.valueDeclaration || declarations[0];
  }

  // "all" for the `mutate` that is given a key, "own" for the one a hook gives back, "send" for `trigger`.
  function mutator(call) {
    if (!isUsed || !ts.isCallExpression(call)) return null;
    const name = checker.getTypeAtLocation(call.expression).symbol?.name;
    return { Tl_Mutate: "all", Tl_OwnMutate: "own", Tl_Trigger: "send" }[name] || null;
  }

  // Whether a call could be to a hook's `mutate` that lost its type, as in `return { ...workspace, mutate }` when the
  // type of the workspace comes from a package that is not here.
  function isUntyped(call) {
    if (!isUsed || !ts.isCallExpression(call) || !/mutate/i.test(call.getSourceFile().text)) return false;
    return Boolean(checker.getTypeAtLocation(call.expression).flags & ts.TypeFlags.Any);
  }

  function isConfig(tag) {
    return isUsed && exportedAs(tag) === "SWRConfig";
  }

  // ---- Fetchers ----

  function all() {
    if (found) return found;
    found = { hooks: [], fetchers: [] };
    if (!isUsed) return found;
    for (const source of code.ourSources()) {
      if (TEST_FILE.test(code.siteOf(source).file)) continue;
      if (!/swr/i.test(source.text)) continue;
      (function look(n) {
        if (ts.isCallExpression(n) && (LOADS.test(kindOf(n)) || kindOf(n) === "useSWRMutation")) found.hooks.push(n);
        if (ts.isJsxOpeningLikeElement(n) && isConfig(n.tagName)) {
          const value = n.attributes.properties.find((p) => p.name?.getText() === "value")?.initializer?.expression;
          const fetcher = value && property(value, "fetcher");
          if (fetcher) found.fetchers.push(fetcher);
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return found;
  }

  // The value of a field, in an object written in place or kept in a variable.
  function property(n, name) {
    n = ts.skipOuterExpressions(n);
    if (ts.isIdentifier(n)) {
      const d = declarationOf(n);
      return d && ts.isVariableDeclaration(d) && d.initializer ? property(d.initializer, name) : null;
    }
    if (!ts.isObjectLiteralExpression(n)) return null;
    const p = n.properties.find((p) => p.name && label(p.name) === name);
    return (p && (p.initializer || (ts.isShorthandPropertyAssignment(p) ? p.name : p.body && p))) || null;
  }

  // {given: the code of the fetcher, isSure}. Null when the hook only keeps state. Which <SWRConfig> a hook is inside is
  // not known, so with several of them the first is taken and is not sure.
  function fetcherOf(hook) {
    const own = givenFetcher(hook);
    if (own) return own.kind === ts.SyntaxKind.NullKeyword || isNothing(own) ? null : { given: own, isSure: true };
    const { fetchers } = all();
    return fetchers.length ? { given: fetchers[0], isSure: fetchers.length === 1 } : null;
  }

  // The second argument, unless it is the options.
  function givenFetcher(hook) {
    const second = hook.arguments[1];
    if (!second || (ts.isIdentifier(second) && second.text === "undefined")) return null;
    if (ts.isObjectLiteralExpression(ts.skipOuterExpressions(second))) return property(second, "fetcher"); // `useSWR(key, { fetcher })`
    const third = hook.arguments[2];
    if (third || functionOf(second)) return second;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(second));
    const isOptions =
      /config|options|opts/i.test(second.getText()) || (type.symbol && !type.getCallSignatures().length);
    return isOptions ? property(second, "fetcher") : second;
  }

  // The calls that run *fn* as their fetcher.
  function loadedWith(fn) {
    if (!givenTo) {
      givenTo = new Map();
      for (const hook of all().hooks) {
        const given = givenFetcher(hook) ? [fetcherOf(hook)?.given] : all().fetchers;
        for (const own of new Set(given.map((n) => functionOf(n)).filter(Boolean)))
          givenTo.set(own, [...(givenTo.get(own) || []), hook]);
      }
    }
    return givenTo.get(fn) || [];
  }

  function functionOf(n, depth = 0) {
    if (!n || depth > 10) return null;
    if (ts.isFunctionLike(n)) return n.body ? n : null;
    n = ts.skipOuterExpressions(n);
    if (ts.isFunctionLike(n)) return n;
    if (ts.isExpressionWithTypeArguments(n)) return functionOf(n.expression, depth + 1);
    // `fetcher || orgFetcher`: the one that is written here, when the other comes from outside.
    if (ts.isConditionalExpression(n)) return functionOf(n.whenTrue, depth + 1) || functionOf(n.whenFalse, depth + 1);
    if (ts.isBinaryExpression(n)) return functionOf(n.left, depth + 1) || functionOf(n.right, depth + 1);
    if (ts.isCallExpression(n) && KEEPS_FUNCTION.test(n.expression.getText().split(".").pop()))
      return functionOf(n.arguments[0], depth + 1);
    const name = ts.isPropertyAccessExpression(n) ? n.name : n;
    const d = ts.isIdentifier(name) && !isInField(name) ? declarationOf(name) : shorthand(name);
    if (!d) return null;
    if (ts.isFunctionLike(d)) return d.body ? d : null;
    return ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) ? functionOf(d.initializer, depth + 1) : null;
  }

  // `{ fetcher }`: the name is both the field and the variable, and the variable is the one wanted.
  function isInField(name) {
    return ts.isShorthandPropertyAssignment(name.parent) && name.parent.name === name;
  }

  function shorthand(name) {
    if (!ts.isIdentifier(name)) return null;
    let symbol = checker.getShorthandAssignmentValueSymbol(name.parent);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations?.find((d) => d.body) || symbol?.valueDeclaration;
  }

  // ---- Keys ----

  function isNothing(n) {
    return (
      n.kind === ts.SyntaxKind.NullKeyword ||
      n.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isIdentifier(n) && n.text === "undefined") ||
      (ts.isStringLiteralLike(n) && !n.text)
    );
  }

  // The keys an expression can give, as {key, calls}. `user ? "/api/team" : null` has one, since with no key nothing is
  // loaded. *calls* are the ones to our own functions on the way to a key, as in `useSWR(teamKey(id))`.
  function keysOf(n, calls = [], depth = 0) {
    if (!n || depth > 10) return [];
    n = ts.skipOuterExpressions(n);
    const next = (m) => keysOf(m, calls, depth + 1);
    if (isNothing(n)) return [];
    if (ts.isConditionalExpression(n)) return [...next(n.whenTrue), ...next(n.whenFalse)];
    if (ts.isBinaryExpression(n)) {
      const kind = n.operatorToken.kind;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return next(n.right);
      if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken)
        return [...next(n.left), ...next(n.right)];
    }
    if (ts.isFunctionLike(n)) return returnsOf(n).flatMap(next);
    if (ts.isCallExpression(n)) {
      if (kindOf(n) === "unstable_serialize") return next(n.arguments[0]);
      const fn = functionOf(n.expression);
      const isOurs = fn && !fn.getSourceFile().isDeclarationFile && !calls.some((call) => call.fn === fn);
      const made = [{ fn, args: [...n.arguments] }, ...calls];
      return isOurs ? returnsOf(fn).flatMap((m) => keysOf(m, made, depth + 1)) : [{ key: n, calls }];
    }
    if (ts.isIdentifier(n)) {
      const d = declarationOf(n);
      if (d && ts.isFunctionDeclaration(d)) return next(d);
      const isConst =
        d && ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const;
      if (isConst) return next(d.initializer);
    }
    return [{ key: n, calls }];
  }

  function returnsOf(fn) {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const given = [];
    (function look(n) {
      if (ts.isReturnStatement(n) && n.expression) given.push(n.expression);
      else if (!ts.isFunctionLike(n)) ts.forEachChild(n, look);
    })(fn.body);
    return given;
  }

  // What has to be so for a hook to load anything: `isOpen` in `isOpen && "/api/team"`.
  function conditionOf(hook) {
    const key = hook.arguments[0] && ts.skipOuterExpressions(hook.arguments[0]);
    if (!key) return null;
    if (ts.isConditionalExpression(key)) {
      if (isNothing(ts.skipOuterExpressions(key.whenFalse))) return { given: key.condition, isNot: false };
      if (isNothing(ts.skipOuterExpressions(key.whenTrue))) return { given: key.condition, isNot: true };
    }
    if (ts.isBinaryExpression(key) && key.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      return { given: key.left, isNot: false };
    return null;
  }

  // What the fetcher is called with: the key. The first version of SWR gave the parts of a list one by one.
  function argumentsFor(key, fn) {
    if (!ts.isArrayLiteralExpression(key)) return [key];
    const [first, second] = fn.parameters;
    const isSplit = second && !second.questionToken && !second.initializer && ts.isIdentifier(first.name);
    return isSplit ? [...key.elements] : [key];
  }

  // The key of a hook when it is plain text, so that two hooks can be known to share one answer.
  function literalKey(hook) {
    const keys = keysOf(hook.arguments[0]);
    return keys.length === 1 && ts.isStringLiteralLike(keys[0].key) ? keys[0].key.text : null;
  }

  // "/api/goals/\0" for `/api/goals/${id}`, without what follows a "?".
  function patternsIn(keys) {
    return keys.flatMap(({ key, calls }) => {
      const read = (n) => values.through(values.text(n), calls).map(pattern);
      return ts.isArrayLiteralExpression(key) ? [key.elements.map((e) => read(e)[0]).join(",")] : read(key);
    });
  }

  function pattern(parts) {
    const text = parts.map((part) => (typeof part === "string" ? part : HOLE)).join("");
    return text.replace(/^\0(?=\/)/, "").split("?")[0];
  }

  function patternsOf(hook) {
    if (!known.has(hook)) {
      const through = linksOf(hook).map((link) => pattern(link.key));
      known.set(hook, [...new Set([...through, ...patternsIn(keysOf(hook.arguments[0]))])]);
    }
    return known.get(hook);
  }

  // The hooks that show what is kept under *key*, for `<SWRConfig value={{ fallback: { [key]: user } }}>`.
  function hooksWithText(key) {
    return all().hooks.filter((hook) => patternsOf(hook).includes(key.split("?")[0]));
  }

  // The hooks that load what `mutate(key)` names. {hooks, isUnknown} says when the code does not tell which key it is.
  function hooksWith(n) {
    const keys = keysOf(n);
    const given = n && ts.skipOuterExpressions(n);
    const isPicked = given && ts.isFunctionLike(given); // `mutate((key) => key.startsWith("/api"))`
    const wanted = isPicked ? [] : patternsIn(keys).filter((text) => !isOpen(text));
    if (!wanted.length) return { hooks: [], shown: null, isPicked, isUnknown: true };
    const hooks = all().hooks.filter((hook) => kindOf(hook) !== "useSWRMutation");
    const same = hooks.filter((hook) => patternsOf(hook).some((text) => wanted.includes(text)));
    const found = same.length
      ? same
      : hooks.filter((hook) => patternsOf(hook).some((a) => wanted.some((b) => fits(a, b))));
    return { hooks: found, wanted, shown: wanted[0].replaceAll(HOLE, "{…}"), isPicked: false, isUnknown: false };
  }

  function isOpen(text) {
    return !text.replaceAll(HOLE, "").replace(/[/,]/g, "");
  }

  function fits(a, b) {
    if (isOpen(a)) return false;
    const [one, other] = [a.split("/"), b.split("/")];
    return one.length === other.length && one.every((s, i) => couldBe(s, other[i]) || couldBe(other[i], s));
  }

  // Whether the unknown parts of `folders\0` can be filled in to give *text*.
  function couldBe(shape, text) {
    const known = shape.split(HOLE).map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${known.join(".*")}$`).test(text);
  }

  // `{ revalidate: false }`, or `false` in the first version of SWR, only changes what is on the screen.
  function isLoadedAgain(options) {
    if (!options) return true;
    const given = property(options, "revalidate") || options;
    return given.kind !== ts.SyntaxKind.FalseKeyword;
  }

  // The requests a hook sends, wherever the address it is given comes from.
  // *wanted*: only those of these keys, when a hook can have several.
  function linksOf(hook, wanted = null) {
    const { file, line } = code.siteOf(hook.expression);
    const links = linked.filter((link) => link.hook.file === file && link.hook.line === line);
    const same = links.filter((link) => wanted?.includes(pattern(link.key)));
    return same.length ? same : links;
  }
}

const TYPES = `
export interface Tl_Mutate {
  <Data = any, T = Data>(
    key: any,
    data?: T | Promise<T | undefined> | ((current?: Data) => T | undefined | Promise<T | undefined>),
    options?: any,
  ): Promise<T | undefined>;
}
export interface Tl_OwnMutate<Data = any> {
  (data?: Data | Promise<Data | undefined> | ((current?: Data) => Data | undefined | Promise<Data | undefined>), options?: any): Promise<Data | undefined>;
}
export type Key = any;
export type Arguments = any;
export type Fetcher<Data = any, Key = any> = (key: any, ...more: any[]) => Data | Promise<Data>;
export type BareFetcher<Data = any> = (...given: any[]) => Data | Promise<Data>;
export type KeyedMutator<Data = any> = Tl_OwnMutate<Data>;
export type ScopedMutator = Tl_Mutate;
export type MutatorCallback<Data = any> = (current?: Data) => Promise<undefined | Data> | undefined | Data;
export type MutatorOptions<Data = any> = any;
export type Middleware = any;
export type SWRHook = any;
export type State<Data = any, Error = any> = { data?: Data; error?: Error; isLoading?: boolean };
export interface Cache<Data = any> { get(key: string): any; set(key: string, value: any): void; delete(key: string): void; keys(): any }
export interface SWRConfiguration<Data = any, Error = any, Fn = any> {
  fetcher?: Fn;
  fallbackData?: Data | Promise<Data>;
  fallback?: { [key: string]: any };
  onSuccess?: (data: Data, key: string, config: any) => void;
  onError?: (error: Error, key: string, config: any) => void;
  [option: string]: any;
}
export interface SWRResponse<Data = any, Error = any, Config = any> {
  data: Data | undefined;
  error: Error | undefined;
  mutate: Tl_OwnMutate<Data>;
  isValidating: boolean;
  isLoading: boolean;
}
declare function useSWR<Data = any, Error = any>(
  key: any,
  fetcher: ((key: any, ...more: any[]) => Data | Promise<Data>) | null | undefined,
  options?: SWRConfiguration<Data, Error>,
): SWRResponse<Data, Error>;
declare function useSWR<Data = any, Error = any>(key: any, options?: SWRConfiguration<Data, Error>): SWRResponse<Data, Error>;
declare function useSWR<Data = any, Error = any, Options = any>(key: any, fetcher?: any, options?: any): SWRResponse<Data, Error>;
export default useSWR;
export declare const mutate: Tl_Mutate;
export declare function preload(key: any, fetcher: any): any;
export declare function useSWRConfig(): { mutate: Tl_Mutate; cache: Cache; [option: string]: any };
export declare function SWRConfig(props: { value?: any; children?: any }): any;
export declare function unstable_serialize(key: any): string;
export declare const defaultConfig: any;
`;

const IMMUTABLE = `
import useSWR from "..";
declare const useSWRImmutable: typeof useSWR;
export default useSWRImmutable;
`;

const INFINITE = `
import type { SWRConfiguration, SWRResponse } from "..";
export interface SWRInfiniteConfiguration<Data = any, Error = any> extends SWRConfiguration<Data[], Error> {}
export type SWRInfiniteKeyLoader = (index: number, previous: any) => any;
export type SWRInfiniteFetcher = any;
export interface SWRInfiniteResponse<Data = any, Error = any> extends SWRResponse<Data[], Error> {
  size: number;
  setSize(size: number | ((size: number) => number)): Promise<Data[] | undefined>;
}
declare function useSWRInfinite<Data = any, Error = any>(
  key: (index: number, previous: any) => any,
  fetcher?: ((key: any, ...more: any[]) => Data | Promise<Data>) | null,
  options?: any,
): SWRInfiniteResponse<Data, Error>;
export default useSWRInfinite;
export declare function unstable_serialize(key: any): string;
`;

const MUTATION = `
export interface Tl_Trigger<Data = any, Arg = any> {
  (arg?: Arg, options?: any): Promise<Data>;
}
export type TriggerWithArgs<Data = any, Error = any, Key = any, Arg = any> = Tl_Trigger<Data, Arg>;
export type MutationFetcher<Data = any, Key = any, Arg = any> = (key: any, options: { arg: Arg }) => Data | Promise<Data>;
export type SWRMutationConfiguration<Data = any, Error = any> = any;
export interface SWRMutationResponse<Data = any, Error = any, Key = any, Arg = any> {
  trigger: Tl_Trigger<Data, Arg>;
  data: Data | undefined;
  error: Error | undefined;
  isMutating: boolean;
  reset(): void;
}
declare function useSWRMutation<Data = any, Error = any, Key = any, Arg = any>(
  key: any,
  fetcher: (key: any, options: { arg: Arg }) => Data | Promise<Data>,
  options?: any,
): SWRMutationResponse<Data, Error, Key, Arg>;
export default useSWRMutation;
`;
