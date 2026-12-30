// What Throughline is showing, and the questions people can ask of it. The view and the panel both read from here.

import { askCode, askRepo, isReady } from "../ai/ask.mjs";
import { drawMap, lightAnswer, lightNode, lightRipple, lightTrace, actionsAt } from "./map.mjs";
import { extendedSettings } from "../packages.mjs";
import { recall, remember } from "./saved.mjs";

const NEEDED = /\.[cm]?[jt]sx?$|\.prisma$|(^|\/)(tsconfig[^/]*|jsconfig|package)\.json$/;
const START = {
  status: "empty",
  message: "",
  files: {},
  actions: [],
  pages: {},
  map: null,
  shown: { kind: "start" },
  light: null,
  source: null,
  asking: null, // { question, file, line, step }, or with `error` instead of `step` when it failed
};

let state = { ...START, canAsk: false }; // canAsk: does this server have an AI key
let past = []; // what was shown before, for the back button
let answers = new Map(); // questions already answered, which are not paid for twice
let asked = 0; // so that a slow answer never replaces a newer one
const listeners = new Set();
const set = (change) => {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
};

export const getState = () => state;
export const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const canGoBack = () => Boolean(state.asking) || past.length > 0;

// ---- The engine, in its worker ----

let worker = null;
let calls = new Map();
let lastCall = 0;

function call(method, ...args) {
  return new Promise((resolve, reject) => {
    calls.set(++lastCall, { resolve, reject });
    worker.postMessage({ id: lastCall, method, args });
  });
}

function startWorker() {
  worker?.terminate();
  calls = new Map();
  worker = new Worker(new URL("../worker.js", import.meta.url));
  worker.onmessage = ({ data: { id, result, error } }) => {
    const { resolve, reject } = calls.get(id);
    calls.delete(id);
    if (error) reject(new Error(error));
    else resolve(result);
  };
  worker.onerror = () => {
    for (const { reject } of calls.values()) reject(new Error("The engine could not be started"));
    calls.clear();
  };
}

// *analyzed*: the files Codeflow has just read, as [{ path, content }].
export function load(analyzed) {
  const all = new Map(analyzed.filter((f) => typeof f.content === "string").map((f) => [f.path, f.content]));
  const paths = [...all.keys()];
  const files = [...paths.filter((path) => NEEDED.test(path)), ...extendedSettings(paths, (path) => all.get(path))];
  return open(Object.fromEntries(files.map((path) => [path, all.get(path)])));
}

async function open(files) {
  past = [];
  answers = new Map();
  const run = ++asked;
  if (!Object.keys(files).some((file) => /\.[cm]?tsx?$/.test(file))) {
    return set({
      ...START,
      status: "none",
      files,
      message: "The map needs TypeScript code, and this repo has none. Codeflow's other views still work.",
    });
  }
  set({ ...START, status: "loading", files });
  try {
    startWorker();
    const { actions, pages } = await call("open", files);
    if (run !== asked) return;
    set({
      status: actions.length ? "ready" : "none",
      actions,
      pages,
      map: drawMap(actions),
      message: actions.length ? "" : NOTHING,
    });
  } catch (error) {
    if (run === asked) set({ status: "error", message: error.message });
  }
}
const NOTHING =
  "No screen, route or Convex function here reaches a network call or a database, so there is no path to draw. You can still open a file and pick a line.";

// Recent repos open from Codeflow's cache, which has no source code, so the files are kept separately.
export const save = (id) => remember(id, state.files);
export const restore = async (id) => {
  const files = await recall(id);
  if (files) return open(files);
  asked += 1;
  set({ ...START, status: "none", message: "This repo was saved without its code. Press Re-analyze to draw the map." });
};
export const clear = () => {
  asked += 1;
  past = [];
  worker?.terminate();
  set(START);
};

// ---- Questions ----

// Codeflow's page owns the tabs and, on a phone, what covers the map. This tells it where to look: "panel" for an
// answer in words, "map", or "code".
const lookAt = (detail) => window.dispatchEvent(new CustomEvent("throughline-look", { detail }));

function show(shown, light, source = state.source) {
  past = [...past, { shown: state.shown, light: state.light, source: state.source }].slice(-30);
  set({ shown, light, source, asking: null });
}

export function back() {
  asked += 1;
  if (state.asking) set({ asking: null });
  else if (past.length) set(past.pop());
}

export function showStart() {
  asked += 1;
  show({ kind: "start" }, null, null);
}

export function showNode(key) {
  asked += 1;
  show({ kind: "node", key, actions: actionsAt(state.actions, key) }, { kind: "node", ...lightNode(state.map, key) });
}

// *question* and *others* are given when the AI picked this action for a question.
export async function trace(action, question = "", others = []) {
  const { file, line } = action.site;
  const run = ++asked;
  lookAt("panel");
  const result = await call("trace", file, line);
  if (run !== asked) return;
  const shown = { kind: "trace", action, question, others, ...result };
  show(shown, { kind: "trace", ...lightTrace(state.map, result.steps, action.pages) });
}

export async function ripple(file, line) {
  const run = ++asked;
  set({ source: { ...state.source, file, line } });
  lookAt("map");
  const result = await call("ripple", file, line);
  if (run !== asked) return;
  const light = state.map && { kind: "ripple", ...lightRipple(state.map, file, result.effects, state.pages) };
  show({ kind: "ripple", file, line, ...result }, light, { file, line });
}

isReady().then((canAsk) => set({ canAsk }));

// A question in plain English: about the whole repo, or about a file and perhaps a line of it.
export async function ask(question, file = null, line = null) {
  question = question.trim().replace(/\s+/g, " ");
  if (!question) return;
  const run = ++asked;
  lookAt("panel");
  const isStale = () => run !== asked;
  const onStep = (step) => isStale() || set({ asking: { question, file, line, step } });
  const key = JSON.stringify([question.toLowerCase(), file, line]);
  try {
    if (!answers.has(key)) {
      const { files, actions } = state;
      onStep("Reading the code around it…");
      const found = file
        ? { actions: [], answer: await askCode(question, { file, line }, files, await call("read", file, line)) }
        : await askRepo(question, { files, actions }, { onStep });
      answers.set(key, found);
    }
    if (isStale()) return;
    const { actions, answer } = answers.get(key);
    if (actions.length) return await trace(actions[0], question, actions.slice(1));
    const light = state.map && { kind: "answer", ...lightAnswer(state.map, answer.statements, state.pages) };
    show({ kind: "answer", question, file, line, ...answer }, light?.nodes.size ? light : null);
  } catch (error) {
    if (!isStale()) set({ asking: { question, file, line, error: error.message } });
  }
}

export function openSource(file, line = null) {
  const isKnown = file in state.files;
  if (isKnown) {
    set({ source: { file, line } });
    lookAt("code");
  }
  return isKnown;
}

export function closeSource() {
  set({ source: null });
}
