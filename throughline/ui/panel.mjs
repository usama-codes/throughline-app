// The right side of the page: the answer in words, with the file and line behind every part of it.

import { codeLine, detailOf, h, titleOf, useStore } from "./shared.mjs";
import { nameOf } from "./map.mjs";
import { ask, back, canGoBack, openSource, trace } from "./store.mjs";

export function Panel() {
  const state = useStore();
  if (state.status !== "ready" && state.shown.kind === "start" && !state.asking) {
    return h(
      "p",
      { className: "tl-quiet" },
      state.status === "loading" ? "Reading the code…" : state.message || "Open a repo to begin.",
    );
  }
  const { shown } = state;
  const Body = { start: Start, node: Node, trace: Trace, ripple: Ripple, answer: Answer }[shown.kind];
  return h(
    "div",
    { className: "tl-panel" },
    canGoBack() && h("button", { className: "top-btn tl-back", onClick: back }, "← Back"),
    state.asking ? h(Asking, state.asking) : h(Body, { ...shown, state }),
  );
}

// ---- Before a question ----

const EXAMPLES = ["What does this app do?", "How does signing in work?", "What data does it store?"];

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
    state.canAsk &&
      h(
        "section",
        { className: "tl-group" },
        h("h3", null, "Or ask the AI"),
        h(
          "ul",
          null,
          EXAMPLES.map((question) =>
            h("li", { key: question }, h("button", { onClick: () => ask(question) }, h("b", null, question))),
          ),
        ),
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

// ---- Questions for the AI ----

function Asking({ question, file, line, step, error }) {
  return h(
    "div",
    { role: error ? "alert" : "status" },
    h("h2", null, question),
    error
      ? h(React.Fragment, null, [
          h("p", { key: "why", className: "tl-quiet" }, error),
          h("button", { key: "again", className: "top-btn", onClick: () => ask(question, file, line) }, "Try again"),
        ])
      : h("p", { className: "tl-quiet tl-working" }, h("i", { className: "spinner" }), step),
  );
}

function Answer({ question, file, line, statements, dropped, missing, read, state }) {
  return h(
    "div",
    null,
    h("h2", null, question),
    file && h("p", { className: "tl-quiet" }, `About ${line ? `line ${line} of ` : ""}${file}`),
    statements.length > 0 &&
      h(
        "ol",
        { className: "tl-steps answer" },
        statements.map(({ text, site }, i) =>
          h("li", { key: i }, h("div", null, h("p", null, text), h(Code, { site, state }))),
        ),
      ),
    missing && h("p", { className: "tl-missing" }, h("b", null, "Not in the code: "), missing),
    !statements.length &&
      !missing &&
      h(
        "p",
        { className: "tl-quiet" },
        read.length
          ? "The AI gave no answer that could be checked against the code. Try asking in other words."
          : "The AI found nothing in this repo about that. Try asking in other words.",
      ),
    statements.length > 0 &&
      h(
        "p",
        { className: "tl-quiet" },
        "Written by AI. Each line above was checked to exist, but the words about it can still be wrong.",
        dropped > 0 && ` ${plural(dropped, "statement")} left out, because the code quoted was not there.`,
      ),
    read.length > 0 &&
      h(
        "details",
        { className: "tl-read" },
        h("summary", null, `What the AI read (${plural(read.length, "piece")} of code)`),
        read.map((part, i) =>
          h(Place, { key: i, file: part.file, line: part.start, label: `${part.file}:${part.start}-${part.end}` }),
        ),
      ),
  );
}

// ---- Trace ----

function Trace({ action, question, others, steps, left_out: leftOut, complete, state }) {
  return h(
    "div",
    null,
    h("h2", null, titleOf(action)),
    question &&
      h(
        "p",
        { className: "tl-quiet" },
        `The AI chose this for “${question}”. The steps come from the code, not from AI.`,
      ),
    others.length > 0 && h(Actions, { name: "Or did you mean", actions: others }),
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
        ? `${plural(code.length, "place")} in ${plural(new Set(code.map((e) => e.site.file)).size, "file")} could be affected. ${plural(code.filter((e) => e.distance === 1).length, "place")} use it directly (marked 1); a higher number is further away.`
        : "No other line depends on it.",
    ),
    h(Effects, { effects: code, state }),
    tests.length > 0 && h("h3", null, "Tests to run"),
    h(Effects, { effects: tests, state }),
    !complete && h("p", { className: "tl-quiet" }, "There are more. Only the nearest are listed."),
  );
}

const FILES_SHOWN = 8;

// One group for each file, the file with the nearest effect first.
function Effects({ effects, state }) {
  const [isAll, setIsAll] = React.useState(false);
  const files = new Map();
  for (const effect of effects) files.set(effect.site.file, [...(files.get(effect.site.file) || []), effect]);
  const groups = [...files];
  const hidden = isAll ? 0 : groups.length - FILES_SHOWN;
  return h(
    React.Fragment,
    null,
    groups.slice(0, isAll ? groups.length : FILES_SHOWN).map(([file, inside]) =>
      h(
        "section",
        { key: file, className: "tl-file" },
        h("h3", { title: file }, file.split("/").slice(-2).join("/"), h("span", null, inside.length)),
        h(Lines, {
          effects: [...inside].sort((a, b) => a.distance - b.distance || a.site.line - b.site.line),
          state,
        }),
      ),
    ),
    hidden > 0 &&
      h("button", { className: "top-btn", onClick: () => setIsAll(true) }, `Show ${plural(hidden, "more file")}`),
  );
}

function Lines({ effects, state }) {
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
