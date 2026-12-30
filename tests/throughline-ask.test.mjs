import assert from "node:assert/strict";
import test from "node:test";
import { askRepo, listsFor, wholeFiles } from "../throughline/ai/ask.mjs";
import { CannotAsk, gemini } from "../throughline/ai/gemini.mjs";
import { LONGEST_LIST, LONGEST_QUESTION, MOST_LINES } from "../throughline/ai/limits.mjs";
import { answer } from "../throughline/ai/server.mjs";
import { Repo } from "./throughline-repo.mjs";

const HERE = "https://throughline.test";
const post = (body, headers = {}) =>
  new Request(`${HERE}/api/ask`, {
    method: "POST",
    headers: { host: "throughline.test", origin: HERE, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const says = (...replies) => {
  const asked = [];
  const ask = async (prompt, schema, thinking) => {
    asked.push({ prompt, thinking });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return typeof next === "string" ? next : JSON.stringify(next);
  };
  return { ask, asked };
};
const PICK = {
  kind: "pick",
  question: "who saves?",
  actions: [{ name: "save" }, { name: "load" }],
  files: ["a.ts: a"],
};
const CODE = [
  { file: "a.ts", start: 10, why: "the code asked about", lines: ["const limit = 5;", "check(limit);"] },
  { file: "b.ts", start: 1, why: "uses this code", lines: ["save();"] },
];
const EXPLAIN = { kind: "explain", question: "what is the limit?", file: "a.ts", line: 11, code: CODE };
const ok = async (body, ask) => {
  const response = await answer(post(body), { ask });
  assert.equal(response.status, 200);
  return response.json();
};

// ---- Picking where to look ----

test("The AI can only pick from the lists", async () => {
  const { ask } = says({ matches: [7, 1, 1, -1], files: [0] });
  assert.deepEqual(await ok(PICK, ask), { actions: [1], files: [] });
});

test("When nothing is picked, it is asked once more to think longer", async () => {
  const { ask, asked } = says({ matches: [], files: [] }, { matches: [], files: [0, 9] });
  assert.deepEqual(await ok(PICK, ask), { actions: [], files: [0] });
  assert.deepEqual(
    asked.map((one) => one.thinking),
    [undefined, "low"],
  );
});

// ---- Explaining code ----

test("A statement is kept only when its line was read and holds its quote", async () => {
  const { ask, asked } = says({
    statements: [
      { text: "It is 5.", line: 1, quote: "limit  = 5" },
      { text: "Made up words.", line: 2, quote: "limit = 6" },
      { text: "Made up line.", line: 99, quote: "save" },
      { text: "No quote.", line: 3, quote: " " },
      { text: "It is saved.", line: 3, quote: "save()" },
    ],
    missing: " why it is 5 ",
  });
  assert.deepEqual(await ok(EXPLAIN, ask), {
    statements: [
      { text: "It is 5.", site: { file: "a.ts", line: 10 } },
      { text: "It is saved.", site: { file: "b.ts", line: 1 } },
    ],
    dropped: 3,
    missing: "why it is 5",
  });
  assert.match(asked[0].prompt, /2\| check\(limit\);/);
  assert.match(asked[0].prompt, /The question is about line 2 and the function it is in/);
});

test("A miscounted line is put right when its quote is on only one line", async () => {
  const said = (quote) => ({ statements: [{ text: "It is checked.", line: 1, quote }], missing: "" });
  const right = await ok(EXPLAIN, says(said("check(limit);")).ask);
  assert.deepEqual(right.statements[0].site, { file: "a.ts", line: 11 });
  assert.equal((await ok(EXPLAIN, says(said("save()"), said("save()")).ask)).dropped, 1); // too short to be sure
  const twice = { ...EXPLAIN, code: [...CODE, { ...CODE[0], file: "c.ts" }] };
  assert.equal((await ok(twice, says(said("check(limit);"), said("check(limit);")).ask)).dropped, 1);
});

test("When nothing it said can be checked, it is asked once more", async () => {
  const said = (quote) => ({ statements: [{ text: "It is 5.", line: 1, quote }], missing: "" });
  const { ask, asked } = says(said("made up"), said("limit = 5"));
  assert.equal((await ok(EXPLAIN, ask)).statements.length, 1);
  assert.equal(asked.length, 2);
});

test("An answer that makes no sense is reported, not shown", async () => {
  for (const nonsense of ["", "{}", '{"statements": [{"line": "1"}], "missing": ""}']) {
    const response = await answer(post(EXPLAIN), { ask: says(nonsense).ask });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /could not be read/);
  }
});

// ---- Guarding the key ----

test("Without a key the page is told that questions are off", async () => {
  const get = await answer(new Request(`${HERE}/api/ask`), { key: "" });
  assert.deepEqual(await get.json(), { ready: false });
  assert.equal((await answer(post(PICK), { key: "" })).status, 503);
});

test("Another site's page, or none, cannot ask", async () => {
  const { ask, asked } = says();
  for (const origin of ["https://elsewhere.test", "null", ""])
    assert.equal((await answer(post(PICK, { origin }), { ask })).status, 403);
  assert.equal(asked.length, 0);
});

test("Anything too large or misshapen is refused before the AI is asked", async () => {
  const { ask, asked } = says();
  const long = Array(MOST_LINES + 1).fill("x");
  for (const body of [
    "not json",
    "null",
    { ...PICK, question: "" },
    { ...PICK, question: "x".repeat(LONGEST_QUESTION + 1) },
    { ...PICK, kind: "toString" },
    { ...PICK, files: ["x".repeat(LONGEST_LIST)] },
    { ...PICK, actions: [null] },
    { ...EXPLAIN, code: [] },
    { ...EXPLAIN, code: [{ ...CODE[0], lines: long }] },
    { ...EXPLAIN, code: [{ ...CODE[0], lines: ["x".repeat(300_000)] }] },
    { ...EXPLAIN, line: "1" },
  ])
    assert.equal((await answer(post(body), { ask })).status, 422, JSON.stringify(body).slice(0, 80));
  assert.equal(asked.length, 0);
});

test("What went wrong with the AI is said in words safe to show", async () => {
  const response = await answer(post(PICK), { ask: says(new Error("secret detail")).ask });
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /secret/);
});

// ---- Gemini ----

const replies = (...list) => {
  const send = async (_, options) => {
    send.sent.push(options);
    const [status, body] = list.shift();
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  send.sent = [];
  return send;
};
const spoken = (text) => ({
  steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text }] }],
});
const quiet = { pause: 0, log: () => {} };

test("Gemini is asked once more when it is busy, and never stores the question", async () => {
  const send = replies([503, "busy"], [200, spoken("hello")]);
  assert.equal(await gemini("key", { send, ...quiet })("hi", {}), "hello");
  assert.equal(send.sent.length, 2);
  assert.equal(JSON.parse(send.sent[0].body).store, false);
});

test("Each way Gemini can refuse has its own message", async () => {
  const cases = [
    [[[429, "quota: 500 requests per day"]], /limit for today/],
    [[[429, "quota: PerDayPerProject"]], /limit for today/],
    [[[429, "quota per minute"]], /in a minute/],
    [
      [
        [500, ""],
        [503, ""],
      ],
      /busy/,
    ],
    [[[400, "bad key"]], /could not answer/],
  ];
  for (const [list, message] of cases)
    await assert.rejects(gemini("key", { send: replies(...list), ...quiet })("hi", {}), (error) => {
      return error instanceof CannotAsk && message.test(error.message);
    });
});

// ---- What the page sends ----

const FILES = {
  "app.ts": "export const start = 1;\nfunction help() {}\n",
  "app.test.ts": "const hidden = 1;",
  "convex/_generated/api.ts": "",
  "tsconfig.json": "{}",
  "package.json": "{}",
};
const ACTION = {
  name: "save",
  label: "Save",
  trigger: "click",
  component: "Form",
  reaches: [],
  site: { file: "f.ts", line: 3 },
};

test("Only names of source files are listed, not tests or generated code", () => {
  const { files, paths } = listsFor([ACTION], FILES);
  assert.deepEqual(paths, ["app.ts", "package.json"]);
  assert.equal(files[0], "app.ts: start, help");
});

test("A large repo is listed with fewer names, so that it fits", () => {
  const names = Array.from({ length: 12 }, (_, i) => `const aRatherLongName${i} = 1;`).join("\n");
  const many = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`src/file${i}.ts`, names]));
  const { files } = listsFor([], many);
  assert.equal(files.length, 1200);
  assert.ok(JSON.stringify(files).length <= LONGEST_LIST);
});

test("Whole files are cut to what one question may send", () => {
  const files = { big: "x\n".repeat(5000), next: "x\n".repeat(5000), last: "x\n".repeat(5000), small: "x" };
  const parts = wholeFiles(files, ["big", "next", "last", "small"]);
  assert.equal(
    parts.reduce((sum, part) => sum + part.end, 0),
    MOST_LINES,
  );
});

test("A picked action needs no code to be sent; picked files do", async () => {
  const sent = [];
  const send = (result) => async (body) => (sent.push(body), body.kind === "pick" ? result : { statements: [] });
  const repo = { actions: [ACTION], files: FILES };
  const traced = await askRepo("how is it saved?", repo, { post: send({ actions: [0], files: [] }) });
  assert.deepEqual(traced, { actions: [ACTION], answer: null });
  assert.doesNotMatch(JSON.stringify(sent), /= 1/);
  await askRepo("what is it?", repo, { post: send({ actions: [], files: [0] }) });
  assert.deepEqual(sent.at(-1).code[0].lines.slice(0, 2), FILES["app.ts"].split("\n").slice(0, 2));
});

// ---- Which code is read ----

const SAVE = `import { check } from "./auth";
import { LIMIT } from "./limit";

/** Saves a goal. */
export function save(ctx: any, goal: any) {
  const user = check(ctx);
  if (goal.amount > LIMIT) throw new Error("Too much");
  return { user, goal };
}

export function unrelated() {}
`;
const saving = () =>
  new Repo()
    .file("save.ts", SAVE)
    .file("auth.ts", "export function check(ctx: any) {\n  return ctx.user;\n}\n")
    .file("limit.ts", "// Set by the bank.\nexport const LIMIT = 5;\n")
    .file("page.ts", `import { save } from "./save";\n${"\n".repeat(20)}export const run = () => save({}, {});\n`);

test("A question about a line reads its function, what that uses and what uses it", () => {
  const parts = saving().engine().read("save.ts", 7);
  const [main, ...rest] = parts;
  assert.deepEqual([main.file, main.start, main.end], ["save.ts", 4, 9]);
  assert.deepEqual(
    rest.map(({ file, start, why }) => `${file} ${start} ${why}`),
    ["page.ts 16 uses this code", "auth.ts 1 used by this code", "limit.ts 1 used by this code"],
  );
});

test("A question about a file reads the file and what it uses", () => {
  const parts = saving().engine().read("save.ts", null);
  assert.deepEqual([parts[0].start, parts[0].end], [1, 12]);
  assert.deepEqual(
    parts.slice(1).map((part) => part.file),
    ["auth.ts", "limit.ts"],
  );
});

test("A very long function is cut around the line", () => {
  const body = Array.from({ length: 2000 }, (_, i) => `  use(${i});`).join("\n");
  const repo = new Repo().file("big.ts", `declare const use: any;\nexport function big() {\n${body}\n}\n`);
  const [main] = repo.engine().read("big.ts", 1000);
  assert.ok(main.start < 1000 && main.end > 1000 && main.end - main.start <= 150);
});
