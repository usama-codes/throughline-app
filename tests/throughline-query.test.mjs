import assert from "node:assert/strict";
import test from "node:test";
import { queryTypes } from "../throughline/react-query.mjs";
import { Repo as Base } from "./throughline-repo.mjs";

const HEAD = `import { useQuery, useMutation, useInfiniteQuery, useSuspenseQueries, useQueryClient, queryOptions, skipToken } from "@tanstack/react-query";
`;
const route = (...methods) =>
  methods
    .map(
      (m) =>
        `export async function ${m}(req: Request) {\n  const body = ${m === "GET" ? "{}" : "await req.json()"};\n  return Response.json({ name: "Ada" });\n}\n`,
    )
    .join("");
const KEYS = `export const keys = {
  all: ["teams"] as const,
  one: (id: string) => ["teams", id] as const,
  members: (id: string) => ["teams", id, "members"] as const,
};
`;

class Repo extends Base {
  constructor() {
    super();
    this.file("keys.ts", KEYS)
      .file("app/api/user/route.ts", route("GET", "PATCH"))
      .file("app/api/teams/route.ts", route("GET", "POST"))
      .file("app/api/teams/[id]/route.ts", route("GET", "DELETE"))
      .file("app/api/teams/[id]/members/route.ts", route("GET"));
  }

  page(body, file = "page.tsx") {
    return this.file(file, HEAD + 'import { keys } from "./keys";\n' + body + "\n");
  }

  // "loads GET /api/user" for each hook, and "again ..." for each call that loads something again.
  queries(what = /./) {
    const address = (file) => file.replace(/^app|\/route\.ts$/g, "");
    return this.engine()
      .queries()
      .filter((x) => what.test(x.what))
      .map((x) => `${x.what} ${x.handler.name} ${address(x.handler.file)}`)
      .sort();
  }

  // The titles of the network steps and gaps, each with its conditions.
  steps(needle, file = "page.tsx") {
    return this.engine()
      .trace(file, this.line(file, needle))
      .steps.filter((s) => /^(network|gap)$/.test(s.kind))
      .map((s) => [s.title, ...s.when].join(" | "));
  }

  affects(file, needle) {
    return this.engine()
      .ripple(file, this.line(file, needle))
      .effects.map((x) => this.text(x.site));
  }
}

const USER = 'useQuery({ queryKey: ["user"], queryFn: () => fetch("/api/user").then((r) => r.json()) })';

test("Types are added only for a repo that uses react query", () => {
  assert.deepEqual(queryTypes({ "a.ts": "export const a = 1;" }), {});
  assert.ok(
    queryTypes({ "a.ts": 'import { useQuery } from "@tanstack/react-query";' })["node_modules/react-query/index.d.ts"],
  );
});

test("A query hook loads what its function asks for", () => {
  const repo = new Repo().page(`export function Page() {\n  const { data } = ${USER};\n  return data?.name;\n}`);
  assert.deepEqual(repo.queries(), ["loads GET /api/user"]);
  assert.deepEqual(repo.steps("function Page"), ["Sends GET /api/user"]);
});

test("The hook keeps its own line when another function sends the request", () => {
  const repo = new Repo()
    .file("api.ts", 'export const getUser = async () => (await fetch("/api/user")).json();\n')
    .page(
      'import { getUser } from "./api";\nexport const useUser = () =>\n  useQuery({ queryKey: ["user"], queryFn: getUser });',
    );
  const [row] = repo.engine().queries();
  assert.equal(repo.text(row.site), 'useQuery({ queryKey: ["user"], queryFn: getUser });');
});

test("The old way of giving the key and the function apart still works", () => {
  const repo = new Repo().page('export const useUser = () => useQuery(["user"], () => fetch("/api/user"));');
  assert.deepEqual(repo.queries(), ["loads GET /api/user"]);
  assert.deepEqual(repo.steps("useUser"), ["Sends GET /api/user"]);
});

test("A mutation sends nothing until it is run", () => {
  const repo = new Repo().page(`export function Page() {
  const save = useMutation({ mutationFn: (name: string) => fetch("/api/teams", { method: "POST", body: JSON.stringify({ name }) }) });
  const onSave = () => save.mutate("a");
  return <button onClick={onSave} />;
}`);
  assert.deepEqual(repo.queries(), ["sends POST /api/teams"]);
  assert.deepEqual(repo.steps("function Page"), []);
  assert.deepEqual(repo.steps("const onSave"), ["Sends POST /api/teams"]);
});

test("What runs after a mutation is followed, with when", () => {
  const repo = new Repo().page(`${USER.replace(/^/, "export const useUser = () => ")};
export function useSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => fetch("/api/teams", { method: "POST" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["user"] }),
    onError: () => { fetch("/api/teams"); },
  });
}
export function Page() {
  const { mutateAsync } = useSave();
  const onSave = () => mutateAsync();
  return <button onClick={onSave} />;
}`);
  assert.deepEqual(repo.steps("const onSave"), [
    "Sends POST /api/teams",
    "Sends GET /api/user again",
    "Sends GET /api/teams",
  ]);
});

test("What is given with one call to mutate runs too", () => {
  const repo = new Repo().page(`export function Page() {
  const { mutate } = useMutation({ mutationFn: () => fetch("/api/teams", { method: "POST" }) });
  const onSave = () => mutate(undefined, { onSuccess: () => { fetch("/api/user"); } });
  return <button onClick={onSave} />;
}`);
  assert.deepEqual(repo.steps("const onSave"), ["Sends POST /api/teams", "Sends GET /api/user"]);
});

const TEAMS = `export const useTeams = () => useQuery({ queryKey: keys.all, queryFn: () => fetch("/api/teams") });
export const useTeam = (id: string) => useQuery({ queryKey: keys.one(id), queryFn: () => fetch(\`/api/teams/\${id}\`) });
export const useMembers = (id: string) => useQuery({ queryKey: keys.members(id), queryFn: () => fetch(\`/api/teams/\${id}/members\`) });
${USER.replace(/^/, "export const useUser = () => ")};
`;
const again = (filters) =>
  new Repo().page(
    `${TEAMS}export function useDone(id: string) {\n  const client = useQueryClient();\n  return () => client.invalidateQueries(${filters});\n}`,
  );

test("A key loads again every key that starts with it", () => {
  assert.deepEqual(again("{ queryKey: keys.all }").queries(/again/), [
    "again GET /api/teams",
    "again GET /api/teams/[id]",
    "again GET /api/teams/[id]/members",
  ]);
  assert.deepEqual(again("{ queryKey: keys.one(id) }").queries(/again/), [
    "again GET /api/teams/[id]",
    "again GET /api/teams/[id]/members",
  ]);
});

test("An exact key loads again only itself", () => {
  assert.deepEqual(again("{ queryKey: keys.all, exact: true }").queries(/again/), ["again GET /api/teams"]);
});

test("A function that picks keys is read", () => {
  const picks = '{ predicate: (query) => query.queryKey[0] === "teams" && query.queryKey.length === 1 }';
  assert.deepEqual(again(picks).queries(/again/), ["again GET /api/teams"]);
});

test("A function that cannot be read is a gap", () => {
  const repo = again("{ predicate: (query) => query.state.isStale }");
  assert.deepEqual(repo.queries(/again/), []);
  assert.deepEqual(repo.steps("return () =>"), ["Not followed: a function picks what is loaded again"]);
});

test("A key nothing uses is a gap", () => {
  const repo = again('{ queryKey: ["gone"] }');
  assert.deepEqual(repo.steps("return () =>"), [
    "Not followed: no query has the key [gone], so nothing is loaded again",
  ]);
});

test("Marking data as old without loading it is no step", () => {
  assert.deepEqual(again('{ queryKey: keys.all, refetchType: "none" }').steps("return () =>"), []);
});

test("Each key of a list is loaded again", () => {
  const repo = new Repo().page(`${TEAMS}const LIST = [["user"], ["teams", "a", "members"]];
export function useDone() {
  const client = useQueryClient();
  return () => LIST.map((queryKey) => client.invalidateQueries({ queryKey }));
}`);
  assert.ok(repo.queries(/again/).includes("again GET /api/user"));
  assert.ok(repo.queries(/again/).includes("again GET /api/teams/[id]/members"));
  assert.ok(!repo.queries(/again/).includes("again GET /api/teams"));
});

test("An object in a key matches one with the same fields", () => {
  const repo = new Repo().page(`export const useTeam = (id: string, page: number) =>
  useQuery({ queryKey: ["x", { id, page }], queryFn: () => fetch(\`/api/teams/\${id}\`) });
export const useMine = (userId: string) => useQuery({ queryKey: ["x", { userId }], queryFn: () => fetch("/api/user") });
export function useDone(id: string) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["x", { id }] });
}`);
  assert.deepEqual(repo.queries(/again/), ["again GET /api/teams/[id]"]);
});

test("Two keys that only share an id are not the same", () => {
  const repo = new Repo()
    .page(`export const useA = (id: string) => useQuery({ queryKey: [id, "a"], queryFn: () => fetch("/api/user") });
export const useB = (id: string) => useQuery({ queryKey: [id, "b"], queryFn: () => fetch("/api/teams") });
export function useDone(id: string) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: [id, "a"] });
}`);
  assert.deepEqual(repo.queries(/again/), ["again GET /api/user"]);
});

test("Options made by a function reach the hooks that use them", () => {
  const repo = new Repo()
    .page(`export const userOptions = () => queryOptions({ queryKey: ["user"], queryFn: () => fetch("/api/user") });
export function One() { useQuery(userOptions()); return null; }
export function Two() { useQuery({ ...userOptions(), enabled: true }); return null; }
export function Both() { useSuspenseQueries({ queries: [userOptions(), { queryKey: ["t"], queryFn: () => fetch("/api/teams") }] }); return null; }`);
  assert.equal(repo.queries().filter((x) => x === "loads GET /api/user").length, 3);
  assert.deepEqual(repo.steps("function One"), ["Sends GET /api/user"]);
  assert.deepEqual(repo.steps("function Two"), ["Sends GET /api/user"]);
  assert.deepEqual(repo.steps("function Both"), ["Sends GET /api/user", "Sends GET /api/teams"]);
});

test("A hook that is switched off asks nothing, and one with a condition says so", () => {
  const repo = new Repo()
    .page(`export function Off() { useQuery({ queryKey: ["a"], enabled: false, queryFn: () => fetch("/api/user") }); return null; }
export function Skip() { useQuery({ queryKey: ["b"], queryFn: skipToken }); return null; }`);
  assert.deepEqual(repo.steps("function Off"), []);
  assert.deepEqual(repo.steps("function Skip"), []);
  const asked = new Repo().page(
    'export function If({ on }: { on: boolean }) { useQuery({ queryKey: ["a"], enabled: on, queryFn: () => fetch("/api/user") }); return null; }',
  );
  const steps = asked.engine().trace("page.tsx", asked.line("page.tsx", "function If")).steps;
  assert.deepEqual(steps.find((s) => s.title === "queryFn runs").when, ["on"]);
});

const OWN = `export function useSend(path: string) {
  const query = useMutation({ mutationFn: (data: object) => fetch(path, { method: "POST", body: JSON.stringify(data) }) });
  return { ...query, more: 1 };
}
export function Page() {
  const { mutateAsync } = useSend("/api/teams");
  const onSave = () => mutateAsync({});
  return <button onClick={onSave} />;
}`;

test("A hook of our own that is given the address belongs to whoever gives it", () => {
  const repo = new Repo().page(OWN);
  const [row] = repo.engine().queries();
  assert.equal(repo.text(row.site), 'const { mutateAsync } = useSend("/api/teams");');
  assert.deepEqual(repo.steps("function Page"), []);
  assert.deepEqual(repo.steps("const onSave"), ["Sends POST /api/teams"]);
});

test("An address nobody has given yet is a gap only a reader of the hook sees", () => {
  const repo = new Repo().page(
    OWN.replace("  return { ...query, more: 1 };", "  const go = () => query.mutate({});\n  return go;").split(
      "export function Page",
    )[0],
  );
  assert.deepEqual(repo.queries(), []);
});

test("Options handed to a hook of our own are followed", () => {
  const repo = new Repo()
    .page(`export function usePaged({ queryKey, queryFn, ...options }: { queryKey: unknown[]; queryFn: (p: object) => Promise<any>; [x: string]: any }) {
  return useQuery({ queryKey: [...queryKey, 1], queryFn: () => queryFn({ page: 1 }), ...options });
}
export const useTeams = () => usePaged({ queryKey: ["teams"], queryFn: () => fetch("/api/teams") });
export function Page() { useTeams(); return null; }
export function useDone() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["teams"] });
}`);
  assert.deepEqual(repo.queries(), ["again GET /api/teams", "loads GET /api/teams"]);
  assert.deepEqual(repo.steps("function Page"), ["Sends GET /api/teams"]);
});

test("A hook that is given its key loads again with each key it is given", () => {
  const repo = new Repo().page(`export const useList = ({ queryKey = ["teams"] }: { queryKey?: string[] }) =>
  useQuery({ queryKey, queryFn: () => fetch("/api/teams") });
export function One() { useList({}); return null; }
export function useDone() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["teams"] });
}`);
  assert.deepEqual(repo.queries(/again/), ["again GET /api/teams"]);
});

test("Hooks passed on by a hook of our own are still known", () => {
  const repo = new Repo().page(`export function useApi() {
  return { get: async (url: string) => (await fetch("/api" + url)).json(), useQuery };
}
export function Page() {
  const { get, useQuery } = useApi();
  const { data } = useQuery({ queryKey: ["user"], queryFn: () => get("/user") });
  return data?.name;
}`);
  assert.deepEqual(repo.queries(), ["loads GET /api/user"]);
  assert.deepEqual(repo.steps("function Page"), ["Sends GET /api/user"]);
});

test("The answer of a route reaches the data of the hook", () => {
  const repo = new Repo().page(`export function Page() {
  const { data } = ${USER};
  return <p>{data?.name}</p>;
}`);
  assert.ok(repo.affects("app/api/user/route.ts", "Ada").includes("return <p>{data?.name}</p>;"));
});

test("Pages of an endless list are read one by one", () => {
  const repo = new Repo().page(`export function Page() {
  const { data } = useInfiniteQuery({ queryKey: ["user"], initialPageParam: 0, getNextPageParam: () => 1, queryFn: async () => (await fetch("/api/user")).json() });
  return <ul>{data?.pages.map((page) =>
    <li>{page.name}</li>)}</ul>;
}`);
  assert.ok(repo.affects("app/api/user/route.ts", "Ada").some((line) => line.includes("page.name")));
});

test("What is given to mutate reaches the request and the functions around it", () => {
  const repo = new Repo().page(`export function Page() {
  const { data } = useQuery<{ name: string }>({ queryKey: ["user"], queryFn: async () => (await fetch("/api/teams")).json() });
  const client = useQueryClient();
  const { mutate } = useMutation({
    mutationFn: ({ name }: { name: string }) =>
      fetch("/api/user", { method: "PATCH", body: JSON.stringify({ name }) }),
    onMutate: ({ name }) => {
      client.setQueryData(["user"], { name });
    },
  });
  const title = "Ada";
  const onSave = () => mutate({ name: title });
  return <p onClick={onSave}>{data?.name}</p>;
}`);
  const affected = repo.affects("page.tsx", "const title");
  assert.ok(affected.includes('fetch("/api/user", { method: "PATCH", body: JSON.stringify({ name }) }),'));
  assert.ok(affected.includes('client.setQueryData(["user"], { name });'));
  assert.ok(affected.includes("return <p onClick={onSave}>{data?.name}</p>;"));
});

test("The answer of a mutation reaches onSuccess", () => {
  const repo = new Repo().page(`export function useSave() {
  return useMutation({
    mutationFn: async () => (await fetch("/api/user", { method: "PATCH" })).json(),
    onSuccess: (saved) => {
      alert(saved.name);
    },
  });
}`);
  const line = repo.files["app/api/user/route.ts"].split("\n").findLastIndex((text) => text.includes("Ada")) + 1;
  const { effects } = repo.engine().ripple("app/api/user/route.ts", line);
  assert.ok(effects.map((x) => repo.text(x.site)).includes("alert(saved.name);"));
});

test("A function that asks with a library we do not read is a gap", () => {
  const repo = new Repo().page(`import got from "got";
export function Page() {
  const { data } = useQuery({ queryKey: ["user"], queryFn: () => got.get("/api/user").json() });
  const { mutate } = useMutation({ mutationFn: () => got.post("/api/teams") });
  const onSave = () => mutate();
  return <button onClick={onSave}>{data}</button>;
}`);
  const gap = "Not followed: no request that can be read was found in this function";
  assert.deepEqual(repo.steps("function Page"), [gap]);
  assert.deepEqual(repo.steps("const onSave"), [gap]);
});

test("A predicate that can only be read in part loads again what its key fits", () => {
  const repo = new Repo().page(`export function usePage(user: { id: string }) {
  useQuery({ queryKey: ["teams", "all"], queryFn: () => fetch("/api/teams") });
  useQuery({ queryKey: ["teams", "one", user.id], queryFn: () => fetch(\`/api/teams/\${user.id}\`) });
  useQuery({ queryKey: ["teams", "members"], queryFn: () => fetch("/api/teams/1/members") });
  const client = useQueryClient();
  const wanted = {
    queryKey: ["teams"],
    predicate: (query) => query.queryKey.includes("all") || (query.queryKey.includes("one") && query.queryKey.includes(user.id)),
  };
  client.invalidateQueries({ queryKey: wanted.queryKey, predicate: (query) => wanted.predicate(query) && !query.state.data });
}`);
  assert.deepEqual(repo.queries(/again/), ["again GET /api/teams", "again GET /api/teams/[id]"]);
});

// ---- axios, ky and functions that make addresses ----

const links = (repo) =>
  repo
    .engine()
    .facts()
    .links.map((x) => `${x.request} ${x.confidence}`)
    .sort();

test("Requests sent with axios are linked", () => {
  const repo = new Repo().page(`import axios from "axios";
const api = axios.create({ baseURL: "/api/" });
export const a = () => axios.get("/api/user");
export const b = () => api.post("teams", { name: "a" });
export const c = (id: string) => api.delete(\`/teams/\${id}\`);
export const d = () => axios({ url: "/api/user", method: "PATCH" });`);
  assert.deepEqual(links(repo), [
    "DELETE /api/teams/{…} proven",
    "GET /api/user proven",
    "PATCH /api/user proven",
    "POST /api/teams proven",
  ]);
});

test("Requests sent with ky are linked, with what its clients put in front", () => {
  const repo = new Repo().page(`import ky from "ky";
import api from "./client";
const own = ky.create({ prefixUrl: "/api" });
const teams = own.extend({ prefixUrl: "/api/teams" });
const kept = own.extend({ retry: 1 });
const other = ky.create({ prefixUrl: "https://example.com" });
export const a = () => ky("/api/user").json();
export const b = () => own.post("teams", { json: {} });
export const c = (id: string) => teams.delete(id);
export const d = () => kept("user", { method: "patch" });
export const e = () => api.get("/api/teams");
export const f = () => other.get("teams");`);
  repo.file("client.ts", 'import ky from "ky";\nexport default ky.create({ retry: 0 });');
  assert.deepEqual(links(repo), [
    "DELETE /api/teams/{…} proven",
    "GET /api/teams proven",
    "GET /api/user proven",
    "PATCH /api/user proven",
    "POST /api/teams proven",
  ]);
});

test("What ky sends as json reaches the route, and its answer comes back without a wrapper", () => {
  const repo = new Repo().page(`import ky from "ky";
export async function save(form: { name: string }) {
  const typed = form.name;
  const saved = await ky.patch("/api/user", { json: { name: typed } }).json<{ name: string }>();
  return saved.name;
}`);
  repo.file(
    "app/api/user/route.ts",
    "export async function PATCH(req: Request) {\n  const { name } = await req.json();\n  const kept = name.trim();\n  return Response.json({ name: kept });\n}",
  );
  assert.ok(repo.affects("page.tsx", "const typed").includes("const kept = name.trim();"));
  assert.ok(repo.affects("app/api/user/route.ts", "const kept").includes("return saved.name;"));
});

test("Something else with a get is not axios", () => {
  const repo = new Repo().page(
    'import axios from "axios";\nexport const a = (m: Map<string, string>) => m.get("/api/user");\nexport const b = axios;',
  );
  assert.deepEqual(links(repo), []);
});

test("The answer of axios is in its data", () => {
  const repo = new Repo().page(`import axios from "axios";
export async function load() {
  const { data } = await axios.get("/api/user");
  return data.name;
}`);
  assert.ok(repo.affects("app/api/user/route.ts", "Ada").includes("return data.name;"));
});

test("A function that makes an address is read, and is only likely when the host is not known", () => {
  const repo = new Repo()
    .page(`const apiUrl = (path: string) => (typeof window === "undefined" ? new URL(path, process.env.HOST).toString() : path);
export const a = () => fetch(apiUrl("/api/user"));`);
  assert.deepEqual(links(repo), ["GET /api/user likely"]);
  assert.deepEqual(repo.engine().facts().gaps, []);
});

test("Slashes taken off an address are taken off", () => {
  const repo = new Repo().page(`const trim = (path: string) => path.replace(/^\\/+/, "");
const url = (path: string) => \`/api/\${trim(path)}\`;
export const a = () => fetch(url("/user"));`);
  assert.deepEqual(links(repo), ["GET /api/user proven"]);
});

test("An address with no id is not another address", () => {
  const repo = new Repo().page(`const load = (id: string) => fetch(\`/api/teams/\${id}\`);
export const a = (id?: string) => load(id || "");`);
  assert.deepEqual(links(repo), ["GET /api/teams/{…} proven"]);
});
