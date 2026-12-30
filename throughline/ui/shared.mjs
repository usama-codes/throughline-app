import { getState, subscribe } from "./store.mjs";

const { createElement, useSyncExternalStore } = window.React;

export const h = createElement;
export const useStore = () => useSyncExternalStore(subscribe, getState);

// "save" on a button that says "Save goal" is easier to recognise by what the button says.
export function titleOf(action) {
  if (action.trigger === "page" || action.trigger === "server") return action.name;
  // Apps in several languages have keys such as "goals.save" where the words would be.
  const isKey = /^\S+\.\S+/.test(action.label);
  return action.label.length > 2 && !isKey ? action.label : spaced(action.name);
}

export function detailOf(action) {
  if (action.trigger === "page") return "what loads when the page opens";
  if (action.trigger === "server") return "server code that no screen reaches";
  return [action.component, titleOf(action) === spaced(action.name) ? "" : action.name].filter(Boolean).join(" · ");
}

const spaced = (name) =>
  name
    .replace(/^(handle|on)(?=[A-Z])/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());

const TOKENS =
  /(\/\/.*$|\/\*.*?\*\/|^\s*\*.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`?)|\b(const|let|var|function|return|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|class|extends|import|export|from|default|async|await|typeof|instanceof|in|of|this|null|undefined|true|false|interface|type|as)\b|\b(\d[\d_.]*)\b|\b([A-Z]\w*)\b|(\w+)(?=\()/g;
const COLOURS = ["com", "str", "kw", "num", "type", "fn"];

// One line of code, coloured with Codeflow's own classes.
export function codeLine(text) {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(TOKENS)) {
    if (match.index > end) parts.push(text.slice(end, match.index));
    parts.push(
      h("span", { key: match.index, className: `syn-${COLOURS[match.slice(1).findIndex(Boolean)]}` }, match[0]),
    );
    end = match.index + match[0].length;
  }
  return [...parts, text.slice(end)];
}
