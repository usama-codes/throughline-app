// The middle of the page: the question box, the map, and the code under it.

import { codeLine, detailOf, h, titleOf, useStore } from "./shared.mjs";
import { LONGEST_QUESTION } from "../ai/limits.mjs";
import { isQuestion, nameOf, searchActions } from "./map.mjs";
import { ask, closeSource, load, ripple, showNode, showStart, trace } from "./store.mjs";

const { useEffect, useMemo, useRef, useState } = window.React;
const ROW = 38;
const TOP = 40;

export function View() {
  const state = useStore();
  return h(
    "div",
    { className: "tl" },
    h(QuestionBox, { state }),
    h("div", { className: "tl-scroll" }, state.map ? h(MapView, state) : h(Notice, state)),
    state.source && h(Source, { ...state.source, state }),
  );
}

function Notice({ status, message, files }) {
  if (status === "loading") {
    return h(
      "div",
      { className: "tl-notice" },
      h("div", { className: "spinner" }),
      "Following the code from screen to database…",
    );
  }
  const retry =
    status === "error" && h("button", { className: "top-btn", onClick: () => load(asList(files)) }, "Try again");
  return h(
    "div",
    { className: "tl-notice", role: status === "error" ? "alert" : undefined },
    message || "Open a repo to draw its map.",
    retry,
  );
}
const asList = (files) => Object.entries(files).map(([path, content]) => ({ path, content }));

// ---- Asking ----

const pageOf = (action) => action.pages.slice(0, 1).map((page) => nameOf(`p:${page}`));

// Finds an action by its words as you type. Anything else is a question for the AI, sent only when chosen.
function QuestionBox({ state }) {
  const [text, setText] = useState("");
  const [isTyped, setTyped] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const [picked, setPicked] = useState(0);
  const { shown, asking, actions, canAsk } = state;
  const isReady = Boolean(Object.keys(state.files).length) && state.status !== "loading";
  const found = useMemo(() => searchActions(actions, text).slice(0, 7), [actions, text]);
  const canSend = canAsk && isTyped && text.trim();
  const question = canSend && { question: text };
  const options = isQuestion(text) ? [question, ...found] : [...found, question];
  const rows = options.filter(Boolean);
  useEffect(() => {
    if (asking) return asking.file ? undefined : setText(asking.question);
    setText(shown.kind === "trace" ? shown.question || titleOf(shown.action) : shown.file ? "" : shown.question || "");
    setTyped(false);
  }, [shown, asking]);
  const choose = (row) => {
    setOpen(false);
    if (row.question) ask(row.question);
    else trace(row);
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape") setOpen(false);
    if (event.key === "Enter" && isOpen && rows[picked]) choose(rows[picked]);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !rows.length) return;
    event.preventDefault();
    setOpen(true);
    setPicked((picked + step + rows.length) % rows.length);
  };
  const describe = (row) =>
    row.question
      ? [
          `Ask: ${row.question.trim()}`,
          "Sends names from this repo to Google Gemini, then the code of the files it picks",
        ]
      : [titleOf(row), [...pageOf(row), detailOf(row)].filter(Boolean).join(" · ")];
  return h(
    "div",
    { className: "tl-ask" },
    h("input", {
      value: text,
      disabled: !isReady,
      maxLength: LONGEST_QUESTION,
      role: "combobox",
      "aria-expanded": isOpen,
      "aria-controls": "tl-found",
      "aria-activedescendant": isOpen && rows[picked] ? `tl-found-${picked}` : undefined,
      "aria-label": canAsk ? "Ask about this repo" : "Find something people do",
      placeholder: canAsk ? "Ask anything about this repo, or find something people do…" : "Find something people do…",
      onChange: (event) => (setText(event.target.value), setTyped(true), setOpen(true), setPicked(0)),
      onFocus: (event) => (event.target.select(), setOpen(true)),
      onBlur: () => setOpen(false),
      onKeyDown,
    }),
    isOpen &&
      isReady &&
      h(
        "ul",
        { id: "tl-found", role: "listbox" },
        rows.map((row, i) =>
          h(
            "li",
            {
              key: row.question ? "ask" : `${row.site.file}:${row.site.line}`,
              id: `tl-found-${i}`,
              role: "option",
              className: row.question ? "tl-question" : undefined,
              "aria-selected": i === picked,
              // Before the input loses focus, which would close the list.
              onMouseDown: (event) => (event.preventDefault(), choose(row)),
              onMouseEnter: () => setPicked(i),
            },
            h("b", null, describe(row)[0]),
            h("span", null, describe(row)[1]),
          ),
        ),
        !rows.length && h("li", { className: "tl-none" }, "Nothing here matches those words."),
        !canAsk &&
          isTyped &&
          h("li", { className: "tl-none" }, "Plain-English questions are off, because this server has no Gemini key."),
      ),
  );
}

// ---- The map ----

function MapView({ map, light, shown, source }) {
  const columns = [
    ["Screens", map.screens],
    ["Server", map.servers],
    ["Data", map.tables],
  ].filter(([, keys]) => keys.length);
  const longest = Math.max(...columns.map(([, keys]) => keys.length));
  const height = longest * ROW + TOP + 12;
  const isTight = light && (source || longest > 20);
  const width = columns.length === 3 ? 27 : 32;
  const left = (column) => 3 + (column * (94 - width)) / Math.max(1, columns.length - 1);
  const places = {};
  columns.forEach(([, keys], column) => {
    // With little room, what is lit moves to the top so that the whole path can be seen at once.
    const order = isTight
      ? [...keys.filter((key) => light.nodes.has(key)), ...keys.filter((key) => !light.nodes.has(key))]
      : keys;
    const row = isTight ? ROW : (height - TOP - 12) / keys.length;
    order.forEach((key, i) => (places[key] = { x: left(column), y: TOP + (i + 0.5) * row }));
  });
  const common = new Set(map.common.map((name) => `t:${name}`));
  const isCrowded = map.edges.length > 200;
  const scroll = useRef(null);

  // Bring what is lit into view when the map is taller than the window.
  useEffect(() => {
    const first =
      light &&
      [...light.nodes.keys()]
        .map((key) => places[key]?.y)
        .filter(Boolean)
        .sort((a, b) => a - b)[0];
    const box = scroll.current?.parentElement;
    if (first && box && (first < box.scrollTop + TOP || first > box.scrollTop + box.clientHeight - ROW))
      box.scrollTo({ top: first - TOP * 2, behavior: "smooth" });
  }, [light]);

  return h(
    "div",
    {
      ref: scroll,
      className: `tl-map${isCrowded ? " crowded" : ""}${light ? " lit" : ""}${light?.kind === "ripple" ? " ripple" : ""}`,
      style: { height },
      onClick: (event) => event.target === event.currentTarget && light && showStart(),
    },
    h(
      "svg",
      { viewBox: `0 0 100 ${height}`, style: { height }, preserveAspectRatio: "none", "aria-hidden": true },
      map.edges.map(({ key, changes }) => {
        const [a, b] = key.split("|").map((end) => places[end]);
        const at = light ? light.edges.indexOf(key) : -1;
        if (at < 0 && common.has(key.split("|")[1])) return null;
        const [start, middle] = [a.x + width, (a.x + width + b.x) / 2];
        return h("path", {
          key,
          className: `${at >= 0 ? "on" : ""}${changes ? " changes" : ""}`,
          style: at >= 0 ? { animationDelay: `${Math.min(at * 0.09, 1.2)}s` } : null,
          vectorEffect: "non-scaling-stroke",
          d: `M${start} ${a.y}C${middle} ${a.y} ${middle} ${b.y} ${b.x} ${b.y}`,
        });
      }),
    ),
    columns.map(([title], column) => h("h3", { key: title, style: { left: `${left(column)}%` } }, title)),
    columns.flatMap(([, keys]) =>
      keys.map((key) => {
        const note = light?.nodes.get(key) ?? (common.has(key) ? "used everywhere" : "");
        return h(
          "button",
          {
            key,
            className: `tl-node ${key[0]}${light?.nodes.has(key) ? " on" : ""}`,
            style: { left: `${places[key].x}%`, top: places[key].y - 15, width: `${width}%` },
            title: `${nameOf(key)}${key[0] === "t" ? "" : `\n${key.slice(2)}`}`,
            "aria-pressed": shown.kind === "node" && shown.key === key,
            onClick: () => showNode(key),
          },
          h("span", null, nameOf(key)),
          note && h("i", null, note),
        );
      }),
    ),
  );
}

// ---- The code ----

function Source({ file, line, state }) {
  const lines = useMemo(() => (state.files[file] || "").split("\n"), [state.files, file]);
  const marked = useMemo(() => marks(state.shown, file), [state.shown, file]);
  const box = useRef(null);
  useEffect(() => {
    const target = box.current?.querySelector(`[data-line="${line || 1}"]`);
    if (target) box.current.scrollTop = target.offsetTop - box.current.clientHeight / 3;
  }, [file, line]);
  return h(
    "section",
    { className: "tl-source", "aria-label": `Code of ${file}` },
    h(
      "header",
      null,
      h("b", null, file),
      state.canAsk
        ? h(AskHere, { key: `${file}:${line}`, file, line })
        : h("span", null, "Click a line to see what changing it could affect"),
      h("button", { className: "tool-btn", "aria-label": "Close the code", onClick: closeSource }, "×"),
    ),
    h(
      "div",
      { className: "tl-code", ref: box },
      lines.map((text, i) =>
        h(
          "button",
          {
            key: i,
            "data-line": i + 1,
            className: `${i + 1 === line ? "now" : ""} ${marked.get(i + 1) || ""}`,
            disabled: !text.trim(),
            onClick: () => ripple(file, i + 1),
          },
          h("i", null, i + 1),
          h("code", null, codeLine(text)),
        ),
      ),
    ),
  );
}

function AskHere({ file, line }) {
  const [text, setText] = useState("");
  const about = line ? `line ${line} and the code around it` : "this file";
  return h(
    "form",
    { onSubmit: (event) => (event.preventDefault(), ask(text, file, line)) },
    h("input", {
      value: text,
      maxLength: LONGEST_QUESTION,
      "aria-label": `Ask about ${about}`,
      placeholder: `Ask about ${about}…`,
      title: "Sends this code, what it uses and what uses it to Google Gemini",
      onChange: (event) => setText(event.target.value),
    }),
    h("button", { className: "top-btn", disabled: !text.trim() }, "Ask"),
  );
}

// The lines of *file* that the current answer is about.
function marks(shown, file) {
  const places = { trace: shown.steps, ripple: shown.effects, answer: shown.statements }[shown.kind] || [];
  return new Map(places.filter((place) => place.site.file === file).map((place) => [place.site.line, shown.kind]));
}
