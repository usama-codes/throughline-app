import assert from "node:assert/strict";
import test from "node:test";
import { Repo as Base } from "./throughline-repo.mjs";

const ITEMS = "src/app/api/items/route.ts";
const ITEM = "src/app/api/items/[id]/route.ts";
const PAGE = "src/app/page.tsx";
const WRAPPER = `class ApiClient {
  async request(endpoint: string, options: RequestInit = {}) {
    return fetch(\`/api\${endpoint}\`, { ...options, headers: {} });
  }
  async get<T>(endpoint: string) {
    return this.request<T>(endpoint, { method: "GET" });
  }
  async post(endpoint: string, body: unknown) {
    return this.request(endpoint, { method: "POST", body: JSON.stringify(body) });
  }
  async remove(endpoint: string, extra?: RequestInit) {
    return this.request(endpoint, { method: "DELETE", ...(extra || {}) });
  }
}
export const api = new ApiClient();
`;
const WRAPPER_FILE = "src/lib/api.ts";

class Repo extends Base {
  route(path, methods = "GET POST") {
    return this.file(
      path,
      methods
        .split(" ")
        .map((m) => `export async function ${m}() {}`)
        .join("\n"),
    );
  }

  page(body, path = PAGE) {
    const up = "../".repeat(path.split("/").length - 1);
    const start = this.files[WRAPPER_FILE] ? `import { api } from "${up}src/lib/api";\n` : "";
    return this.file(path, `${start}export function Page(props: any) {\n${body}\n}\n`);
  }

  wrapper() {
    return this.file(WRAPPER_FILE, WRAPPER);
  }

  // [calling file, handler, confidence] for each link found.
  links() {
    const { links } = this.engine().facts();
    return links
      .map((x) => [x.site.file, `${x.handler.file.replace("src/app/api/", "")} ${x.handler.name}`, x.confidence])
      .sort();
  }

  gaps() {
    return this.engine()
      .facts()
      .gaps.map((gap) => gap.reason);
  }
}

test("Plain fetch reaches the get handler", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/items");');
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "proven"]]);
  assert.deepEqual(repo.gaps(), []);
});

test("Link says where the call is and why", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/items");');
  const link = repo.engine().facts().links[0];
  assert.deepEqual(link.site, { file: PAGE, line: 2, column: 1 });
  assert.equal(link.request, "GET /api/items");
  assert.ok(link.reason);
});

test("The method option picks the handler", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/items", { method: "POST" });');
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts POST", "proven"]]);
});

test("A value in the address fills a dynamic segment", () => {
  const repo = new Repo();
  repo.route(ITEMS).route(ITEM).page("fetch(`/api/items/${props.id}`);");
  assert.deepEqual(repo.links(), [[PAGE, "items/[id]/route.ts GET", "proven"]]);
});

test("An unknown value is taken to be an id, and is only likely when it could be the name of a route", () => {
  const repo = new Repo();
  repo.route(ITEM).route("src/app/api/items/mine/route.ts").page("fetch(`/api/items/${props.id}`);");
  assert.deepEqual(repo.links(), [[PAGE, "items/[id]/route.ts GET", "likely"]]);
  assert.match(repo.engine().facts().links[0].reason, /the unknown part could also be mine/);
});

test("A fixed route beats a dynamic one", () => {
  const repo = new Repo();
  repo.route(ITEM).route("src/app/api/items/mine/route.ts").page('fetch("/api/items/mine");');
  assert.deepEqual(repo.links(), [[PAGE, "items/mine/route.ts GET", "proven"]]);
});

test("Query string is ignored", () => {
  const repo = new Repo();
  repo.route(ITEMS).page(`let url = "/api/items?";
if (props.q) url += \`q=\${props.q}&\`;
fetch(url);`);
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "proven"]]);
});

test("A choice between addresses links to both", () => {
  const repo = new Repo();
  repo.route(ITEMS).route("src/app/api/users/route.ts");
  repo.page(`const url = props.a ? "/api/items" : "/api/users";
fetch(url);`);
  assert.deepEqual(repo.links(), [
    [PAGE, "items/route.ts GET", "proven"],
    [PAGE, "users/route.ts GET", "proven"],
  ]);
});

test("Joined strings and constants", () => {
  const repo = new Repo();
  repo.route(ITEMS).file(
    PAGE,
    `const BASE = "/api";
function Page() {
  fetch(BASE + "/items");
}
`,
  );
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "proven"]]);
});

test("Unknown text glued to a name is only likely", () => {
  const repo = new Repo();
  repo.route(ITEMS).page("fetch(`/api/items${props.query}`);");
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "likely"]]);
});

test("An unknown host is only likely", () => {
  const repo = new Repo();
  repo.route(ITEMS).page("fetch(`${process.env.HOST}/api/items`);");
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "likely"]]);
});

test("Wrapper calls link the page not the wrapper", () => {
  const repo = new Repo();
  repo.route(ITEMS).wrapper().page(`api.get<{ a: string }>("/items");
api.post("/items", {});`);
  assert.deepEqual(repo.links(), [
    [PAGE, "items/route.ts GET", "proven"],
    [PAGE, "items/route.ts POST", "proven"],
  ]);
  assert.deepEqual(repo.gaps(), ["no call to remove was found, so its address is unknown"]);
});

test("Wrapper link lists the steps in between", () => {
  const repo = new Repo();
  repo.route(ITEMS).wrapper().page('api.get("/items");');
  const link = repo.engine().facts().links[0];
  assert.deepEqual(link.via, [
    { file: WRAPPER_FILE, line: 6, column: 17 },
    { file: WRAPPER_FILE, line: 3, column: 12 },
  ]);
});

test("Extra options without a method keep the wrappers method", () => {
  const repo = new Repo();
  repo.route(ITEMS, "GET DELETE").wrapper().page('api.remove("/items", { body: "x" });');
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts DELETE", "proven"]]);
});

test("Unknown extra options make the method only likely", () => {
  const repo = new Repo();
  repo.route(ITEMS, "GET DELETE").wrapper().page('api.remove("/items", props.extra);');
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts DELETE", "likely"]]);
});

test("A helper with its own route is the caller", () => {
  const repo = new Repo();
  // `loadItem(id)` makes the request; the page only calls loadItem, which the graph already shows.
  repo.route(ITEM).file(
    PAGE,
    `function loadItem(id) {
  fetch(\`/api/items/\${id}\`);
}
function Page() {
  loadItem(3);
}
`,
  );
  assert.deepEqual(repo.links(), [[PAGE, "items/[id]/route.ts GET", "proven"]]);
});

test("Each app calls its own routes", () => {
  const repo = new Repo();
  // The page's app decides, even when both apps share one wrapper.
  const old = "frontend/src/app";
  repo.route(ITEMS).route(`${old}/api/items/route.ts`).wrapper();
  repo.page('api.get("/items");', `${old}/page.tsx`).page('api.get("/items");');
  assert.deepEqual(repo.links(), [
    [`${old}/page.tsx`, "frontend/items/route.ts GET", "proven"],
    [PAGE, "items/route.ts GET", "proven"],
  ]);
});

test("Route groups are not part of the address", () => {
  const repo = new Repo();
  repo.route("app/(shop)/api/items/route.ts").page('fetch("/api/items");', "app/page.tsx");
  assert.deepEqual(repo.links(), [["app/page.tsx", "app/(shop)/api/items/route.ts GET", "proven"]]);
});

test("Catch all routes match the rest of the address", () => {
  const repo = new Repo();
  repo.route("src/app/api/files/[...path]/route.ts").page('fetch("/api/files/a/b");');
  assert.deepEqual(repo.links(), [[PAGE, "files/[...path]/route.ts GET", "proven"]]);
});

test("A missing route is a gap", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/nope");');
  assert.deepEqual(repo.links(), []);
  assert.deepEqual(repo.gaps(), ["no route matches /api/nope"]);
});

test("A missing method is a gap", () => {
  const repo = new Repo();
  repo.route(ITEMS, "GET").page('fetch("/api/items", { method: "PUT" });');
  assert.deepEqual(repo.links(), []);
  assert.deepEqual(repo.gaps(), ["/api/items has no PUT handler"]);
});

test("An unreadable address is a gap", () => {
  const repo = new Repo();
  repo.route(ITEMS).page("fetch(props.url);");
  assert.deepEqual(repo.links(), []);
  assert.deepEqual(repo.gaps(), ["the address cannot be read from the code"]);
});

test("Other websites are neither links nor gaps", () => {
  const repo = new Repo();
  repo.route(ITEMS).page("fetch(`https://example.com/api/items?k=${props.k}`);");
  assert.deepEqual(repo.links(), []);
  assert.deepEqual(repo.gaps(), []);
});

test("A callback parameter is just an unknown value", () => {
  const repo = new Repo();
  repo.route(ITEM).page("props.ids.map((id) => fetch(`/api/items/${id}`));");
  assert.deepEqual(repo.links(), [[PAGE, "items/[id]/route.ts GET", "proven"]]);
});

test("Rewritten addresses are only likely", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/items");').file("next.config.ts", "export default { rewrites: async () => [] };");
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "likely"]]);
});

test("A wrapper that calls itself does not loop", () => {
  const repo = new Repo();
  repo.route(ITEMS).file(
    PAGE,
    `function again(url) {
  fetch(url);
  again(url);
}
`,
  );
  assert.deepEqual(repo.links(), []);
});

test("An unknown method is only likely", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/items", props.options);');
  assert.deepEqual(repo.links(), [
    [PAGE, "items/route.ts GET", "likely"],
    [PAGE, "items/route.ts POST", "likely"],
  ]);
});

test("A choice between methods links to both", () => {
  const repo = new Repo();
  repo.route(ITEMS).page('fetch("/api/items", { method: props.a ? "POST" : "GET" });');
  assert.deepEqual(repo.links(), [
    [PAGE, "items/route.ts GET", "proven"],
    [PAGE, "items/route.ts POST", "proven"],
  ]);
});

test("A shadowed name uses the nearest value", () => {
  const repo = new Repo();
  repo.route(ITEMS).file(
    PAGE,
    `const url = "/api/nope";
function Page() {
  const url = "/api/items";
  fetch(url);
}
`,
  );
  assert.deepEqual(repo.links(), [[PAGE, "items/route.ts GET", "proven"]]);
});

test("A wrapper nobody calls is a gap", () => {
  const repo = new Repo();
  repo.route(ITEMS).file(
    PAGE,
    `function load(url) {
  fetch(url);
}
`,
  );
  assert.deepEqual(repo.gaps(), ["no call to load was found, so its address is unknown"]);
});
