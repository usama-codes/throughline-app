// The file access TypeScript expects from an operating system, answered from memory. This is what lets the compiler
// run in a browser, where there is no disk.

import { dirname, full } from "./paths.mjs";

export const LIB_FOLDER = "/typescript/lib";

// *files*: path in the repo -> text. *libs*: name such as "lib.dom.d.ts" -> text.
export function memorySystem(ts, files, libs) {
  const texts = new Map();
  for (const [name, text] of Object.entries(libs)) texts.set(`${LIB_FOLDER}/${name}`, text);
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

  const tidy = (path) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);
  const entries = (path) => folders.get(tidy(path)) || { files: [], directories: [] };
  return {
    args: [],
    newLine: "\n",
    useCaseSensitiveFileNames: true,
    fileExists: (path) => texts.has(path),
    readFile: (path) => texts.get(path),
    directoryExists: (path) => folders.has(tidy(path)),
    getDirectories: (path) => [...entries(path).directories],
    readDirectory: (path, extensions, exclude, include, depth) =>
      ts.matchFiles(path, extensions, exclude, include, true, full(""), depth, entries, (p) => p),
    getCurrentDirectory: () => full(""),
    getExecutingFilePath: () => `${LIB_FOLDER}/typescript.js`,
    resolvePath: (path) => path,
    write() {},
    writeFile() {},
    createDirectory() {},
    exit() {},
  };
}
