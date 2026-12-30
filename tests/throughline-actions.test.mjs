import assert from "node:assert/strict";
import test from "node:test";
import { nameOf } from "../throughline/ui/map.mjs";
import { Repo as Base } from "./throughline-repo.mjs";

const SAVE = `"use server";

export async function save(data: { title: string; note: string }) {
  await fetch("https://api.example.com/items", { body: data.title });
  return { message: "Saved " + data.title };
}

export async function remove(id: string) {
  return { removed: id };
}
`;

// `useAction` as many repos write it themselves, and a wrapper that checks the data first.
const HOOK = `import { useCallback, useState } from "react";
export function useAction(action: any, options: any = {}) {
  const [error, setError] = useState(null);
  const execute = useCallback(async (input: any) => {
    const result = await action(input);
    setError(result.error);
    options.onSuccess?.(result.data);
  }, [action]);
  return { execute, error };
}
`;
const CHECKED = `export const checked = (schema: any, handler: any) => async (data: any) => {
  const result = schema.safeParse(data);
  if (!result.success) return { error: result.error };
  return handler(result.data);
};
`;

// next-safe-action, where a client can run code before each action.
const CLIENT = `import { createSafeActionClient } from "next-safe-action";
import { findUser } from "./user";
export const client = createSafeActionClient();
export const userClient = client.use(async ({ next }) => {
  const user = await findUser();
  return next({ ctx: { user } });
});
`;
const USER = `export async function findUser() {
  return fetch("/api/user");
}
`;
const USER_ROUTE = `export async function GET() {
  return Response.json({});
}
`;
const RENAME = `"use server";
import { userClient } from "./client";
export const rename = userClient.inputSchema({} as any).action(async ({ parsedInput }) => {
  const { title } = parsedInput;
  return { shout: title.toUpperCase() };
});
`;

class Repo extends Base {
  constructor() {
    super();
    this.file("actions.ts", SAVE);
  }

  // The titles of the steps, with their conditions.
  trace(file, needle) {
    const { steps } = this.engine().trace(file, this.line(file, needle));
    return steps.map((step) => [step.title, ...step.when].join(" | "));
  }

  calls() {
    return this.engine()
      .serverCalls()
      .map((call) => `${this.text(call.site)} -> ${call.action.name} in ${call.action.file}`);
  }

  hits(file, needle) {
    return this.engine()
      .ripple(file, this.line(file, needle))
      .effects.map((effect) => `${effect.site.file}: ${this.text(effect.site)}`);
  }
}

test("A call from the browser to a server action is a request", () => {
  const repo = new Repo().file(
    "form.tsx",
    `"use client";
import { save } from "./actions";
export function Form() {
  async function submit() {
    await save({ title: "a", note: "b" });
  }
  return <button onClick={submit}>Save</button>;
}
`,
  );
  assert.deepEqual(repo.trace("form.tsx", "async function submit"), ["submit runs", "Runs save on the server"]);
  const [, step] = repo.engine().trace("form.tsx", repo.line("form.tsx", "async function submit")).steps;
  assert.deepEqual([step.kind, step.confidence, step.to.file], ["network", "proven", "actions.ts"]);
  assert.deepEqual(repo.calls(), ['await save({ title: "a", note: "b" }); -> save in actions.ts']);
});

test("Code that a browser file imports runs in the browser too", () => {
  const repo = new Repo()
    .file("helper.ts", 'import { remove } from "./actions";\nexport const clear = (id: string) => remove(id);\n')
    .file(
      "form.tsx",
      '"use client";\nimport { clear } from "./helper";\nexport const Form = () => <button onClick={() => clear("1")} />;\n',
    );
  assert.deepEqual(repo.calls(), ["export const clear = (id: string) => remove(id); -> remove in actions.ts"]);
});

test("On the server, calling an action is not a request", () => {
  const repo = new Repo().file(
    "app/page.tsx",
    'import { remove } from "../actions";\nexport default async function Page() {\n  await remove("1");\n  return null;\n}\n',
  );
  assert.deepEqual(repo.calls(), []);
});

test("Only exports of a file that starts with the mark are actions", () => {
  const repo = new Repo()
    .file("plain.ts", '// "use server" is not at the top here\nexport async function plain() {}\n')
    .file(
      "form.tsx",
      '"use client";\nimport { plain } from "./plain";\nexport const Form = () => <button onClick={() => plain()} />;\n',
    );
  assert.deepEqual(repo.calls(), []);
});

test("A form can name its action, and a trace can start there", () => {
  const repo = new Repo().file(
    "app/page.tsx",
    `import { save } from "../actions";
export default function Page() {
  return (
    <form action={save as any}>
      <button>Send</button>
    </form>
  );
}
`,
  );
  assert.deepEqual(repo.trace("app/page.tsx", "<form"), ["action on form runs", "Runs save on the server"]);
  const [action] = repo.engine().actions();
  assert.deepEqual([action.name, action.label, action.reaches], ["save", "Send", ["Runs save on the server"]]);
});

test("useActionState hands back the action, also when there is a choice of two", () => {
  const repo = new Repo().file(
    "form.tsx",
    `"use client";
import { useActionState } from "react";
import { remove, save } from "./actions";
export function Form({ isNew }: { isNew: boolean }) {
  const [state, run] = useActionState<any, any>(isNew ? save : remove, {});
  return <form action={run}>{state.message}</form>;
}
`,
  );
  assert.deepEqual(repo.trace("form.tsx", "<form"), [
    "action on form runs",
    "Runs save on the server | isNew",
    "Runs remove on the server | not: isNew",
  ]);
  assert.deepEqual(repo.hits("actions.ts", "return { message"), [
    "form.tsx: const [state, run] = useActionState<any, any>(isNew ? save : remove, {});",
    "form.tsx: return <form action={run}>{state.message}</form>;",
  ]);
});

test("bind keeps the action, and its other parameters stay in place", () => {
  const repo = new Repo()
    .file(
      "two.ts",
      '"use server";\nexport async function move(id: string, to: string) {\n  console.log(id);\n  console.log(to);\n}\n',
    )
    .file(
      "form.tsx",
      `"use client";
import { move } from "./two";
export function Form({ id }: { id: string }) {
  const moveIt = move.bind(null, id);
  const click = () => {
    const place = "top";
    moveIt(place);
  };
  return <button onClick={click} />;
}
`,
    );
  assert.deepEqual(repo.trace("form.tsx", "const click"), ["click runs", "Runs move on the server"]);
  assert.deepEqual(repo.hits("form.tsx", 'const place = "top"'), [
    "form.tsx: moveIt(place);",
    "two.ts: console.log(to);",
  ]);
});

test("An action written inside a component is followed", () => {
  const repo = new Repo()
    .file("user.ts", USER)
    .file("app/api/user/route.ts", USER_ROUTE)
    .file(
      "app/page.tsx",
      `import { findUser } from "../user";
export default function Page() {
  async function send() {
    "use server";
    await findUser();
  }
  return <form action={send} />;
}
`,
    );
  const titles = repo.trace("app/page.tsx", "<form");
  assert.deepEqual(titles.slice(0, 2), ["action on form runs", "Runs this function on the server"]);
  assert.ok(titles.includes("Sends GET /api/user"));
});

const own = () =>
  new Repo()
    .file("use-action.ts", HOOK)
    .file("checked.ts", CHECKED)
    .file(
      "create.ts",
      `"use server";
import { checked } from "./checked";
import { findUser } from "./user";
const handler = async (data: any) => {
  await findUser();
  return { data: { name: data.title } };
};
export const create = checked({}, handler);
`,
    )
    .file("user.ts", USER)
    .file("app/api/user/route.ts", USER_ROUTE)
    .file(
      "one.tsx",
      `"use client";
import { useAction } from "./use-action";
import { create } from "./create";
export function One() {
  const { execute, error } = useAction(create, {
    onSuccess: (made: any) => alert(made.name),
  });
  const submit = () => {
    const title = "a";
    execute({ title });
  };
  return <button onClick={submit}>{error}</button>;
}
`,
    )
    .file(
      "two.tsx",
      `"use client";
import { useAction } from "./use-action";
import { remove } from "./actions";
export function Two() {
  const { execute, error } = useAction(remove);
  return <button onClick={() => execute("1")}>{error}</button>;
}
`,
    );

test("A repo's own hook and wrapper lead to the action each was given", () => {
  const repo = own();
  assert.deepEqual(repo.trace("one.tsx", "const submit"), [
    "submit runs",
    "execute runs",
    "Runs create on the server",
    "handler runs",
    "findUser runs",
    "Sends GET /api/user",
  ]);
  assert.deepEqual(repo.trace("two.tsx", "<button"), [
    "onClick on button runs",
    "execute runs",
    "Runs remove on the server",
  ]);
  assert.deepEqual(repo.calls(), [
    "execute({ title }); -> create in create.ts",
    'return <button onClick={() => execute("1")}>{error}</button>; -> remove in actions.ts',
  ]);
});

test("Ripple goes through a shared hook to the server and back to the same screen only", () => {
  const hits = own().hits("one.tsx", 'const title = "a"');
  assert.ok(hits.includes("create.ts: return { data: { name: data.title } };"), hits.join("\n"));
  assert.ok(hits.includes("one.tsx: return <button onClick={submit}>{error}</button>;"), hits.join("\n"));
  assert.ok(!hits.some((hit) => hit.startsWith("two.tsx")), hits.join("\n"));
  const back = own().hits("create.ts", "return { data: { name");
  assert.ok(back.includes("one.tsx: onSuccess: (made: any) => alert(made.name),"), back.join("\n"));
});

const safe = () =>
  new Repo()
    .file("client.ts", CLIENT)
    .file("user.ts", USER)
    .file("app/api/user/route.ts", USER_ROUTE)
    .file("rename.ts", RENAME)
    .file(
      "form.tsx",
      `"use client";
import { useAction } from "next-safe-action/hooks";
import { rename } from "./rename";
export function Form() {
  const { executeAsync, result, isPending } = useAction(rename, {
    onSuccess: ({ data }: any) => alert(data.shout),
  });
  const submit = async () => {
    const title = "a";
    await executeAsync({ title });
  };
  return <button onClick={submit} disabled={isPending}>{result.data.shout}</button>;
}
`,
    );

test("next-safe-action: what the client checks first is part of the trace", () => {
  const repo = safe();
  assert.deepEqual(repo.trace("form.tsx", "const submit"), [
    "submit runs",
    "Runs rename on the server",
    "findUser runs",
    "Sends GET /api/user",
  ]);
  assert.deepEqual(repo.calls(), ["await executeAsync({ title }); -> rename in rename.ts"]);
});

test("next-safe-action: Ripple follows the input in and the answer out", () => {
  const into = safe().hits("form.tsx", 'const title = "a"');
  assert.ok(into.includes("rename.ts: return { shout: title.toUpperCase() };"), into.join("\n"));
  const back = safe().hits("rename.ts", "return { shout");
  assert.deepEqual(back.sort(), [
    "form.tsx: const { executeAsync, result, isPending } = useAction(rename, {",
    "form.tsx: onSuccess: ({ data }: any) => alert(data.shout),",
    "form.tsx: return <button onClick={submit} disabled={isPending}>{result.data.shout}</button>;",
  ]);
});

test("Actions that no screen runs are listed as server code", () => {
  const repo = new Repo()
    .file("user.ts", USER)
    .file("app/api/user/route.ts", USER_ROUTE)
    .file(
      "lone.ts",
      '"use server";\nimport { findUser } from "./user";\nexport async function lone() {\n  await findUser();\n}\n',
    );
  const found = repo
    .engine()
    .actions()
    .find((action) => action.name === "lone");
  assert.equal(found?.trigger, "server");
});

test("One answer does not depend on the question before it", () => {
  const repo = safe();
  const before = repo.hits("form.tsx", 'const title = "a"');
  repo.hits("rename.ts", "return { shout");
  assert.deepEqual(repo.hits("form.tsx", 'const title = "a"'), before);
});

test("The map names an action after its folder when the file is called index", () => {
  assert.equal(nameOf("s:actions/create-card/index.ts"), "create-card");
  assert.equal(nameOf("s:lib/actions/send-otp.ts"), "send-otp");
});
