import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

const API = `export declare const api: any;
export declare const internal: any;
`;
const SERVER = `import { mutation } from "./server";
export const create = mutation({
  args: {},
  handler: async (ctx: any, args: any) => {
    if (!args.name) throw new Error("empty");
    return await ctx.db.insert("goals", args);
  },
});
`;
const HOOK = `import { useCallback } from "react";
import { api } from "./convex/_generated/api";
declare const useMutation: any;
interface Goals { createGoal: (name: string) => Promise<void>; other: () => void }
export function useGoals(): Goals {
  const create = useMutation(api.goals.create);
  const createGoal = useCallback(async (name: string) => {
    await create({ name });
  }, [create]);
  const other = () => {};
  return { createGoal, other };
}
`;

class Repo extends Base {
  constructor() {
    super();
    this.file(
      "node_modules/ctx/index.d.ts",
      `export interface GenericDatabaseWriter { insert(table: string, value: object): Promise<void> }
export declare const ctx: { db: GenericDatabaseWriter };
`,
    );
    this.file("node_modules/react/index.d.ts", "export function useCallback<T>(f: T, d: any): T;\n");
    this.file("convex/_generated/api.d.ts", API);
    this.file("convex/server.ts", "export declare const mutation: any;\nexport declare const action: any;\n");
  }

  result(file, needle) {
    return this.engine().trace(file, this.line(file, needle));
  }

  steps(file, needle) {
    return this.result(file, needle).steps.map((step) => [step.depth, step.title]);
  }

  actions() {
    return this.engine().actions();
  }
}

function goals(repo, body) {
  repo.file("convex/goals.ts", SERVER).file("hook.ts", HOOK);
  return repo.file(
    "page.tsx",
    `import { useGoals } from "./hook";
export function Page() {
  const { createGoal, other } = useGoals();
  const save = async () => {
${body}
  };
  return <button onClick={save}>Save goal</button>;
}
`,
  );
}

test("A convex call is followed from the page to the table", () => {
  const repo = new Repo();
  goals(repo, '    await createGoal("x");');
  assert.deepEqual(repo.steps("page.tsx", "const save"), [
    [0, "save runs"],
    [1, "createGoal runs"],
    [2, "Runs goals.create on Convex"],
    [3, "Adds to goals"],
  ]);
});

test("Each step says where it is and what it opens", () => {
  const repo = new Repo();
  goals(repo, '    await createGoal("x");');
  const [start, call, network, database] = repo.result("page.tsx", "const save").steps;
  assert.deepEqual(start.site, { file: "page.tsx", line: 4 });
  assert.deepEqual(call.site, { file: "page.tsx", line: 5 });
  assert.deepEqual(call.to, { file: "hook.ts", line: 7 });
  assert.deepEqual([network.kind, network.site], ["network", { file: "hook.ts", line: 8 }]);
  assert.deepEqual(network.to, { file: "convex/goals.ts", line: 4 });
  assert.deepEqual([database.kind, database.site], ["database", { file: "convex/goals.ts", line: 6 }]);
  assert.deepEqual([...new Set([start, call, network, database].map((s) => s.confidence))], ["proven"]);
});

test("Calls that reach nothing are only counted", () => {
  const repo = new Repo();
  goals(
    repo,
    `    other();
    await createGoal("x");
    other();`,
  );
  const result = repo.result("page.tsx", "const save");
  assert.deepEqual(result.steps.map((s) => s.title).slice(0, 2), ["save runs", "createGoal runs"]);
  assert.deepEqual(result.left_out, 2);
});

test("A step inside a condition says so", () => {
  const repo = new Repo();
  // Why: listing both branches as if they always run would invent a flow.
  goals(
    repo,
    `    if (name) {
      other();
    } else {
      await createGoal("x");
    }`,
  );
  assert.deepEqual(repo.result("page.tsx", "const save").steps[1].when, ["not: name"]);
});

test("A step that only runs on failure says so", () => {
  const repo = new Repo();
  goals(
    repo,
    `    try {
      other();
    } catch {
      await createGoal("x");
    }`,
  );
  assert.deepEqual(repo.result("page.tsx", "const save").steps[1].when, ["something fails"]);
});

test("A short circuit is a condition", () => {
  const repo = new Repo();
  goals(repo, '    ready && createGoal("x");');
  assert.deepEqual(repo.result("page.tsx", "const save").steps[1].when, ["ready"]);
});

test("A function written inside a call runs there", () => {
  const repo = new Repo();
  goals(
    repo,
    `    names.forEach(async (n) => {
      await createGoal(n);
    });`,
  );
  assert.ok(repo.steps("page.tsx", "const save").some((step) => String(step) === String([1, "createGoal runs"])));
});

test("A function that is only defined does not run", () => {
  const repo = new Repo();
  goals(repo, '    const later = () => createGoal("x");');
  assert.deepEqual(repo.steps("page.tsx", "const save"), [[0, "save runs"]]);
});

test("Steps come in the order they run", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `import { ctx } from "ctx";
async function first() { return ctx.db.insert("a", {}); }
async function second(x: any) { return ctx.db.insert("b", {}); }
export async function go() {
  await second(await first());
}
`,
  );
  assert.deepEqual(
    repo.steps("a.ts", "function go").map(([, title]) => title),
    ["go runs", "first runs", "Adds to a", "second runs", "Adds to b"],
  );
});

test("Functions that call each other end", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `import { ctx } from "ctx";
export function ping() {
  ctx.db.insert("a", {});
  pong();
}
function pong() {
  ping();
}
`,
  );
  assert.deepEqual(repo.steps("a.ts", "function ping"), [
    [0, "ping runs"],
    [1, "Adds to a"],
  ]);
});

test("A convex function running another is followed", () => {
  const repo = new Repo();
  repo.file("convex/goals.ts", SERVER);
  repo.file(
    "convex/jobs.ts",
    `import { action } from "./server";
import { internal } from "./_generated/api";
export const nightly = action({
  handler: async (ctx: any) => {
    await ctx.runMutation(internal.goals.create, {});
    await ctx.scheduler.runAfter(0, internal.goals.create, {});
  },
});
`,
  );
  const result = repo.result("convex/jobs.ts", "export const nightly");
  assert.deepEqual(
    result.steps.map((s) => [s.title, s.when]),
    [
      ["nightly runs", []],
      ["Runs goals.create on Convex", []],
      ["Adds to goals", []],
      ["Runs goals.create on Convex", ["later, on a schedule"]],
      ["Adds to goals", []],
    ],
  );
});

test("A fetch is followed into its route", () => {
  const repo = new Repo();
  repo.file(
    "app/api/items/route.ts",
    `import { ctx } from "ctx";
export async function POST(request: Request) {
  await ctx.db.insert("items", {});
  return Response.json({});
}
`,
  );
  repo.file(
    "app/page.tsx",
    `export function send() {
  return fetch("/api/items", { method: "POST" });
}
`,
  );
  assert.deepEqual(repo.steps("app/page.tsx", "function send"), [
    [0, "send runs"],
    [1, "Sends POST /api/items"],
    [2, "Adds to items"],
  ]);
});

test("A request with no known route is a gap", () => {
  const repo = new Repo();
  repo.file(
    "app/page.tsx",
    `export function send(url: string) {
  return fetch(url);
}
`,
  );
  const [, gap] = repo.result("app/page.tsx", "function send").steps;
  assert.deepEqual([gap.kind, gap.site.line], ["gap", 2]);
});

test("A function passed in is a gap not a guess", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export function run(onDone: () => void) {
  onDone();
}
`,
  );
  const [, gap] = repo.result("a.ts", "function run").steps;
  assert.deepEqual(gap.kind, "gap");
  assert.deepEqual(gap.title, "onDone is passed in, so what it runs is not known here");
});

test("A function from react context is found", () => {
  const repo = new Repo();
  repo.file(
    "auth.tsx",
    `import { createContext, useContext } from "react";
import { ctx } from "ctx";
const Auth = createContext<{ login: () => void } | null>(null);
export function Provider({ children }: any) {
  const login = () => { ctx.db.insert("sessions", {}); };
  return <Auth.Provider value={{ login }}>{children}</Auth.Provider>;
}
export function useAuth() {
  const value = useContext(Auth);
  if (!value) throw new Error("no provider");
  return value;
}
`,
  );
  repo.file(
    "node_modules/react/index.d.ts",
    `export function useContext<T>(c: any): T;
export function createContext<T>(v: T): any;
`,
  );
  repo.file(
    "page.tsx",
    `import { useAuth } from "./auth";
export function Page() {
  const { login } = useAuth();
  const go = () => login();
  return <a onClick={go}>Sign in</a>;
}
`,
  );
  assert.deepEqual(repo.steps("page.tsx", "const go"), [
    [0, "go runs"],
    [1, "login runs"],
    [2, "Adds to sessions"],
  ]);
});

test("A line with no function has no trace", () => {
  const repo = new Repo();
  repo.file("a.ts", "export const a = 1;\n");
  assert.deepEqual(repo.result("a.ts", "const a").steps, []);
});

test("Actions are what a person can do and what it reaches", () => {
  const repo = new Repo();
  goals(repo, '    await createGoal("x");');
  const [action] = repo
    .actions()
    .filter((a) => a.trigger === "onClick")
    .map((a) => a);
  assert.deepEqual([action.name, action.label, action.component], ["save", "Save goal", "Page"]);
  assert.deepEqual(action.site, { file: "page.tsx", line: 4 });
  assert.deepEqual(action.reaches, ["Runs goals.create on Convex", "Adds to goals"]);
});

test("Actions leave out handlers that reach nothing", () => {
  const repo = new Repo();
  goals(repo, "    other();");
  assert.deepEqual(
    repo
      .actions()
      .filter((a) => a.trigger === "onClick")
      .map((a) => a),
    [],
  );
});

test("Server functions nothing on screen reaches are actions too", () => {
  const repo = new Repo();
  repo.file("convex/goals.ts", SERVER);
  const [action] = repo.actions();
  assert.deepEqual(
    [action.name, action.trigger, action.site],
    ["goals.create", "server", { file: "convex/goals.ts", line: 2 }],
  );
});

test("A route is named by its address, without the folders Next.js leaves out", () => {
  const repo = new Repo();
  const code = `import { ctx } from "ctx";
export async function GET() {
  await ctx.db.insert("votes", {});
}
`;
  for (const folder of ["src/app/(chat)/api/vote", "apps/web/app/@modal/app/[id]", "app"])
    repo.file(`${folder}/route.ts`, code);
  const names = repo.actions().map((action) => action.name);
  assert.deepEqual(names.sort(), ["GET /", "GET /api/vote", "GET /app/[id]"]);
});

for (const name of ["loose.goals.create", "(api as any).goals.create"]) {
  test("A renamed convex api is still recognised", () => {
    const repo = new Repo();
    // Why: `const typedApi = api as any` is a common way around Convex's deep types.
    repo.file("convex/goals.ts", SERVER);
    repo.file(
      "page.tsx",
      `import { api } from "./convex/_generated/api";
declare const useMutation: any;
export function Page() {
  const loose = api as any;
  const create = useMutation(${name});
  const save = () => create({});
  return <button onClick={save} />;
}
`,
    );
    assert.deepEqual(repo.steps("page.tsx", "const save"), [
      [0, "save runs"],
      [1, "Runs goals.create on Convex"],
      [2, "Adds to goals"],
    ]);
  });
}

test("A layout runs for every page inside it", () => {
  const repo = new Repo();
  repo.file("convex/goals.ts", SERVER);
  repo.file(
    "app/(main)/shop/layout.tsx",
    `import { api } from "../../../convex/_generated/api";
declare const useQuery: any;
export default function Layout() {
  useQuery(api.goals.create);
  return null;
}
`,
  );
  assert.deepEqual(
    repo.actions().map((a) => a.name),
    ["Open any page under /shop"],
  );
});

test("A convex query that can be skipped is conditional", () => {
  const repo = new Repo();
  repo.file("convex/goals.ts", SERVER);
  repo.file(
    "page.tsx",
    `import { api } from "./convex/_generated/api";
declare const useQuery: any;
export function Page({ id }: any) {
  useQuery(id ? api.goals.create : "skip", {});
  return null;
}
`,
  );
  const step = repo.result("page.tsx", "function Page").steps[1];
  assert.deepEqual([step.title, step.when], ["Runs goals.create on Convex", ["id"]]);
});

test("A function run on the spot is not a step of its own", () => {
  const repo = new Repo();
  goals(repo, '    if (name) (async () => { if (ready) await createGoal("x"); })();');
  const step = repo.result("page.tsx", "const save").steps[1];
  assert.deepEqual([step.title, step.when], ["createGoal runs", ["name", "ready"]]);
});
const FORM = `import { useForm } from "forms";
import { ctx } from "ctx";
export default function Page() {
  const { handleSubmit } = useForm();
  async function onSubmit() {
    ctx.db.insert("a", {});
  }
  return <form onSubmit={handleSubmit(onSubmit)}><button>Save</button></form>;
}
`;

test("Opening a page does not submit its form", () => {
  const repo = new Repo();
  // Why: `handleSubmit(onSubmit)` is a call made while the page is drawn, but it only prepares the handler.
  repo.file(
    "node_modules/forms/index.d.ts",
    "export function useForm(): { handleSubmit(f: () => any): () => void };\n",
  );
  repo.file("app/page.tsx", FORM);
  assert.deepEqual(repo.steps("app/page.tsx", "function Page"), [[0, "Page runs"]]);
  const [action] = repo.actions();
  assert.deepEqual([action.name, action.trigger, action.reaches], ["onSubmit", "onSubmit", ["Adds to a"]]);
});

for (const [call, confidence] of [
  ["list.forEach", "proven"],
  ["outside", "likely"],
]) {
  test("A function given to unknown code only likely runs", () => {
    const repo = new Repo();
    repo.file(
      "a.ts",
      `import { ctx } from "ctx";
declare const list: any;
declare const outside: any;
export function go() {
  ${call}(() => ctx.db.insert("a", {}));
}
`,
    );
    assert.deepEqual(repo.result("a.ts", "function go").steps[1].confidence, confidence);
  });
}

test("An action names the pages that can show it", () => {
  const repo = new Repo();
  // Why: the map of a repo joins pages to tables, and most buttons are in components, not in the page itself.
  goals(repo, '    await createGoal("x");');
  repo.file(
    "list.tsx",
    `import { Page as Form } from "./page";
export const List = () => <Form />;
`,
  );
  repo.file(
    "app/goals/page.tsx",
    `import { List } from "../../list";
export default () => <List />;
`,
  );
  repo.file(
    "app/about/page.tsx",
    `import type { List } from "../../list";
export default () => null;
`,
  );
  const [action] = repo
    .actions()
    .filter((a) => a.trigger === "onClick")
    .map((a) => a);
  assert.deepEqual(action.pages, ["app/goals/page.tsx"]);
});

test("A page does not take over the actions of a page it imports", () => {
  const repo = new Repo();
  goals(repo, '    await createGoal("x");');
  repo.file(
    "app/one/page.tsx",
    `import { Page } from "../../page";
export default () => <Page />;
`,
  );
  repo.file(
    "app/two/page.tsx",
    `import One from "../one/page";
export const x = One;
export default () => null;
`,
  );
  const [action] = repo
    .actions()
    .filter((a) => a.trigger === "onClick")
    .map((a) => a);
  assert.deepEqual(action.pages, ["app/one/page.tsx"]);
});

test("An action says which tables it reads and which it changes", () => {
  const repo = new Repo();
  repo.file("node_modules/ctx/index.d.ts", "").file("convex/goals.ts", SERVER);
  repo.file(
    "app/page.tsx",
    `import { api } from "../convex/_generated/api";
declare const useQuery: any;
export default function Page() {
  useQuery(api.goals.create);
  return null;
}
`,
  );
  const [action] = repo.actions();
  assert.deepEqual([action.pages, action.tables], [["app/page.tsx"], [{ name: "goals", changes: true }]]);
});

test("A function is followed again when it is given something else to run", () => {
  const repo = new Repo()
    .file("app/api/items/route.ts", `export async function POST() {}\n`)
    .file(
      "run.ts",
      `function run(work: any) { return work(); }
export default { run };
`,
    )
    .file(
      "a.ts",
      `import tools from "./run";
export const first = () => tools.run([]);
export const second = () => tools.run(() => fetch("/api/items", { method: "POST" }));
`,
    );
  const titles = (line) =>
    repo
      .engine()
      .trace("a.ts", line)
      .steps.map((step) => step.title);
  titles(2);
  assert.equal(titles(3).at(-1), "Sends POST /api/items");
});

const WRAPPED = `import { withUser } from "../../../with-user";
declare const Response: any;
export const POST = withUser(async (user: string) => {
  await fetch("/api/log", { method: "POST" });
  return Response.json({ user });
});
export const PUT = POST;
`;
const wrapped = (withUser) =>
  new Repo()
    .file("with-user.ts", withUser)
    .file("app/api/items/route.ts", WRAPPED)
    .file("app/api/log/route.ts", "export async function POST() {}\n")
    .file("app/api/user/route.ts", "export async function GET() {}\n")
    .file("a.ts", `export const save = () => fetch("/api/items", { method: "PUT" });\n`);

test("A wrapped route runs its wrapper first, then its own code", () => {
  const repo = wrapped(`export const withUser = (handler: any) => async (request: any) => {
  const user = await fetch("/api/user");
  return handler(user);
};
`);
  assert.deepEqual(repo.steps("a.ts", "const save"), [
    [0, "save runs"],
    [1, "Sends PUT /api/items"],
    [2, "Sends GET /api/user"],
    [2, "handler runs"],
    [3, "Sends POST /api/log"],
  ]);
});

test("A route wrapped by a library still shows its own code", () => {
  const repo = wrapped(`import { wrap } from "somewhere";\nexport const withUser: any = wrap;\n`);
  assert.deepEqual(repo.steps("a.ts", "const save").slice(1), [
    [1, "Sends PUT /api/items"],
    [2, "Sends POST /api/log"],
  ]);
});

test("A function handed to a helper that calls it later runs once", () => {
  const repo = new Repo().file("app/api/log/route.ts", "export async function POST() {}\n").file(
    "a.ts",
    `declare const handleSubmit: any;
const send = () => fetch("/api/log", { method: "POST" });
export const submit = (event: any) => handleSubmit(send)(event);
`,
  );
  assert.deepEqual(repo.steps("a.ts", "const submit"), [
    [0, "submit runs"],
    [1, "send runs"],
    [2, "Sends POST /api/log"],
  ]);
});
