# 0005: Link a monorepo's packages in memory

Date: 2026-12-30.

`import { cn } from "@acme/ui"` works because installing the repo links `node_modules/@acme/ui` to `packages/ui`. A repo
read from its files alone has no such links, so everything stopped at the edge of each package.

| Option                                          | For                                            | Against                                                                              |
| ----------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| Add a `paths` entry to each tsconfig            | Few lines                                      | Ignores `exports`, which many packages use to rename their files                     |
| Put the whole repo in one TypeScript program    | Simple to ask questions of                     | `@/lib` means something else in each package, and one set of settings cannot fit all |
| **Make the links in our in-memory file system** | TypeScript looks packages up as it always does | Packages that point to built files need extra work                                   |

**Chosen:** `throughline/packages.mjs` finds the packages, and `memory-system.mjs` answers for the links.

- **Built files.** A package often points to `dist/index.js`, which is not in the repo. It is pointed to `src/index.ts`,
  or whichever source file has the same name.
- **Settings.** Each import is looked up with the settings of its own file. A shared settings file such as
  `packages/config/nextjs.json` is read too.
- **Each file is opened once where possible.** Apps are opened first, with the packages they use. A package is then only
  opened for the files no app reached. A question about a shared file is put to every app that has it.

## Checked against

The answers for three repos were committed before this was written. Before and after:

|                                                       | Before     | After    |
| ----------------------------------------------------- | ---------- | -------- |
| Trace: turbo-expo-nextjs-clerk-convex-monorepo and v1 | 5 of 28    | 25 of 28 |
| Ripple: the same two                                  | 4 of 39    | 39 of 39 |
| Uses of 26 shared functions in Dub                    | It crashed | 90 of 90 |

The three missed steps are one request: a delete function handed to a button as a prop. Trace shows that as a gap.
(Since [0011](0011-passed-in-functions-by-use.md) they are found.)

In Documenso, all 2,499 Prisma calls went from mostly "likely" to "proven", because the client's type now arrives from its
package. Dub (2,249 files) takes about 5 seconds and 900 MB.

## Also fixed

Dub writes about 200 routes as `export const POST = withWorkspace(async ...)`. Trace stopped at the route without saying
so. It now runs the wrapper first and the route's own function where the wrapper calls it.
