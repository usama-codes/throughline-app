// Compare what the engine finds in a repo with the answers written by hand.
//
//   node evals/score.mjs <folder of the repo> [--quiet]
//
// The folder's name picks the answer keys: <name>.links.txt, <name>.db.txt, <name>.actions.txt, <name>.swr.txt,
// <name>.query.txt, <name>.trpc.txt, <name>.passed.txt, <name>.fields.txt, <name>.hookform.txt,
// <name>.uses.txt
// and the cases for <name> in by_hand.json.
// A place counts as found when the tool names the same file within 2 lines. "Extra" places are ones the hand-written
// answer does not have: some are true but were left out by hand, so they are printed to be read, not called wrong.

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { needsConvex, openEngine } from "../throughline/engine.mjs";
import { loadTypeScript, readRepo } from "../throughline/read-repo.mjs";

const NEAR = 2;
const [folder, ...flags] = process.argv.slice(2);
const isQuiet = flags.includes("--quiet");
const name = basename(resolve(folder));
const here = new URL("./", import.meta.url).pathname;
const files = readRepo(folder);
const { ts, libs, convex } = loadTypeScript();

const started = performance.now();
const engine = openEngine(ts, files, libs, needsConvex(files) ? convex : {});
const facts = engine.facts();
const actions = engine.actions();
const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.log(
  `${name}: ${Object.keys(files).length} files, ${actions.length} actions, ${seconds} s, ${Math.round(process.memoryUsage().rss / 1e6)} MB`,
);

const at = ({ file, line }) => `${file}:${line}`;
compare(
  "links",
  facts.links.map((x) => `${at(x.site)} ${x.handler.name} ${x.handler.file}`),
);
compare(
  "db",
  facts.database.map((x) => `${at(x.site)} ${x.op} ${x.table}`),
);
if (answers("actions").length)
  compare(
    "actions",
    engine.serverCalls().map((x) => `${at(x.site)} ${x.action.name} ${x.action.file}`),
  );
if (answers("swr").length)
  compare("swr", [
    ...facts.links.filter((x) => x.by === "swr").map((x) => `loads ${at(x.site)} ${x.handler.name} ${x.handler.file}`),
    ...engine.reloads().map((x) => `again ${at(x.site)} ${x.handler.name} ${x.handler.file}`),
  ]);
for (const kind of ["query", "trpc"].filter((kind) => answers(kind).length))
  compare(
    kind,
    engine.queries().map((x) => `${x.what} ${at(x.site)} ${x.handler.name} ${x.handler.file}`),
  );
// The answers leave out lib/ and `t(...)`, which translates a word.
const isAnswered = ({ site, name }) => !site.file.startsWith("lib/") && name !== "t";
if (answers("passed").length)
  compare(
    "passed",
    engine
      .passed()
      .filter((x) => isAnswered(x))
      .map((x) => `${at(x.site)} ${at(x.runs)}`),
  );
if (answers("fields").length)
  compare(
    "fields",
    (engine.fields?.() || []).map((x) => `${at(x.site)} ${at(x.read)}`),
  );
if (answers("hookform").length)
  compare(
    "hookform",
    (engine.hookFields?.() || []).map((x) => `${at(x.site)} ${at(x.read)}`),
  );
const broken = answers("links")
  .filter((row) => row.endsWith(" GAP"))
  .map((row) => row.slice(0, -4));
if (broken.length)
  console.log(
    `broken calls found: ${broken.filter((row) => facts.gaps.some((g) => at(g.site) === row)).length} of ${broken.length}`,
  );

const cases = JSON.parse(readFileSync(here + "by_hand.json", "utf8"));
const trace = (file, line) => engine.trace(file, line).steps;
const ripple = (file, line) => engine.ripple(file, line).effects;
byHand("traces", trace, "start", "steps", (c) => !c.about);
byHand("ripples", ripple, "line", "affects", (c) => !c.fresh && !c.about);
for (const about of ["swr", "query", "ky", "trpc", "passed", "form", "hookform"]) {
  byHand(`${about} traces`, trace, "start", "steps", (c) => c.about === about);
  byHand(`${about} ripples`, ripple, "line", "affects", (c) => c.about === about);
}
// Written before Ripple was rewritten. While it was, only their totals were looked at, never which places it got wrong.
byHand("fresh ripples", ripple, "line", "affects", (c) => c.fresh);

shared();

// <name>.uses.txt: functions shared between packages, each followed by every line that calls it.
function shared() {
  const total = { found: 0, expected: 0 };
  let own;
  for (const row of answers("uses")) {
    if (!row.startsWith(" ")) {
      const [file, line] = row.split(" ")[1].split(":");
      own = new Set(ripple(file, Number(line)).map((x) => at(x.site)));
      continue;
    }
    total.expected += 1;
    if (own.has(row.trim())) total.found += 1;
    else if (!isQuiet) console.log(`  missed ${row.trim()}`);
  }
  if (total.expected) console.log(`== uses: ${total.found} of ${total.expected} found ==`);
}

function answers(kind) {
  const file = `${here}${name}.${kind}.txt`;
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((row) => row && !row.startsWith("#"))
    : [];
}

function compare(kind, found) {
  const expected = new Set(answers(kind).filter((row) => !row.endsWith(" GAP")));
  if (!expected.size) return;
  const got = new Set(found);
  const [missed, extra] = [[...expected].filter((row) => !got.has(row)), [...got].filter((row) => !expected.has(row))];
  console.log(`== ${kind}: ${expected.size - missed.length} of ${expected.size} found, ${extra.length} invented ==`);
  for (const row of missed) console.log(`  missed   ${row}`);
  for (const row of extra) console.log(`  invented ${row}`);
}

function byHand(title, ask, place, wanted, isMine = () => true) {
  const kind = title.split(" ").at(-1);
  const total = { found: 0, expected: 0, extra: 0, named: 0 };
  for (const example of cases[kind].filter((c) => c.repo === name && isMine(c))) {
    const [file, line] = example[place];
    const results = ask(file, line).map((r) => [r.site.file, r.site.line, r.confidence]);
    const isSame = (a, b) => a[0] === b[0] && Math.abs(a[1] - b[1]) <= NEAR;
    const missed = example[wanted].filter((w) => !results.some((r) => isSame(w, r)));
    const known = [...example[wanted], ...(example.may || []), [file, line]];
    const extra = results.filter((r) => !known.some((k) => isSame(k, r)));
    total.found += example[wanted].length - missed.length;
    total.expected += example[wanted].length;
    total.extra += extra.length;
    total.named += results.length;
    if (isQuiet) continue;
    console.log(`\n${example.question || `${file}:${line}, ${example.what}`}`);
    console.log(`  found ${example[wanted].length - missed.length} of ${example[wanted].length}`);
    for (const [f, l, what = ""] of missed) console.log(`  missed ${f}:${l} ${what}`);
    for (const [f, l, sure] of extra)
      console.log(`  extra  ${f}:${l} [${sure}] ${files[f].split("\n")[l - 1].trim().slice(0, 90)}`);
  }
  if (total.expected)
    console.log(
      `== ${title}: ${total.found} of ${total.expected} found, ${total.extra} extra out of ${total.named} named ==`,
    );
}
