# 0007: Write small types for Drizzle

Date: 2026-12-30.

A Drizzle query names its table with a variable: `db.select().from(users)`. The schema is TypeScript, so it is already in
the repo. Drizzle's own types are not, because a repo is read without `node_modules`.

Before this, a Drizzle repo showed "0 database steps". That is a wrong answer, not a gap.

| Option                                 | For                                                 | Against                                                          |
| -------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------- |
| Match the text `.from(name)`           | A few lines                                         | `Map.delete(key)` looks the same, and a renamed table is lost    |
| Load Drizzle's real types              | Exact                                               | Large, slow to check in a browser, and different in each version |
| **Write a small version of the types** | TypeScript does the rest, as with Convex and Prisma | We have to keep up with new features                             |

**Chosen:** `throughline/drizzle.mjs` holds the types and finds the queries.

- A table's type remembers the object its columns were written in. So a table is found through imports, aliases,
  `schema.users`, a transaction or a wrapper, and it gets the name of the variable that holds it.
- A row's type is made from those columns, so TypeScript links `user.email` to the `email` column. That is how Ripple can
  start from a column.
- A call is **proven** when its table is one table of the schema. It is **likely** when it could be one of several, or when
  only the name after `db.query` is known.
- A query whose table is only known when it runs, and SQL written as text, are **gaps**.

## Following a value through a query

A query is a chain of calls, and only some of them carry a value. Ripple knows what each part does: `values` and `set`
save, `where` decides which rows match, and `select({ label: users.name })` gives the column another name. When two tables
are joined, each row is split under the names the tables have in the database (`app_users`), not in the code.

## Checked against

The answers for four repos were committed before this was written:

|                        | Before              | First run  | Now                 |
| ---------------------- | ------------------- | ---------- | ------------------- |
| Tables read or written | 0 of 166            | 163 of 166 | 166 of 166          |
| Trace steps            | 8 of 53             | 53 of 53   | 53 of 53            |
| Ripple places          | 33 of 49, 728 extra | 41 of 49   | 44 of 49, 164 extra |

Nothing was invented. Most of the extra places come from one column in morphic that is used all over the app.

The database packages of openstatus have no hand-written answers, but a text search finds 2,503 uses of a table there. The
tool found 2,502. The last one was a renamed table, which is now supported. It also found 35 renamed ones that the
search cannot see.

The five missed places have two causes. Three are in browser code whose types come from SWR, which is not in the repo. Two
are past a call that a stored value is passed to, where Ripple stops on purpose.

## Also fixed

Ripple now goes into a function that was given to a wrapper, such as `withUser((user) => ...)`. It used to stop there and
say that the value was returned.

## Not covered

- Tables read through `with: { ... }`, and SQL written as text.
- What libraries such as Auth.js or better-auth do with the database they are given.
- `defineRelations`, from the next major version of Drizzle.
