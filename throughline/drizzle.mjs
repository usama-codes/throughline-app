// Drizzle: `db.select().from(users)`, where `users` is a table written in TypeScript.
//
// The schema is already code, so all that is missing is Drizzle's own types. A repo is read without node_modules, and
// the real types are too heavy to check in a browser. Here is a small version: only names matter, so filters, options
// and what may be empty are loose. A row keeps its link to the columns it came from, which lets Ripple follow them.

import { short } from "./paths.mjs";

const PACKAGE = "node_modules/drizzle-orm";
const USES = /["']drizzle-orm(\/[\w./-]+)?["']/g;
const CORE = /-core$/;

// path -> text of each file to add, or nothing when the repo does not use Drizzle.
export function drizzleTypes(files) {
  const parts = new Set();
  let isUsed = false;
  for (const [file, text] of Object.entries(files)) {
    if (!/\.[cm]?[jt]sx?$/.test(file) || !text.includes("drizzle-orm")) continue;
    for (const [, part] of text.matchAll(USES)) {
      isUsed = true;
      if (part) parts.add(part.slice(1).replace(/\.js$/, ""));
    }
  }
  if (!isUsed) return {};
  const types = {
    [`${PACKAGE}/package.json`]: JSON.stringify({
      name: "drizzle-orm",
      types: "index.d.ts",
      exports: { ".": "./index.d.ts", "./*": "./*/index.d.ts" },
    }),
    [`${PACKAGE}/index.d.ts`]: TYPES,
    [`${PACKAGE}/core.d.ts`]: BUILDERS,
    [`${PACKAGE}/driver.d.ts`]: DRIVER,
  };
  for (const part of parts) {
    const up = part.split("/").map(() => "..");
    types[`${PACKAGE}/${part}/index.d.ts`] =
      `export * from "${up.join("/")}/${CORE.test(part) ? "core" : "driver"}";\n`;
  }
  return types;
}

const TABLE_FIRST = { insert: "write", update: "write", delete: "write", from: "read", $count: "read" };
const JOINS = /^(left|right|inner|full|cross)Join(Lateral)?$/;
const FINDS = /^(findFirst|findMany)$/;
const RAW = /^(execute|run|all|get|values)$/;
const MAYBE_QUERY =
  /\.(from|insert|update|delete|\$count|\w+Join|\w+JoinLateral|findFirst|findMany|execute|run)\s*[(<]/;
const FIELDS = /^(select|selectDistinct|selectDistinctOn|returning)$/;

// { found, unresolved } as in database.mjs, and what the other parts need to know about a query:
//   queryOf(call): for any call in `db.select().from(users).where(...)`, what that query does, or null
//   isClient(call): is this called on the database itself, as `db.transaction(...)` is?
//   isSetUp(call): is this one of Drizzle's functions that describe the database, as `relations(...)` is?
//   isColumn(field): is this property a column of a table?
//   tableNames(node): the tables a call names, or that an expression stands for
//   writtenTo(column): other names whose value is saved in this column
//   storedName(node): what the database calls the table that an expression stands for
export function openDrizzle(ts, code) {
  const { program, checker } = code;
  const found = [];
  const unresolved = [];
  let names = null; // of every table, once they are needed
  const steps = new Map(); // call -> { op, access, tables }
  const isUsed = Boolean(program.getSourceFiles().some((source) => isStub(source.fileName)));
  if (isUsed) for (const source of code.ourSources()) if (MAYBE_QUERY.test(source.text)) visit(source, source);
  const nothing = () => null;
  if (!isUsed) return { found, unresolved, queryOf: nothing, isClient: nothing, isSetUp: nothing, isColumn: nothing };
  return { found, unresolved, queryOf, isClient, isSetUp, isColumn, tableNames, storedName, writtenTo };

  function visit(node, source) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) check(node, source);
    ts.forEachChild(node, (child) => visit(child, source));
  }

  function check(call, source) {
    const op = call.expression.name.text;
    const receiver = call.expression.expression;
    const access = Object.hasOwn(TABLE_FIRST, op) ? TABLE_FIRST[op] : JOINS.test(op) || FINDS.test(op) ? "read" : null;
    if (!access && !RAW.test(op)) return;
    const at = source.getLineAndCharacterOfPosition(call.expression.name.getStart(source));
    const where = { file: short(source.fileName), line: at.line + 1, op };
    const [first] = call.arguments;

    if (!access) {
      if (first && stubName(receiver) === "Tl_Db") unresolved.push({ ...where, reason: "it runs SQL written as text" });
      return;
    }
    const isFind = FINDS.test(op);
    if (!isFind && !first) return;
    const { tables, isKnown } = isFind ? foundTables(receiver) : tablesOf(checker.getTypeAtLocation(first));
    if (tables.length) {
      const sure = tables.length === 1 && isKnown;
      const reason = isKnown ? "the call names a table of the schema" : "a table of the schema has this name";
      const several = tables.length > 1 ? `, but it could be any of ${tables.length}` : "";
      steps.set(call, { op, access, tables });
      found.push({ ...where, access, tables, sure, reason: reason + several, by: "drizzle" });
      return;
    }
    if (!stubName(receiver)) return;
    // Reading from another query is not a read of its own: that query is already listed.
    if (!isFind && propertyOf(checker.getTypeAtLocation(first), "_query")) return;
    unresolved.push({ ...where, reason: "which table this query uses is only known when it runs" });
  }

  // `db.query.users`: its type holds the table. Without that, the name is all there is.
  function foundTables(receiver) {
    const type = checker.getTypeAtLocation(receiver);
    const known = tablesOf(type);
    if (known.tables.length) return known;
    const n = ts.skipOuterExpressions(receiver);
    const isNamed =
      ts.isPropertyAccessExpression(n) && /(^|\.)query$/.test(ts.skipOuterExpressions(n.expression).getText());
    return { tables: isNamed && named().has(n.name.text) ? [n.name.text] : [], isKnown: false };
  }

  function named() {
    if (names) return names;
    names = new Set();
    for (const source of code.ourSources()) {
      if (!source.text.includes("drizzle-orm")) continue;
      for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const { name } of statement.declarationList.declarations)
          for (const table of tablesOf(checker.getTypeAtLocation(name)).tables) names.add(table);
      }
    }
    return names;
  }

  // The variables that hold the tables a type stands for. The type of its columns still knows where they are written.
  function tablesOf(type) {
    const tables = new Set();
    for (const one of type.isUnion() ? type.types : [type]) {
      const literal = columnsOf(one);
      const holder =
        literal && ts.findAncestor(literal, (n) => ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n));
      if (!holder) return { tables: [], isKnown: false };
      tables.add(holder.name.getText());
    }
    return { tables: [...tables], isKnown: true };
  }

  function tableNames(node) {
    return steps.get(node)?.tables || tablesOf(checker.getTypeAtLocation(node)).tables;
  }

  // The names that become this column when they are saved: `planName` in `save(data: { planName: string })`, which runs
  // `.set({ ...data })`.
  function writtenTo(column) {
    const table = tablesOf(checker.getTypeAtLocation(ts.findAncestor(column, ts.isCallExpression))).tables[0];
    const names = new Set();
    for (const [call, step] of steps) {
      if (step.access !== "write" || !step.tables.includes(table)) continue;
      const next = call.parent.parent;
      const [row] = (ts.isCallExpression(next) && /^(values|set)$/.test(nameOf(next)) && next.arguments) || [];
      if (!row) continue;
      const type = checker.getTypeAtLocation(row);
      const one = checker.isArrayType(type) ? checker.getTypeArguments(type)[0] : type;
      for (const { name } of propertyOf(one, column.name.getText())?.declarations || [])
        if (name && name !== column.name && code.isOurs(name.getSourceFile().fileName)) names.add(name);
    }
    return [...names];
  }

  function storedName(node) {
    const table = propertyOf(checker.getTypeAtLocation(node), "_table");
    const name = table && propertyOf(checker.getTypeOfSymbol(table), "name");
    return name ? checker.getTypeOfSymbol(name).value : undefined;
  }

  function columnsOf(type) {
    const table = propertyOf(type, "_table");
    const columns = table && propertyOf(checker.getTypeOfSymbol(table), "columns");
    const literal = columns && checker.getTypeOfSymbol(columns).symbol?.declarations?.[0];
    return literal && ts.isObjectLiteralExpression(literal) ? literal : null;
  }

  function propertyOf(type, name) {
    return type.flags & ts.TypeFlags.Any ? undefined : checker.getPropertyOfType(type, name);
  }

  // "Tl_Db" when *node* is the database, or part of a query on it.
  function stubName(node) {
    const type = checker.getTypeAtLocation(node);
    for (const one of type.isUnion() ? type.types : [type])
      if (/^Tl_/.test(one.symbol?.name) && isStub(one.symbol.declarations[0].getSourceFile().fileName))
        return one.symbol.name;
    return null;
  }

  function isStub(fileName) {
    return fileName.includes(`/${PACKAGE}/`);
  }

  function nameOf(call) {
    return ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : "";
  }

  // { op, access, tables, chain, fields }: *chain* is every call of the query, first to last, and *fields* what it asks for.
  function queryOf(call) {
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return null;
    const chain = [];
    for (let n = call; n && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression);) {
      chain.unshift(n);
      n = ts.skipOuterExpressions(n.expression.expression);
    }
    for (let n = call; ts.isPropertyAccessExpression(n.parent) && ts.isCallExpression(n.parent.parent);) {
      if (n.parent.expression !== n) break;
      chain.push((n = n.parent.parent));
    }
    const at = chain.findIndex((n) => steps.has(n));
    const own = chain.indexOf(call);
    if (at < 0) {
      // `query.where(...)`, where the query was begun in another statement.
      const kind = stubName(call.expression.expression);
      return kind && kind !== "Tl_Db" ? { op: "", access: "read", tables: [], chain, fields: null } : null;
    }
    const start = FIELDS.test(nameOf(chain[at - 1] || call)) && at > 0 ? at - 1 : at;
    // What follows `await` or `.then` is no longer the query, and what comes before is how the database was found.
    const end = chain.findIndex((n) => /^(then|catch|finally)$/.test(nameOf(n)));
    if (own < start || (end >= 0 && own >= end)) return null;
    return { ...steps.get(chain[at]), chain: chain.slice(start, end < 0 ? undefined : end) };
  }

  function isClient(call) {
    return ts.isPropertyAccessExpression(call.expression) && stubName(call.expression.expression) === "Tl_Db";
  }

  function isSetUp(call) {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    return Boolean(declaration && isStub(declaration.getSourceFile().fileName) && returnsSetUp(declaration));
  }

  function returnsSetUp({ type }) {
    return /^(Tl_Relations|Tl_Db)\b/.test(type?.getText() || "");
  }

  function isColumn(field) {
    const literal = field.parent;
    const call = literal && ts.findAncestor(literal, ts.isCallExpression);
    return Boolean(
      call && ts.isObjectLiteralExpression(literal) && columnsOf(checker.getTypeAtLocation(call)) === literal,
    );
  }
}

const TYPES = `
export interface Tl_Column<V> {
  readonly _column: V;
  $type<T>(): Tl_Column<T>;
  array(size?: any): Tl_Column<V[]>;
  notNull(): Tl_Column<V>;
  default(value: any): Tl_Column<V>;
  $default(make: () => any): Tl_Column<V>;
  $defaultFn(make: () => any): Tl_Column<V>;
  $onUpdate(make: () => any): Tl_Column<V>;
  $onUpdateFn(make: () => any): Tl_Column<V>;
  defaultNow(): Tl_Column<V>;
  defaultRandom(): Tl_Column<V>;
  onUpdateNow(): Tl_Column<V>;
  autoincrement(): Tl_Column<V>;
  primaryKey(options?: any): Tl_Column<V>;
  unique(name?: any, options?: any): Tl_Column<V>;
  references(column: () => any, actions?: any): Tl_Column<V>;
  generatedAlwaysAs(value: any, options?: any): Tl_Column<V>;
  generatedAlwaysAsIdentity(options?: any): Tl_Column<V>;
  generatedByDefaultAsIdentity(options?: any): Tl_Column<V>;
  asc(): any;
  desc(): any;
  as(name: string): Tl_Column<V>;
  getSQLType(): string;
}
export interface Tl_Sql<V> {
  readonly _sql: V;
  as<T = V>(name?: any): Tl_Sql<T>;
  mapWith(map: any): Tl_Sql<V>;
  append(more: any): void;
}
export type Tl_Row<C> = { [K in keyof C]: C[K] extends { _column: infer V } ? V : any };
export type Tl_New<C> = { [K in keyof C]?: any };
export interface Tl_Made<N, C> {
  readonly _table: { name: N; columns: C };
  readonly _: any;
  readonly $inferSelect: Tl_Row<C>;
  readonly $inferInsert: Tl_New<C>;
  enableRLS(): this;
}
export type Tl_Table<N, C> = Tl_Made<N, C> & C;
export type Tl_Any = { readonly _table: { name: any; columns: any } };
export type Tl_RowOf<T> = T extends { _table: { columns: infer C } } ? Tl_Row<C> : T extends { _query: infer R } ? R : any;
export type Tl_NewOf<T> = T extends { _table: { columns: infer C } } ? Tl_New<C> : any;
export type Tl_Named<T> = T extends { _table: { name: infer N extends string } } ? { [K in N]: Tl_RowOf<T> } : {};
export type Tl_Value<F> = F extends { _column: infer V }
  ? V
  : F extends { _sql: infer V }
    ? V
    : F extends { _table: { columns: infer C } }
      ? Tl_Row<C>
      : F extends object
        ? Tl_Values<F>
        : any;
export type Tl_Values<F> = { [K in keyof F]: Tl_Value<F[K]> };

export interface Tl_Whole { readonly _whole: true }
export interface Tl_Start<F> {
  from<T>(table: T): Tl_Query<F extends Tl_Whole ? Tl_RowOf<T> : Tl_Values<F>, F, Tl_Named<T>>;
}
export interface Tl_Query<R, F, J> extends Promise<R[]> {
  leftJoin<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  rightJoin<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  innerJoin<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  fullJoin<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  crossJoin<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  leftJoinLateral<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  innerJoinLateral<T>(table: T, on?: any): Tl_Query<F extends Tl_Whole ? J & Tl_Named<T> : R, F, J & Tl_Named<T>>;
  where(filter: any): this;
  having(filter: any): this;
  groupBy(...by: any[]): this;
  orderBy(...by: any[]): this;
  limit(count: any): this;
  offset(count: any): this;
  for(strength: any, options?: any): this;
  union(other: any): this;
  unionAll(other: any): this;
  intersect(other: any): this;
  except(other: any): this;
  $dynamic(): this;
  $withCache(options?: any): this;
  as(name: string): Tl_Inner<R>;
  prepare(name?: any): Tl_Prepared<R[]>;
  execute(values?: any): Promise<R[]>;
  all(values?: any): Promise<R[]>;
  get(values?: any): Promise<R>;
  toSQL(): any;
}
export type Tl_Inner<R> = { readonly _query: R } & { [K in keyof R]: Tl_Column<R[K]> };
export interface Tl_Prepared<R> { execute(values?: any): Promise<R>; all(values?: any): Promise<R>; get(values?: any): Promise<any> }

export interface Tl_Write<T> extends Promise<any> {
  where(filter: any): this;
  from(other: any): this;
  orderBy(...by: any[]): this;
  limit(count: any): this;
  onConflictDoNothing(options?: any): this;
  onConflictDoUpdate(options: { target?: any; set?: Tl_NewOf<T>; [other: string]: any }): this;
  onDuplicateKeyUpdate(options: { set?: Tl_NewOf<T> }): this;
  returning(): Tl_Query<Tl_RowOf<T>, Tl_Whole, {}>;
  returning<F>(fields: F): Tl_Query<Tl_Values<F>, F, {}>;
  $returningId(): Promise<any[]>;
  $dynamic(): this;
  prepare(name?: any): Tl_Prepared<any>;
  execute(values?: any): Promise<any>;
  run(values?: any): Promise<any>;
}
export interface Tl_Insert<T> {
  values(rows: Tl_NewOf<T> | Tl_NewOf<T>[]): Tl_Write<T>;
  select(query: any): Tl_Write<T>;
  overridingSystemValue(): Tl_Insert<T>;
}
export interface Tl_Update<T> { set(row: Tl_NewOf<T>): Tl_Write<T> }

export interface Tl_Relations<N, R> { readonly _relations: { name: N; config: R } }
export interface Tl_One<T> { readonly _one: T }
export interface Tl_Many<T> { readonly _many: T }
type Tl_Name<T> = T extends { _table: { name: infer N } } ? N : never;
type Tl_Links<S, N> = { [K in keyof S]: S[K] extends Tl_Relations<N, infer R> ? R : never }[keyof S];
type Tl_Linked<S, R> = {
  [K in keyof R]: R[K] extends Tl_Many<infer T> ? Tl_Full<S, T>[] : R[K] extends Tl_One<infer T> ? Tl_Full<S, T> : any;
};
export type Tl_Full<S, T> = Tl_RowOf<T> & Tl_Linked<S, Tl_Links<S, Tl_Name<T>>>;
export interface Tl_Finder<S, T> {
  readonly _table: T extends { _table: infer Table } ? Table : any;
  findFirst(options?: { columns?: Tl_New<Tl_RowOf<T>>; with?: any; where?: any; [other: string]: any }): Promise<Tl_Full<S, T> | undefined>;
  findMany(options?: { columns?: Tl_New<Tl_RowOf<T>>; with?: any; where?: any; [other: string]: any }): Promise<Tl_Full<S, T>[]>;
}
export interface Tl_Db<S> {
  readonly query: { [K in keyof S]: Tl_Finder<S, S[K]> };
  readonly _: any;
  readonly $client: any;
  select(): Tl_Start<Tl_Whole>;
  select<F>(fields: F): Tl_Start<F>;
  selectDistinct(): Tl_Start<Tl_Whole>;
  selectDistinct<F>(fields: F): Tl_Start<F>;
  selectDistinctOn(on: any[]): Tl_Start<Tl_Whole>;
  selectDistinctOn<F>(on: any[], fields: F): Tl_Start<F>;
  insert<T>(table: T): Tl_Insert<T>;
  update<T>(table: T): Tl_Update<T>;
  delete<T>(table: T): Tl_Write<T>;
  $count(table: any, filter?: any): Promise<number>;
  $with(name: string, fields?: any): { as<R, F, J>(query: Tl_Query<R, F, J> | ((db: Tl_Db<S>) => Tl_Query<R, F, J>)): Tl_Inner<R> };
  with(...queries: any[]): Tl_Db<S>;
  transaction<R>(work: (tx: Tl_Db<S>) => R, options?: any): R;
  batch<R extends readonly any[]>(queries: readonly [...R]): Promise<{ [K in keyof R]: Awaited<R[K]> }>;
  execute<R = any>(query: any): Promise<any>;
  run(query: any): Promise<any>;
  all<R = any>(query: any): Promise<R[]>;
  get<R = any>(query: any): Promise<R>;
  values<R = any>(query: any): Promise<R[]>;
  refreshMaterializedView(view: any): any;
  rollback(): never;
}

export type InferSelectModel<T, O = any> = Tl_RowOf<T>;
export type InferInsertModel<T, O = any> = Tl_NewOf<T>;
export type InferModel<T, M = "select", O = any> = M extends "insert" ? Tl_NewOf<T> : Tl_RowOf<T>;
export type SQL<V = unknown> = Tl_Sql<V>;
export type Table = Tl_Any;
export type AnyTable = Tl_Any;
export type AnyColumn = Tl_Column<any>;
export type Column = Tl_Column<any>;
export type ExtractTablesWithRelations<S> = S;
interface Tl_WriteSql {
  <V = any>(text: TemplateStringsArray, ...values: any[]): Tl_Sql<V>;
  raw(text: string): Tl_Sql<any>;
  identifier(name: string): any;
  join(parts: any[], between?: any): Tl_Sql<any>;
  empty(): Tl_Sql<any>;
  placeholder(name: string): any;
}
export declare const sql: Tl_WriteSql;
export declare function count(column?: any): Tl_Sql<number>;
export declare function countDistinct(column?: any): Tl_Sql<number>;
export declare function sum(column: any): Tl_Sql<string>;
export declare function avg(column: any): Tl_Sql<string>;
export declare function max<V>(column: { _column: V } | { _sql: V }): Tl_Sql<V>;
export declare function min<V>(column: { _column: V } | { _sql: V }): Tl_Sql<V>;
export declare function aliasedTable<T>(table: T, name: string): T;
export declare function getTableColumns<T>(table: T): T extends { _table: { columns: infer C } } ? C : any;
export declare function getColumns<T>(table: T): T extends { _table: { columns: infer C } } ? C : any;
export declare function relations<N, R>(
  table: { _table: { name: N } },
  describe: (help: { one<T>(table: T, options?: any): Tl_One<T>; many<T>(table: T, options?: any): Tl_Many<T> }) => R,
): Tl_Relations<N, R>;
`;

const COLUMNS = {
  string:
    "text varchar char uuid citext inet cidr macaddr macaddr8 numeric decimal time interval date tinytext mediumtext longtext binary varbinary mysqlEnum singlestoreEnum",
  number: "int serial smallint smallserial bigint bigserial real doublePrecision double float tinyint mediumint year",
  boolean: "boolean",
  Date: "timestamp datetime",
  any: "json jsonb blob point line geometry vector bit halfvec sparsevec",
};
const TABLES = "pgTable mysqlTable sqliteTable singlestoreTable gelTable cockroachTable snakeCaseTable";
const list = (names) => names.split(" ");
const builders = Object.entries(COLUMNS).flatMap(([type, names]) => list(names).map((name) => [name, type]));

const BUILDERS = `
import { Tl_Any, Tl_Column, Tl_Db, Tl_Sql, Tl_Table } from "./index";
export interface Tl_Builders {
${builders.map(([name, type]) => `  ${name}(name?: any, options?: any): Tl_Column<${type}>;`).join("\n")}
  integer(options: { mode: "boolean" }): Tl_Column<boolean>;
  integer(options: { mode: "timestamp" | "timestamp_ms" }): Tl_Column<Date>;
  integer(name: string, options: { mode: "boolean" }): Tl_Column<boolean>;
  integer(name: string, options: { mode: "timestamp" | "timestamp_ms" }): Tl_Column<Date>;
  integer(name?: any, options?: any): Tl_Column<number>;
}
export interface Tl_MakeTable {
  <N extends string, C>(name: N, columns: (build: Tl_Builders) => C, more?: (table: Tl_Table<N, C>) => any): Tl_Table<N, C>;
  <N extends string, C>(name: N, columns: C, more?: (table: Tl_Table<N, C>) => any): Tl_Table<N, C>;
  withRLS: Tl_MakeTable;
}
export interface Tl_Enum<V> { (name?: string): Tl_Column<V>; readonly enumValues: V[]; readonly enumName: string }
export interface Tl_Schema { table: Tl_MakeTable; view: any; materializedView: any; enum: typeof pgEnum; sequence: any }
${[...builders.map(([name]) => name), "integer"].map((name) => `export declare const ${name}: Tl_Builders["${name}"];`).join("\n")}
${list(TABLES)
  .map(
    (name) =>
      `export declare const ${name}: Tl_MakeTable;\nexport declare function ${name}Creator(rename: any): Tl_MakeTable;`,
  )
  .join("\n")}
export declare function pgEnum<const V extends readonly string[]>(name: string, values: V): Tl_Enum<V[number]>;
export declare function pgSchema(name: string): Tl_Schema;
export declare function mysqlSchema(name: string): Tl_Schema;
export declare function customType<T extends { data: any }>(options: any): (name?: any, options?: any) => Tl_Column<T["data"]>;
export declare function alias<T>(table: T, name: string): T;
${["Pg", "MySql", "SQLite", "SingleStore"]
  .map(
    (name) => `export type ${name}Table<T = any> = Tl_Any;
export type Any${name}Table<T = any> = Tl_Any;
export type ${name}TableWithColumns<T = any> = Tl_Any & { [column: string]: any };
export type ${name}Column<A = any, B = any, C = any> = Tl_Column<any>;
export type Any${name}Column<T = any> = Tl_Column<any>;
export type ${name}Database<Q = any, S = {}, R = any> = Tl_Db<S>;
export type ${name}Transaction<Q = any, S = {}, R = any> = Tl_Db<S>;`,
  )
  .join("\n")}
export type BaseSQLiteDatabase<K = any, Q = any, S = {}, R = any> = Tl_Db<S>;
`;

const DATABASES =
  "PostgresJs NodePg NeonHttp Neon VercelPg Pglite BunSQL PgRemote XataHttp AwsDataApiPg MySql2 PlanetScale PlanetScaleServerless TiDBServerless MySqlRemote SingleStoreDriver LibSQL BetterSQLite3 BunSQLite SqliteRemote DrizzleD1 D1 ExpoSQLite DrizzleSqliteDO OPSQLite";

const DRIVER = `
import { Tl_Db } from "./index";
export declare function drizzle<S = {}>(client: any, options: { schema?: S; [other: string]: any }): Tl_Db<S>;
export declare function drizzle<S = {}>(options: { schema: S; [other: string]: any }): Tl_Db<S>;
export declare function drizzle<S = {}>(client?: any): Tl_Db<S>;
export declare namespace drizzle { function mock<S = {}>(options?: { schema?: S }): Tl_Db<S> }
export declare function migrate(db: any, options?: any): Promise<void>;
${list(DATABASES)
  .map((name) => `export type ${name}Database<S = {}> = Tl_Db<S>;`)
  .join("\n")}
`;
