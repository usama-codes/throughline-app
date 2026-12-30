// In a monorepo, one package imports another by name: `import { cn } from "@acme/ui"`. Installing the repo makes that
// work by linking node_modules/@acme/ui to the package's folder. A repo read from its files alone has no such links, so
// they are made here, and TypeScript follows them as it always does.

import { basename, dirname } from "./paths.mjs";

const BUILT = /^(dist|build|lib|out|es|esm|cjs|types)\//;
const ENTRIES = ["types", "typings", "module", "main", "exports"];
const SOURCES = [".ts", ".tsx", "/index.ts", "/index.tsx", ".js", ".jsx", "/index.js"];

// { folderOf, texts, dependsOn }
//   folderOf: "@acme/ui" -> "packages/ui"      texts: each package.json that has to say something else
//   dependsOn(a, b): does the package in folder *a* use the one in *b*, directly or through others?
export function readPackages(files) {
  const folderOf = new Map();
  const uses = new Map(); // folder -> names it depends on
  const texts = {};
  for (const [file, text] of Object.entries(files)) {
    if (basename(file) !== "package.json" || !dirname(file) || /(^|\/)node_modules\//.test(file)) continue;
    const said = parse(text);
    if (typeof said?.name !== "string" || folderOf.has(said.name)) continue;
    const folder = dirname(file);
    folderOf.set(said.name, folder);
    uses.set(folder, Object.keys({ ...said.dependencies, ...said.devDependencies, ...said.peerDependencies }));
    texts[file] = JSON.stringify(withSources(said, folder, files));
  }
  return { folderOf, texts, dependsOn: (a, b) => a !== b && reached(a).has(b) };

  function reached(folder, seen = new Set()) {
    for (const name of uses.get(folder) || []) {
      const next = folderOf.get(name);
      if (!next || seen.has(next)) continue;
      seen.add(next);
      reached(next, seen);
    }
    return seen;
  }
}

// The settings a tsconfig builds on can be in a file of any name, such as packages/typescript/nextjs.json.
export function extendedSettings(paths, textOf) {
  const wanted = new Set();
  for (const path of paths.filter((p) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(p))) {
    const [, one, many] = textOf(path).match(/"extends"\s*:\s*(?:"([^"]+)"|\[([^\]]*)\])/) || [];
    for (const name of one ? [one] : (many || "").match(/[^"\s,]+/g) || [])
      wanted.add(basename(name).replace(/\.json$/, ""));
  }
  return paths.filter((path) => path.endsWith(".json") && wanted.has(basename(path).slice(0, -5)));
}

// A package can point to files that only exist once it is built. Point to what they are built from instead.
function withSources(said, folder, files) {
  const paths = Object.keys(files)
    .filter((file) => file.startsWith(folder + "/"))
    .map((file) => file.slice(folder.length + 1));
  const known = new Set(paths);
  const fixed = { ...said };
  for (const entry of ENTRIES) if (said[entry]) fixed[entry] = fix(said[entry]);
  if (!said.exports && !ENTRIES.some((entry) => known.has(tidy(fixed[entry])))) {
    const index = SOURCES.map((end) => `src/index${end}`).find((path) => known.has(path));
    if (index && !paths.some((path) => /^index\.[jt]sx?$/.test(path))) fixed.types = index;
  }
  return fixed;

  function fix(target) {
    if (Array.isArray(target)) return target.map(fix);
    if (target && typeof target === "object")
      return Object.fromEntries(Object.entries(target).map(([key, value]) => [key, fix(value)]));
    if (typeof target !== "string") return target;
    const path = tidy(target);
    if (known.has(path)) return target;
    const bare = path.replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
    const starts = [bare];
    for (let rest = bare; BUILT.test(rest);) {
      rest = rest.replace(BUILT, "");
      starts.push(`src/${rest}`, rest);
    }
    const options = starts.flatMap((start) => SOURCES.map((end) => start + end));
    const found = options.filter((option) => (option.includes("*") ? paths.some(like(option)) : known.has(option)));
    // `./dist/*.js` can come from .ts and from .tsx files, and a list lets TypeScript try each.
    if (!found.length) return target;
    return bare.includes("*") ? found.map((option) => `./${option}`) : `./${found[0]}`;
  }
}

function like(pattern) {
  const [before, after] = pattern.split("*");
  return (path) => path.startsWith(before) && path.endsWith(after);
}

const tidy = (path) => (typeof path === "string" ? path.replace(/^\.\//, "") : "");

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
