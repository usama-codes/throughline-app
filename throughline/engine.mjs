// Everything Throughline can work out about a TypeScript repo, from its files alone.
//
// It needs no disk, network or server, so the same code runs in the browser and in the tests.

import { findDatabaseSteps } from "./database.mjs";
import { findRoutes, linkFetches } from "./links.mjs";
import { memorySystem } from "./memory-system.mjs";
import { full } from "./paths.mjs";
import { readPrisma } from "./prisma.mjs";
import { projectsOf } from "./projects.mjs";
import { openReading } from "./reading.mjs";
import { openRepo } from "./repo.mjs";
import { openRipple } from "./ripple.mjs";
import { openTrace } from "./trace.mjs";

// *files*: path -> text for the repo. *libs*: the declaration files that come with TypeScript. *packages*: types of
// packages the repo uses, since a repo is read without its node_modules.
export function openEngine(ts, files, libs, packages = {}) {
  const prisma = readPrisma(files);
  const own = Object.fromEntries(Object.entries(files).filter(([file]) => !prisma.hidden.has(file)));
  const sys = memorySystem(ts, { ...packages, ...own, ...prisma.types }, libs);
  const isIn = (set) => (path) => set.has(path);
  sys.isOurs = isIn(new Set(Object.keys(own).map(full)));
  sys.isMade = isIn(new Set(Object.keys(prisma.types).map(full))); // types written by prisma.mjs
  const routes = findRoutes(ts, own);
  const projects = projectsOf(ts, sys, Object.keys(own)).map((project) => {
    const code = openRepo(ts, sys, project);
    const facts = gatherFacts(ts, code, routes, prisma.models);
    const trace = openTrace(ts, sys, code, facts);
    const ripple = openRipple(ts, code, facts, trace.known);
    const read = openReading(ts, code, { trace: trace.trace, ripple: ripple.ripple });
    return { files: new Set(project.files), facts, trace, ripple, read };
  });
  const projectWith = (file) => projects.find((project) => project.files.has(full(file)));
  return {
    // The ordered steps that running the function at this place leads to.
    trace: (file, line) => projectWith(file)?.trace.trace(file, line) || { steps: [], left_out: 0, complete: true },
    // Each place a change to this line could reach, nearest first.
    ripple: (file, line) =>
      isSchema(file)
        ? rippleOfSchema(file, line)
        : projectWith(file)?.ripple.ripple(file, line) || { targets: [], effects: [], complete: true },
    // The code to read for a question about this line, or about the whole file when *line* is null.
    read: (file, line) => (isSchema(file) ? readSchema(file, line) : projectWith(file)?.read(file, line) || []),
    // What can set off a trace: what people do on screen, pages opening, and server code nothing on screen reaches.
    actions: () => unique(projects.flatMap((project) => project.trace.actions())),
    // Each source file with the pages that show it.
    pages: () => Object.fromEntries(projects.flatMap((project) => project.trace.pages())),
    facts: () => ({
      links: projects.flatMap((project) => project.facts.links),
      database: projects.flatMap((project) => project.facts.database),
      gaps: projects.flatMap((project) => project.facts.gaps),
    }),
  };

  // A schema is not TypeScript, so its line is looked up in the types written from it. Every project can use those.
  function rippleOfSchema(file, line) {
    const answers = prisma
      .placesOf(file, line)
      .flatMap((place) => projects.map(({ ripple }) => ripple.ripple(place.file, place.line)));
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
  const { links, gaps } = linkFetches(ts, code, routes);
  const { found, unresolved } = findDatabaseSteps(ts, code, prismaModels);
  const database = found.flatMap(({ file, line, op, access, tables, sure, reason, by }) =>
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
    gaps: [...gaps, ...unresolved.map(({ file, line, reason }) => ({ site: { file, line }, reason }))],
  };
}

function unique(actions) {
  return [...new Map(actions.map((action) => [`${action.site.file}:${action.site.line}`, action])).values()];
}
