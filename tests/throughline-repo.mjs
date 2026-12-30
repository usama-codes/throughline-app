// A small repo in memory, for the tests of throughline/.

import { openEngine } from "../throughline/engine.mjs";
import { loadTypeScript } from "../throughline/read-repo.mjs";

const { ts, libs } = loadTypeScript();
const CONFIG =
  '{"compilerOptions": {"strict": true, "jsx": "preserve", "module": "esnext", "moduleResolution": "bundler"}}';

export class Repo {
  files = { "tsconfig.json": CONFIG };

  file(path, text) {
    this.files[path] = text;
    this.opened = null;
    return this;
  }

  engine() {
    return (this.opened ??= openEngine(ts, this.files, libs));
  }

  // The first line of *file* holding *needle*.
  line(file, needle) {
    return this.files[file].split("\n").findIndex((text) => text.includes(needle)) + 1;
  }

  text({ file, line }) {
    return this.files[file].split("\n")[line - 1].trim();
  }
}
