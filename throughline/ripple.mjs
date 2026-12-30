// Ripple: follow what is on one line to everything it could affect, using TypeScript's own "find references".

import { full, short } from "./paths.mjs";

const MAX_EFFECTS = 300;
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[jt]sx?$/;

export function openRipple(ts, code, facts) {
  const { service, program, checker, label, imported, functionName, siteOf, isOurs, nodeAt, callAt } = code;
  const convexCalls = new Map(); // "convex/goals.ts#create" -> its uses
  for (const [use, target] of code.convexRefs()) convexCalls.set(target, [...(convexCalls.get(target) || []), use]);

  const looked = new Map(); // name -> its uses, kept between questions
  let asked, effects, followed, queue, complete; // "file:line" -> effect, and what the current question has followed

  return { ripple };

  function ripple(file, line) {
    asked = { file, line };
    [effects, followed, queue, complete] = [new Map(), new Set(), [], true];
    const { names, node } = onLine();
    for (const name of names) {
      const isField =
        ts.isPropertySignature(name.parent) || ts.isPropertyDeclaration(name.parent) || tableOfField(name);
      follow(name, null, 1, "proven", Boolean(isField));
    }
    // A line that names nothing, such as `return x`, or a field inside a larger value, changes what surrounds it.
    if (node) for (const next of climb(node).follow) follow(next, null, 1, "proven");
    while (queue.length && complete) spread(queue.shift()); // once the list is full, nothing more can be added

    const sorted = [...effects.values()].sort((a, b) => a.distance - b.distance);
    const targets = names.length ? names.map(label) : node ? [node.getText().split("\n")[0].trim()] : [];
    return { targets, effects: sorted, complete };
  }

  // ---- What is on the line ----

  function onLine() {
    const source = program.getSourceFile(full(asked.file));
    const nothing = { names: [], node: null };
    if (!source || asked.line < 1 || asked.line > source.getLineStarts().length) return nothing;
    const from = source.getLineStarts()[asked.line - 1];
    const text = source.text.slice(from).split("\n")[0];
    const first = from + text.length - text.trimStart().length;
    if (!text.trim()) return nothing;
    let outermost = null;
    (function look(n) {
      if (outermost || n.end <= first) return;
      if (n.getStart(source) === first && !ts.isSourceFile(n) && n.kind !== ts.SyntaxKind.SyntaxList) outermost = n;
      else ts.forEachChild(n, look);
    })(source);
    if (!outermost) return nothing;

    let n = outermost;
    if (ts.isVariableStatement(n))
      return { names: n.declarationList.declarations.flatMap((d) => bound(d.name)), node: null };
    if (ts.isImportDeclaration(n)) return { names: imported(n), node: null };
    if (ts.isExpressionStatement(n) && isAssignment(n.expression))
      return { names: [nameOf(n.expression.left)].filter(Boolean), node: null };
    if (ts.isParameter(n) || ts.isBindingElement(n)) return { names: bound(n.name), node: null };
    if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) return { names: [n.name], node: n };
    if (ts.isMethodDeclaration(n) && ts.isObjectLiteralExpression(n.parent)) return { names: [], node: n };
    if (n.name && ts.isIdentifier(n.name) && isDeclaration(n)) return { names: [n.name], node: null };
    return { names: [], node: n };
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

  function nameOf(n) {
    return ts.isIdentifier(n) ? n : ts.isPropertyAccessExpression(n) ? n.name : null;
  }

  // ---- Following ----

  // *setters*: also report the places that give a field its value, for a change to the field itself.
  function follow(name, because, distance, confidence, setters = false) {
    const key = name.getSourceFile().fileName + ":" + name.getStart();
    if (followed.has(key)) return;
    followed.add(key);
    queue.push({ name, because, distance, confidence, setters });
  }

  function spread({ name, because, distance, confidence, setters }) {
    const fileName = name.getSourceFile().fileName;
    for (const used of references(name))
      if (setters || !isSetter(used)) reach(used, name, because, distance, confidence);
    for (const used of receivedUses(name)) reach(used, name, because, distance, confidence);
    if (setters) for (const used of schemaFieldUses(name)) reach(used, name, because, distance, confidence);
    const owner = short(fileName);
    if (!isTopLevel(name)) return;
    for (const call of convexCalls.get(`${owner}#${label(name)}`) || []) {
      reach(call, name, because, distance, confidence, `${label(name)} is called here through Convex`);
    }
    for (const link of facts.links) {
      if (link.handler.file !== owner || link.handler.name !== label(name)) continue;
      const call = callAt(link.site);
      if (call) reach(call, name, because, distance, link.confidence === "likely" ? "likely" : confidence, link.reason);
    }
  }

  // Everything that a change to *name* touches. Changing an import touches only its own file. A name that belongs to a
  // library, such as React's `className`, is shared by code that has nothing else in common, so it is not followed.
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
    return /\/node_modules\/|\/typescript\/lib\//.test(fileName);
  }

  function isLibraryName(name) {
    let symbol = checker.getSymbolAtLocation(name);
    if (ts.isJsxAttribute(name.parent))
      symbol = checker.getContextualType(name.parent.parent)?.getProperty(label(name));
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return (
      Boolean(symbol?.declarations?.length) && symbol.declarations.every((d) => isLibrary(d.getSourceFile().fileName))
    );
  }

  // Where a component uses an attribute it was given, when the attribute's name belongs to a library.
  function receivedUses(name) {
    if (!ts.isJsxAttribute(name.parent) || !isLibraryName(name)) return [];
    const component = componentOf(name.parent.parent.parent.tagName);
    const [props] = component?.parameters || [];
    if (!props) return [];
    if (ts.isObjectBindingPattern(props.name)) {
      return props.name.elements
        .filter((e) => label(e.propertyName || e.name) === label(name))
        .map((e) => e.propertyName || e.name);
    }
    const uses = [];
    (function look(n) {
      const given = ts.isPropertyAccessExpression(n) && n.name.text === label(name) && ts.isIdentifier(n.expression);
      if (given && checker.getSymbolAtLocation(n.expression)?.valueDeclaration === props) uses.push(n.name);
      ts.forEachChild(n, look);
    })(component);
    return uses;
  }

  // The function behind `<Button />`, also when it is wrapped, as in `forwardRef(...)`.
  function componentOf(tag) {
    let symbol = checker.getSymbolAtLocation(tag);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !isOurs(declaration.getSourceFile().fileName)) return null;
    if (ts.isFunctionLike(declaration)) return declaration;
    let made = ts.isVariableDeclaration(declaration) ? declaration.initializer : null;
    while (made && ts.isCallExpression(made)) made = made.arguments[0];
    return made && ts.isFunctionLike(made) ? made : null;
  }

  // *used* is one place that depends on *name*: record it, then follow whatever it changes in turn.
  function reach(used, name, because, distance, confidence, why) {
    const parent = used.parent;
    if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return;
    if (ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) return;
    if (ts.isBindingElement(parent) && (parent.name === used || parent.propertyName === used)) {
      for (const local of bound(parent.name)) follow(local, because, distance, confidence);
      return;
    }
    if (isAssignment(parent) && parent.left === used && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return;
    const sets = isSetter(used);
    if (!sets && parent.name === used && isDeclaration(parent)) return;

    const next = sets ? { text: "is set", follow: [] } : climb(used);
    const site = siteOf(used);
    const here = record(site, {
      site,
      function: enclosingName(used),
      distance,
      confidence,
      reason: why || `${label(name)} ${next.text}`,
      because,
      test: TEST_FILE.test(site.file),
    });
    if (here) for (const n of next.follow) follow(n, here, distance + 1, confidence);
  }

  // The `x` in `{ x: 1 }`, `{ x }` or `<Card x={1} />` when reached as a field rather than as a variable.
  function isSetter(n) {
    const parent = n.parent;
    return (ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent)) && parent.name === n;
  }

  // Adds an effect unless its line is already listed; returns the site later effects should point back to.
  function record(site, effect) {
    if (site.file === asked.file && site.line === asked.line) return site;
    const key = `${site.file}:${site.line}`;
    if (effects.has(key)) return site;
    if (effects.size >= MAX_EFFECTS) {
      complete = false;
      return null;
    }
    effects.set(key, effect);
    return site;
  }

  // Walk outwards from an expression to the first thing its value or behaviour changes.
  function climb(from) {
    let n = from;
    let key = null; // The field holding the value, while it is still inside a plain object.
    let index = null; // Its place in a list, while it is still inside a plain list.
    while (n.parent) {
      const parent = n.parent;
      if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
        if (ts.isIdentifier(parent.name)) key ??= parent.name;
      } else if (ts.isArrayLiteralExpression(parent)) {
        index = parent.elements.indexOf(n);
        key = null;
      } else if (!isTransparent(parent)) {
        key = null;
        if (!isPromiseAll(parent)) index = null;
      }
      const state = ts.isCallExpression(parent) && parent.expression !== n && reactState(parent.expression);
      if (state) return { text: `is stored in ${label(state)}`, follow: [state] };
      if (ts.isVariableDeclaration(parent) && parent.initializer === n) {
        const part = index !== null && ts.isArrayBindingPattern(parent.name) ? parent.name.elements[index] : null;
        const names = part && ts.isBindingElement(part) ? bound(part.name) : key ? [key] : bound(parent.name);
        return { text: `is used to work out ${names.map(label).join(", ")}`, follow: names };
      }
      if (isAssignment(parent) && parent.right === n) {
        const target = nameOf(parent.left);
        return { text: `is stored in ${parent.left.getText()}`, follow: target ? [target] : [] };
      }
      if (ts.isJsxAttribute(parent)) {
        const tag = parent.parent.parent.tagName;
        if (/^[a-z]/.test(tag.getText())) return { text: "is used on screen", follow: [] };
        return { text: `is passed to ${tag.getText()}`, follow: [parent.name] };
      }
      const child = ts.isJsxExpression(parent) && !ts.isJsxAttribute(parent.parent);
      if (child || ts.isJsxSpreadAttribute(parent)) return { text: "is used on screen", follow: [] };
      if (ts.isJsxOpeningLikeElement(parent) && parent.tagName === n) return { text: "is shown here", follow: [] };
      if (ts.isJsxClosingElement(parent)) return { text: "is shown here", follow: [] };
      if (ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent)) {
        return { text: `is part of the type ${label(parent.name)}`, follow: [parent.name] };
      }
      if (ts.isTypeNode(parent) && !ts.isExpressionWithTypeArguments(parent)) {
        const holder = ts.findAncestor(parent, (a) => ts.isInterfaceDeclaration(a) || ts.isTypeAliasDeclaration(a));
        if (holder) return { text: `is part of the type ${label(holder.name)}`, follow: [holder.name] };
        return { text: "is used as a type", follow: [] };
      }
      const returned = ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === n);
      if (returned || (ts.isStatement(parent) && !ts.isBlock(parent)) || ts.isStatement(n)) {
        const inside = ts.findAncestor(returned && ts.isArrowFunction(parent) ? parent : n.parent, ts.isFunctionLike);
        if (!inside) return { text: "is used here", follow: [] };
        const name = functionName(inside);
        const verb = returned ? "is returned by" : "is used inside";
        if (name) return { text: `${verb} ${label(name)}`, follow: [(returned && key) || name] };
        key = index = null;
        n = inside; // An unnamed callback: carry on from wherever it is passed.
        continue;
      }
      n = parent;
    }
    return { text: "is used here", follow: [] };
  }

  // Wrappers that leave an object or list as it is, plus the places a value can end up.
  function isTransparent(n) {
    return (
      ts.isObjectLiteralExpression(n) ||
      ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isAwaitExpression(n) ||
      ts.isVariableDeclaration(n) ||
      ts.isReturnStatement(n) ||
      ts.isArrowFunction(n)
    );
  }

  function isPromiseAll(n) {
    return ts.isCallExpression(n) && n.expression.getText() === "Promise.all";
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

  // ---- Convex schema fields ----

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
