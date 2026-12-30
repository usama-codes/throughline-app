// What Throughline is showing, and the questions people can ask of it. The view and the panel both read from here.

import { drawMap, lightNode, lightRipple, lightTrace, actionsAt } from "./map.mjs";
import { recall, remember } from "./saved.mjs";

const NEEDED = /\.[cm]?[jt]sx?$|(^|\/)(tsconfig[^/]*|jsconfig|package)\.json$/;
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
};

let state = START;
let past = []; // what was shown before, for the back button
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
export const canGoBack = () => past.length > 0;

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
  const files = analyzed.filter((file) => NEEDED.test(file.path) && typeof file.content === "string");
  return open(Object.fromEntries(files.map((file) => [file.path, file.content])));
}

async function open(files) {
  past = [];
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

function show(shown, light, source = state.source) {
  past = [...past, { shown: state.shown, light: state.light, source: state.source }].slice(-30);
  set({ shown, light, source });
}

export function back() {
  if (past.length) set(past.pop());
}

export function showStart() {
  show({ kind: "start" }, null, null);
}

export function showNode(key) {
  show({ kind: "node", key, actions: actionsAt(state.actions, key) }, { kind: "node", ...lightNode(state.map, key) });
}

export async function trace(action) {
  const { file, line } = action.site;
  const run = ++asked;
  const result = await call("trace", file, line);
  if (run !== asked) return;
  show({ kind: "trace", action, ...result }, { kind: "trace", ...lightTrace(state.map, result.steps, action.pages) });
}

export async function ripple(file, line) {
  const run = ++asked;
  set({ source: { ...state.source, file, line } });
  const result = await call("ripple", file, line);
  if (run !== asked) return;
  const light = state.map && { kind: "ripple", ...lightRipple(state.map, file, result.effects, state.pages) };
  show({ kind: "ripple", file, line, ...result }, light, { file, line });
}

export function openSource(file, line = null) {
  const isKnown = file in state.files;
  if (isKnown) set({ source: { file, line } });
  return isKnown;
}

export function closeSource() {
  set({ source: null });
}
