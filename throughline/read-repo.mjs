// Read a repo from disk the way the browser receives it: only files git tracks, so secrets such as .env are never read.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { extendedSettings } from "./packages.mjs";

const NEEDED = /\.[cm]?[jt]sx?$|\.prisma$|(^|\/)(tsconfig[^/]*|jsconfig|package)\.json$/;
const vendor = new URL("./vendor/", import.meta.url).pathname;

export function readRepo(folder) {
  const listed = execFileSync("git", ["-C", folder, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 }).split(
    "\0",
  );
  const read = (file) => readFileSync(join(folder, file), "utf8");
  const there = listed.filter((file) => file && existsSync(join(folder, file)));
  const files = [...there.filter((file) => NEEDED.test(file)), ...extendedSettings(there, read)];
  return Object.fromEntries(files.map((file) => [file, read(file)]));
}

export function loadTypeScript() {
  const ts = createRequire(import.meta.url)(join(vendor, "typescript.js"));
  const read = (file) => JSON.parse(readFileSync(join(vendor, file), "utf8"));
  return { ts, libs: read("typescript-libs.json"), convex: read("convex-types.json") };
}
