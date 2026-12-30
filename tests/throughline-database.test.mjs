import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

const CONVEX_TYPES = `
export type Id<T extends string> = string & { __tableName: T };
type Doc<T extends string> = { _id: Id<T> };
type Tables = { goals: object; users: object; notes: object };
export type TableNames = keyof Tables;
export interface GenericDatabaseWriter<DataModel = Tables> {
  query<T extends TableNames>(table: T): { collect(): Promise<Doc<T>[]> };
  get<T extends string>(id: Id<T>): Promise<Doc<T> | null>;
  get<T extends string>(table: T, id: string): Promise<Doc<T> | null>;
  insert<T extends string>(table: T, value: object): Promise<Id<T>>;
  patch<T extends string>(id: Id<T>, value: object): Promise<void>;
  delete<T extends string>(id: Id<T>): Promise<void>;
}
export interface GenericDatabaseReader { query<T extends "goals" | "users">(table: T): { collect(): Promise<Doc<T>[]> } }
export type AnyCtx = { db: GenericDatabaseReader } | { db: GenericDatabaseWriter };
export type Ctx = { db: GenericDatabaseWriter; storage: { delete(id: Id<"_storage">): Promise<void> } };
`;
const MONGOOSE_TYPES = `
export interface Document { save(): Promise<this>; }
export interface Model<T> {
  new (value?: object): T;
  findById(id: string): Promise<T | null>;
  find(filter?: object): Promise<T[]>;
  insertMany(values: object[]): Promise<T[]>;
}
declare const mongoose: { models: Record<string, Model<any>>; model<T>(name: string): Model<T> };
export default mongoose;
`;
const MODEL = `import mongoose, { Document } from "mongoose";
export interface IItem extends Document { name: string }
export const Item = mongoose.models.Item || mongoose.model<IItem>("Item");
`;

class Repo extends Base {
  convex(body, { types = true } = {}) {
    if (types) this.file("convex/types.d.ts", CONVEX_TYPES);
    const head = 'import type { Ctx, Id } from "./types";\n';
    return this.file(
      "convex/run.ts",
      `${head}export async function run(ctx: Ctx, args: any, id: Id<'goals'>) {\n${body}\n}\n`,
    );
  }

  mongoose(body) {
    this.file("node_modules/mongoose/index.d.ts", MONGOOSE_TYPES).file("models/Item.ts", MODEL);
    const head = 'import { Item, type IItem } from "./models/Item";\n';
    return this.file("run.ts", `${head}export async function run(props: any, given: IItem | null) {\n${body}\n}\n`);
  }

  result() {
    const { database, gaps } = this.engine().facts();
    return { links: database, gaps };
  }

  // [operation, table, confidence] for each step.
  steps() {
    return this.result()
      .links.map((step) => [step.op, step.table, step.confidence])
      .sort();
  }
}

test("A convex id type gives the table", () => {
  const repo = new Repo();
  repo.convex('await ctx.db.patch(id, { name: "x" });');
  assert.deepEqual(repo.steps(), [["patch", "goals", "proven"]]);
});

test("A step says where it is and whether it writes", () => {
  const repo = new Repo();
  const step = repo
    .convex(
      `await ctx.db.insert("goals", {});
await ctx.db.get(id);`,
    )
    .result().links;
  assert.deepEqual(
    step.map((s) => [s.access, s.site]),
    [
      ["write", { file: "convex/run.ts", line: 3 }],
      ["read", { file: "convex/run.ts", line: 4 }],
    ],
  );
  assert.ok(step.every((s) => s.reason));
});

test("A helper shared by queries and mutations", () => {
  const repo = new Repo();
  repo.convex(`const read = (c: import("./types").AnyCtx) => c.db.query("users").collect();
await read(ctx);`);
  assert.deepEqual(repo.steps(), [["query", "users", "proven"]]);
});

test("A table written in the call is used", () => {
  const repo = new Repo();
  repo.convex(`await ctx.db.query("users").collect();
await ctx.db.get("goals", args.id);`);
  assert.deepEqual(repo.steps(), [
    ["get", "goals", "proven"],
    ["query", "users", "proven"],
  ]);
});

test("A loop over tables may reach each one", () => {
  const repo = new Repo();
  repo.convex(`for (const t of ["goals", "users"] as const) {
  for (const row of await ctx.db.query(t).collect()) await ctx.db.delete(row._id);
}`);
  assert.deepEqual(repo.steps(), [
    ["delete", "goals", "likely"],
    ["delete", "users", "likely"],
    ["query", "goals", "likely"],
    ["query", "users", "likely"],
  ]);
});

test("Code for any table is a gap", () => {
  const repo = new Repo();
  // The type only says "some table", which is not evidence for any one of them.
  const result = repo
    .convex(
      `const t = args.name as import("./types").TableNames;
for (const row of await ctx.db.query(t).collect()) await ctx.db.delete(row._id);`,
    )
    .result();
  assert.deepEqual(result.links, []);
  assert.deepEqual(
    result.gaps.map((g) => g.reason),
    Array(2).fill("this code can work on any table"),
  );
});

test("An id without a type is a gap", () => {
  const repo = new Repo();
  const result = repo.convex("await ctx.db.patch(args.id, {});").result();
  assert.deepEqual(result.links, []);
  assert.deepEqual(
    result.gaps.map((g) => g.reason),
    ["the type of the id does not say which table it belongs to"],
  );
});

test("Named tables work when convex types are missing", () => {
  const repo = new Repo();
  repo.convex('await ctx.db.insert("goals", {});', { types: false });
  assert.deepEqual(repo.steps(), [["insert", "goals", "proven"]]);
});

test("File storage and maps are not tables", () => {
  const repo = new Repo();
  repo.convex(`await ctx.storage.delete("x" as Id<"_storage">);
new Map<string, string>().get("a");`);
  assert.deepEqual(repo.result(), { links: [], gaps: [] });
});

test("A mongoose model call", () => {
  const repo = new Repo();
  repo.mongoose('await Item.findById("1");');
  assert.deepEqual(repo.steps(), [["findById", "Item", "proven"]]);
});

test("Saving a document goes back to the model it came from", () => {
  const repo = new Repo();
  repo.mongoose(`const doc = await Item.findById("1");
if (doc) await doc.save();`);
  assert.deepEqual(repo.steps(), [
    ["findById", "Item", "proven"],
    ["save", "Item", "proven"],
  ]);
});

test("Saving a new document", () => {
  const repo = new Repo();
  repo.mongoose(`const doc = new Item({});
await doc.save();`);
  assert.deepEqual(repo.steps(), [["save", "Item", "proven"]]);
});

test("Saving a document known only by its type", () => {
  const repo = new Repo();
  repo.mongoose("if (given) await given.save();");
  assert.deepEqual(repo.steps(), [["save", "Item", "proven"]]);
});

test("A document that may come from elsewhere is only likely", () => {
  const repo = new Repo();
  repo.mongoose(`let doc = await Item.findById("1");
doc = props.other;
await doc.save();`);
  assert.ok(repo.steps().some((step) => String(step) === String(["save", "Item", "likely"])));
});

test("Saving something unknown is a gap", () => {
  const repo = new Repo();
  const result = repo.mongoose("await props.thing.save();").result();
  assert.deepEqual(result.links, []);
  assert.deepEqual(
    result.gaps.map((g) => g.reason),
    ["the code does not show which model is saved"],
  );
});

test("Find on an array of documents is not a query", () => {
  const repo = new Repo();
  repo.mongoose(`const made = await Item.insertMany([{}]);
made.find((x: any) => x.name === "a");`);
  assert.deepEqual(repo.steps(), [["insertMany", "Item", "proven"]]);
});

test("A local name that hides the model is not the model", () => {
  const repo = new Repo();
  repo.mongoose(`const f = (Item: any) => Item.find({});
f([]);`);
  assert.deepEqual(repo.steps(), []);
});
