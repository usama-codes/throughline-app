import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

const CONFIG =
  '{"compilerOptions": {"strict": true, "jsx": "preserve", "module": "esnext", "moduleResolution": "bundler"}}';

class Repo extends Base {
  // The ripple from the first line of *file* holding *needle*.
  result(file, needle) {
    return this.engine().ripple(file, this.line(file, needle));
  }

  // [text of the affected line, distance] for each effect.
  hits(file, needle) {
    return this.result(file, needle).effects.map((effect) => [this.text(effect.site), effect.distance]);
  }
}

test("A variable reaches only its own uses", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export function f() {
  const a = 1;
  const b = 2;
  console.log(b);
  return a;
}
`,
  );
  repo.file(
    "b.ts",
    `import { f } from "./a";
export const total = f() + 1;
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const a"), [
    ["return a;", 1],
    ["export const total = f() + 1;", 2],
  ]);
});

test("Values are followed through other variables", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `const rate = 2;
const price = rate * 10;
console.log(price);
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const rate"), [
    ["const price = rate * 10;", 1],
    ["console.log(price);", 2],
  ]);
});

test("Each effect gives its reason and what led to it", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `const rate = 2;
const price = rate * 10;
console.log(price);
`,
  );
  const [first, second] = repo.result("a.ts", "const rate").effects;
  assert.deepEqual(first.reason, "rate is used to work out price");
  assert.ok(first.because === null);
  assert.deepEqual(second.because, first.site);
});

test("A return line reaches the callers, and what they do with it", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export function f() {
  return 1;
}
function g() {
  f();
}
g();
const twice = f() * 2;
console.log(twice);
`,
  );
  // g ignores what f gives back, so the callers of g are not affected.
  assert.deepEqual(repo.hits("a.ts", "return 1"), [
    ["f();", 1],
    ["const twice = f() * 2;", 1],
    ["console.log(twice);", 2],
  ]);
});

test("A field reaches the places that read and set it", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export interface Goal {
  name: string;
  target: number;
}
`,
  );
  repo.file(
    "b.ts",
    `import type { Goal } from "./a";
const g: Goal = {
  name: "x",
  target: 1,
};
console.log(g.name);
console.log(g.target);
`,
  );
  assert.deepEqual(repo.hits("a.ts", "name: string"), [
    ['name: "x",', 1],
    ["console.log(g.name);", 1],
  ]);
});

test("A prop is followed into the component", () => {
  const repo = new Repo();
  repo.file(
    "Card.tsx",
    `export function Card({ title }: { title: string }) {
  return <p>{title}</p>;
}
`,
  );
  repo.file(
    "Page.tsx",
    `import { Card } from "./Card";
export function Page() {
  const heading = "x";
  return <Card title={heading} />;
}
`,
  );
  assert.deepEqual(repo.hits("Page.tsx", "const heading"), [
    ["return <Card title={heading} />;", 1],
    ["return <p>{title}</p>;", 2],
  ]);
});

test("A component reaches the places that render it and stops", () => {
  const repo = new Repo();
  repo.file(
    "Card.tsx",
    `export function Card() {
  return <p>hi</p>;
}
`,
  );
  repo.file(
    "Page.tsx",
    `import { Card } from "./Card";
export function Page() {
  return <Card />;
}
export function App() {
  return <Page />;
}
`,
  );
  assert.deepEqual(repo.hits("Card.tsx", "return <p>"), [["return <Card />;", 1]]);
});

test("Callbacks pass the value on", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `const tax = 2;
const totals = [1].map((n) => n * tax);
console.log(totals);
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const tax"), [
    ["const totals = [1].map((n) => n * tax);", 1],
    ["console.log(totals);", 2],
  ]);
});

test("A helper does not spread to its other callers", () => {
  const repo = new Repo();
  // `mine` goes into show(), but that does not change what `other` shows.
  repo.file(
    "a.ts",
    `function show(x: number) {
  return x;
}
const mine = 1;
const a = show(mine);
const b = show(2);
export { a, b };
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const mine"), [
    ["const a = show(mine);", 1],
    ["return x;", 2],
  ]);
});

test("A convex function reaches the code that calls it", () => {
  const repo = new Repo();
  repo.file(
    "convex/_generated/api.d.ts",
    `export declare const api: any;
export declare const internal: any;
`,
  );
  repo.file(
    "convex/goals.ts",
    `const query = (x: any) => x;
export const list = query({
  handler: async () => {
    return [1];
  },
});
`,
  );
  repo.file(
    "page.tsx",
    `import { api } from "./convex/_generated/api";
declare const useQuery: any;
export function Page() {
  const goals = useQuery(api.goals.list);
  return <p>{goals}</p>;
}
`,
  );
  assert.deepEqual(repo.hits("convex/goals.ts", "return [1]"), [
    ["const goals = useQuery(api.goals.list);", 1],
    ["return <p>{goals}</p>;", 2],
  ]);
});

test("A route handler reaches the page that fetches it", () => {
  const repo = new Repo();
  const route = "app/api/items/route.ts";
  repo.file(
    route,
    `export async function GET() {
  return Response.json([]);
}
`,
  );
  repo.file(
    "app/page.tsx",
    `export async function load() {
  const res = await fetch("/api/items");
  console.log(res);
}
`,
  );
  assert.deepEqual(repo.hits(route, "return Response"), [
    ['const res = await fetch("/api/items");', 1],
    ["console.log(res);", 2],
  ]);
  assert.ok(repo.result(route, "return Response").effects[0].reason.startsWith("GET /api/items is answered by"));
});

test("Doubt carries on to later effects", () => {
  const repo = new Repo();
  const route = "app/api/items/route.ts";
  repo.file(
    route,
    `export async function GET() {
  return Response.json([]);
}
`,
  );
  repo.file(
    "app/page.tsx",
    `export async function load() {
  const res = await fetch(\`\${process.env.H}/api/items\`);
  console.log(res);
}
`,
  );
  assert.deepEqual(
    repo.result(route, "return Response").effects.map((e) => e.confidence),
    ["likely", "likely"],
  );
});

test("Affected tests are marked", () => {
  const repo = new Repo();
  repo.file("a.ts", "export const one = 1;\n").file(
    "a.test.ts",
    `import { one } from "./a";
console.log(one);
`,
  );
  assert.deepEqual(
    repo.result("a.ts", "one").effects.map((e) => e.test),
    [true],
  );
});

test("Recursion ends", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export function f(n: number): number {
  return n ? f(n - 1) : 0;
}
`,
  );
  assert.deepEqual(repo.hits("a.ts", "export function f"), [["return n ? f(n - 1) : 0;", 1]]);
});

test("A line with no code says so", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `// a note
export const a = 1;
`,
  );
  assert.deepEqual(repo.result("a.ts", "a note"), { targets: [], effects: [], complete: true });
});

test("The result names what is on the line", () => {
  const repo = new Repo();
  repo.file("a.ts", "export const [a, b] = [1, 2];\n");
  assert.deepEqual(repo.result("a.ts", "export").targets, ["a", "b"]);
});

test("Only the changed part of a returned object is followed", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export function useGoals() {
  const add = () => 1;
  const remove = () => 2;
  return {
    add,
    remove,
  };
}
`,
  );
  repo.file(
    "b.ts",
    `import { useGoals } from "./a";
const { add, remove } = useGoals();
add();
remove();
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const add"), [
    ["add,", 1],
    ["const { add, remove } = useGoals();", 2],
    ["add();", 3],
  ]);
});

test("A prop does not spread to other users of the component", () => {
  const repo = new Repo();
  repo.file(
    "Button.tsx",
    `export function Button({ press }: { press: () => void }) {
  return <button onClick={press} />;
}
`,
  );
  repo.file(
    "a.tsx",
    `import { Button } from "./Button";
const mine = () => {};
export const A = () => <Button press={mine} />;
`,
  );
  repo.file(
    "b.tsx",
    `import { Button } from "./Button";
export const B = () => <Button press={() => {}} />;
`,
  );
  assert.deepEqual(repo.hits("a.tsx", "const mine"), [
    ["export const A = () => <Button press={mine} />;", 1],
    ["return <button onClick={press} />;", 2],
  ]);
});

test("Changing the type of a prop does reach every user", () => {
  const repo = new Repo();
  repo.file(
    "Button.tsx",
    `type Props = {
  size: number;
};
export const Button = (p: Props) => <b>{p.size}</b>;
`,
  );
  repo.file(
    "a.tsx",
    `import { Button } from "./Button";
export const A = () => <Button size={1} />;
`,
  );
  assert.deepEqual(
    repo
      .hits("Button.tsx", "size: number")
      .map(([text]) => text)
      .sort(),
    ["export const A = () => <Button size={1} />;", "export const Button = (p: Props) => <b>{p.size}</b>;"],
  );
});

test("Results that are awaited together stay apart", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `const one = async () => 1;
const two = async () => 2;
const [a, b] = await Promise.all([one(), two()]);
console.log(a);
console.log(b);
export {};
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const two"), [
    ["const [a, b] = await Promise.all([one(), two()]);", 1],
    ["console.log(b);", 2],
  ]);
});

test("React state carries the value to the screen", () => {
  const repo = new Repo();
  repo.file(
    "a.tsx",
    `declare function useState<T>(x: T): [T, (x: T) => void];
export function Page() {
  const [items, setItems] = useState(0);
  const loaded = 1;
  setItems(loaded);
  return <p>{items}</p>;
}
`,
  );
  assert.deepEqual(repo.hits("a.tsx", "const loaded"), [
    ["setItems(loaded);", 1],
    ["return <p>{items}</p>;", 2],
  ]);
});

test("A later write is not an effect", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `let a = 1;
console.log(a);
a = 2;
`,
  );
  assert.deepEqual(repo.hits("a.ts", "let a"), [["console.log(a);", 1]]);
});

test("A convex schema field reaches code using that table", () => {
  const repo = new Repo();
  // Convex builds its document types in a way that hides the field from "find references".
  repo.file(
    "convex/schema.ts",
    `declare const defineSchema: any, defineTable: any, v: any;
export default defineSchema({
  goals: defineTable({
    amount: v.number(),
  }),
  bills: defineTable({ amount: v.number() }),
});
`,
  );
  repo.file(
    "convex/goals.ts",
    `type Id<T extends string> = string & { __tableName: T };
declare const goal: { _id: Id<"goals">; amount: number };
declare const bill: { _id: Id<"bills">; amount: number };
declare const db: any;
console.log(goal.amount);
console.log(bill.amount);
db.insert("goals", { amount: 1 });
db.patch(goal._id, { amount: 2 });
db.insert("bills", { amount: 3 });
export {};
`,
  );
  assert.deepEqual(repo.hits("convex/schema.ts", "    amount: v.number()"), [
    ["console.log(goal.amount);", 1],
    ['db.insert("goals", { amount: 1 });', 1],
    ["db.patch(goal._id, { amount: 2 });", 1],
  ]);
});

test("A convex call says it crosses the network", () => {
  const repo = new Repo();
  // Why: "contribute is used to work out contribute" is what the plain reason says for the usual naming.
  repo.file("convex/_generated/api.d.ts", "export declare const api: any;\n");
  repo.file(
    "convex/goals.ts",
    `declare const mutation: any;
export const contribute = mutation({});
`,
  );
  repo.file(
    "hook.ts",
    `import { api } from "./convex/_generated/api";
declare const useMutation: any;
export const contribute = useMutation(api.goals.contribute);
`,
  );
  const effects = repo.result("convex/goals.ts", "export const contribute").effects;
  assert.deepEqual(effects[0].reason, "contribute is called here through Convex");
});

test("A renamed convex api is still recognised", () => {
  const repo = new Repo();
  repo.file("convex/_generated/api.d.ts", "export declare const api: any;\n");
  repo.file(
    "convex/goals.ts",
    `declare const query: any;
export const list = query({});
`,
  );
  repo.file(
    "page.ts",
    `import { api } from "./convex/_generated/api";
declare const useQuery: any;
export function usePage() {
  const loose = api as any;
  return useQuery(loose.goals.list);
}
`,
  );
  assert.deepEqual(repo.hits("convex/goals.ts", "export const list")[0], ["return useQuery(loose.goals.list);", 1]);
});
const LIBRARY = `export interface Attributes { className?: string; title?: string }
export declare class Request { url: string }
`;

for (const button of [
  `export function Button({ className }: Attributes) {
  return <i className={className} />;
}
`,
  `export const Button = wrap(({ className }: Attributes) => {
  return <i className={className} />;
});
`,
  `export function Button(props: Attributes) {
  return <i className={props.className} />;
}
`,
]) {
  test("A library attribute reaches only the component it is given to", () => {
    const repo = new Repo();
    // Why: every component shares React's className, so following it everywhere invented effects all over the app.
    repo.file("node_modules/lib/index.d.ts", LIBRARY);
    const start = `import type { Attributes } from "lib";
declare function wrap<T>(x: T): T;
`;
    repo.file("button.tsx", start + button);
    repo.file("card.tsx", start + button.replace("Button", "Card").replace("<i ", "<b "));
    repo.file(
      "page.tsx",
      `import { Button } from "./button";
import { Card } from "./card";
const look = "big";
export const page = <Button className={look} />;
export const other = <Card className="small" />;
`,
    );
    const hits = repo.hits("page.tsx", "const look").map(([text]) => text);
    assert.ok(hits.includes("export const page = <Button className={look} />;"));
    assert.ok(hits.some((text) => text.includes("<i className")));
    assert.ok(!hits.some((text) => text.includes("<b className") || text.includes("small")));
  });
}

test("Changing an import from a library reaches only its own file", () => {
  const repo = new Repo();
  repo.file("node_modules/lib/index.d.ts", LIBRARY);
  for (const name of ["a", "b"]) {
    repo.file(
      `${name}.ts`,
      `import { Request } from "lib";
export function ${name}(r: Request) {}
`,
    );
  }
  assert.deepEqual(repo.hits("a.ts", "import"), [["export function a(r: Request) {}", 1]]);
});

test("Changing an import of our own code reaches only its own file", () => {
  const repo = new Repo();
  repo.file("rate.ts", "export const rate = 2;\n");
  for (const name of ["a", "b"]) {
    repo.file(
      `${name}.ts`,
      `import { rate } from "./rate";
console.log(rate, "` +
        name +
        '");\n',
    );
  }
  assert.deepEqual(repo.hits("a.ts", "import"), [['console.log(rate, "a");', 1]]);
  assert.deepEqual(repo.hits("rate.ts", "rate = 2").length, 2);
});

// ---- Which part changed ----

test("Only code that uses the changed field is affected", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `export function rows(list: { n: number; s: string }[]) {
  return list.map((x) => ({
    spent: x.n * 2,
    name: x.s,
  }));
}
`,
  );
  repo.file(
    "b.ts",
    `import { rows } from "./a";
const all = rows([]);
console.log(all.length);
console.log(all[0].name);
const total = all.reduce((sum, row) => sum + row.spent, 0);
for (const row of all) {
  console.log(row.name);
  console.log(row.spent);
}
console.log(total);
export {};
`,
  );
  assert.deepEqual(repo.hits("a.ts", "spent: x.n"), [
    ["const all = rows([]);", 1],
    ["const total = all.reduce((sum, row) => sum + row.spent, 0);", 2],
    ["console.log(row.spent);", 2],
    ["console.log(total);", 3],
  ]);
});

test("A field put into an object in a list is found again", () => {
  const repo = new Repo();
  repo.file("tsconfig.json", CONFIG.replace('"strict"', '"target": "es2022", "strict"'));
  repo.file(
    "a.ts",
    `const found = new Map<string, { kids: { name: string }[] }>();
const name = "x";
found.get("a")!.kids.push({ name });
for (const [key, value] of found) {
  console.log(key);
  console.log(value.kids[0].name);
}
export {};
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const name"), [
    ['found.get("a")!.kids.push({ name });', 1],
    ["console.log(value.kids[0].name);", 2],
  ]);
});

test("Choosing between two objects is where it stops", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `const big = 1;
const pick = big > 0 ? { a: 1 } : { a: 2 };
const label = big > 0 ? "yes" : "no";
console.log(pick.a);
console.log(label);
export {};
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const big"), [
    ["const pick = big > 0 ? { a: 1 } : { a: 2 };", 1],
    ['const label = big > 0 ? "yes" : "no";', 1],
    ["console.log(label);", 2],
  ]);
});

test("A function that sorts things into kinds passes on what it checks", () => {
  const repo = new Repo();
  repo.file(
    "a.ts",
    `const spent = 1;
function kind(n: number) {
  if (n > 9) return "over";
  return "ok";
}
const tone = kind(spent);
console.log(tone);
export {};
`,
  );
  assert.deepEqual(repo.hits("a.ts", "const spent"), [
    ["const tone = kind(spent);", 1],
    ['if (n > 9) return "over";', 2],
    ["console.log(tone);", 3],
  ]);
});

test("What a hook depends on does not count as using the value", () => {
  const repo = new Repo();
  repo.file(
    "a.tsx",
    `declare function useMemo<T>(f: () => T, on: unknown[]): T;
export function Page() {
  const rate = 1;
  const other = useMemo(
    () => 5,
    [rate],
  );
  const cost = useMemo(() => rate * 2, []);
  return <p>{cost}</p>;
}
`,
  );
  assert.deepEqual(repo.hits("a.tsx", "const rate"), [
    ["const cost = useMemo(() => rate * 2, []);", 1],
    ["return <p>{cost}</p>;", 2],
  ]);
});

test("Context carries the value to the components that read it", () => {
  const repo = new Repo();
  repo.file(
    "auth.tsx",
    `declare function createContext<T>(x: T): { Provider: (p: { value: T }) => null };
declare function useContext<T>(x: { Provider: (p: { value: T }) => null }): T;
const Auth = createContext({ user: "", token: "" });
export function AuthProvider() {
  const token = "t";
  return <Auth.Provider value={{ user: "u", token }} />;
}
export const useAuth = () => useContext(Auth);
`,
  );
  repo.file(
    "page.tsx",
    `import { useAuth } from "./auth";
export function Page() {
  const auth = useAuth();
  return (
    <div>
      <i>{auth.user}</i>
      <b>{auth.token}</b>
    </div>
  );
}
`,
  );
  const hits = repo.hits("auth.tsx", "const token").map(([text]) => text);
  assert.ok(hits.includes("<b>{auth.token}</b>"));
  assert.ok(!hits.includes("<i>{auth.user}</i>"));
});

test("The body of a request reaches the route that reads it", () => {
  const repo = new Repo();
  repo.file(
    "app/api/items/route.ts",
    `export async function POST(request: Request) {
  const { title, note } = await request.json();
  console.log(note);
  console.log(title);
  return Response.json({ ok: true });
}
`,
  );
  repo.file(
    "app/page.tsx",
    `export async function save() {
  const title = "x";
  await fetch("/api/items", { method: "POST", body: JSON.stringify({ title }) });
}
`,
  );
  const hits = repo.hits("app/page.tsx", "const title").map(([text]) => text);
  assert.ok(hits.includes("console.log(title);"));
  assert.ok(!hits.includes("console.log(note);"));
});

test("Stored data reaches the places that read it, and stops there", () => {
  const repo = new Repo();
  repo.file(
    "item.ts",
    `import mongoose from "mongoose";
const itemSchema = new mongoose.Schema({
  title: { type: String },
  note: { type: String },
});
export const Item = mongoose.model("Item", itemSchema);
`,
  );
  repo.file(
    "a.ts",
    `import { Item } from "./item";
export async function rename() {
  const title = "x";
  await Item.create({ title });
}
export async function show() {
  const item = await Item.findOne({});
  console.log(item.note);
  const shown = item.title;
  console.log(shown);
}
`,
  );
  const effects = repo.result("a.ts", "const title").effects;
  assert.deepEqual(
    effects.map((e) => [repo.text(e.site), e.confidence]),
    [
      ["await Item.create({ title });", "proven"],
      ["const shown = item.title;", "likely"],
    ],
  );
  assert.deepEqual(repo.hits("item.ts", "title: {"), [
    ["const shown = item.title;", 1],
    ["console.log(shown);", 2],
  ]);
});
