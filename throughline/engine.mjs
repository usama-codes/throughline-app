// Everything Throughline can work out about a TypeScript repo, from its files alone.
//
// It needs no disk, network or server, so the same code runs in the browser and in the tests.

import { findDatabaseSteps } from "./database.mjs";
import { drizzleTypes, openDrizzle } from "./drizzle.mjs";
import { findRoutes, linkFetches } from "./links.mjs";
import { memorySystem } from "./memory-system.mjs";
import { readPackages } from "./packages.mjs";
import { full } from "./paths.mjs";
import { readPrisma } from "./prisma.mjs";
import { projectsOf } from "./projects.mjs";
import { openQueries, queryTypes } from "./react-query.mjs";
import { openReading } from "./reading.mjs";
import { openRepo } from "./repo.mjs";
import { openRipple } from "./ripple.mjs";
import { openSwr, swrTypes } from "./swr.mjs";
import { openTrace } from "./trace.mjs";
import { trpcTypes } from "./trpc-types.mjs";
import { openTrpc } from "./trpc.mjs";
import { openValues } from "./values.mjs";

// *files*: path -> text for the repo. *libs*: the declaration files that come with TypeScript. *packages*: types of
// packages the repo uses, since a repo is read without its node_modules.
export function openEngine(ts, files, libs, packages = {}) {
  const prisma = readPrisma(files);
  const own = Object.fromEntries(Object.entries(files).filter(([file]) => !prisma.hidden.has(file)));
  const { folderOf, texts, dependsOn } = readPackages(own);
  const sys = memorySystem(
    ts,
    {
      ...packages,
      ...drizzleTypes(own),
      ...swrTypes(own),
      ...queryTypes(own),
      ...trpcTypes(own),
      ...own,
      ...texts,
      ...prisma.types,
    },
    libs,
    folderOf,
  );
  const isIn = (set) => (path) => set.has(path);
  sys.isOurs = isIn(new Set(Object.keys(own).map(full)));
  sys.isMade = isIn(new Set(Object.keys(prisma.types).map(full))); // types written by prisma.mjs
  const routes = findRoutes(ts, own);
  const projects = [];
  for (const project of usersFirst(projectsOf(ts, sys, Object.keys(own)), dependsOn)) {
    // What an app imports from a package is already open with the app, where it can be followed to the screen.
    const isOpen = (file) =>
      projects.some((other) => dependsOn(other.folder, project.folder) && other.code.program.getSourceFile(file));
    const files = project.files.filter((file) => !isOpen(file));
    if (!files.length) continue;
    const code = openRepo(ts, sys, { ...project, files });
    const facts = gatherFacts(ts, code, routes, prisma.models);
    const trace = openTrace(ts, sys, code, facts);
    const ripple = openRipple(ts, code, facts, trace.known);
    const read = openReading(ts, code, { trace: trace.trace, ripple: ripple.ripple });
    projects.push({ folder: project.folder, files: new Set(files), code, facts, trace, ripple, read });
  }
  const allWith = (file) => projects.filter((project) => project.code.program.getSourceFile(full(file)));
  const projectWith = (file) => projects.find((project) => project.files.has(full(file))) || allWith(file)[0];
  return {
    // The ordered steps that running the function at this place leads to.
    trace: (file, line) => projectWith(file)?.trace.trace(file, line) || { steps: [], left_out: 0, complete: true },
    // Each place a change to this line could reach, nearest first.
    ripple: (file, line) =>
      isSchema(file)
        ? rippleOfSchema(file, line)
        : merged(allWith(file).map(({ ripple }) => ripple.ripple(file, line))),
    // The code to read for a question about this line, or about the whole file when *line* is null.
    read: (file, line) => (isSchema(file) ? readSchema(file, line) : projectWith(file)?.read(file, line) || []),
    // What can set off a trace: what people do on screen, pages opening, and server code nothing on screen reaches.
    actions: () => mergedActions(projects.flatMap((project) => project.trace.actions())),
    // Every place in the browser's code that runs a server action.
    serverCalls: () =>
      unique(
        projects.map((project) => project.trace.serverCalls()),
        (x) => [x.action.file, x.action.name],
      ),
    // Every call to something a component or hook was given, with each function that can be there.
    passed: () =>
      unique(
        projects.map((project) => project.trace.passedIn()),
        (x) => [x.runs],
      ),
    // Every field of a form, with each place that reads it.
    fields: () =>
      unique(
        projects.map((project) => project.ripple.fields()),
        (x) => [x.read.file, x.read.line],
      ),
    // The same for the forms of React Hook Form.
    hookFields: () =>
      unique(
        projects.map((project) => project.ripple.hookFields()),
        (x) => [x.read.file, x.read.line],
      ),
    // Every `mutate()` of SWR, with each route it asks again.
    reloads: () =>
      unique(
        projects.map((project) => project.trace.reloads()),
        (x) => [x.handler.file, x.handler.name],
      ),
    // Every hook of React Query with the route it asks, and every call that makes one ask again.
    queries: () =>
      unique(
        projects.map((project) => project.facts.queries.rows()),
        (x) => [x.what, x.handler.file, x.handler.name],
      ),
    // Each source file with the pages that show it.
    pages: () => mergedPages(projects.flatMap((project) => project.trace.pages())),
    facts: () => ({
      links: unique(
        projects.map((project) => project.facts.links),
        (x) => [x.handler.file, x.handler.name],
      ),
      database: unique(
        projects.map((project) => project.facts.database),
        (x) => [x.op, x.table],
      ),
      gaps: unique(
        projects.map((project) => project.facts.gaps),
        (x) => [x.reason],
      ),
    }),
  };

  // A schema is not TypeScript, so its line is looked up in the types written from it. Every project can use those.
  function rippleOfSchema(file, line) {
    const places = prisma.placesOf(file, line);
    return merged(places.flatMap((place) => projects.map(({ ripple }) => ripple.ripple(place.file, place.line))));
  }

  // One answer from several projects, such as two apps that use the same package.
  function merged(answers) {
    if (answers.length === 1) return answers[0];
    const nearest = answers.flatMap((answer) => answer.effects).sort((a, b) => a.distance - b.distance);
    const effects = [...new Map(nearest.toReversed().map((e) => [`${e.site.file}:${e.site.line}`, e])).values()];
    effects.reverse();
    return {
      targets: answers.find((answer) => answer.targets.length)?.targets || [],
      effects,
      complete: answers.every((answer) => answer.complete),
    };
  }

  function readSchema(file, line) {
    const last = files[file].split("\n").length;
    const start = line ? Math.max(1, line - 60) : 1;
    const main = { file, start, end: Math.min(last, line ? line + 60 : 400), why: "the code asked about" };
    const uses = line ? rippleOfSchema(file, line).effects.filter((effect) => !effect.test) : [];
    const around = uses.slice(0, 8).map(({ site }) => {
      const length = files[site.file].split("\n").length;
      const [from, to] = [Math.max(1, site.line - 6), Math.min(length, site.line + 6)];
      return { file: site.file, start: from, end: to, why: "uses this code" };
    });
    return [main, ...around];
  }
}

const isSchema = (file) => file.endsWith(".prisma");

// Convex names a table in the type of each id, so without its types most database steps would be unknown.
export const needsConvex = (files) =>
  Object.entries(files).some(([file, text]) => /(^|\/)package\.json$/.test(file) && /"convex"\s*:/.test(text));

function gatherFacts(ts, code, routes, prismaModels) {
  const values = openValues(ts, code.checker);
  const swr = openSwr(ts, code, values);
  const { links, gaps } = linkFetches(ts, code, routes, values, swr);
  swr.learn(links);
  const trpc = openTrpc(ts, code);
  const queries = openQueries(ts, code, values, trpc);
  queries.learn(links);
  const others = findDatabaseSteps(ts, code, prismaModels);
  const drizzle = openDrizzle(ts, code);
  const unresolved = [...others.unresolved, ...drizzle.unresolved];
  const database = [...others.found, ...drizzle.found].flatMap(({ file, line, op, access, tables, sure, reason, by }) =>
    tables.map((table) => ({
      site: { file, line },
      op,
      access,
      table,
      by,
      confidence: sure ? "proven" : "likely",
      reason: `${op} on ${table}: ${reason}`,
    })),
  );
  return {
    links,
    database,
    drizzle,
    swr,
    queries,
    trpc,
    gaps: [...gaps, ...unresolved.map(({ file, line, op, reason }) => ({ site: { file, line }, op, reason }))],
  };
}

// Apps come before the packages they use.
function usersFirst(projects, dependsOn) {
  const left = [...projects];
  const sorted = [];
  while (left.length) {
    const next = left.findIndex((project) => !left.some((other) => dependsOn(other.folder, project.folder)));
    sorted.push(...left.splice(Math.max(0, next), 1)); // packages that use each other keep their order
  }
  return sorted;
}

// The same fact is found once in each app that uses the code. A certain answer beats a likely one.
function unique(perProject, about) {
  const found = new Map(); // what a fact says -> the times one project says it, since a line can hold two of the same
  for (const facts of perProject) {
    const here = Map.groupBy(facts, ({ site, ...fact }) =>
      JSON.stringify([site.file, site.line, site.column, ...about(fact)]),
    );
    for (const [key, same] of here)
      if (!found.has(key) || found.get(key)[0].confidence === "likely") found.set(key, same);
  }
  return [...found.values()].flat();
}

function mergedActions(actions) {
  const found = new Map();
  for (const action of actions) {
    const key = `${action.site.file}:${action.site.line}`;
    const same = found.get(key);
    // A page that shows it can be in any of the apps.
    if (same) same.pages = [...new Set([...same.pages, ...action.pages])];
    else found.set(key, { ...action });
  }
  return [...found.values()];
}

function mergedPages(entries) {
  const found = {};
  for (const [file, pages] of entries) found[file] = [...new Set([...(found[file] || []), ...pages])];
  return found;
}
