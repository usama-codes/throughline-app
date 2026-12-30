// Read the text and fetch options an expression can produce, without running it.
//
// A value is a list of parts: literal text, a parameter still to be filled in by the caller, or UNKNOWN. An expression
// with a choice in it has several values.

const MAX_VALUES = 32;

export const UNKNOWN = { id: "?" };

export function openValues(ts, checker) {
  const params = new Map(); // so that one parameter is always the same object
  const assigned = new Map(); // source file -> [{ symbol, node }], every `name = ...` in it
  return { text, options, argument, address, fill, through };

  // The strings *n* can evaluate to.
  function text(n, seen = []) {
    if (!n) return [[UNKNOWN]];
    n = ts.skipOuterExpressions(n);
    if (ts.isStringLiteralLike(n)) return [[n.text]];
    if (ts.isNumericLiteral(n)) return [[n.text]];
    if (ts.isTemplateExpression(n)) {
      return join([[[n.head.text]], ...n.templateSpans.flatMap((s) => [text(s.expression, seen), [[s.literal.text]]])]);
    }
    if (ts.isConditionalExpression(n)) return either([text(n.whenTrue, seen), text(n.whenFalse, seen)]);
    if (ts.isBinaryExpression(n)) {
      if (n.operatorToken.kind === ts.SyntaxKind.PlusToken) return join([text(n.left, seen), text(n.right, seen)]);
      if (isFallback(n)) return either([text(n.left, seen), text(n.right, seen)]);
    }
    return named(n, seen, text, false);
  }

  // What a fetch options object says about `method`, in the order it is written; the last one wins.
  function options(n, seen = []) {
    if (!n) return [[]];
    n = ts.skipOuterExpressions(n);
    if (n.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(n) && n.text === "undefined")) return [[]];
    if (ts.isConditionalExpression(n)) return either([options(n.whenTrue, seen), options(n.whenFalse, seen)]);
    if (ts.isBinaryExpression(n) && isFallback(n)) return either([options(n.left, seen), options(n.right, seen)]);
    // `...(headers && { headers })` adds nothing when the left side is empty.
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      return either([[[]], options(n.right, seen)]);
    if (ts.isObjectLiteralExpression(n)) {
      const pieces = [];
      for (const p of n.properties) {
        if (ts.isSpreadAssignment(p)) pieces.push(options(p.expression, seen));
        else if (p.name?.getText().replace(/["']/g, "") !== "method") continue;
        else pieces.push(ts.isPropertyAssignment(p) ? text(p.initializer, seen) : named(p.name, seen, text, false));
      }
      return join(pieces, false);
    }
    return named(n, seen, options, true);
  }

  // What a call with these arguments passes for *param*, or that parameter's default. Nothing at all when the types rule
  // it out: a function that takes "/api/items" or ["/api/items", id] uses the first item only when it is given a list.
  function argument(args, param) {
    const read = param.options ? options : text;
    const given = args.slice(0, param.index + 1);
    if (given.some(ts.isSpreadElement)) return [[UNKNOWN]];
    const whole = given[param.index];
    if (whole && !param.options && (param.part === null ? isListLike(whole) : isText(whole))) return [];
    if (param.part === null) return read(whole || param.node.initializer);
    return whole ? partOf(whole, param.part, read) : [[UNKNOWN]];
  }

  // The address in the key of a hook: the key itself, or its first item.
  function address(key) {
    return isListLike(key) ? partOf(key, 0, text) : text(key);
  }

  function isListLike(n) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(n));
    return checker.isArrayType(type) || checker.isTupleType(type);
  }

  function isText(n) {
    return Boolean(checker.getNonNullableType(checker.getTypeAtLocation(n)).flags & ts.TypeFlags.StringLike);
  }

  // *values* found inside functions, with what *calls* give those functions filled in. The innermost call comes first.
  function through(values, calls = []) {
    for (const { fn, args } of calls) {
      values = values.flatMap((value) => {
        let choices = [new Map()];
        for (const p of new Set(value.filter((part) => part.fn === fn)))
          choices = choices.flatMap((given) => argument(args, p).map((v) => new Map([...given, [p, v]])));
        return choices.map((given) => fill(value, given, true));
      });
    }
    return values;
  }

  // `url` of `{ url: "/api/items" }`, or the first item of `["/api/items", id]`.
  function partOf(n, part, read) {
    n = ts.skipOuterExpressions(n);
    if (ts.isArrayLiteralExpression(n)) {
      const item = n.elements[part];
      return item && !n.elements.slice(0, part + 1).some(ts.isSpreadElement) ? read(item) : [[UNKNOWN]];
    }
    if (!ts.isObjectLiteralExpression(n) || n.properties.some(ts.isSpreadAssignment)) return [[UNKNOWN]];
    const p = n.properties.find((p) => p.name?.getText().replace(/["']/g, "") === part);
    if (p && ts.isPropertyAssignment(p)) return read(p.initializer);
    return p && ts.isShorthandPropertyAssignment(p) ? named(p.name, [], read, read === options) : [[UNKNOWN]];
  }

  // The value behind a variable, a parameter or a field of a constant object.
  function named(n, seen, read, isOptions) {
    const item = ts.isElementAccessExpression(n) && itemOfParameter(n);
    if (item) return [[paramOf(item.parameter, isOptions, item.index)]];
    if (!ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n)) return [[UNKNOWN]];
    const isShort = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n;
    let symbol = isShort
      ? checker.getShorthandAssignmentValueSymbol(n.parent)
      : checker.getSymbolAtLocation(n.name || n);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const d = symbol?.valueDeclaration;
    if (!d || seen.includes(symbol)) return [[UNKNOWN]];
    seen = [...seen, symbol];
    if (ts.isPropertyAssignment(d)) return read(d.initializer, seen);
    if (!ts.isIdentifier(n) || !ts.isIdentifier(d.name || d)) return [[UNKNOWN]];
    const holder = ts.isBindingElement(d) && !d.dotDotDotToken && !d.initializer && parameterOf(d.parent.parent);
    if (holder) {
      const isList = ts.isArrayBindingPattern(d.parent);
      const part = isList ? d.parent.elements.indexOf(d) : (d.propertyName || d.name).getText().replace(/["']/g, "");
      return reassigned([[paramOf(holder, isOptions, part)]], symbol, seen, isOptions);
    }
    if (ts.isParameter(d) && !d.dotDotDotToken) return reassigned([[paramOf(d, isOptions)]], symbol, seen, isOptions);
    if (
      ts.isVariableDeclaration(d) &&
      ts.isVariableDeclarationList(d.parent) &&
      !ts.isForInOrOfStatement(d.parent.parent)
    ) {
      return reassigned(d.initializer ? read(d.initializer, seen) : [], symbol, seen, isOptions);
    }
    return [[UNKNOWN]];
  }

  // The parameter that is taken apart: `([url]) => ...`, or `const [url] = key` for the parameter `key`.
  function parameterOf(taken) {
    if (ts.isParameter(taken)) return taken;
    const from = ts.isVariableDeclaration(taken) && taken.initializer && ts.skipOuterExpressions(taken.initializer);
    const d = from && ts.isIdentifier(from) && checker.getSymbolAtLocation(from)?.valueDeclaration;
    return d && ts.isParameter(d) && ts.isIdentifier(d.name) && !d.dotDotDotToken ? d : null;
  }

  // `key[0]`, where `key` is a parameter.
  function itemOfParameter(n) {
    if (!ts.isIdentifier(n.expression) || !ts.isNumericLiteral(n.argumentExpression)) return null;
    const parameter = checker.getSymbolAtLocation(n.expression)?.valueDeclaration;
    return parameter && ts.isParameter(parameter) ? { parameter, index: Number(n.argumentExpression.text) } : null;
  }

  // *part*: the item or field of the parameter that is used, or null for all of it.
  function paramOf(node, isOptions, part = null) {
    const id = `${node.getSourceFile().fileName}:${node.pos}:${isOptions}:${part}`;
    const index = node.parent.parameters.indexOf(node);
    if (!params.has(id)) params.set(id, { id, node, index, part, fn: node.parent, options: isOptions });
    return params.get(id);
  }

  // Add what later `name = ...` and `name += ...` can turn *values* into.
  function reassigned(values, symbol, seen, isOptions) {
    for (const a of assignmentsIn(symbol.valueDeclaration.getSourceFile())) {
      if (a.symbol !== symbol) continue;
      if (isOptions) values = either([values, options(a.node.right, seen)]);
      else if (a.node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        values = either([values, text(a.node.right, seen)]);
      else values = either([values, join([values, text(a.node.right, seen)])]);
    }
    return values.length ? values : [[UNKNOWN]];
  }

  function assignmentsIn(source) {
    if (assigned.has(source)) return assigned.get(source);
    const found = [];
    (function look(n) {
      if (ts.isBinaryExpression(n) && ts.isAssignmentOperator(n.operatorToken.kind) && ts.isIdentifier(n.left)) {
        found.push({ symbol: checker.getSymbolAtLocation(n.left), node: n });
      }
      ts.forEachChild(n, look);
    })(source);
    assigned.set(source, found);
    return found;
  }

  function isFallback(n) {
    return [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind);
  }
}

// *value* with each parameter in *given* (a Map) swapped for what the caller passed.
function fill(value, given, isText) {
  const filled = value.flatMap((part) => (given.has(part) ? given.get(part) : [part]));
  return isText ? tidy(filled) : filled;
}

// Merge neighbouring text and drop everything after a `?`, which never affects routing.
function tidy(value) {
  const parts = [];
  for (const part of value) {
    if (part === "") continue;
    const last = parts.at(-1);
    if (typeof last === "string") {
      if (last.includes("?")) break;
      if (typeof part === "string") {
        parts[parts.length - 1] += part;
        continue;
      }
    }
    parts.push(part);
  }
  const last = parts.at(-1);
  if (typeof last === "string" && last.includes("?")) parts[parts.length - 1] = last.split("?")[0] + "?";
  return parts;
}

// Every way to put one value of each piece after the other.
function join(pieces, isText = true) {
  let joined = [[]];
  for (const piece of pieces) {
    const grown = joined.flatMap((a) => piece.map((b) => [...a, ...b]));
    joined = either([isText ? grown.map(tidy) : grown]);
  }
  return joined;
}

function either(groups) {
  const values = new Map();
  for (const value of groups.flat())
    values.set(JSON.stringify(value.map((part) => (typeof part === "string" ? part : [part.id]))), value);
  return values.size <= MAX_VALUES ? [...values.values()] : [[UNKNOWN]];
}
