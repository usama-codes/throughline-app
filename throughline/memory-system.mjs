// The file access TypeScript expects from an operating system, answered from memory. This is what lets the compiler
// run in a browser, where there is no disk.

import { dirname, full } from "./paths.mjs";

export const LIB_FOLDER = "/typescript/lib";
// Repos are read without the types of Node.js. `global.prisma ?? new PrismaClient()` is common enough to need this one.
export const NODE_NAMES = `${LIB_FOLDER}/node-names.d.ts`;

// *files*: path in the repo -> text. *libs*: name such as "lib.dom.d.ts" -> text.
// *links*: name of a package -> its folder in the repo.
export function memorySystem(ts, files, libs, links = new Map()) {
  const texts = new Map();
  for (const [name, text] of Object.entries(libs)) texts.set(`${LIB_FOLDER}/${name}`, text);
  texts.set(NODE_NAMES, "declare var global: typeof globalThis;");
  for (const [file, text] of Object.entries(files)) texts.set(full(file), text);

  const folders = new Map([["/", { files: [], directories: [] }]]); // folder -> the names in it
  const folderAt = (path) => {
    if (!path) return folders.get("/");
    if (!folders.has(path)) {
      folders.set(path, { files: [], directories: [] });
      folderAt(dirname(path)).directories.push(path.slice(path.lastIndexOf("/") + 1));
    }
    return folders.get(path);
  };
  for (const path of texts.keys()) folderAt(dirname(path)).files.push(path.slice(path.lastIndexOf("/") + 1));

  // "/repo/node_modules/@acme/ui/button" -> "/repo/packages/ui/button".
  const modules = full("node_modules") + "/";
  for (const name of links.keys()) folderAt(dirname(modules + name));
  const real = (path) => {
    if (!path.startsWith(modules) || texts.has(path)) return path;
    const [first, second, ...rest] = path.slice(modules.length).split("/");
    const isScoped = first.startsWith("@") && second;
    const folder = links.get(isScoped ? `${first}/${second}` : first);
    const inside = isScoped ? rest : [second, ...rest].filter((part) => part !== undefined);
    return folder === undefined ? path : [full(folder), ...inside].join("/");
  };

  const tidy = (path) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);
  const entries = (path) => folders.get(real(tidy(path))) || { files: [], directories: [] };
  return {
    args: [],
    newLine: "\n",
    useCaseSensitiveFileNames: true,
    fileExists: (path) => texts.has(real(path)),
    readFile: (path) => texts.get(real(path)),
    directoryExists: (path) => folders.has(real(tidy(path))),
    getDirectories: (path) => [...entries(path).directories],
    readDirectory: (path, extensions, exclude, include, depth) =>
      ts.matchFiles(path, extensions, exclude, include, true, full(""), depth, entries, (p) => p),
    getCurrentDirectory: () => full(""),
    getExecutingFilePath: () => `${LIB_FOLDER}/typescript.js`,
    realpath: real,
    resolvePath: (path) => path,
    write() {},
    writeFile() {},
    createDirectory() {},
    exit() {},
  };
}
