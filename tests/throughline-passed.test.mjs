// Functions given to a component or hook: which ones can be there, and what they run.
import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

class Repo extends Base {
  constructor(files) {
    super();
    this.file(
      "node_modules/ctx/index.d.ts",
      `export interface GenericDatabaseWriter { insert(table: string, value: object): Promise<void> }
export declare const ctx: { db: GenericDatabaseWriter };
`,
    );
    this.file("save.ts", 'import { ctx } from "ctx";\nexport const save = (to: string) => ctx.db.insert(to, {});\n');
    for (const table of ["goals", "notes", "tags"])
      this.file(
        `${table}.ts`,
        `import { ctx } from "ctx";\nexport function add_${table}() { ctx.db.insert("${table}", {}); }\n`,
      );
    for (const [path, text] of Object.entries(files)) this.file(path, text);
  }

  result(path, text) {
    return this.engine().trace(path, this.line(path, text));
  }

  // "title | conditions" of each step that is not only a call on the way.
  steps(path, text) {
    return this.result(path, text)
      .steps.filter((s) => /database|gap/.test(s.kind) || s.when.length)
      .map((s) => [s.title, ...s.when].join(" | "));
  }

  tables(path, text) {
    return this.result(path, text)
      .steps.filter((s) => s.kind === "database")
      .map((s) => s.title.split(" ").at(-1));
  }
}

const BUTTON = `export function Save({ onSave }: { onSave: () => void }) {
  const press = () => { onSave(); };
  return <button onClick={press}>Save</button>;
}
`;
const page = (table, name = "Page") => `import { Save } from "./button";
import { add_${table} } from "./${table}";
export function ${name}() { return <Save onSave={() => add_${table}()} />; }
`;
const GAP = "onSave is passed in, so what it runs is not known here";

test("A prop is followed to the one place that gives it, without a condition", () => {
  const repo = new Repo({ "button.tsx": BUTTON, "page.tsx": page("goals") });
  assert.deepEqual(repo.steps("button.tsx", "const press"), ["Adds to goals"]);
});

test("Each place that gives a prop is a step that says where it is used", () => {
  const repo = new Repo({ "button.tsx": BUTTON, "a.tsx": page("goals", "Goals"), "b.tsx": page("notes", "Notes") });
  const steps = repo.steps("button.tsx", "const press");
  assert.deepEqual(steps, [
    "onSave runs | used in Goals",
    "Adds to goals",
    "onSave runs | used in Notes",
    "Adds to notes",
  ]);
});

test("Two uses in one component are told apart by line", () => {
  const repo = new Repo({
    "button.tsx": BUTTON,
    "a.tsx": `import { Save } from "./button";
import { add_goals } from "./goals";
import { add_notes } from "./notes";
export function Page() {
  return <div>
    <Save onSave={() => add_goals()} />
    <Save onSave={() => add_notes()} />
  </div>;
}
`,
  });
  const steps = repo.steps("button.tsx", "const press").filter((s) => s.startsWith("onSave"));
  assert.deepEqual(steps, ["onSave runs | used in Page (line 6)", "onSave runs | used in Page (line 7)"]);
});

test("A prop is followed through a component that only hands it on", () => {
  const repo = new Repo({
    "button.tsx": BUTTON,
    "card.tsx": `import { Save } from "./button";
export function Card(props: { done: () => void }) { return <Save onSave={props.done} />; }
`,
    "page.tsx": `import { Card } from "./card";
import { add_goals } from "./goals";
export function Page() { return <Card done={add_goals} />; }
`,
  });
  assert.deepEqual(repo.steps("button.tsx", "const press"), ["Adds to goals"]);
});

test("Props that are spread, or kept together as the rest, are followed", () => {
  const repo = new Repo({
    "button.tsx": `export function Save({ title, ...rest }: any) {
  const press = () => { rest.onSave(); };
  return <button onClick={press}>{title}</button>;
}
`,
    "card.tsx": `import { Save } from "./button";
export function Card(props: { onSave: () => void }) { return <Save {...props} title="x" />; }
`,
    "page.tsx": `import { Card } from "./card";
import { add_goals } from "./goals";
const handlers = { onSave: add_goals };
export function Page() { return <Card {...handlers} />; }
`,
  });
  assert.deepEqual(repo.steps("button.tsx", "const press"), ["Adds to goals"]);
});

test("A component behind dynamic, memo or another name is still found", () => {
  const repo = new Repo({
    "node_modules/next/dynamic.d.ts": "export default function dynamic(load: any): any;\n",
    "node_modules/react/index.d.ts": "export function memo<T>(c: T): T;\n",
    "button.tsx": `import { memo } from "react";\n${BUTTON}export default memo(Save);\n`,
    "a.tsx": `import dynamic from "next/dynamic";
import { add_goals } from "./goals";
const Later = dynamic(() => import("./button"));
export function A() { return <Later onSave={add_goals} />; }
`,
    "b.tsx": `import dynamic from "next/dynamic";
import { add_notes } from "./notes";
const Later = dynamic(() => import("./button").then((m) => m.Save), { ssr: false });
export function B() { return <Later onSave={add_notes} />; }
`,
    "c.tsx": `import Other from "./button";
import { add_tags } from "./tags";
export function C() { return <Other onSave={add_tags} />; }
`,
  });
  assert.deepEqual(repo.tables("button.tsx", "const press").sort(), ["goals", "notes", "tags"]);
});

test("A function given to our own hook is followed, alone or among options", () => {
  const repo = new Repo({
    "hooks.ts": `export function useKey(run: () => void, options: { onDone: () => void }) {
  const press = () => { run(); options.onDone(); };
  return press;
}
`,
    "page.tsx": `import { useKey } from "./hooks";
import { add_goals } from "./goals";
import { add_notes } from "./notes";
export function Page() { useKey(add_goals, { onDone: () => add_notes() }); return null; }
`,
  });
  assert.deepEqual(repo.tables("hooks.ts", "const press"), ["goals", "notes"]);
});

test("Opening a page runs only what that page gives", () => {
  const loader = `export function List({ load }: { load: () => void }) { load(); return null; }\n`;
  const show = (table) => `import { List } from "./list";
import { add_${table} } from "./${table}";
export function Page_${table}() { return <List load={add_${table}} />; }
`;
  const repo = new Repo({ "list.tsx": loader, "a.tsx": show("goals"), "b.tsx": show("notes") });
  assert.deepEqual(repo.tables("a.tsx", "function Page_goals"), ["goals"]);
  assert.deepEqual(repo.tables("b.tsx", "function Page_notes"), ["notes"]);
  assert.deepEqual(repo.tables("list.tsx", "function List").sort(), ["goals", "notes"]);
  assert.deepEqual(repo.tables("a.tsx", "function Page_goals"), ["goals"]); // also after all were looked up
});

test("A prop that this page leaves out runs nothing, whatever other pages give", () => {
  const repo = new Repo({
    "list.tsx": `export function List({ load }: { load?: () => void }) { load?.(); return null; }\n`,
    "a.tsx": `import { List } from "./list";\nexport function A() { return <List />; }\n`,
    "b.tsx": `import { List } from "./list";
import { add_notes } from "./notes";
export function B() { return <List load={add_notes} />; }
`,
  });
  assert.deepEqual(repo.steps("a.tsx", "function A"), []);
});

test("A component between the page and the call keeps the page's own function", () => {
  const card = `import { List } from "./list";
export function Card({ load }: { load: () => void }) { return <List load={load} />; }
`;
  const show = (table) => `import { Card } from "./card";
import { add_${table} } from "./${table}";
export function Page_${table}() { return <Card load={add_${table}} />; }
`;
  const repo = new Repo({
    "list.tsx": `export function List({ load }: { load: () => void }) { load(); return null; }\n`,
    "card.tsx": card,
    "a.tsx": show("goals"),
    "b.tsx": show("notes"),
  });
  assert.deepEqual(repo.tables("a.tsx", "function Page_goals"), ["goals"]);
  assert.deepEqual(repo.tables("card.tsx", "function Card").sort(), ["goals", "notes"]);
  assert.deepEqual(repo.tables("b.tsx", "function Page_notes"), ["notes"]);
});

test("A setter of React is known to reach nothing, so it is not a gap", () => {
  const repo = new Repo({
    "node_modules/react/index.d.ts": "export function useState<T>(v: T): [T, (v: T) => void];\n",
    "button.tsx": BUTTON,
    "page.tsx": `import { useState } from "react";
import { Save } from "./button";
export function Page() { const [open, setOpen] = useState(false); return <Save onSave={setOpen} />; }
`,
  });
  assert.deepEqual(repo.steps("button.tsx", "const press"), []);
});

test("Something given that cannot be read stays a gap", () => {
  const unreadable = `import { Save } from "./button";
const all: any = {};
export function Odd({ id }: any) { return <Save onSave={all[id]} />; }
`;
  const alone = new Repo({ "button.tsx": BUTTON, "odd.tsx": unreadable });
  assert.deepEqual(alone.steps("button.tsx", "const press"), [GAP]);
  const both = new Repo({ "button.tsx": BUTTON, "a.tsx": page("goals"), "odd.tsx": unreadable });
  assert.deepEqual(both.steps("button.tsx", "const press"), ["Adds to goals", `${GAP} | used in Odd`]);
});

test("A component nobody shows keeps its gap", () => {
  assert.deepEqual(new Repo({ "button.tsx": BUTTON }).steps("button.tsx", "const press"), [GAP]);
});

test("More than eight places are one gap", () => {
  const uses = Array.from({ length: 9 }, (_, i) => [
    `p${i}.tsx`,
    `import { Save } from "./button";
import { save } from "./save";
export function P${i}() { return <Save onSave={() => save("t${i}")} />; }
`,
  ]);
  const repo = new Repo({ "button.tsx": BUTTON, ...Object.fromEntries(uses) });
  const steps = repo.steps("button.tsx", "const press");
  assert.deepEqual(steps, ["onSave is passed in from more than 8 places, so what runs depends on the place"]);
});

test("A component that shows itself does not go round in circles", () => {
  const repo = new Repo({
    "tree.tsx": `export function Tree({ onPick, items }: any) {
  const pick = () => { onPick(); };
  return <div onClick={pick}>{items.map((i: any) => <Tree onPick={onPick} items={i} />)}</div>;
}
`,
    "page.tsx": `import { Tree } from "./tree";
import { add_goals } from "./goals";
export function Page() { return <Tree onPick={add_goals} items={[]} />; }
`,
  });
  assert.deepEqual(repo.steps("tree.tsx", "const pick"), ["Adds to goals"]);
});

test("A trace can start at a button that only hands on a prop", () => {
  const repo = new Repo({
    "button.tsx": `export function Save({ onSave }: { onSave: () => void }) {
  return (
    <button onClick={onSave}>Save</button>
  );
}
`,
    "page.tsx": page("goals"),
  });
  assert.deepEqual(repo.steps("button.tsx", "<button"), ["Adds to goals"]);
});

test("A function picked out of a store is followed, and the picking is not taken for it", () => {
  const store = (made) => `import { create } from "zustand";
import { persist } from "zustand/middleware";
import { add_goals } from "./goals";
interface Store { save: () => void }
export const useStore = ${made};
`;
  for (const made of [
    "create<Store>((set: any) => ({ save: () => { add_goals(); set({}); } }))",
    'create<Store>()(persist((set: any) => ({ save: () => { add_goals(); set({}); } }), { name: "x" }))',
  ]) {
    const repo = new Repo({
      "button.tsx": BUTTON,
      "store.ts": store(made),
      "page.tsx": `import { Save } from "./button";
import { useStore } from "./store";
export function Page() { const save = useStore((state) => state.save); return <Save onSave={save} />; }
`,
    });
    assert.deepEqual(repo.tables("button.tsx", "const press"), ["goals"]);
    const picked = repo.engine().passed();
    assert.deepEqual(
      picked.map((x) => `${x.name} ${x.runs.file}`),
      ["onSave store.ts"],
    );
  }
});

test("What a library's store gives is not guessed", () => {
  const repo = new Repo({
    "button.tsx": BUTTON,
    "page.tsx": `import { useSelector } from "react-redux";
import { Save } from "./button";
export function Page() { const save = useSelector((state: any) => state.save); return <Save onSave={save} />; }
`,
  });
  assert.deepEqual(repo.engine().passed(), []);
});

test("A function given only sometimes, or with another to fall back on, is followed", () => {
  const repo = new Repo({
    "button.tsx": BUTTON,
    "a.tsx": `import { Save } from "./button";
import { add_goals } from "./goals";
export function A({ canEdit }: any) { return <Save onSave={canEdit && (() => add_goals())} />; }
`,
    "b.tsx": `import { Save } from "./button";
import { add_notes } from "./notes";
export function B({ other }: any) { return <Save onSave={canEdit ? add_notes : undefined} />; }
declare const canEdit: boolean;
`,
  });
  assert.deepEqual(repo.tables("button.tsx", "const press").sort(), ["goals", "notes"]);
});
