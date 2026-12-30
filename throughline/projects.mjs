// Which files belong together, and with which compiler options: one project for each tsconfig that is used.

import { dirname, full } from "./paths.mjs";

const SOURCE = /\.[cm]?[jt]sx?$/;

// [{ options, files }], where every source file of the repo is in exactly one project.
export function projectsOf(ts, sys, repoFiles) {
  const defaults = { allowJs: true, jsx: ts.JsxEmit.Preserve, noEmit: true, skipLibCheck: true };
  const guess = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext };
  const read = new Map(); // tsconfig -> what it says
  const projects = new Map(); // tsconfig, or "" -> its project
  for (const file of repoFiles) {
    if (!SOURCE.test(file) || /(^|\/)node_modules\//.test(file)) continue;
    const config = configFor(full(file));
    if (!projects.has(config))
      projects.set(config, { options: { ...(config ? open(config).options : guess), ...defaults }, files: [] });
    projects.get(config).files.push(full(file));
  }
  return [...projects.values()];

  function configFor(path) {
    const nearest = find(dirname(path));
    if (!nearest) return "";
    // Convex keeps a tsconfig of its own, but the pages that call it are in the app's project: joining the two is
    // what lets a change on the server be followed to the screen.
    if (sys.directoryExists(dirname(nearest) + "/_generated")) {
      const outer = find(dirname(dirname(nearest)));
      if (outer && open(outer).files.has(path)) return outer;
    }
    // A tsconfig can only point to others, as Vite's does.
    if (!open(nearest).files.has(path)) {
      const other = open(nearest).references.find((reference) => open(reference).files.has(path));
      if (other) return other;
    }
    return nearest;
  }

  function find(folder) {
    const config = ts.findConfigFile(folder, sys.fileExists) || "";
    return config.startsWith(full("") + "/") ? config : "";
  }

  function open(config) {
    if (!read.has(config)) {
      const parsed = ts.parseJsonConfigFileContent(
        ts.readConfigFile(config, sys.readFile).config || {},
        sys,
        dirname(config),
      );
      const references = (parsed.projectReferences || []).map((r) => ts.resolveProjectReferencePath(r));
      read.set(config, {
        options: parsed.options,
        files: new Set(parsed.fileNames),
        references: references.filter(sys.fileExists),
      });
    }
    return read.get(config);
  }
}
