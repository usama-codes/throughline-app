// Form fields: from where a field's name is written to the code that reads it.
import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

class Repo extends Base {
  constructor(files) {
    super();
    this.texts = files;
    for (const [path, text] of Object.entries(files)) this.file(path, text);
  }

  // "file:line > file:line" with the text of the line that reads it.
  fields() {
    return this.engine()
      .fields()
      .map((x) => `${this.shown(x.site)} > ${this.shown(x.read)}`)
      .sort();
  }

  // The lines a change to this one reaches.
  reaches(path, text) {
    return this.engine()
      .ripple(path, this.line(path, text))
      .effects.map((x) => this.shown(x.site));
  }

  shown({ file, line }) {
    return this.texts[file].split("\n")[line - 1].trim();
  }
}

const INPUT = `export function Field({ id, value }: { id: string; value?: string }) {
  return (
    <div>
      <input name={id} defaultValue={value} />
    </div>
  );
}
`;

test("An input is joined to the line that reads its name, and to no other name", () => {
  const repo = new Repo({
    "page.tsx": `export function Page() {
  const save = (form: FormData) => {
    const title = form.get("title");
    const text = form.get("text");
    console.log(title);
    console.log(text);
  };
  return (
    <form action={save}>
      <input name="title" />
      <textarea name="text" />
      <input name="unread" />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.fields(), [
    '<input name="title" /> > const title = form.get("title");',
    '<textarea name="text" /> > const text = form.get("text");',
  ]);
  const reached = repo.reaches("page.tsx", '<input name="title"');
  assert.ok(reached.includes("console.log(title);"));
  assert.ok(!reached.some((line) => line.includes("text")));
});

test("Two forms that share a component are kept apart", () => {
  const form = (name, id) => `import { Field } from "./field";
export function ${name}() {
  const send${name} = (form: FormData) => { console.log("${name}", form.get("title"), form.get("${id}")); };
  return (
    <form action={send${name}}>
      <Field id="${id}" />
    </form>
  );
}
`;
  const repo = new Repo({ "field.tsx": INPUT, "a.tsx": form("A", "title"), "b.tsx": form("B", "name") });
  assert.equal(repo.fields().length, 2);
  const reached = repo.reaches("a.tsx", '<Field id="title"');
  assert.ok(reached.some((line) => line.includes("sendA")));
  assert.ok(!reached.some((line) => line.includes("sendB")));
  // The component itself is part of both.
  const both = repo.reaches("field.tsx", "<input name={id}");
  assert.ok(["sendA", "sendB"].every((name) => both.some((line) => line.includes(name))));
});

test("A name comes through {...props}, a value to fall back on, and two components", () => {
  const repo = new Repo({
    "input.tsx": `export function Input({ className, ...props }: any) {
  return <input className={className} {...props} />;
}
export function Password(props: any) {
  return <Input type="password" {...props} name={props.name || "password"} />;
}
`,
    "page.tsx": `import { Input, Password } from "./input";
export function Page() {
  const save = (form: FormData) => {
    console.log(form.get("email"));
    console.log(form.get("password"));
    console.log(form.get("again"));
  };
  return (
    <form action={save}>
      <Input name="email" />
      <Password />
      <Password name="again" />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.fields(), [
    '<Input name="email" /> > console.log(form.get("email"));',
    '<Password name="again" /> > console.log(form.get("again"));',
    'return <Input type="password" {...props} name={props.name || "password"} />; > console.log(form.get("password"));',
  ]);
});

const ACTION = `"use server";
export async function save(before: { error: string }, form: FormData) {
  const values = Object.fromEntries(form);
  console.log(values.title);
  console.log(values.text);
  return { error: values.title as string };
}
`;

test("useActionState gives the form second, and Object.fromEntries reads every field", () => {
  const repo = new Repo({
    "actions.ts": ACTION,
    "page.tsx": `import { useActionState } from "react";
import { save } from "./actions";
export function Page() {
  const [state, run] = useActionState(save, { error: "" });
  return (
    <form action={run}>
      <input name="title" />
      <p>{state.error}</p>
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.fields(), ['<input name="title" /> > const values = Object.fromEntries(form);']);
  const reached = repo.reaches("page.tsx", '<input name="title"');
  assert.ok(reached.includes("console.log(values.title);"));
  assert.ok(!reached.includes("console.log(values.text);"));
  assert.ok(reached.includes("<p>{state.error}</p>"), "the answer comes back to the form");
});

test("An action picked by a condition gives both", () => {
  const repo = new Repo({
    "page.tsx": `import { useActionState } from "react";
const checked = (run: (form: FormData) => void) => async (before: null, form: FormData) => { run(form); return null; };
const signIn = checked((form) => { console.log("in", form.get("email")); });
const signUp = checked((form) => { console.log("up", form.get("email")); });
export function Page({ isNew }: { isNew: boolean }) {
  const [state, run] = useActionState(isNew ? signUp : signIn, null);
  return <form action={run}><input name="email" /></form>;
}
`,
  });
  assert.equal(repo.fields().length, 2);
});

test("A component that is given its action or its children is one form for each place that uses it", () => {
  const repo = new Repo({
    "shell.tsx": `export function Shell({ action, children }: { action: (form: FormData) => void; children: any }) {
  return <form action={action}><input name="id" />{children}</form>;
}
`,
    "a.tsx": `import { Shell } from "./shell";
export function A() {
  return (
    <Shell action={(form) => console.log("a", form.get("title"))}>
      <input name="title" />
    </Shell>
  );
}
`,
    "b.tsx": `import { Shell } from "./shell";
export function B() {
  const save = (form: FormData) => console.log("b", form.get("title"), form.get("id"));
  return <Shell action={save}><p /></Shell>;
}
`,
  });
  assert.deepEqual(repo.fields(), [
    '<input name="title" /> > <Shell action={(form) => console.log("a", form.get("title"))}>',
    'return <form action={action}><input name="id" />{children}</form>; > const save = (form: FormData) => console.log("b", form.get("title"), form.get("id"));',
  ]);
});

test("onSubmit reads the form with new FormData", () => {
  const repo = new Repo({
    "page.tsx": `export function Page() {
  const submit = (event: any) => {
    const form = new FormData(event.currentTarget);
    console.log(form.get("title"));
  };
  return <form onSubmit={submit}><input name="title" /></form>;
}
`,
  });
  assert.equal(repo.fields().length, 1);
});

test("An own function that takes the name reads only the one it is given", () => {
  const repo = new Repo({
    "page.tsx": `function field(form: FormData, name: string) { return String(form.get(name)); }
export function Page() {
  const save = (form: FormData) => {
    const inner = (name: string) => form.get(name);
    const title = field(form, "title");
    const text = field(form, "text");
    const tag = inner("tag");
    const note = inner("note");
    console.log(1, title);
    console.log(2, text);
    console.log(3, tag);
    console.log(4, note);
  };
  return (
    <form action={save}>
      <input name="title" />
      <input name="tag" />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.fields(), [
    '<input name="tag" /> > const tag = inner("tag");',
    '<input name="title" /> > const title = field(form, "title");',
  ]);
  const own = (text) => repo.reaches("page.tsx", text).filter((line) => line.startsWith("console.log"));
  assert.deepEqual(own('<input name="title"'), ["console.log(1, title);"]);
  assert.deepEqual(own('<input name="tag"'), ["console.log(3, tag);"]);
});

const ROUTE = `export async function POST(request: Request) {
  const form = await request.formData();
  const file = form.get("file");
  const name = form.get("name");
  console.log(file);
  console.log(name);
  return Response.json({});
}
`;

test("form.append is joined to the route the form is sent to", () => {
  const repo = new Repo({
    "app/api/upload/route.ts": ROUTE,
    "upload.ts": `export async function upload(file: File, name: string) {
  const form = new FormData();
  form.append("file", file);
  form.set("name", name);
  await fetch("/api/upload", { method: "POST", body: form });
}
`,
  });
  assert.deepEqual(repo.fields(), [
    'form.append("file", file); > const file = form.get("file");',
    'form.set("name", name); > const name = form.get("name");',
  ]);
  const reached = repo.reaches("upload.ts", 'form.append("file"');
  assert.ok(reached.includes("console.log(file);"));
  assert.ok(!reached.includes("console.log(name);"));
});

test("A body is followed through an own function that sends it", () => {
  const repo = new Repo({
    "app/api/upload/route.ts": ROUTE,
    "app/api/other/route.ts": ROUTE.replace("console.log(file)", 'console.log("other", file)'),
    "send.ts": `export const send = (input: { url: string; body: FormData }) =>
  fetch(input.url, { method: "POST", body: input.body });
`,
    "upload.ts": `import { send } from "./send";
export function upload(file: File) {
  const form = new FormData();
  form.append("file", file);
  return send({ url: "/api/upload", body: form });
}
export function other() {
  return send({ url: "/api/other", body: new FormData() });
}
`,
  });
  assert.equal(repo.fields().length, 1);
  const reached = repo.reaches("upload.ts", 'form.append("file"');
  assert.ok(reached.includes("console.log(file);"));
  assert.ok(!reached.includes('console.log("other", file);'));
});

test("A form with the address of a route is sent there", () => {
  const repo = new Repo({
    "app/api/upload/route.ts": ROUTE,
    "page.tsx": `export function Page() {
  return (
    <form action="/api/upload" method="post">
      <input name="name" />
    </form>
  );
}
`,
    "search.tsx": `export const Search = () => <form action="/search"><input name="name" /></form>;\n`,
  });
  assert.deepEqual(repo.fields(), ['<input name="name" /> > const name = form.get("name");']);
  assert.deepEqual(repo.engine().facts().gaps, []);
});

test("What is shown in a field is sent with it, unless it came from the server", () => {
  const repo = new Repo({
    "page.tsx": `import { useState } from "react";
export function Page() {
  const [draft] = useState("");
  const save = (form: FormData) => { console.log(form.get("title")); };
  return (
    <form action={save}>
      <input name="title" defaultValue={draft} />
    </form>
  );
}
`,
  });
  assert.ok(repo.reaches("page.tsx", "const [draft]").some((line) => line.includes('form.get("title")')));

  const back = new Repo({
    "app/api/title/route.ts": `export async function GET() {
  const title = "a";
  return Response.json({ title });
}
`,
    "page.tsx": `import useSWR from "swr";
export function Page() {
  const { data } = useSWR("/api/title", (url: string) => fetch(url).then((r) => r.json()));
  const save = (form: FormData) => { console.log(form.get("title")); };
  return (
    <form action={save}>
      <input name="title" defaultValue={data.title} />
    </form>
  );
}
`,
  });
  const reached = back.reaches("app/api/title/route.ts", "const title");
  assert.ok(reached.some((line) => line.includes("defaultValue={data.title}")));
  assert.ok(!reached.some((line) => line.includes("form.get")));
});

test("A loop over the form is followed, but only named when it picks fields by name", () => {
  const repo = new Repo({
    "page.tsx": `export function Page() {
  const save = (form: FormData) => {
    for (const [name, value] of form.entries()) console.log("each", value);
    form.forEach((value, name) => {
      if (name.startsWith("image")) console.log("image", value);
    });
  };
  return (
    <form action={save}>
      <input name="title" />
    </form>
  );
}
`,
  });
  const reached = repo.reaches("page.tsx", '<input name="title"');
  assert.ok(reached.some((line) => line.includes('"each"')));
  assert.ok(!reached.some((line) => line.includes('console.log("image"')));
});

test("A route that a wrapper gives the request in an object reads what is sent to it", () => {
  const wrapped = (inside) => `import { withUser } from "@/with-user";
export const POST = withUser(async ({ req, user }) => {
${inside}
});
`;
  const repo = new Repo({
    "with-user.ts": `export const withUser = (handler: any) => async (req: Request) => handler({ req, user: "me" });
`,
    "app/api/import/route.ts": wrapped(`  const form = await req.formData();
  const file = form.get("file");
  console.log(file);`),
    "app/api/rename/route.ts": wrapped(`  const { name } = await req.json();
  console.log(name);`),
    "page.tsx": `export function Page({ file, name }: { file: File; name: string }) {
  const send = async () => {
    const form = new FormData();
    form.append("file", file);
    await fetch("/api/import", { method: "POST", body: form });
    await fetch("/api/rename", {
      method: "POST",
      body: JSON.stringify({
        name: name.trim(),
      }),
    });
  };
  return <button onClick={send}>Send</button>;
}
`,
  });
  assert.deepEqual(repo.fields(), ['form.append("file", file); > const file = form.get("file");']);
  assert.ok(repo.reaches("page.tsx", "name: name.trim()").includes("console.log(name);"));
});

test("A field that is filtered out by name is not in what is made of the rest", () => {
  const repo = new Repo({
    "page.tsx": `export function Page() {
  const save = (form: FormData) => {
    const rest = Object.fromEntries(Array.from(form.entries()).filter(([key]) => key !== "file" && key !== "id"));
    console.log(rest);
  };
  return (
    <form action={save}>
      <input name="file" />
      <input name="title" />
    </form>
  );
}
`,
  });
  assert.deepEqual(repo.fields(), [
    '<input name="title" /> > const rest = Object.fromEntries(Array.from(form.entries()).filter(([key]) => key !== "file" && key !== "id"));',
  ]);
});

test("A component that hands everything it is given to a form gets the inputs written inside it", () => {
  const repo = new Repo({
    "shell.tsx": `export function Bare(props: any) {
  return <form data-slot="bare" {...props} />;
}
export function Shell({ className, ...props }: any) {
  return <Bare className={className} {...props} />;
}
`,
    "page.tsx": `import { Bare, Shell } from "./shell";
export function One() {
  return (
    <Bare action={(form: FormData) => console.log(1, form.get("title"))}>
      <input name="title" />
    </Bare>
  );
}
export function Two() {
  return (
    <Shell action={(form: FormData) => console.log(2, form.get("title"))}>
      <input name="title" required />
    </Shell>
  );
}
`,
  });
  assert.deepEqual(repo.fields(), [
    '<input name="title" /> > <Bare action={(form: FormData) => console.log(1, form.get("title"))}>',
    '<input name="title" required /> > <Shell action={(form: FormData) => console.log(2, form.get("title"))}>',
  ]);
});
