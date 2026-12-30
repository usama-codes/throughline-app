// What the map shows: screens on the left, server code in the middle, data on the right, and which of them a question
// lights up. Everything here is plain data, so it can be tested without a browser.

const FEW = 8; // up to this many lines to one table are still easy to read

// { screens, servers, tables, edges, common }, from what the actions of a repo do.
export function drawMap(actions) {
  const edges = new Map(); // "from|to" -> does it change the data
  const nodes = { p: new Set(), s: new Set(), t: new Set() };
  const join = (from, to, changes = false) => edges.set(`${from}|${to}`, edges.get(`${from}|${to}`) || changes);
  const node = (kind, name) => {
    nodes[kind].add(name);
    return `${kind}:${name}`;
  };
  for (const { pages, servers } of actions) {
    const screens = pages.map((page) => node("p", page));
    for (const { file, tables } of servers) {
      const from = file ? [node("s", file)] : screens;
      if (file) for (const screen of screens) join(screen, from[0]);
      for (const { name, changes } of tables) for (const start of from) join(start, node("t", name), changes);
    }
  }
  const users = (key) => [...edges.keys()].filter((edge) => edge.endsWith(`|${key}`)).map((edge) => edge.split("|")[0]);
  // A table that nearly everything uses, such as `users`, would only add a line from every box.
  const most = nodes.s.size + (nodes.s.size ? 0 : nodes.p.size);
  const common = [...nodes.t].filter((name) => users(`t:${name}`).length > Math.max(FEW, most * 0.6));

  const screens = [...nodes.p].sort(byLayoutThenPath).map((file) => `p:${file}`);
  // Next to the middle of what uses it, so fewer lines cross.
  const beside = (names, before) => {
    const middle = (key) => {
      const at = users(key)
        .map((user) => before.indexOf(user))
        .filter((i) => i >= 0);
      return at.length ? at.reduce((a, b) => a + b, 0) / at.length / before.length : 1;
    };
    return names.sort((a, b) => middle(a) - middle(b) || a.localeCompare(b));
  };
  const servers = beside(
    [...nodes.s].map((file) => `s:${file}`),
    screens,
  );
  const tables = beside(
    [...nodes.t].map((name) => `t:${name}`),
    servers.length ? servers : screens,
  );
  return { screens, servers, tables, common, edges: [...edges].map(([key, changes]) => ({ key, changes })) };
}

const isLayout = (file) => /(^|\/)layout\.\w+$/.test(file);
const byLayoutThenPath = (a, b) => isLayout(a) - isLayout(b) || a.localeCompare(b);

// "/items/[id]" for app/(shop)/items/[id]/page.tsx, "goals" for convex/goals.ts, "/api/items" for its route.ts.
export function nameOf(key) {
  const name = key.slice(2);
  if (key.startsWith("t:")) return name;
  const inApp = name.match(/^(.*?)(?:src\/)?app\/(.*\/)?(page|layout|route)\.\w+$/);
  if (!inApp)
    return name
      .replace(/\.[cm]?[jt]sx?$/, "")
      .replace(/(.)\/index$/, "$1") // a folder with one action in it
      .split("/")
      .pop();
  const folders = (inApp[2] || "").split("/").filter((folder) => folder && !/^(\(.*\)$|@)/.test(folder));
  const address = `/${folders.join("/")}`;
  const app = inApp[1].replace(/\/$/, "").split("/").pop();
  return (inApp[3] === "layout" ? `any page under ${address}` : address) + (app ? ` (${app})` : "");
}

// What a question lights up: { nodes: Map of key -> short note, edges: keys in the order they are reached }.

export function lightTrace(map, steps, pages) {
  const nodes = new Map();
  const edges = [];
  if (!steps.length) return { nodes, edges };
  const known = new Set(map.servers);
  const first = steps[0].site.file;
  const start = known.has(`s:${first}`) ? [`s:${first}`] : pages.map((page) => `p:${page}`);
  for (const key of start) nodes.set(key, "starts here");
  const at = [start]; // depth -> where the steps at that depth run
  for (const step of steps) {
    const from = at[step.depth] || start;
    const server = step.to && `s:${step.to.file}`;
    let next = from;
    const isOnScreen = from.every((key) => key.startsWith("p:"));
    if (server && known.has(server) && (isOnScreen || step.kind === "network") && !from.includes(server)) {
      next = [server];
      reach(from, server, step.kind === "network" ? called(step.title) : "");
    }
    if (step.kind === "database") {
      const [, verb, table] = step.title.match(/^(\w+) (?:to |from )?(\S+)$/) || [];
      if (table) reach(from, `t:${table}`, verb.toLowerCase());
    }
    at[step.depth + 1] = next;
  }
  return { nodes, edges };

  function reach(from, to, note) {
    const notes = nodes.get(to)?.split(", ").filter(Boolean) || [];
    nodes.set(to, [...new Set([...notes, note])].filter(Boolean).slice(0, 2).join(", "));
    for (const key of from) if (!edges.includes(`${key}|${to}`)) edges.push(`${key}|${to}`);
  }
}

// "create" from "Runs goals.create on Convex" or "Runs create on the server", "POST" from "Sends POST /api/items".
const called = (title) =>
  title
    .match(/^Runs (?:\S+\.)?(\w+) on|^Sends (\w+)/)
    ?.slice(1)
    .find(Boolean) || "";

const SHARED_BY = 3;

export function lightRipple(map, start, effects, pagesOf) {
  const known = new Set([...map.screens, ...map.servers]);
  const counts = new Map();
  for (const file of effects.filter((e) => !e.test).map((e) => e.site.file)) {
    for (const key of placesOf(file)) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const nodes = new Map([...counts].map(([key, count]) => [key, count === 1 ? "1 place" : `${count} places`]));
  for (const key of [`s:${start}`, `p:${start}`]) if (known.has(key)) nodes.set(key, "the change");
  const edges = map.edges.map((edge) => edge.key).filter((key) => key.split("|").every((end) => nodes.has(end)));
  return { nodes, edges };

  // Code that most pages share, such as a helper that formats money, says nothing about any one page.
  function placesOf(file) {
    const pages = pagesOf[file] || [];
    const own = pages.length <= SHARED_BY ? pages : [];
    return [`s:${file}`, `p:${file}`, ...own.map((page) => `p:${page}`)].filter(
      (key, i, all) => known.has(key) && all.indexOf(key) === i,
    );
  }
}

// The boxes that hold the lines an answer points to.
export function lightAnswer(map, statements, pagesOf) {
  const effects = statements.map(({ site }) => ({ site, test: false }));
  const { nodes, edges } = lightRipple(map, "", effects, pagesOf);
  return { nodes: new Map([...nodes.keys()].map((key) => [key, "in the answer"])), edges };
}

export function lightNode(map, key) {
  const edges = map.edges.map((edge) => edge.key).filter((edge) => edge.split("|").includes(key));
  // From a table or a screen, also show what lies beyond the server code in between.
  const beyond = key.startsWith("s:")
    ? []
    : edges.flatMap((edge) => edge.split("|")).filter((end) => end.startsWith("s:"));
  const side = key.startsWith("t:") ? 1 : 0;
  const more = map.edges
    .map((edge) => edge.key)
    .filter((edge) => beyond.includes(edge.split("|")[side]) && !edges.includes(edge));
  const all = [...edges, ...(key.startsWith("t:") ? more : [])];
  return { nodes: new Map([[key, ""], ...all.flatMap((edge) => edge.split("|").map((end) => [end, ""]))]), edges: all };
}

// The actions that involve a box of the map.
export function actionsAt(actions, key) {
  const name = key.slice(2);
  if (key.startsWith("p:")) return actions.filter((a) => a.pages.includes(name));
  if (key.startsWith("s:")) return actions.filter((a) => a.servers.some((server) => server.file === name));
  return actions.filter((a) => a.servers.some((server) => server.tables.some((table) => table.name === name)));
}

// ---- Finding an action by words, without AI ----

// "add goal" looks for an action; "how does login work" is for the AI.
export const isQuestion = (text) => /\?\s*$/.test(text) || text.trim().split(/\s+/).length > 3;

const SMALL = new Set(
  "a an and are as at by can do does for from happens how i if in is it of on or the then this to user users what when where which who with".split(
    " ",
  ),
);
const words = (text) =>
  text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !SMALL.has(word))
    .map((word) => word.replace(/(ies)$/, "y").replace(/(ing|ed|es|s|e)$/, ""));
const SAME = [
  ["add", "creat", "insert", "mak", "new"],
  ["delet", "remov"],
  ["updat", "edit", "chang", "patch", "sav"],
  ["send", "submit"],
  ["log", "sign", "login", "signin"],
  ["open", "load", "visit", "view", "see"],
];

// Actions whose names and effects share the most words with the question, best first.
export function searchActions(actions, question) {
  const asked = words(question);
  if (!asked.length) return actions;
  const means = (word) => SAME.find((group) => group.includes(word)) || [word];
  const seen = new Map(); // word -> how many actions have it; a rare word says more
  const texts = actions.map((action) => {
    const name = new Set(words(`${action.name} ${action.label}`));
    const all = new Set([
      ...name,
      ...words([action.component, ...action.reaches, ...action.pages.map((page) => nameOf(`p:${page}`))].join(" ")),
    ]);
    for (const word of all) seen.set(word, (seen.get(word) || 0) + 1);
    return { action, name, all };
  });
  const weight = (word) => Math.log(1 + actions.length / (seen.get(word) || actions.length));
  const score = ({ name, all }) =>
    asked.reduce((sum, word) => {
      const hits = [...all].filter((have) => means(word).includes(have) || (word.length > 3 && have.startsWith(word)));
      if (!hits.length) return sum;
      return sum + Math.max(...hits.map((hit) => weight(hit) * (name.has(hit) ? 2 : 1)));
    }, 0);
  return texts
    .map((text) => ({ action: text.action, score: score(text) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.action);
}
