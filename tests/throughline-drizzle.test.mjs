import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

const SCHEMA = `import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";
import { relations, type InferSelectModel } from "drizzle-orm";
export const users = pgTable("app_users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  fullName: text("full_name"),
  createdAt: timestamp("created_at").defaultNow(),
});
export const posts = pgTable("app_posts", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  authorId: integer("author_id").references(() => users.id),
}).enableRLS();
export const usersRelations = relations(users, ({ many }) => ({ posts: many(posts) }));
export const postsRelations = relations(posts, ({ one }) => ({
  author: one(users, { fields: [posts.authorId], references: [users.id] }),
}));
export type User = InferSelectModel<typeof users>;
export type NewUser = typeof users.$inferInsert;
`;
const DB = `import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
export const db = drizzle(process.env.URL, { schema });
`;
const HEAD = `import { db } from "./db";
import { users, posts, type User, type NewUser } from "./schema";
import { eq, count, sql } from "drizzle-orm";
`;

class Repo extends Base {
  constructor() {
    super();
    this.file("schema.ts", SCHEMA).file("db.ts", DB);
  }

  run(body, file = "run.ts") {
    return this.file(file, HEAD + body + "\n");
  }

  // "operation table confidence" for each database step.
  steps() {
    return this.engine()
      .facts()
      .database.map((x) => `${x.op} ${x.table} ${x.confidence}`);
  }

  gaps() {
    return this.engine()
      .facts()
      .gaps.map((gap) => gap.reason);
  }

  // The text of each line a change to the line with *needle* could affect.
  affected(file, needle) {
    return this.engine()
      .ripple(file, this.line(file, needle))
      .effects.map((x) => this.text(x.site));
  }

  trace(file, needle) {
    return this.engine()
      .trace(file, this.line(file, needle))
      .steps.map((s) => s.title);
  }
}

const RAW = "it runs SQL written as text";
const UNKNOWN = "which table this query uses is only known when it runs";

test("each table that a query names is a step", () => {
  const repo = new Repo().run(`
export const list = () => db.select().from(users).leftJoin(posts, eq(posts.authorId, users.id)).limit(10);
export const add = (row: NewUser) => db.insert(users).values(row).returning();
export const rename = (id: number) => db.update(users).set({ fullName: "" }).where(eq(users.id, id));
export const drop = (id: number) => db.delete(posts).where(eq(posts.id, id));
export const total = () => db.$count(posts);`);
  assert.deepEqual(repo.steps(), [
    "leftJoin posts proven",
    "from users proven",
    "insert users proven",
    "update users proven",
    "delete posts proven",
    "$count posts proven",
  ]);
  assert.deepEqual(repo.gaps(), []);
});

test("db.query names the table", () => {
  const repo = new Repo().run(`
export const one = (id: number) => db.query.users.findFirst({ where: eq(users.id, id), with: { posts: true } });
export const all = () => db.query.posts.findMany();`);
  assert.deepEqual(repo.steps(), ["findFirst users proven", "findMany posts proven"]);
});

test("db.query is only likely when the client does not say which tables it has", () => {
  const repo = new Repo()
    .file("db.ts", 'import { drizzle } from "drizzle-orm/d1";\nexport const db = drizzle(process.env.URL);\n')
    .run("export const all = () => db.query.posts.findMany();");
  assert.deepEqual(repo.steps(), ["findMany posts likely"]);
});

test("a table is known however it is reached", () => {
  const repo = new Repo().file(
    "run.ts",
    `import * as schema from "./schema";
import { users as people } from "./schema";
import { alias } from "drizzle-orm/pg-core";
import { aliasedTable } from "drizzle-orm";
import { db } from "./db";
const parent = alias(schema.posts, "parent");
export const a = () => db.select().from(schema.users);
export const b = () => db.select().from(people);
export const c = () => db.select().from(parent).innerJoin(aliasedTable(schema.users, "u"), undefined);
export const d = (tx: any) => tx.insert(schema.posts).values({ title: "" });
export const e = (isUser: boolean) => db.delete(isUser ? schema.users : schema.posts);`,
  );
  assert.deepEqual(repo.steps(), [
    "from users proven",
    "from users proven",
    "innerJoin users proven",
    "from posts proven",
    "insert posts proven",
    "delete users likely",
    "delete posts likely",
  ]);
});

test("tables can be made in other ways", () => {
  const repo = new Repo()
    .file(
      "more.ts",
      `import { pgTableCreator, pgSchema } from "drizzle-orm/pg-core";
import { sqliteTable, integer } from "drizzle-orm/sqlite-core";
const createTable = pgTableCreator((name) => "app_" + name);
export const teams = createTable("team", (d) => ({
  id: d.integer(),
  name: d.varchar({ length: 20 }),
}), (t) => [t.id]);
export const logs = pgSchema("audit").table("logs", { id: integer("id") });
export const notes = sqliteTable("notes", { id: integer("id"), isDone: integer("done", { mode: "boolean" }) });`,
    )
    .file(
      "run.ts",
      `import { db } from "./db";
import { teams, logs, notes } from "./more";
export const a = () => db.select().from(teams);
export const b = () => db.select().from(logs);
export const c = () => db.select().from(notes);`,
    );
  assert.deepEqual(repo.steps(), ["from teams proven", "from logs proven", "from notes proven"]);
  repo.file(
    "name.ts",
    'import { teams } from "./more";\nexport const nameOf = (t: typeof teams.$inferSelect) => t.name;',
  );
  assert.deepEqual(repo.affected("more.ts", "name: d.varchar"), [
    "export const nameOf = (t: typeof teams.$inferSelect) => t.name;",
  ]);
});

test("a query on another query reads only the table inside", () => {
  const repo = new Repo().run(`
export function busy() {
  const inner = db.select({ id: posts.authorId, n: count() }).from(posts).groupBy(posts.authorId).as("inner");
  return db.select().from(inner);
}`);
  assert.deepEqual(repo.steps(), ["from posts proven"]);
  assert.deepEqual(repo.gaps(), []);
});

test("what cannot be read from the code is a gap", () => {
  const repo = new Repo().run(`
import type { PgTable } from "drizzle-orm/pg-core";
export const clear = (table: PgTable) => db.delete(table);
export const raw = () => db.execute(sql\`select 1\`);
export const plain = () => db.select().from(users).execute();`);
  assert.deepEqual(repo.steps(), ["from users proven"]);
  assert.deepEqual(repo.gaps(), [UNKNOWN, RAW]);
  assert.deepEqual(repo.trace("run.ts", "const raw"), ["raw runs", `Not followed: ${RAW}`]);
});

test("other things with the same method names are left alone", () => {
  const repo = new Repo().run(`
export const seen = new Map<string, User>();
export const forget = (key: string) => seen.delete(key);
export const copy = (rows: User[]) => Array.from(rows);`);
  assert.deepEqual(repo.steps(), []);
  assert.deepEqual(repo.gaps(), []);
});

test("a repo without Drizzle gets no types for it", () => {
  const repo = new Base().file("a.ts", "export const list = (db: any, users: any) => db.select().from(users);");
  assert.deepEqual(repo.engine().facts().database, []);
});

test("a trace goes into a transaction and through a wrapper", () => {
  const repo = new Repo().run(`
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function asUser<T>(id: number, work: (tx: Tx) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql\`set local role app\`);
    return work(tx);
  });
}
export async function publish(id: number) {
  return asUser(id, async (tx) => {
    await tx.insert(posts).values({ title: "", authorId: id });
    await tx.update(users).set({ fullName: "" }).where(eq(users.id, id));
  });
}`);
  assert.deepEqual(repo.trace("run.ts", "function publish"), [
    "publish runs",
    "asUser runs",
    `Not followed: ${RAW}`,
    "work runs",
    "Adds to posts",
    "Updates users",
  ]);
});

test("a change to a column reaches what filters by it, reads it and writes it", () => {
  const repo = new Repo().run(`
export const byEmail = (email: string) =>
  db
    .select()
    .from(users)
    .where(eq(users.email, email));
export const add = () => db.insert(users).values({
  email: "a@b.c",
  fullName: "A",
});
export const domain = (user: User) => user.email.split("@")[1];
export const title = (user: User) => user.fullName;`);
  assert.deepEqual(repo.affected("schema.ts", "email: text"), [
    ".where(eq(users.email, email));",
    'email: "a@b.c",',
    'export const domain = (user: User) => user.email.split("@")[1];',
  ]);
});

test("a column is followed under the name a query gives it", () => {
  const repo = new Repo().run(`
export const names = () => db.select({ id: users.id, label: users.fullName }).from(users);
export async function show() {
  const rows = await names();
  console.log(rows[0].id);
  return rows.map((row) => row.label);
}`);
  const found = repo.affected("schema.ts", "fullName: text");
  assert.ok(found.includes("return rows.map((row) => row.label);"));
  assert.ok(!found.includes("console.log(rows[0].id);"));
});

test("a column is followed to a value that is saved from a typed object", () => {
  const repo = new Repo().run(`
function save(id: number, data: { fullName: string }) {
  return db.update(users).set({ ...data }).where(eq(users.id, id));
}
export const reset = () => save(1, {
  fullName: "None",
});`);
  assert.ok(repo.affected("schema.ts", "fullName: text").includes('fullName: "None",'));
});

test("what is saved reaches the code that reads the same column", () => {
  const repo = new Repo().run(`
export const rename = (name: string) =>
  db
    .update(users)
    .set({ fullName: name + "!" });
export async function greet() {
  const [user] = await db.select().from(users);
  console.log(user.email);
  return "Hi " + user.fullName;
}
export async function greetAuthor() {
  const rows = await db.select().from(posts).leftJoin(users, eq(users.id, posts.authorId));
  console.log(rows[0].app_posts.title);
  return "By " + rows[0].app_users.fullName;
}
export async function short() {
  const [row] = await db.select({ who: users.fullName, mail: users.email }).from(users);
  console.log(row.mail);
  return "To " + row.who;
}`);
  assert.deepEqual(repo.affected("run.ts", ".set({ fullName"), [
    'return "Hi " + user.fullName;',
    'return "By " + rows[0].app_users.fullName;',
    'return "To " + row.who;',
  ]);
  const { targets, effects } = repo.engine().ripple("run.ts", repo.line("run.ts", ".set({ fullName"));
  assert.deepEqual(targets, ['.set({ fullName: name + "!" });']);
  assert.ok(effects.every((x) => x.confidence === "likely"));
});

test("returning() gives back what was saved", () => {
  const repo = new Repo().run(`
export async function add(email: string) {
  const [made] = await db.insert(users).values({
    email: email.trim(),
    fullName: "A",
  }).returning({ id: users.id, address: users.email });
  console.log(made.id);
  return made.address;
}`);
  const found = repo.affected("run.ts", "email: email.trim()");
  assert.ok(found.includes("return made.address;"));
  assert.ok(!found.includes("console.log(made.id);"));
});

test("relations are not a way for a column to reach everything", () => {
  const repo = new Repo().run("export const list = () => db.select().from(users);");
  assert.deepEqual(repo.affected("schema.ts", "authorId: integer"), [
    "author: one(users, { fields: [posts.authorId], references: [users.id] }),",
  ]);
});

test("a change goes into the function that a wrapper was given", () => {
  const repo = new Repo().run(`
function withUser(action: (user: User) => string) {
  return async () => {
    const [user] = await db.select().from(users);
    return action(user);
  };
}
export const hello = withUser((user) => "Hello " + user.email);`);
  assert.ok(
    repo.affected("run.ts", "const [user]").includes('export const hello = withUser((user) => "Hello " + user.email);'),
  );
});
