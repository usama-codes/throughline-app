# 0004: Write Prisma's types from the schema

Date: 2026-12-30.

`db.post.findMany()` says little without types: `db` can be anything. Prisma writes the types that explain it into
`node_modules` or a generated folder, and neither is part of a repo on GitHub.

| Option | For | Against |
| --- | --- | --- |
| Match the text `prisma.<model>.<operation>` | A few lines | Misses a client with another name, and cannot link a column to the code that uses it |
| Run Prisma's own generator | The exact types | Needs an install and a server; the engine runs in the browser |
| **Write the types we need from `schema.prisma`** | The same approach as for Convex, and TypeScript does the rest | We have to keep up with Prisma's syntax |

**Chosen:** `throughline/prisma.mjs` reads each schema and gives TypeScript a small version of Prisma's client. Only
names matter, so filters and options are loose.

- A call is **proven** when the type of what it is called on is a model of the schema.
- It is **likely** when that type is lost but it is written `prisma.post`, `db.post` or `tx.post` and `Post` is a model.
  This happens in a monorepo, where the client comes from another package.
- `client[model].findMany()` is a **gap**: the table is only known when the code runs.

Each line of the written types remembers its line in the schema. That is how Ripple can start from a column in
`schema.prisma`. The written types themselves are never shown.

## Checked against

The keys for taxonomy (14 calls) and umami (213) were committed before this was written. All 227 were found and none
invented on the first run. In Documenso, a monorepo with no key, the tool found every one of the 2,499 calls that a text
search finds; most are "likely".

Trying Trace on umami showed two older mistakes, which were not about Prisma: it did not follow `export default { ... }`,
and it reused a function's steps even when it was given a different function to run. Both hid steps without saying so.

## Not covered

- Other tables read or written inside one call: `include`, and nested `create` or `connect`.
- Raw SQL (`$queryRaw`).
