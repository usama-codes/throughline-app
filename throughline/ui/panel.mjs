// The right side of the page: the answer in words, with the file and line behind every part of it.

import { codeLine, detailOf, h, titleOf, useStore } from "./shared.mjs";
import { nameOf } from "./map.mjs";
import { back, canGoBack, openSource, trace } from "./store.mjs";

export function Panel() {
  const state = useStore();
  if (state.status !== "ready" && state.shown.kind === "start") {
    return h(
      "p",
      { className: "tl-quiet" },
      state.status === "loading" ? "Reading the code…" : state.message || "Open a repo to begin.",
    );
  }
  const { shown } = state;
  const Body = { start: Start, node: Node, trace: Trace, ripple: Ripple }[shown.kind];
  return h(
    "div",
    { className: "tl-panel" },
    canGoBack() && h("button", { className: "top-btn tl-back", onClick: back }, "← Back"),
    h(Body, { ...shown, state }),
  );
}

// ---- Before a question ----

function Start({ state }) {
  const byPage = state.map.screens.map((key) => [
    nameOf(key),
    state.actions.filter((action) => action.pages[0] === key.slice(2)),
  ]);
  const elsewhere = state.actions.filter((action) => !action.pages.length);
  return h(
    "div",
    null,
    h("h2", null, "Pick something people do"),
    h(
      "p",
      { className: "tl-quiet" },
      "You will see every step it takes, from the click to the database. Or click any box on the map, or any line of a file.",
    ),
    [...byPage, ["Not on a screen", elsewhere]]
      .filter(([, actions]) => actions.length)
      .map(([name, actions]) => h(Actions, { key: name, name, actions })),
  );
}

function Actions({ name, actions }) {
  return h(
    "section",
    { className: "tl-group" },
    name && h("h3", null, name),
    h(
      "ul",
      null,
      actions.map((action) =>
        h(
          "li",
          { key: `${action.site.file}:${action.site.line}` },
          h(
            "button",
            { onClick: () => trace(action) },
            h("b", null, titleOf(action)),
            h("span", null, detailOf(action)),
          ),
        ),
      ),
    ),
  );
}

function Node({ actions, state }) {
  const key = state.shown.key;
  const kind = { p: "What people can do on", s: "What runs", t: "What uses" }[key[0]];
  const file = key[0] === "t" ? null : key.slice(2);
  return h(
    "div",
    null,
    h("h2", null, `${kind} ${nameOf(key)}`),
    file && h(Place, { file, line: 1, label: file }),
    h(Actions, { actions }),
  );
}

// ---- Trace ----

function Trace({ action, steps, left_out: leftOut, complete, state }) {
  return h(
    "div",
    null,
    h("h2", null, titleOf(action)),
    h("p", { className: "tl-quiet" }, summary(steps, leftOut)),
    h(
      "ol",
      { className: "tl-steps" },
      steps.map((step, i) =>
        h(
          "li",
          { key: i, className: step.kind, style: { marginLeft: Math.min(step.depth, 6) * 10 } },
          h("i", null, i + 1),
          h(
            "div",
            null,
            h("b", null, step.title),
            step.when.length > 0 &&
              h("span", { className: "tl-when" }, "only when ", h("code", null, step.when.join(" and "))),
            h(Code, { site: step.site, state }),
            step.confidence === "likely" &&
              h("span", { className: "tl-likely", title: step.reason }, "likely", step.reason && `: ${step.reason}`),
          ),
        ),
      ),
    ),
    !complete && h("p", { className: "tl-quiet" }, "The list stops here because it is very long."),
  );
}

function summary(steps, leftOut) {
  const count = (kind) => steps.filter((step) => step.kind === kind).length;
  const parts = [
    plural(steps.length, "step"),
    plural(count("network"), "server call"),
    plural(count("database"), "database step"),
  ];
  const gaps = count("gap") ? ` ${plural(count("gap"), "step")} could not be followed.` : "";
  const others = leftOut ? ` ${plural(leftOut, "call")} that reach neither are left out.` : "";
  return `${parts.join(", ")}.${gaps}${others}`;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// ---- Ripple ----

function Ripple({ file, line, targets, effects, complete, state }) {
  const code = effects.filter((effect) => !effect.test);
  const tests = effects.filter((effect) => effect.test);
  return h(
    "div",
    null,
    h(
      "h2",
      null,
      targets.length ? `If you change ${targets.slice(0, 3).join(", ")}` : "Nothing to follow on this line",
    ),
    h(Code, { site: { file, line }, state }),
    h(
      "p",
      { className: "tl-quiet" },
      effects.length
        ? `${plural(code.length, "place")} could be affected, nearest first.`
        : "No other line depends on it.",
    ),
    h(Effects, { effects: code, state }),
    tests.length > 0 && h("h3", null, "Tests to run"),
    h(Effects, { effects: tests, state }),
    !complete && h("p", { className: "tl-quiet" }, "There are more. Only the nearest are listed."),
  );
}

function Effects({ effects, state }) {
  return h(
    "ol",
    { className: "tl-steps ripple" },
    effects.map((effect, i) =>
      h(
        "li",
        { key: i },
        h("i", null, effect.distance),
        h(
          "div",
          null,
          h("b", null, effect.reason),
          h(Code, { site: effect.site, state }),
          effect.confidence === "likely" && h("span", { className: "tl-likely" }, "likely"),
        ),
      ),
    ),
  );
}

// ---- Shared ----

function Code({ site, state }) {
  const text = state.files[site.file]?.split("\n")[site.line - 1]?.trim() || "";
  return h(
    "button",
    {
      className: "tl-line",
      onClick: () => openSource(site.file, site.line),
      title: `Open ${site.file}, line ${site.line}`,
    },
    h("code", null, codeLine(text)),
    h("span", null, `${site.file}:${site.line}`),
  );
}

function Place({ file, line, label }) {
  return h("button", { className: "tl-line", onClick: () => openSource(file, line) }, h("span", null, label));
}
