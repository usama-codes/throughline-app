// The page's side of a question: choose what to send, send it, and turn the reply into something to show.

import * as limits from "./limits.mjs";

const NOT_LISTED = /(^|\/)(_generated|tests?|__tests__)\/|(^|\/)components\/ui\/|\.(test|spec|stories|d)\.\w+$/;
const SOURCE = /\.[cm]?[jt]sx?$|\.prisma$|(^|\/)package\.json$/;
const AT_THE_MARGIN = /^(?:export )?(?:default )?(?:async )?(?:function|const|class|type|interface|enum|model) (\w+)/gm;
const NAMES = [12, 4, 0]; // listed for one file; fewer when the repo is large
const MOST_OF_ONE_FILE = 800;
const LEAST_OF_ONE_FILE = 50; // less than this is not worth sending

const linesOf = (text) => text.split("\n").map((line) => line.replace(/\r$/, "").slice(0, limits.LONGEST_LINE));

// What the AI picks from for a question about the whole repo: names only, no code.
export function listsFor(actions, files) {
  const listed = actions.map(({ name, label, trigger, component, reaches, site }) => {
    return { name, label, trigger, component, reaches, file: site.file };
  });
  const paths = Object.keys(files).filter((file) => SOURCE.test(file) && !NOT_LISTED.test(file));
  for (const most of NAMES) {
    const described = paths.map((path) => `${path}: ${namesIn(files[path], most).join(", ")}`);
    if (JSON.stringify([listed, described]).length <= limits.LONGEST_LIST)
      return { actions: listed, files: described, paths };
  }
  return { actions: listed, files: paths, paths }; // Too large. The server explains.
}

const namesIn = (text, most) => (most ? [...text.matchAll(AT_THE_MARGIN)].map((m) => m[1]).slice(0, most) : []);

// The files the AI picked, from the top, the most important one first.
export function wholeFiles(files, picked) {
  const parts = [];
  let left = limits.MOST_LINES;
  for (const file of picked) {
    const length = files[file].split("\n").length;
    const size = Math.min(length, MOST_OF_ONE_FILE, left);
    if (size < length && size < LEAST_OF_ONE_FILE) continue;
    parts.push({ file, start: 1, end: size, why: "picked by the AI" });
    left -= size;
  }
  return parts;
}

// *parts* with their code, for as long as it fits.
export function withCode(files, parts) {
  let left = limits.LONGEST_CODE;
  return parts.flatMap((part) => {
    const lines = linesOf(files[part.file]).slice(part.start - 1, part.end);
    const size = lines.join("\n").length + 1;
    if (size > left) return [];
    left -= size;
    return [{ ...part, lines }];
  });
}

export async function isReady() {
  try {
    const response = await fetch(ADDRESS);
    return response.ok && (await response.json()).ready === true;
  } catch {
    return false; // Served as plain files, without the server part.
  }
}

const ADDRESS = "/api/ask";

export async function send(asked) {
  let response;
  try {
    response = await fetch(ADDRESS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(asked),
    });
  } catch {
    throw new Error("The question could not be sent. Check your connection and try again.");
  }
  if (response.status === 429) throw new Error("You have asked a lot of questions. Try again in ten minutes.");
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(reply.error || "The question could not be answered. Try again in a moment.");
  return reply;
}

// { actions } when code analysis can answer it with a trace, otherwise { answer }.
export async function askRepo(question, { actions, files }, { post = send, onStep = () => {} } = {}) {
  const { paths, ...lists } = listsFor(actions, files);
  onStep("Looking for where the answer is…");
  const picked = await post({ kind: "pick", question, ...lists });
  if (picked.actions.length) return { actions: picked.actions.map((n) => actions[n]), answer: null };
  const chosen = picked.files.map((n) => paths[n]);
  if (!chosen.length) return { actions: [], answer: { statements: [], dropped: 0, missing: "", read: [] } };
  onStep(`Reading ${chosen.length} file${chosen.length === 1 ? "" : "s"}…`);
  return { actions: [], answer: await askCode(question, {}, files, wholeFiles(files, chosen), post) };
}

// The answer to a question about *parts* of the code. *place*: the { file, line } it is about.
export async function askCode(question, place, files, parts, post = send) {
  const code = withCode(files, parts);
  const sent = code.map(({ file, start, why, lines }) => ({ file, start, why, lines }));
  const answer = await post({ kind: "explain", question, ...place, code: sent });
  return { ...answer, read: code.map(({ file, start, end, why }) => ({ file, start, end, why })) };
}
