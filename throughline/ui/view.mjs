// The middle of the page: the question box, the map, and the code under it.

import { codeLine, detailOf, h, titleOf, useStore } from "./shared.mjs";
import { nameOf, searchActions } from "./map.mjs";
import { closeSource, load, ripple, showNode, showStart, trace } from "./store.mjs";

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

function QuestionBox({ state }) {
  const [text, setText] = useState("");
  const [isOpen, setOpen] = useState(false);
  const [picked, setPicked] = useState(0);
  const found = useMemo(() => searchActions(state.actions, text).slice(0, 7), [state.actions, text]);
  const isReady = state.status === "ready";
  useEffect(() => setText(state.shown.kind === "trace" ? titleOf(state.shown.action) : ""), [state.shown]);
  const choose = (action) => {
    setOpen(false);
    trace(action);
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape") setOpen(false);
    if (event.key === "Enter" && found[picked]) choose(found[picked]);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !found.length) return;
    event.preventDefault();
    setPicked((picked + step + found.length) % found.length);
  };
  return h(
    "div",
    { className: "tl-ask" },
    h("input", {
      value: text,
      disabled: !isReady,
      role: "combobox",
      "aria-expanded": isOpen,
      "aria-controls": "tl-found",
      "aria-label": "What do you want to follow?",
      placeholder: "What happens when someone…",
      onChange: (event) => (setText(event.target.value), setOpen(true), setPicked(0)),
      onFocus: () => setOpen(true),
      onBlur: () => setOpen(false),
      onKeyDown,
    }),
    isOpen &&
      isReady &&
      h(
        "ul",
        { id: "tl-found", role: "listbox" },
        found.map((action, i) =>
          h(
            "li",
            {
              key: `${action.site.file}:${action.site.line}`,
              role: "option",
              "aria-selected": i === picked,
              // Before the input loses focus, which would close the list.
              onMouseDown: (event) => (event.preventDefault(), choose(action)),
              onMouseEnter: () => setPicked(i),
            },
            h("b", null, titleOf(action)),
            h(
              "span",
              null,
              [action.pages.slice(0, 1).map((page) => nameOf(`p:${page}`)), detailOf(action)]
                .flat()
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        ),
        !found.length && h("li", { className: "tl-none" }, "Nothing here matches those words."),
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
      className: `tl-map${light ? " lit" : ""}${light?.kind === "ripple" ? " ripple" : ""}`,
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
      h("span", null, "Click a line to see what changing it could affect"),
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

// The lines of *file* that the current answer is about.
function marks(shown, file) {
  const places = shown.kind === "trace" ? shown.steps : shown.kind === "ripple" ? shown.effects : [];
  return new Map(places.filter((place) => place.site.file === file).map((place) => [place.site.line, shown.kind]));
}
