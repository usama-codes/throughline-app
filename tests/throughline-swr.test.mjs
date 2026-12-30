import assert from "node:assert/strict";
import test from "node:test";
import { swrTypes } from "../throughline/swr.mjs";
import { Repo as Base } from "./throughline-repo.mjs";

const FETCHER = `export const fetcher = (url: string, init?: RequestInit) =>
  fetch(url, { ...init, ...(init?.headers && { headers: init.headers }) }).then((r) => r.json());
`;
const HEAD = `import useSWR, { mutate, useSWRConfig, SWRConfig } from "swr";
import useSWRInfinite, { unstable_serialize } from "swr/infinite";
import useSWRMutation from "swr/mutation";
import { fetcher } from "./fetcher";
`;
const route = (...methods) =>
  methods
    .map((m) => `export async function ${m}(req: Request) {\n  return Response.json({ name: "Ada" });\n}\n`)
    .join("");

const LIKELY = "Sends GET /api/user again | likely";

class Repo extends Base {
  constructor() {
    super();
    this.file("fetcher.ts", FETCHER)
      .file("app/api/user/route.ts", route("GET", "PATCH"))
      .file("app/api/teams/route.ts", route("GET", "POST"))
      .file("app/api/teams/[id]/route.ts", route("GET", "DELETE"))
      .file("app/api/teams/count/route.ts", route("GET"));
  }

  page(body) {
    return this.file("page.tsx", HEAD + body + "\n");
  }

  // "request confidence" for each request a hook sends.
  loads() {
    return this.engine()
      .facts()
      .links.filter((link) => link.by === "swr")
      .map((link) => `${link.request} ${link.confidence}`);
  }

  // The titles of the steps after the function on the line with *needle* itself has started.
  trace(needle) {
    const { steps } = this.engine().trace("page.tsx", this.line("page.tsx", needle));
    return steps
      .slice(1)
      .map((s) => [s.title, ...s.when, ...(s.confidence === "likely" ? ["likely"] : [])].join(" | "));
  }

  affected(file, needle) {
    return this.engine()
      .ripple(file, this.line(file, needle))
      .effects.map((x) => this.text(x.site));
  }
}

const loads = (body) => new Repo().page(body).loads();

test("a repo without SWR gets no types for it", () => {
  assert.deepEqual(swrTypes({ "a.ts": 'import x from "react";' }), {});
  assert.ok(Object.keys(swrTypes({ "a.ts": 'import useSWR from "swr";' })).length);
});

test("a hook sends the request its fetcher makes with the key", () => {
  assert.deepEqual(loads('export const useUser = () => useSWR("/api/user", fetcher);'), ["GET /api/user proven"]);
  assert.deepEqual(
    loads('export const useUser = () => useSWR("/api/user", (url) => fetch(url).then((r) => r.json()));'),
    ["GET /api/user proven"],
  );
  assert.deepEqual(loads('export const useUser = () => useSWR("/api/user", { fetcher });'), ["GET /api/user proven"]);
});

test("a key can depend on something", () => {
  for (const key of ['on ? "/api/teams" : null', 'on && "/api/teams"', '() => (on ? "/api/teams" : null)']) {
    assert.deepEqual(loads(`export const useTeams = (on: boolean) => useSWR(${key}, fetcher);`), [
      "GET /api/teams proven",
    ]);
  }
});

test("a key can be a list, given whole or one by one", () => {
  const whole = 'useSWR(["/api/teams", 1], ([url]) => fetch(url).then((r) => r.json()))';
  const split = 'useSWR(["/api/teams", 1], (url: string, page: number) => fetch(url).then((r) => r.json()))';
  const item = 'useSWR(["/api/teams", 1], (key: any) => fetch(key[0]).then((r) => r.json()))';
  const named = 'useSWR({ url: "/api/teams" }, ({ url }) => fetch(url).then((r) => r.json()))';
  for (const hook of [whole, split, item, named])
    assert.deepEqual(loads(`export const useTeams = () => ${hook};`), ["GET /api/teams proven"], hook);
});

test("pages are loaded with the key that a function gives", () => {
  assert.deepEqual(
    loads(`const getKey = (index: number, before: any) => {
  if (before && !before.more) return null;
  return \`/api/teams?page=\${index}\`;
};
export const useTeams = () => useSWRInfinite(getKey, fetcher);`),
    ["GET /api/teams proven"],
  );
});

test("the fetcher can be set once for the whole app", () => {
  assert.deepEqual(
    loads(`export const App = ({ children }: any) => <SWRConfig value={{ fetcher }}>{children}</SWRConfig>;
export const useUser = () => useSWR("/api/user");`),
    ["GET /api/user proven"],
  );
});

test("a key can be made by a function, and the fetcher can take text or a list", () => {
  const repo = new Repo().file(
    "keys.ts",
    `export function scoped(path: string, account?: string) {
  if (account === undefined) return path;
  return account ? ([path, account] as const) : null;
}
`,
  ).page(`import { scoped } from "./keys";
const load = async (key: string | [string, string], init?: RequestInit) => {
  if (Array.isArray(key)) {
    const [url, account] = key;
    return fetch(url, { ...init, headers: { account } }).then((r) => r.json());
  }
  return fetch(key, init).then((r) => r.json());
};
export const useUser = (account: string) => useSWR(scoped("/api/user", account), load);
export const useTeams = (account: string) => useSWR(account && scoped("/api/teams", account), load);`);
  assert.deepEqual([...new Set(repo.loads())].sort(), ["GET /api/teams proven", "GET /api/user proven"]);
  const { gaps } = repo.engine().facts();
  assert.deepEqual(
    gaps.filter((gap) => gap.site.file === "page.tsx"),
    [],
  );
});

test("a hook of our own can add the key, the options or the fetcher", () => {
  assert.deepEqual(
    loads(`const ONCE = { revalidateOnFocus: false };
export const App = ({ children }: any) => <SWRConfig value={{ fetcher }}>{children}</SWRConfig>;
export const useUser = () => useSWR("/api/user", ONCE);`),
    ["GET /api/user proven"],
  );
  assert.deepEqual(
    loads(`export function useOwn(key: string | null, given?: (url: string) => Promise<any>) {
  const own = (url: string) => fetch(url).then((r) => r.json());
  return useSWR(key ? key : null, given || own);
}
export const useTeams = () => useOwn("/api/teams");`),
    ["GET /api/teams proven"],
  );
});

test("with a fetcher that is not read, the key alone gives a likely link or a gap", () => {
  const repo = new Repo().page(`import axios from "axios";
const load = (url: string) => axios.get(url).then((r) => r.data);
export const useUser = () => useSWR("/api/user", load);
export const useTeam = (id: string) => useSWR(id && ["/api/teams", id], load);
export const useDraft = () => useSWR("draft", load);
export const useOld = () => useSWR("/api/old", load);`);
  assert.deepEqual(repo.loads(), ["GET /api/user likely", "GET /api/teams likely"]);
  const { links, gaps } = repo.engine().facts();
  assert.match(links[0].reason, /only the key was read/);
  assert.deepEqual(
    gaps.filter((gap) => gap.site.file === "page.tsx").map((gap) => gap.reason),
    ["no route matches /api/old"],
  );
});

test("what tests load is left out", () => {
  const repo = new Repo().page('export const useUser = () => useSWR("/api/user");');
  repo.file("page.test.tsx", `${HEAD}export const App = () => <SWRConfig value={{ fetcher }} />;`);
  assert.deepEqual(repo.loads(), []);
});

test("a hook that only keeps state sends nothing", () => {
  assert.deepEqual(loads('export const useOpen = () => useSWR("/api/user", null, { fallbackData: false });'), []);
});

test("an unknown part of an address is an id, not the name of a route next to it", () => {
  assert.deepEqual(loads("export const useTeam = (id: string) => useSWR(`/api/teams/${id}`, fetcher);"), [
    "GET /api/teams/{…} likely",
  ]);
  const repo = new Repo().page("export const useCount = (q: string) => useSWR(`/api/teams/count${q}`, fetcher);");
  assert.deepEqual(
    repo
      .engine()
      .facts()
      .links.filter((link) => link.by)
      .map((link) => link.handler.file),
    ["app/api/teams/count/route.ts"],
  );
});

test("a trace goes through the hook to the route", () => {
  const repo = new Repo().page(`export function Page({ on }: { on: boolean }) {
  const { data } = useSWR(on ? "/api/user" : null, fetcher);
  return <p>{data?.name}</p>;
}`);
  assert.deepEqual(repo.trace("function Page"), ["Sends GET /api/user | on"]);
});

test("a fetcher that sends no request is shown as itself", () => {
  const repo = new Repo().page(`async function load(id: string) {
  await mutate("/api/user");
}
export function Page() {
  useSWR("/api/user", fetcher);
  return useSWR("draft", load).data;
}`);
  assert.deepEqual(repo.trace("function Page"), ["Sends GET /api/user", "load runs", LIKELY]);
});

const LIST = 'export const useUser = () => useSWR("/api/user", fetcher);\n';
const again = (body) => new Repo().page(`${LIST}export async function save() {\n  ${body}\n}`).trace("function save");

test("mutate with a key makes the hooks with that key load again", () => {
  assert.deepEqual(again('await mutate("/api/user");'), [LIKELY]);
  assert.deepEqual(again('const { mutate: refresh } = useSWRConfig(); refresh("/api/user");'), [LIKELY]);
  assert.deepEqual(again('mutate("/api/user", { name: "Bo" }, false);'), []);
  assert.deepEqual(again('mutate("/api/user", { name: "Bo" }, { revalidate: false });'), []);
});

test("what cannot be known about a reload is a gap", () => {
  assert.deepEqual(again('mutate((key: string) => key.startsWith("/api"));'), [
    "Not followed: a function picks what is loaded again",
  ]);
  assert.deepEqual(again('mutate("/api/users");'), [
    "Not followed: no useSWR call has the key /api/users, so nothing is loaded again",
  ]);
});

test("a query added to a key does not make it match other addresses", () => {
  const repo = new Repo().page(`export const useUser = (q: string) => useSWR(\`/api/user\${q}\`, fetcher);
export const useTeams = (q: string) => useSWR(\`/api/teams\${q}\`, fetcher);
export function save(id: string) {
  mutate(\`/api/teams?team=\${id}\`);
}`);
  assert.deepEqual(repo.trace("function save"), ["Sends GET /api/teams{…} again | likely"]);
});

test("only the key that is named is loaded again when a hook has several", () => {
  const repo = new Repo()
    .page(`export const useEither = (a: boolean) => useSWR(a ? "/api/user" : "/api/teams", fetcher);
export function save() {
  mutate("/api/teams");
}`);
  assert.deepEqual(repo.trace("function save"), ["Sends GET /api/teams again | likely"]);
});

test("a hook's own mutate loads that hook again, also from another component", () => {
  const repo = new Repo().page(`export function useUser() {
  const { data, mutate } = useSWR("/api/user", fetcher);
  return { ...data, mutate };
}
export function Page() {
  const { mutate: refresh } = useUser();
  const save = () => {
    refresh();
  };
  return <button onClick={save} />;
}`);
  assert.deepEqual(repo.trace("const save"), ["Sends GET /api/user again"]);
  assert.equal(repo.engine().reloads().length, 1);
});

test("trigger sends the request of a mutation, and showing it sends nothing", () => {
  const repo = new Repo().page(`async function rename(url: string, { arg }: { arg: { title: string } }) {
  return fetch(url, { method: "PATCH", body: JSON.stringify(arg) }).then((r) => r.json());
}
export function Page() {
  const { trigger } = useSWRMutation("/api/user", rename);
  const save = () => {
    trigger({ title: "New" });
  };
  return <button onClick={save} />;
}`);
  assert.deepEqual(repo.trace("function Page"), []);
  assert.deepEqual(repo.trace("const save"), ["Sends PATCH /api/user"]);
});

test("a change to the answer of a route reaches the screens that load it", () => {
  const repo = new Repo().page(`export function Page() {
  const { data, error } = useSWR("/api/user", fetcher);
  if (error) return <i>Failed</i>;
  return <p>{data?.name}</p>;
}`);
  const found = repo.affected("app/api/user/route.ts", "Response.json");
  assert.ok(found.includes("return <p>{data?.name}</p>;"));
  assert.ok(!found.includes("if (error) return <i>Failed</i>;"));
});

test("the answer is followed through a library's wrapper around the route", () => {
  const repo = new Repo()
    .file(
      "wrap.ts",
      'import { withLogs } from "logs";\nexport const withUser = (run: any) =>\n  withLogs(async (req: any) => {\n    return await run(req);\n  });\n',
    )
    .file(
      "app/api/user/route.ts",
      'import { withUser } from "../../../wrap";\nexport const GET = withUser(async () => {\n  return Response.json({\n    name: "Ada",\n  });\n});\n',
    ).page(`export function Page() {
  const { data } = useSWR("/api/user", fetcher);
  return <p>{data?.name}</p>;
}`);
  assert.ok(repo.affected("app/api/user/route.ts", 'name: "Ada"').includes("return <p>{data?.name}</p>;"));
});

test("a value used in a function that a library's hook runs does not change what the hook gives", () => {
  const body = (option) => `import { useChat } from "chat";
export function Page({ id }: { id: string }) {
  const room = id + "!";
  const { messages } = useChat({ ${option}: () => room });
  return <p>{messages}</p>;
}`;
  assert.ok(
    !new Repo()
      .file("page.tsx", body("onFinish"))
      .affected("page.tsx", "const room")
      .includes("return <p>{messages}</p>;"),
  );
  assert.ok(
    new Repo()
      .file("page.tsx", body("queryFn"))
      .affected("page.tsx", "const room")
      .includes("return <p>{messages}</p>;"),
  );
});

test("what the screen starts with reaches the hooks that show it", () => {
  const repo = new Repo().page(`export const App = ({ children }: any) => {
  const first = { name: "Bo" };
  return <SWRConfig value={{ fetcher, fallback: { "/api/user": first } }}>{children}</SWRConfig>;
};
export function Page() {
  const { data } = useSWR("/api/user");
  return <p>{data.name}</p>;
}`);
  assert.ok(repo.affected("page.tsx", "const first").includes("return <p>{data.name}</p>;"));
});
