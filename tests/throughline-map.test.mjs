import assert from "node:assert/strict";
import test from "node:test";
import { drawMap, lightRipple, nameOf, searchActions } from "../throughline/ui/map.mjs";
import { Repo } from "./throughline-repo.mjs";

const shop = () =>
  new Repo()
    .file(
      "app/api/items/route.ts",
      `declare const Response: any;
export async function POST() {
  return Response.json({ ok: true });
}
`,
    )
    .file(
      "app/items/page.tsx",
      `export default function Page() {
  const add = async () => {
    await fetch("/api/items", { method: "POST" });
  };
  const hide = () => {};
  return (
    <form onSubmit={add}>
      <label>Name of the item</label>
      <button type="button" onClick={hide}>Cancel</button>
      <button type="submit">Add item</button>
    </form>
  );
}
`,
    );

test("The map joins a screen to the server code it calls", () => {
  const map = drawMap(shop().engine().actions());
  assert.deepEqual(map.screens.map(nameOf), ["/items"]);
  assert.deepEqual(map.servers, ["s:app/api/items/route.ts"]);
  assert.equal(map.edges.length, 1);
});

test("A form is named after the button that sends it", () => {
  const labels = shop()
    .engine()
    .actions()
    .map((action) => action.label);
  assert.ok(labels.includes("Add item"));
  assert.ok(!labels.some((label) => label.includes("Name of the item")));
});

test("Words find the action that shares them", () => {
  const actions = shop().engine().actions();
  assert.equal(searchActions(actions, "what happens when someone adds an item?")[0].label, "Add item");
  assert.deepEqual(searchActions(actions, "zebra"), []);
});

test("Code that many pages share does not light them all up", () => {
  const page = (name) => `app/${name}/page.tsx`;
  const map = { screens: ["a", "b", "c", "d"].map((x) => "p:" + page(x)), servers: [], tables: [], edges: [] };
  const all = ["a", "b", "c", "d"].map(page);
  const effect = (file) => ({ site: { file, line: 1 }, test: false });
  const pages = { "lib/money.ts": all, "ui/card.tsx": [page("a")] };
  const { nodes } = lightRipple(map, "hooks/x.ts", [effect("lib/money.ts"), effect("ui/card.tsx")], pages);
  assert.deepEqual([...nodes], [["p:" + page("a"), "1 place"]]);
});

test("A table is only called common when its lines would crowd the map", () => {
  const routes = (count) =>
    drawMap(
      Array.from({ length: count }, (_, i) => ({
        pages: [],
        servers: [{ file: `app/api/${i}/route.ts`, tables: [{ name: "User", changes: false }] }],
      })),
    );
  assert.deepEqual(routes(5).common, []);
  assert.deepEqual(routes(20).common, ["User"]);
});
