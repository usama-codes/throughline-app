// Everything Throughline can work out about a TypeScript repo, from its files alone.
//
// It needs no disk, network or server, so the same code runs in the browser and in the tests.

import { findDatabaseSteps } from "./database.mjs";
import { findRoutes, linkFetches } from "./links.mjs";
import { memorySystem } from "./memory-system.mjs";
import { full } from "./paths.mjs";
import { projectsOf } from "./projects.mjs";
import { openReading } from "./reading.mjs";
import { openRepo } from "./repo.mjs";
import { openRipple } from "./ripple.mjs";
import { openTrace } from "./trace.mjs";

// *files*: path -> text for the repo. *libs*: the declaration files that come with TypeScript. *packages*: types of
// packages the repo uses, since a repo is read without its node_modules.
export function openEngine(ts, files, libs, packages = {}) {
  const sys = memorySystem(ts, { ...packages, ...files }, libs);
  const routes = findRoutes(ts, files);
  const projects = projectsOf(ts, sys, Object.keys(files)).map((project) => {
    const code = openRepo(ts, sys, project);
    const facts = gatherFacts(ts, code, routes);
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
      projectWith(file)?.ripple.ripple(file, line) || { targets: [], effects: [], complete: true },
    // The code to read for a question about this line, or about the whole file when *line* is null.
    read: (file, line) => projectWith(file)?.read(file, line) || [],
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
}

// Convex names a table in the type of each id, so without its types most database steps would be unknown.
export const needsConvex = (files) =>
  Object.entries(files).some(([file, text]) => /(^|\/)package\.json$/.test(file) && /"convex"\s*:/.test(text));

function gatherFacts(ts, code, routes) {
  const { links, gaps } = linkFetches(ts, code, routes);
  const { found, unresolved } = findDatabaseSteps(ts, code);
  const database = found.flatMap(({ file, line, op, access, tables, sure, reason }) =>
    tables.map((table) => ({
      site: { file, line },
      op,
      access,
      table,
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
