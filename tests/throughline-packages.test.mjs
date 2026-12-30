import assert from "node:assert/strict";
import test from "node:test";
import { extendedSettings, readPackages } from "../throughline/packages.mjs";
import { Repo as Base } from "./throughline-repo.mjs";

const CONFIG =
  '{"compilerOptions": {"strict": true, "jsx": "preserve", "module": "esnext", "moduleResolution": "bundler", "paths": {"@/*": ["./*"]}}}';

// One app that uses the package @acme/tools.
class Repo extends Base {
  constructor(tools = {}) {
    super();
    delete this.files["tsconfig.json"];
    this.app("web").file("package.json", '{"name": "acme"}').file("packages/tools/tsconfig.json", CONFIG);
    this.file("packages/tools/package.json", JSON.stringify({ name: "@acme/tools", ...tools }));
  }

  app(name) {
    const uses = { name, dependencies: { "@acme/tools": "workspace:*" } };
    return this.file(`apps/${name}/package.json`, JSON.stringify(uses)).file(`apps/${name}/tsconfig.json`, CONFIG);
  }

  hits(file, needle) {
    return this.engine()
      .ripple(file, this.line(file, needle))
      .effects.map((effect) => `${effect.site.file}:${effect.site.line}`);
  }

  titles(file, needle) {
    return this.engine()
      .trace(file, this.line(file, needle))
      .steps.map((step) => step.title);
  }
}

const ADD = `export function add(a: number, b: number) {
  return a + b;
}
`;
const USE = (from) => `import { add } from "${from}";
export const total = add(1, 2);
`;

test("A change in a package reaches every app that uses it", () => {
  const repo = new Repo()
    .file("packages/tools/index.ts", ADD)
    .app("docs")
    .file("apps/web/a.ts", USE("@acme/tools"))
    .file("apps/docs/b.ts", USE("@acme/tools"));
  assert.deepEqual(repo.hits("packages/tools/index.ts", "return").sort(), ["apps/docs/b.ts:2", "apps/web/a.ts:2"]);
});

test("Paths inside a package follow its exports, or its folders", () => {
  const exported = new Repo({ exports: { "./math": "./src/numbers.ts" } })
    .file("packages/tools/src/numbers.ts", ADD)
    .file("apps/web/a.ts", USE("@acme/tools/math"));
  assert.deepEqual(exported.hits("packages/tools/src/numbers.ts", "return"), ["apps/web/a.ts:2"]);
  const plain = new Repo()
    .file("packages/tools/src/numbers.ts", ADD)
    .file("apps/web/a.ts", USE("@acme/tools/src/numbers"));
  assert.deepEqual(plain.hits("packages/tools/src/numbers.ts", "return"), ["apps/web/a.ts:2"]);
});

test("A package that points to built files is read from its source", () => {
  const built = [
    [{ main: "./dist/index.js", types: "./dist/index.d.ts" }, "src/index.ts", "@acme/tools"],
    [{ exports: { ".": { types: "./dist/index.d.mts", import: "./dist/index.mjs" } } }, "src/index.tsx", "@acme/tools"],
    [{ exports: { "./*": "./dist/esm/*.js" } }, "src/math.ts", "@acme/tools/math"],
    [{ main: "lib/index.js" }, "index.ts", "@acme/tools"],
    [{}, "src/index.ts", "@acme/tools"],
  ];
  for (const [tools, file, from] of built) {
    const repo = new Repo(tools).file(`packages/tools/${file}`, ADD).file("apps/web/a.ts", USE(from));
    assert.deepEqual(repo.hits(`packages/tools/${file}`, "return"), ["apps/web/a.ts:2"], JSON.stringify(tools));
  }
});

test("Each package keeps its own meaning of @/", () => {
  const repo = new Repo()
    .file("packages/tools/index.ts", `export { add } from "@/inner";\n`)
    .file("packages/tools/inner.ts", ADD)
    .file("apps/web/inner.ts", "export const add = () => 0;\n")
    .file("apps/web/a.ts", USE("@acme/tools"));
  assert.ok(repo.hits("packages/tools/inner.ts", "return").includes("apps/web/a.ts:2"));
  assert.ok(!repo.hits("apps/web/inner.ts", "add").includes("apps/web/a.ts:2"));
});

test("Trace goes from an app into a package, and each fact is listed once", () => {
  const button = `import { send } from "@acme/tools";
export const Button = () => (
  <button onClick={() => send()}>Go</button>
);
`;
  const route = "export async function POST() { return Response.json({}); }\n";
  const repo = new Repo()
    .app("docs")
    .file("packages/tools/index.ts", `export const send = () => fetch("/api/go", { method: "POST" });\n`)
    .file("apps/web/app/api/go/route.ts", route)
    .file("apps/web/button.tsx", button)
    .file("apps/docs/button.tsx", button);
  assert.deepEqual(repo.titles("apps/web/button.tsx", "onClick").slice(1), ["send runs", "Sends POST /api/go"]);
  assert.equal(repo.engine().facts().links.length, 1);
});

test("A package that no app uses can still be asked about", () => {
  const repo = new Repo().file("packages/tools/index.ts", ADD).file("packages/tools/own.ts", USE("./index"));
  assert.deepEqual(repo.hits("packages/tools/index.ts", "return"), ["packages/tools/own.ts:2"]);
});

test("Packages that use each other do not go round for ever", () => {
  const { dependsOn } = readPackages({
    "a/package.json": '{"name": "a", "dependencies": {"b": "*"}}',
    "b/package.json": '{"name": "b", "dependencies": {"a": "*"}}',
    "c/package.json": "not json",
  });
  assert.deepEqual(
    [dependsOn("a", "b"), dependsOn("b", "a"), dependsOn("a", "a"), dependsOn("a", "c")],
    [true, true, false, false],
  );
});

test("Settings kept in a package are found by the name a tsconfig gives", () => {
  const files = {
    "apps/web/tsconfig.json": '{"extends": "@acme/config/next.json"}',
    "packages/ui/tsconfig.json": '{"extends": ["@acme/config/library", "./other.json"]}',
    "packages/config/next.json": "{}",
    "packages/config/library.json": "{}",
    "data/countries.json": "{}",
  };
  assert.deepEqual(
    extendedSettings(Object.keys(files), (path) => files[path]),
    ["packages/config/next.json", "packages/config/library.json"],
  );
});
