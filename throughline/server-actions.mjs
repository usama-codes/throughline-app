// Next.js server actions: functions marked "use server", which the browser can call as if they were its own.
//
// The call looks like any other, so what makes it a request is where it is: in code that runs in the browser.

const FILE_LEVEL = /^(["'])use (server|client)\1/;

export function openServerActions(ts, code) {
  const { checker, label, siteOf, isOurs } = code;
  let browser = null; // the files that run in the browser

  return { of, isInline, isInBrowser, all, marked, importsOf };

  // {file, name} when *declaration* is exported from a "use server" file.
  function of(declaration) {
    const source = declaration.getSourceFile();
    if (marked(source) !== "server" || !isOurs(source.fileName)) return null;
    const statement = ts.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration;
    if (statement.parent !== source) return null;
    const own =
      declaration.name && ts.isIdentifier(declaration.name) ? checker.getSymbolAtLocation(declaration.name) : null;
    const exported = exportsOf(source).find((symbol) => {
      const symbols = [symbol, symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol];
      return symbols.includes(own) || symbols.some((s) => s.declarations?.includes(declaration));
    });
    return exported
      ? { file: siteOf(declaration).file, name: exported.name, shown: own ? label(declaration.name) : exported.name }
      : null;
  }

  // `async (data) => { "use server"; ... }`, written inside a component.
  function isInline(fn) {
    const first = fn.body && ts.isBlock(fn.body) ? fn.body.statements[0] : null;
    return Boolean(first && ts.isExpressionStatement(first) && /^["']use server["']$/.test(first.expression.getText()));
  }

  // "server" or "client", from the first lines of a file.
  function marked(source) {
    for (const statement of source.statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return null;
      const [, , side] = statement.getText(source).match(FILE_LEVEL) || [];
      if (side) return side;
    }
    return null;
  }

  // A "use client" file and everything it imports, up to the server actions.
  function isInBrowser(source) {
    if (!browser) {
      browser = new Set(code.ourSources().filter((s) => marked(s) === "client"));
      for (const s of browser) for (const from of importsOf(s)) if (marked(from) !== "server") browser.add(from);
    }
    return browser.has(source);
  }

  function importsOf(source) {
    return source.statements
      .filter((n) => n.moduleSpecifier && !n.isTypeOnly && !n.importClause?.isTypeOnly)
      .map((n) => checker.getSymbolAtLocation(n.moduleSpecifier)?.declarations?.[0]?.getSourceFile())
      .filter((from) => from && isOurs(from.fileName));
  }

  function all() {
    return code
      .ourSources()
      .filter((source) => marked(source) === "server")
      .flatMap((source) => exportsOf(source).map((symbol) => ({ file: siteOf(source).file, name: symbol.name })));
  }

  function exportsOf(source) {
    const module = checker.getSymbolAtLocation(source);
    return module ? checker.getExportsOfModule(module) : [];
  }
}
