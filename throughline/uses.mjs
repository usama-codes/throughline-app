// Every place a component is shown or a function is called, with what it is given there.
//
// *target* says which of our functions a name stands for, so a renamed import or `dynamic(() => import("./Card"))` is
// found too. The index is only built when a trace first needs it.

export function openUses(ts, code, { target, ourFiles }) {
  const { checker } = code;
  let index = null; // function -> [{ at, given }]

  return { usesOf: (fn) => (index ??= build()).get(fn) || [], attributesOf };

  function build() {
    const found = new Map();
    const functions = new Map(); // symbol -> the function it stands for, looked up once
    for (const source of ourFiles()) {
      (function look(n) {
        const name = ts.isJsxOpeningLikeElement(n) ? tagOf(n) : ts.isCallExpression(n) && calleeOf(n);
        const symbol = name && checker.getSymbolAtLocation(name);
        if (symbol) {
          if (!functions.has(symbol)) {
            // What an outside helper made of a function is still shown as that component, but may be called otherwise.
            const { fn, sure } = target(name);
            functions.set(symbol, sure || ts.isJsxOpeningLikeElement(n) ? fn : null);
          }
          const fn = functions.get(symbol);
          if (fn) found.set(fn, [...(found.get(fn) || []), { at: n, given: givenAt(n, fn) }]);
        }
        ts.forEachChild(n, look);
      })(source);
    }
    return found;
  }

  function tagOf(n) {
    return /^[a-z]/.test(n.tagName.getText()) && ts.isIdentifier(n.tagName) ? null : n.tagName;
  }

  function calleeOf(n) {
    const callee = ts.skipOuterExpressions(n.expression);
    return ts.isIdentifier(callee) ? callee : null;
  }

  // Parameter -> the code given for it, or null where nothing is given.
  function givenAt(n, fn) {
    if (ts.isJsxOpeningLikeElement(n)) return attributesOf(n, fn);
    const isSpread = n.arguments.some(ts.isSpreadElement);
    return isSpread ? new Map() : new Map(fn.parameters.map((parameter, i) => [parameter, n.arguments[i] || null]));
  }

  // A component is given all its attributes as one object.
  function attributesOf(n, fn) {
    return new Map(fn.parameters.slice(0, 1).map((parameter) => [parameter, n.attributes]));
  }
}
