// Runs the engine away from the page, so the page stays usable while TypeScript reads a repo.
// Takes { id, method, args } and answers { id, result } or { id, error }.
importScripts("vendor/typescript.js"); // sets `ts`

let engine;

const methods = {
  async open(files) {
    const { needsConvex, openEngine } = await import("./engine.mjs");
    const [libs, packages] = await Promise.all([
      read("vendor/typescript-libs.json"),
      needsConvex(files) ? read("vendor/convex-types.json") : {},
    ]);
    engine = openEngine(ts, files, libs, packages);
    return { actions: engine.actions(), pages: engine.pages() };
  },
  trace: (file, line) => engine.trace(file, line),
  ripple: (file, line) => engine.ripple(file, line),
  read: (file, line) => engine.read(file, line),
};

self.onmessage = async ({ data: { id, method, args } }) => {
  try {
    self.postMessage({ id, result: await methods[method](...args) });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};

async function read(file) {
  const response = await fetch(file);
  if (!response.ok) throw new Error(`${file} could not be loaded`);
  return response.json();
}
