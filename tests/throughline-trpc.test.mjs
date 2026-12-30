import assert from "node:assert/strict";
import test from "node:test";
import { trpcTypes } from "../throughline/trpc-types.mjs";
import { Repo as Base } from "./throughline-repo.mjs";

const INIT = `import { initTRPC, TRPCError } from "@trpc/server";
import { db } from "./db";
export const createContext = async (opts: { headers: Headers }) => ({ db, userName: opts.headers.get("x") });
const t = initTRPC.context<typeof createContext>().create({});
export const router = t.router;
export const publicProcedure = t.procedure;
const isUser = t.middleware(async ({ ctx, next }) => {
  const user = await ctx.db.select().from(users);
  if (!user) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { user: user[0] } });
});
export const userProcedure = t.procedure.use(isUser);
export const createCallerFactory = t.createCallerFactory;
`.replace('from "./db";', 'from "./db";\nimport { users } from "./schema";');
const SCHEMA = `import { pgTable, text } from "drizzle-orm/pg-core";
export const users = pgTable("users", { id: text("id"), name: text("name") });
export const posts = pgTable("posts", { id: text("id"), title: text("title") });
`;
const POSTS = `import { z } from "zod";
import { router, publicProcedure, userProcedure } from "./init";
import { posts } from "./schema";
export const postRouter = router({
  all: publicProcedure.input(z.object({ limit: z.number() })).query(async ({ ctx, input }) => {
    const rows = await ctx.db.select().from(posts).limit(input.limit);
    return { rows, total: rows.length };
  }),
  pages: publicProcedure.query(async ({ ctx }) => ({ items: await ctx.db.select().from(posts) })),
  create: userProcedure.input(z.object({ title: z.string() })).mutation(async ({ ctx, input }) => {
    const title = input.title.trim();
    await ctx.db.insert(posts).values({ id: ctx.user.id, title });
    return { saved: title };
  }),
});
`;
const APP = `import { router, publicProcedure } from "./init";
import { postRouter } from "./posts";
const hello = publicProcedure.query(() => "hello");
export const appRouter = router({ post: postRouter, hello });
export type AppRouter = typeof appRouter;
`;
const REACT = `import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "./app";
export const api = createTRPCReact<AppRouter>();
`;
const NEW = `import { createTRPCContext } from "@trpc/tanstack-react-query";
import type { AppRouter } from "./app";
export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();
`;

class Repo extends Base {
  constructor() {
    super();
    this.file("db.ts", 'import { drizzle } from "drizzle-orm/node-postgres";\nexport const db = drizzle("");\n')
      .file("schema.ts", SCHEMA)
      .file("init.ts", INIT)
      .file("posts.ts", POSTS)
      .file("app.ts", APP)
      .file("api.ts", REACT)
      .file("trpc.ts", NEW);
  }

  // A page that uses `api.post.all.useQuery()`.
  page(body) {
    return this.file("page.tsx", 'import { api } from "./api";\n' + body + "\n");
  }

  // A page that uses `useQuery(trpc.post.all.queryOptions())`.
  newPage(body) {
    const head = `import { useQuery, useQueries, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "./trpc";
`;
    return this.file("page.tsx", head + body + "\n");
  }

  queries() {
    return this.engine()
      .queries()
      .map((x) => `${x.what} ${x.handler.name}`)
      .sort();
  }

  steps(needle, file = "page.tsx") {
    return this.engine()
      .trace(file, this.line(file, needle))
      .steps.slice(1)
      .filter((s) => s.kind !== "call")
      .map((s) => [s.title, ...s.when].join(" | "));
  }

  affects(file, needle) {
    return this.engine()
      .ripple(file, this.line(file, needle))
      .effects.map((x) => this.text(x.site));
  }
}

test("Types are added only for a repo that uses tRPC", () => {
  assert.deepEqual(trpcTypes({ "a.ts": 'import x from "y";', "b.md": '"@trpc/server"' }), {});
  const types = trpcTypes({ "a.ts": 'import { fetchRequestHandler } from "@trpc/server/adapters/fetch";' });
  assert.ok(types["node_modules/@trpc/server/index.d.ts"]);
  assert.ok(types["node_modules/@trpc/server/adapters/fetch/index.d.ts"]);
});

test("Hooks run the procedure they name, down to the database", () => {
  const repo = new Repo().page(`export function Page() {
  const { data } = api.post.all.useQuery({ limit: 9 });
  const { mutate } = api.post.create.useMutation();
  const onSave = () => mutate({ title: "a" });
  return <button onClick={onSave}>{data?.total}</button>;
}`);
  assert.deepEqual(repo.queries(), ["loads post.all", "sends post.create"]);
  assert.deepEqual(repo.steps("function Page"), ["Runs post.all on the server", "Reads posts"]);
  // What `.use(...)` checks comes first.
  assert.deepEqual(repo.steps("const onSave"), ["Runs post.create on the server", "Reads users", "Adds to posts"]);
});

test("Every way to ask on the server is read", () => {
  const repo = new Repo()
    .file(
      "server.ts",
      `import { createTRPCClient } from "@trpc/client";
import { createServerSideHelpers } from "@trpc/react-query/server";
import { createHydrationHelpers } from "@trpc/react-query/rsc";
import { createCallerFactory } from "./init";
import { appRouter, type AppRouter } from "./app";
const caller = createCallerFactory(appRouter)({});
const client = createTRPCClient<AppRouter>({ links: [] });
const helpers = createServerSideHelpers({ router: appRouter, ctx: {} });
const { trpc } = createHydrationHelpers<AppRouter>(caller, () => null);
export const a = () => caller.post.all({ limit: 1 });
export const b = () => client.post.create.mutate({ title: "b" });
export const c = () => helpers.post.pages.prefetch();
export const d = () => trpc.hello();
export const e = () => trpc.post.all.prefetch({ limit: 2 });
export const f = () => appRouter.createCaller({}).hello();
`,
    )
    .page("export const x = 1;");
  assert.deepEqual(repo.queries(), [
    "loads hello",
    "loads hello",
    "loads post.all",
    "loads post.all",
    "loads post.pages",
    "sends post.create",
  ]);
});

test("Routers that are merged, spread, loaded late or given another name still lead to the procedure", () => {
  const repo = new Repo().page(`export function Page() {
  api.a.useQuery();
  api.b.useQuery();
  api.late.pages.useQuery();
  api.plain.deep.c.useQuery();
}`);
  repo.file(
    "app.ts",
    `import { lazy, mergeRouters } from "@trpc/server";
import { router, publicProcedure as open } from "./init";
const base = open.meta({ a: 1 });
const one = router({ a: base.query(() => 1) });
const two = { b: open.query(() => 2) };
const plain = { deep: { c: open.query(() => 3) } };
export const appRouter = mergeRouters(one, router({ ...two, plain, late: lazy(() => import("./posts")) }));
export type AppRouter = typeof appRouter;
`,
  );
  assert.deepEqual(repo.queries(), ["loads a", "loads b", "loads late.pages", "loads plain.deep.c"]);
});

test("Options made by tRPC are followed to the hook that gets them", () => {
  const repo = new Repo().newPage(`export function Page({ ids }: { ids: number[] }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const kept = trpc.post.pages.infiniteQueryOptions({}, { getNextPageParam: () => 1 });
  useInfiniteQuery(kept);
  useQuery({ ...trpc.post.all.queryOptions({ limit: 9 }), enabled: ids.length > 0 });
  useQueries({ queries: ids.map((limit) => trpc.post.all.queryOptions({ limit })) });
  void client.prefetchQuery(trpc.hello.queryOptions());
  const save = useMutation(trpc.post.create.mutationOptions({
    onSuccess: () => client.invalidateQueries(trpc.post.pathFilter()),
  }));
  const onSave = () => save.mutate({ title: "a" });
}`);
  assert.deepEqual(repo.queries(), [
    "again post.all",
    "again post.pages",
    "loads hello",
    "loads post.all",
    "loads post.all",
    "loads post.pages",
    "sends post.create",
  ]);
  assert.deepEqual(repo.steps("const onSave"), [
    "Runs post.create on the server",
    "Reads users",
    "Adds to posts",
    "Runs post.pages on the server again",
    "Reads posts",
    "Runs post.all on the server again",
    "Reads posts",
  ]);
  assert.ok(repo.steps("function Page").includes("Runs post.all on the server | ids.length > 0"));
});

test("A reload has to name the same input, and says so when nothing has it", () => {
  const repo = new Repo().page(`export function Page() {
  api.post.all.useQuery({ limit: 12 });
  const utils = api.useUtils();
  const same = () => utils.post.all.invalidate({ limit: 12 });
  const any = () => utils.post.invalidate();
  const other = () => utils.post.all.invalidate({ limit: 9 });
  const everything = () => utils.invalidate();
}`);
  const again = ["Runs post.all on the server again", "Reads posts"];
  assert.deepEqual(repo.steps("const same"), again);
  assert.deepEqual(repo.steps("const any"), again);
  assert.deepEqual(repo.steps("const other"), [
    "Not followed: no query has the key [post.all with other input], so nothing is loaded again",
  ]);
  assert.deepEqual(repo.steps("const everything"), ["Not followed: everything that is on the screen is loaded again"]);
});

test("A key for one answer is not the key for pages of answers", () => {
  const repo = new Repo().newPage(`export function Page() {
  const trpc = useTRPC();
  const client = useQueryClient();
  useInfiniteQuery(trpc.post.pages.infiniteQueryOptions());
  const wrong = () => client.invalidateQueries({ queryKey: trpc.post.pages.queryKey() });
  const right = () => client.invalidateQueries({ queryKey: trpc.post.pages.infiniteQueryKey() });
}`);
  assert.match(repo.steps("const wrong")[0], /^Not followed: no query has the key/);
  assert.deepEqual(repo.steps("const right"), ["Runs post.pages on the server again", "Reads posts"]);
});

test("Two hooks with the same question share one answer", () => {
  const repo = new Repo().page(`export function Page({ id }: { id: number }) {
  api.post.all.useQuery({ limit: 9 });
  api.post.all.useQuery({ limit: 9 });
  api.post.all.useQuery({ limit: id });
}`);
  assert.deepEqual(repo.steps("function Page"), [
    "Runs post.all on the server",
    "Reads posts",
    "Shares the answer of post.all",
    "Runs post.all on the server",
    "Reads posts",
  ]);
});

test("What a procedure gives reaches every place that asks for it", () => {
  const repo = new Repo().page(`export function Page() {
  const { data } = api.post.all.useQuery({ limit: 9 });
  const [pages] = api.post.pages.useSuspenseInfiniteQuery({});
  const save = api.post.create.useMutation({
    onSuccess: (done) => alert(done.saved),
  });
  const onSave = async () => {
    const answer = await save.mutateAsync({ title: "a" }, { onSuccess: (late) => log(late.saved) });
    show(answer.saved);
  };
  return <p title={pages.pages[0].items.length}>{data?.total}</p>;
}`);
  const total = repo.affects("posts.ts", "return { rows, total");
  assert.ok(total.includes("return <p title={pages.pages[0].items.length}>{data?.total}</p>;"));
  assert.ok(repo.affects("posts.ts", "pages: publicProcedure").length);
  const saved = repo.affects("posts.ts", "return { saved: title }");
  assert.ok(saved.includes("onSuccess: (done) => alert(done.saved),"));
  assert.ok(saved.includes("show(answer.saved);"));
  assert.ok(saved.some((text) => text.includes("log(late.saved)")));
});

test("What is given to a hook or mutation reaches the procedure as its input", () => {
  const repo = new Repo().page(`export function Page({ start }: { start: string }) {
  const title = start;
  const limit = start.length;
  api.post.all.useQuery({ limit });
  const { mutate } = api.post.create.useMutation();
  return <button onClick={() => mutate({ title })} />;
}`);
  assert.ok(repo.affects("page.tsx", "const title").includes("const title = input.title.trim();"));
  assert.ok(
    repo
      .affects("page.tsx", "const limit")
      .includes("const rows = await ctx.db.select().from(posts).limit(input.limit);"),
  );
});

test("What a check adds to the context reaches the procedures behind it", () => {
  const repo = new Repo().page("export const x = 1;");
  assert.ok(
    repo.affects("init.ts", "return next({").includes("await ctx.db.insert(posts).values({ id: ctx.user.id, title });"),
  );
});

test("What `.input(...)` accepts reaches the code that reads it", () => {
  const repo = new Repo().page("export const x = 1;");
  repo.file(
    "posts.ts",
    POSTS.replace(".input(z.object({ title: z.string() }))", "\n    .input(z.object({ title: z.string() }))\n    "),
  );
  assert.ok(repo.affects("posts.ts", ".input(z.object({ title").includes("const title = input.title.trim();"));
});

test("Changing a check affects every procedure behind it, and no other", () => {
  const repo = new Repo().page(`export function Page() {
  const all = api.post.all.useQuery({ limit: 9 });
  const save = api.post.create.useMutation();
}`);
  const affected = repo.affects("init.ts", "if (!user) throw");
  assert.ok(affected.includes("const save = api.post.create.useMutation();"));
  assert.ok(!affected.some((text) => text.includes("api.post.all")));
});

test("Data put in place by hand is shown by the hooks with that key", () => {
  const repo = new Repo().page(`export function Page() {
  const { data } = api.post.all.useQuery({ limit: 9 });
  const utils = api.useUtils();
  const onSave = () => {
    const count = 3;
    utils.post.all.setData({ limit: 9 }, { rows: [], total: count });
  };
  return <p onClick={onSave}>{data?.total}</p>;
}`);
  assert.ok(repo.affects("page.tsx", "const count").includes("return <p onClick={onSave}>{data?.total}</p>;"));
});

test("Procedures that nothing on the screen runs are listed as server code", () => {
  const repo = new Repo().page(`export function Page() {
  return <p>{api.post.all.useQuery({ limit: 9 }).data?.total}</p>;
}`);
  const names = repo
    .engine()
    .actions()
    .filter((action) => action.trigger === "server")
    .map((action) => action.name);
  assert.ok(names.some((name) => /post\.create$/.test(name)));
});

test("A client whose router is not in the repo is left alone", () => {
  const repo = new Repo().page("export function Page() { return api.post.all.useQuery({}); }");
  repo.file("api.ts", REACT.replace("./app", "@elsewhere/api"));
  assert.deepEqual(repo.queries(), []);
  assert.deepEqual(repo.steps("function Page"), []);
});
