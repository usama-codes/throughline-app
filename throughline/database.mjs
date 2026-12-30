// Find database calls with TypeScript's type checker.
//
// Convex ids carry their table in their type. Mongoose documents often lose their type, so those are followed back to
// the model they came from. A Prisma call is known by the type of what it is called on, which prisma.mjs supplies.

import { short } from "./paths.mjs";

const CONVEX = { query: "read", get: "read", insert: "write", patch: "write", replace: "write", delete: "write" };
const NAMES_TABLE_FIRST = { query: 1, insert: 1, get: 2, delete: 2, patch: 3, replace: 3 }; // Arguments when it does.
const MODEL_READS = /^(find|findOne|findById|aggregate|count|countDocuments|estimatedDocumentCount|distinct|exists)$/;
const MODEL_WRITES =
  /^(create|insertMany|insertOne|updateOne|updateMany|deleteOne|deleteMany|replaceOne|bulkWrite|findOneAnd\w+|findByIdAnd\w+)$/;
const PRISMA_READS = /^(findMany|findUnique|findFirst|findUniqueOrThrow|findFirstOrThrow|count|aggregate|groupBy)$/;
const PRISMA_WRITES = /^(create|update|upsert|delete|(create|update|delete)Many|(create|update)ManyAndReturn)$/;
const PRISMA_CLIENT = /^(prisma|db|tx|trx|client)$/i; // what people call it
const DOCUMENT_WRITES = /^(save|deleteOne|updateOne)$/;
const MAYBE_DATABASE =
  /\bdb\b|\.(save|create|update|upsert|delete|groupBy|find\w*|aggregate|count\w*|distinct|exists|\w+(One|Many)|bulkWrite)\s*[(<]/;

export function findDatabaseSteps(ts, code, prismaModels = new Map()) {
  const { program, checker } = code;
  const found = [];
  const unresolved = [];
  const models = modelsByInterface();
  for (const source of code.ourSources()) if (MAYBE_DATABASE.test(source.text)) visit(source, source);
  return { found, unresolved };

  function visit(node, source) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) check(node, source);
    ts.forEachChild(node, (child) => visit(child, source));
  }

  function check(call, source) {
    const op = call.expression.name.text;
    const receiver = call.expression.expression;
    const at = source.getLineAndCharacterOfPosition(call.expression.name.getStart(source));
    const where = { file: short(source.fileName), line: at.line + 1, op };

    if (Object.hasOwn(CONVEX, op) && isConvexDb(receiver, source)) {
      const named = call.arguments.length >= NAMES_TABLE_FIRST[op];
      const tables = call.arguments.length ? (named ? literals : idTables)(call.arguments[0]) : [];
      const all = tableCount(receiver);
      if (tables.length > 1 && tables.length >= all && all > 0) {
        unresolved.push({ ...where, reason: "this code can work on any table" });
      } else if (tables.length) {
        const reason = named ? "the call names the table" : "the type of the id names the table";
        // A type listing several tables says "one of these", not "each of these".
        const several = tables.length > 1 ? `, but it could be any of ${tables.length}` : "";
        found.push({ ...where, access: CONVEX[op], tables, sure: tables.length === 1, reason: reason + several });
      } else {
        const gap = named
          ? "the table name cannot be read from the code"
          : "the type of the id does not say which table it belongs to";
        unresolved.push({ ...where, reason: gap });
      }
      return;
    }

    if (PRISMA_READS.test(op) || PRISMA_WRITES.test(op)) {
      const access = PRISMA_READS.test(op) ? "read" : "write";
      const { tables, sure, reason } = prismaTables(receiver);
      if (tables.length) return void found.push({ ...where, access, tables, sure, reason, by: "prisma" });
      if (reason) return void unresolved.push({ ...where, reason });
    }

    const model = modelNamed(receiver);
    if (model && (MODEL_READS.test(op) || MODEL_WRITES.test(op))) {
      const access = MODEL_READS.test(op) ? "read" : "write";
      found.push({ ...where, access, tables: [model], sure: true, reason: `called on the ${model} model` });
      return;
    }
    if (model || !DOCUMENT_WRITES.test(op)) return;
    const typed = typeModels(checker.getTypeAtLocation(receiver));
    if (typed.length) {
      const reason = "the type of the document names the model";
      found.push({ ...where, access: "write", tables: typed, sure: true, reason });
      return;
    }
    const origin = originOf(receiver, new Set());
    if (origin.models.size) {
      const reason = "the document came from this model" + (origin.sure ? "" : ", but could also come from elsewhere");
      found.push({ ...where, access: "write", tables: [...origin.models], sure: origin.sure, reason });
    } else if (op === "save" && models.size && !call.arguments.length && isAny(receiver)) {
      unresolved.push({ ...where, reason: "the code does not show which model is saved" });
    }
  }

  // Which tables `db.post` can be.
  function prismaTables(receiver) {
    const none = { tables: [], sure: false, reason: "" };
    if (!prismaModels.size) return none;
    const known = [...prismaModels.values()];
    const names = members(checker.getNonNullableType(checker.getTypeAtLocation(receiver))).map((type) => {
      // `Pick<PrismaClient["post"], "findMany">` is still about posts.
      const whole = /^(Pick|Omit)$/.test(type.aliasSymbol?.name) ? type.aliasTypeArguments[0] : type;
      const name = (whole.aliasSymbol || whole.symbol)?.name.match(/^(\w+)Delegate$/)?.[1];
      return known.includes(name) ? name : null;
    });
    if (names.length && names.every(Boolean)) {
      const sure = names.length === 1;
      return { tables: names, sure, reason: "the type of the Prisma client names the table" };
    }
    // The client's own type can be lost, as when it comes from another package of a monorepo. Its name still says a lot.
    const inner = ts.skipOuterExpressions(receiver);
    const isAccess = ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner);
    const owner = isAccess && ts.skipOuterExpressions(inner.expression);
    const ownerName = owner && (ts.isPropertyAccessExpression(owner) ? owner.name : ts.isIdentifier(owner) && owner);
    if (!ownerName || !PRISMA_CLIENT.test(ownerName.text)) return none;
    if (ts.isElementAccessExpression(inner))
      return { ...none, reason: "which table this Prisma call uses is only known when it runs" };
    const table = isAny(inner) && prismaModels.get(inner.name.text);
    return table
      ? { tables: [table], sure: false, reason: "it is called on something named like a Prisma client" }
      : none;
  }

  function isAny(node) {
    return Boolean(checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any);
  }

  function isConvexDb(node, source) {
    // A helper shared by queries and mutations gets either kind.
    const kinds = members(checker.getTypeAtLocation(node));
    if (kinds.every((t) => /^GenericDatabase(Reader|Writer)/.test((t.symbol || t.aliasSymbol)?.name || "")))
      return true;
    // Without Convex's types installed, fall back to the name Convex always uses.
    return isAny(node) && /(^|\.)db$/.test(node.getText(source)) && /[\\/]convex[\\/]/.test(source.fileName);
  }

  // How many tables the schema has, or 0 when Convex's types are missing.
  function tableCount(db) {
    const [type] = members(checker.getTypeAtLocation(db));
    const model = type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type)[0] : undefined;
    return model ? checker.getPropertiesOfType(model).length : 0;
  }

  function members(type) {
    return type.isUnion() ? type.types : [type];
  }

  function literals(node) {
    const types = members(checker.getTypeAtLocation(node));
    return types.every((t) => t.isStringLiteral()) ? types.map((t) => t.value) : [];
  }

  function idTables(node) {
    const tables = [];
    for (const type of members(checker.getNonNullableType(checker.getTypeAtLocation(node)))) {
      const tag = checker.getPropertyOfType(type, "__tableName");
      const names = tag ? members(checker.getTypeOfSymbolAtLocation(tag, node)) : [];
      if (!names.length || !names.every((t) => t.isStringLiteral())) return [];
      tables.push(...names.map((t) => t.value));
    }
    return [...new Set(tables)];
  }

  // The declaration behind a name, looking through imports.
  function declarationOf(node) {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  }

  // "Item" when *node* is the model itself, such as `Item` or `mongoose.model("Item")`.
  function modelNamed(node) {
    node = ts.skipOuterExpressions(node);
    if (ts.isCallExpression(node)) return registeredName(node);
    if (!ts.isIdentifier(node)) return null;
    const declaration = declarationOf(node);
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return null;
    return registration(declaration.initializer);
  }

  function registration(node) {
    node = ts.skipOuterExpressions(node);
    if (ts.isBinaryExpression(node)) return registration(node.left) || registration(node.right);
    if (ts.isConditionalExpression(node)) return registration(node.whenTrue) || registration(node.whenFalse);
    return ts.isCallExpression(node) ? registeredName(node) : null;
  }

  // Which models a document can have come from; `sure` is false if any source is unknown.
  function originOf(node, seen) {
    const nowhere = { models: new Set(), sure: false };
    node = ts.skipOuterExpressions(node);
    if (ts.isAwaitExpression(node)) return originOf(node.expression, seen);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return only(modelOfMethod(node)) || nowhere;
    if (ts.isElementAccessExpression(node)) return originOf(node.expression, seen);
    if (ts.isNewExpression(node)) return only(modelNamed(node.expression)) || nowhere;
    if (ts.isConditionalExpression(node)) return merge([node.whenTrue, node.whenFalse].map((n) => originOf(n, seen)));
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const receiver = node.expression.expression;
      return only(modelNamed(receiver)) || originOf(receiver, seen);
    }
    if (!ts.isIdentifier(node)) return nowhere;
    const declaration = declarationOf(node);
    if (!declaration || !ts.isVariableDeclaration(declaration) || seen.has(declaration)) return nowhere;
    seen.add(declaration);
    const values = assignmentsTo(declaration);
    if (declaration.initializer) values.unshift(declaration.initializer);
    const known = values.filter((v) => v.kind !== ts.SyntaxKind.NullKeyword && v.getText() !== "undefined");
    return known.length ? merge(known.map((v) => originOf(v, seen))) : nowhere;
  }

  // "Item" for `this` in `itemSchema.methods.close = function () { ... }`, when the file registers itemSchema as Item.
  function modelOfMethod(node) {
    const { parent } = ts.getThisContainer(node, false, false);
    const target = parent && ts.isBinaryExpression(parent) && /^(\w+)\.methods\.\w+$/.exec(parent.left.getText());
    let model = null;
    (function look(n) {
      if (ts.isCallExpression(n) && target && n.arguments[1]?.getText() === target[1]) model ??= registeredName(n);
      ts.forEachChild(n, look);
    })(node.getSourceFile());
    return model;
  }

  function only(model) {
    return model ? { models: new Set([model]), sure: true } : null;
  }

  function merge(origins) {
    return { models: new Set(origins.flatMap((o) => [...o.models])), sure: origins.every((o) => o.sure) };
  }

  function assignmentsTo(declaration) {
    const values = [];
    (function look(node) {
      const assigns = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (assigns && ts.isIdentifier(node.left) && declarationOf(node.left) === declaration) values.push(node.right);
      ts.forEachChild(node, look);
    })(declaration.getSourceFile());
    return values;
  }

  // Models named by a document's type: IItem -> Item, looking inside Document<..., IItem, ...>.
  function typeModels(type, depth = 0) {
    if (depth > 4) return [];
    const names = new Set();
    for (const symbol of [type.symbol, type.aliasSymbol]) {
      for (const declaration of symbol?.declarations || []) {
        if (models.has(declaration)) names.add(models.get(declaration));
      }
    }
    if (names.size) return [...names];
    const inner = [
      ...(type.isUnionOrIntersection() ? type.types : []),
      ...(type.aliasTypeArguments || []),
      ...(type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : []),
    ];
    return [...new Set(inner.flatMap((t) => typeModels(t, depth + 1)))];
  }

  // "Item" for `mongoose.model("Item", ...)`, `connection.model("Item")` or `model("Item")` in a file using mongoose.
  function registeredName(call) {
    const callee = call.expression;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
    const first = call.arguments[0];
    if (name !== "model" || !first || !ts.isStringLiteralLike(first)) return null;
    return /["']mongoose["']/.test(call.getSourceFile().text) ? first.text : null;
  }

  // The interface or type in `model<IItem>("Item")`, mapped to its model name.
  function modelsByInterface() {
    const models = new Map();
    for (const source of program.getSourceFiles()) {
      if (source.isDeclarationFile || !/["']mongoose["']/.test(source.text)) continue;
      (function look(node) {
        const name = ts.isCallExpression(node) && node.typeArguments?.length ? registeredName(node) : null;
        if (name) {
          const type = checker.getTypeFromTypeNode(node.typeArguments[0]);
          for (const d of (type.aliasSymbol || type.symbol)?.declarations || []) models.set(d, name);
        }
        ts.forEachChild(node, look);
      })(source);
    }
    return models;
  }
}
