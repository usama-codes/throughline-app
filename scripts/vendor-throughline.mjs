#!/usr/bin/env node
// Put TypeScript, and the types of the packages Throughline must know, in throughline/vendor. Needs npm and tar.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TYPESCRIPT = "5.7.3";
const CONVEX = "1.45.0";
const out = new URL("../throughline/vendor/", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "vendor-"));
mkdirSync(out, { recursive: true });

const typescript = unpack(`typescript@${TYPESCRIPT}`);
const libs = readdirSync(join(typescript, "lib")).filter((file) => /^lib\..*d\.ts$/.test(file));
copyFileSync(join(typescript, "lib/typescript.js"), join(out, "typescript.js"));
copyFileSync(join(typescript, "LICENSE.txt"), join(out, "typescript-LICENSE.txt"));
copyFileSync(join(typescript, "ThirdPartyNoticeText.txt"), join(out, "typescript-NOTICES.txt"));
save("typescript-libs.json", libs.sort().map((file) => [file, readFileSync(join(typescript, "lib", file), "utf8")]));

const convex = unpack(`convex@${CONVEX}`);
const types = "dist/esm-types";
const parts = ["server", "values", "react", "browser"]; // What an app imports.
const exports = Object.fromEntries(parts.map((part) => [`./${part}`, { types: `./${types}/${part}/index.d.ts` }]));
const declared = readdirSync(join(convex, types), { recursive: true });
const wanted = declared.filter((file) => /\.d\.ts$/.test(file) && !/^(cli|bundler|test)\b|\.test\./.test(file)).sort();
copyFileSync(join(convex, "LICENSE"), join(out, "convex-LICENSE.txt"));
save("convex-types.json", [
  ["node_modules/convex/package.json", JSON.stringify({ name: "convex", version: CONVEX, type: "module", exports })],
  ...wanted.map((file) => [`node_modules/convex/${types}/${file}`, readFileSync(join(convex, types, file), "utf8")]),
]);
rmSync(work, { recursive: true });

function unpack(name) {
  const folder = join(work, name);
  mkdirSync(folder);
  const file = execFileSync("npm", ["pack", name, "--silent"], { cwd: folder, encoding: "utf8" }).trim();
  execFileSync("tar", ["xzf", file], { cwd: folder });
  return join(folder, "package");
}

function save(file, entries) {
  writeFileSync(join(out, file), JSON.stringify(Object.fromEntries(entries)));
  console.log(`${file}: ${entries.length} files`);
}
