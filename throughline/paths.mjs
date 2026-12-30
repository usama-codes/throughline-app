// The repo's files live in memory under one made-up folder, so every path is plain text with "/" in it.

export const ROOT = "/repo";

export const full = (file) => (file ? `${ROOT}/${file}` : ROOT);
export const short = (path) => path.slice(ROOT.length + 1);
export const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const basename = (path) => path.slice(path.lastIndexOf("/") + 1);
