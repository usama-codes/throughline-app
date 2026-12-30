// Find the code behind a name: the function a value is, a field of an object, what a function gives back.

// These hand back the function they are given.
const KEEPS_FUNCTION = /^(useCallback|cache|useEffectEvent)$/;

export function openLookup(ts, checker) {
  return { declarationOf, functionOf, shorthand, property, returnsOf };

  function declarationOf(name) {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declarations = symbol?.declarations || [];
    return declarations.find((d) => d.body) || symbol?.valueDeclaration || declarations[0];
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

  // The value of a field, in an object written in place or kept in a variable.
  function property(n, name) {
    n = ts.skipOuterExpressions(n);
    if (ts.isIdentifier(n)) {
      const d = declarationOf(n);
      return d && ts.isVariableDeclaration(d) && d.initializer ? property(d.initializer, name) : null;
    }
    if (!ts.isObjectLiteralExpression(n)) return null;
    const p = n.properties.find((p) => p.name && p.name.getText().replace(/["']/g, "") === name);
    return (p && (p.initializer || (ts.isShorthandPropertyAssignment(p) ? p.name : p.body && p))) || null;
  }

  // Each value a function can give back.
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
}
