// The repo opened in TypeScript, and ways to find things in it. The code is only ever read, never run.

import { LIB_FOLDER, NODE_NAMES } from "./memory-system.mjs";
import { dirname, full, short } from "./paths.mjs";

// *optionsOf*: the settings each file was written for, since a program can hold files of several packages.
export function openRepo(ts, sys, { options, files, optionsOf }) {
  const caches = new Map();
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...files, NODE_NAMES],
    getScriptVersion: () => "1",
    getScriptSnapshot: (f) => (sys.fileExists(f) ? ts.ScriptSnapshot.fromString(sys.readFile(f)) : undefined),
    getCurrentDirectory: sys.getCurrentDirectory,
    getDefaultLibFileName: (o) => `${LIB_FOLDER}/${ts.getDefaultLibFileName(o)}`,
    fileExists: sys.fileExists,
    readFile: sys.readFile,
    readDirectory: sys.readDirectory,
    directoryExists: sys.directoryExists,
    getDirectories: sys.getDirectories,
    realpath: sys.realpath,
    resolveModuleNameLiterals: (names, file, redirected, given, source) =>
      names.map((name) => resolve(name, file, source)),
  });
  const program = service.getProgram();
  const checker = program.getTypeChecker();
  return {
    service,
    program,
    checker,
    label,
    imported,
    functionName,
    siteOf,
    isOurs,
    isMade: sys.isMade,
    nodeAt,
    callAt,
    convexRefs,
    ourSources,
  };

  // `@/lib/utils` means something else in each package, so an import is looked up with the settings of its own file.
  function resolve(name, file, source) {
    const own = optionsOf(file) || options;
    if (!caches.has(own))
      caches.set(
        own,
        ts.createModuleResolutionCache(full(""), (path) => path, own),
      );
    const mode = ts.getModeForUsageLocation(source, name, own);
    return ts.resolveModuleName(name.text, file, own, sys, caches.get(own), undefined, mode);
  }

  // Sorted, because TypeScript lists the file asked about first, and answers should not depend on that.
  function ourSources() {
    const ours = program.getSourceFiles().filter((source) => isOurs(source.fileName));
    return ours.sort((a, b) => (a.fileName < b.fileName ? -1 : 1));
  }

  function imported(declaration) {
    const clause = declaration.importClause;
    const named = clause?.namedBindings;
    const listed = !named ? [] : ts.isNamespaceImport(named) ? [named.name] : named.elements.map((e) => e.name);
    return [clause?.name, ...listed].filter(Boolean);
  }

  function label(name) {
    return name.text ?? name.getText();
  }

  function functionName(fn) {
    if (fn.name && ts.isIdentifier(fn.name) && !ts.isObjectLiteralExpression(fn.parent)) return fn.name;
    const holder = fn.parent;
    return ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name : null;
  }

  function siteOf(n) {
    const source = n.getSourceFile();
    return {
      file: short(source.fileName),
      line: source.getLineAndCharacterOfPosition(n.getStart()).line + 1,
    };
  }

  function isOurs(fileName) {
    return sys.isOurs(fileName) && !fileName.includes("/node_modules/") && !fileName.includes("/_generated/");
  }

  function nodeAt(fileName, position) {
    const source = isOurs(fileName) ? program.getSourceFile(fileName) : null;
    if (!source) return null;
    let n = source;
    for (;;) {
      const child = ts.forEachChild(n, (c) => (c.getStart(source) <= position && position < c.end ? c : undefined));
      if (!child) return n === source ? null : n;
      n = child;
    }
  }

  function callAt(site) {
    const source = program.getSourceFile(full(site.file));
    if (!source) return null;
    const position = source.getLineStarts()[site.line - 1] + site.column - 1;
    const at = nodeAt(source.fileName, position);
    return at && ts.findAncestor(at, (n) => ts.isCallExpression(n) && position < n.expression.end);
  }

  // Every `api.goals.create` in the repo, with what it names: "convex/goals.ts#create".
  function convexRefs() {
    const calls = new Map();
    for (const source of ourSources()) {
      if (!/_generated\/api/.test(source.text)) continue;
      (function look(n) {
        const parts = [];
        let inner = n;
        while (ts.isPropertyAccessExpression(inner)) {
          parts.unshift(inner.name.text);
          inner = unwrap(inner.expression);
        }
        const folder = parts.length > 1 && ts.isIdentifier(inner) && convexFolder(inner);
        if (folder) {
          const key = `${short(folder)}/${parts.slice(0, -1).join("/")}.ts#${parts.at(-1)}`;
          calls.set(n, key);
          return;
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return calls;
  }

  // The Convex folder, when *name* is the generated `api` or `internal`, or a variable set to it.
  function convexFolder(name) {
    let symbol = checker.getSymbolAtLocation(name);
    for (let hops = 0; symbol && hops < 5; hops++) {
      if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol.declarations?.[0];
      const home = declaration?.getSourceFile().fileName || "";
      if (/[\\/]_generated[\\/]api\.(d\.ts|js|ts)$/.test(home)) return dirname(dirname(home));
      const value = declaration && ts.isVariableDeclaration(declaration) && unwrap(declaration.initializer);
      symbol = value && ts.isIdentifier(value) ? checker.getSymbolAtLocation(value) : null;
    }
    return null;
  }

  function unwrap(n) {
    while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)))
      n = n.expression;
    return n;
  }
}
