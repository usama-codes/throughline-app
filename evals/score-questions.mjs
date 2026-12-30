// How good are the AI's answers? Asks Gemini, so it uses the key's daily allowance.
//
//   node --env-file <file with GEMINI_API_KEY> evals/score-questions.mjs <folder of repos> <set>...
//
//   actions                      questions.json: does it pick the right action? [] means the app has none.
//   code:tuned  code:fresh       answers.json: does the answer about a line cite a line from every group?
//   repo:tuned  repo:fresh  repo:unseen   repo_questions.json: does it cite, or trace through, a file from the key?
//   --check                      only check that the answer keys still match the repos
//
// "partly": right, but it also says that something is missing. When the key is empty, the app cannot answer it, so a
// right answer says so. This does not check that the wording is true, so the answers are printed to be read.
// The instructions for the AI were tuned on the "tuned" questions, and all of these were written before this version.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { askCode, askRepo } from "../throughline/ai/ask.mjs";
import { explain } from "../throughline/ai/explain.mjs";
import { gemini } from "../throughline/ai/gemini.mjs";
import { pick } from "../throughline/ai/pick.mjs";
import { needsConvex, openEngine } from "../throughline/engine.mjs";
import { loadTypeScript, readRepo } from "../throughline/read-repo.mjs";

const BETWEEN = 4500; // a free key allows 15 calls a minute
const [folder, ...given] = process.argv.slice(2);
const isCheck = given.includes("--check");
const sets = given.filter((set) => set !== "--check");
const key = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, import.meta.url), "utf8"));
const { ts, libs, convex } = loadTypeScript();

// One call at a time leaves the gate, so several questions can wait for their answers together.
let gate = Promise.resolve();
const ask = gemini(process.env.GEMINI_API_KEY, { log: () => {} });
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const slowly = async (...call) => {
  const turn = gate;
  gate = turn.then(() => wait(BETWEEN));
  await turn;
  try {
    return await ask(...call);
  } catch (error) {
    // Asking this fast is our doing, so it says nothing about the answers. "Busy" is Gemini's doing, and counts.
    if (!/in a minute/.test(error.message)) throw error;
    await wait(60_000);
    return ask(...call);
  }
};
const post = ({ kind, ...asked }) => (kind === "pick" ? pick(asked, slowly) : explain(asked, slowly));

const repos = new Map();
function repo(name) {
  if (!repos.has(name)) {
    const files = readRepo(join(folder, name));
    const engine = openEngine(ts, files, libs, needsConvex(files) ? convex : {});
    repos.set(name, { files, engine, actions: engine.actions() });
  }
  return repos.get(name);
}

const place = ({ file, line }) => `${file}:${line}`;
const isExpected = (action, expected) =>
  expected.some((one) => {
    const [name, where = ""] = one.split("@");
    return action.name === name && ["", action.component, action.label].includes(where);
  });
const cites = (cited, groups, missing) => {
  if (!groups.every((group) => group.some((one) => cited.has(one)))) return "wrong";
  return missing ? "partly" : "right";
};

function casesOf(set) {
  const [kind, part] = set.split(":");
  if (kind === "actions")
    return Object.entries(key("questions")).flatMap(([name, asked]) =>
      asked.map(([question, expected]) => {
        const { actions, files } = repo(name);
        for (const one of expected)
          if (!actions.some((a) => isExpected(a, [one]))) console.log(`not in ${name}: ${one}`);
        return async () => {
          const { actions: found } = await askRepo(question, { actions, files }, { post });
          const said = found.map((a) => `${a.name}@${a.component}`).join(", ") || "no action";
          if (!found.length) return [expected.length ? "missed" : "right", question, said];
          if (isExpected(found[0], expected)) return ["right", question, said];
          return [found.some((a) => isExpected(a, expected)) ? "in top 3" : "wrong", question, said];
        };
      }),
    );
  if (kind === "code")
    return key("answers")[part].map(([name, file, line, question, groups]) => {
      const { files, engine } = repo(name);
      const parts = engine.read(file, line);
      const lines = parts.reduce((sum, p) => sum + p.end - p.start + 1, 0);
      const sent = (at) => {
        const [path, number] = at.split(/:(?=\w+$)/);
        return parts.some((p) => p.file === path && (number === "ANY" || (p.start <= +number && +number <= p.end)));
      };
      if (!groups.every((group) => group.some(sent))) console.log(`the code to cite is not read: ${question}`);
      return async () => {
        const answer = await askCode(question, { file, line }, files, parts, post);
        const cited = new Set(answer.statements.flatMap(({ site }) => [place(site), `${site.file}:ANY`]));
        const score = groups.length ? cites(cited, groups, answer.missing) : answer.missing ? "right" : "wrong";
        return [score, `${question} (${lines} lines read)`, told(answer)];
      };
    });
  return key("repo_questions")[part].map(([name, question, groups]) => {
    const { actions, files, engine } = repo(name);
    return async () => {
      const found = await askRepo(question, { actions, files }, { post });
      if (found.actions.length) {
        const [{ name: action, site }] = found.actions;
        const passed = new Set(engine.trace(site.file, site.line).steps.map((step) => step.site.file));
        return [groups.length ? cites(passed, groups, "") : "wrong", question, `trace of ${action}`];
      }
      const { statements, missing } = found.answer;
      const isNo = missing || !statements.length || /^no\b/i.test(statements[0].text);
      const cited = new Set(statements.map(({ site }) => site.file));
      return [groups.length ? cites(cited, groups, missing) : isNo ? "right" : "wrong", question, told(found.answer)];
    };
  });
}

function told({ statements, missing, dropped }) {
  const said = statements.map(({ text, site }) => `\n    - ${text} [${place(site)}]`).join("");
  return `${said}${missing ? `\n    missing: ${missing}` : ""}${dropped ? `\n    dropped: ${dropped}` : ""}`;
}

for (const set of sets) {
  const cases = casesOf(set);
  if (isCheck) {
    console.log(`${set}: ${cases.length} questions`);
    continue;
  }
  const totals = {};
  const results = await Promise.all(
    cases.map((run) => run().catch((error) => ["no answer", error.message, ""])), // the gate keeps these apart
  );
  for (const [score, question, said] of results) {
    totals[score] = (totals[score] || 0) + 1;
    console.log(`${score.padEnd(9)} ${question} ${said}`);
  }
  console.log(`== ${set}: ${JSON.stringify(totals)}\n`);
}
