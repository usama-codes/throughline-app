# 0010: Follow tRPC through its types

Date: 2026-12-30.

With tRPC the browser never names an address. `api.post.create.useMutation()` looks like properties on an object, and
the code that runs is a function handed to `.mutation(...)` in another file. Only the shape of the router joins them.

| Option                                     | For                                                              | Against                                                       |
| ------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| Match the names `post.create` as text      | A few lines                                                      | Fails when a router is merged, renamed, or passed to a helper |
| Read the routers and the client by hand    | No types needed                                                  | We must handle every way to import, merge and wrap them       |
| **Write small tRPC types, ask TypeScript** | TypeScript follows imports, aliases, packages and helpers for us | We must write the types, and keep them in step with tRPC      |
| Run the app and record the calls           | Exact                                                            | Needs a working app, with its accounts and keys               |

**Chosen:** the third, in `throughline/trpc-types.mjs`. A repo is read without its `node_modules`, so tRPC's own types are
not there. In our version every part of the client carries its path (`"post.create"`) and its router in its type.
`throughline/trpc.mjs` reads them back and finds the procedure.

- **A call** runs the checks before the procedure (`.use(...)`), then the procedure, then its database steps. `ctx.db` is
  known because the type of `ctx` comes from the repo's own `createContext`.
- **Loading again:** `utils.post.invalidate()` matches every query under `post`. It is **likely**, as for React Query.
- **Ripple:** what is given to `mutate` goes on into `input`, and what a procedure returns goes on into `data`.
- **Gaps:** a reload of something no screen loads, and `utils.invalidate()`, which reloads whatever is on the screen.

**`ky`** needed no new idea. It is read by the same code as axios, with its own names for the options (`prefixUrl`, `json`,
`extend`).

## Checked against

The answers for four repos were committed before this was written. nextjs-15-social-media-app uses `ky`; threads-clone,
photography-website and nextjs-sessionauth-template use tRPC.

|                                    | Before   | Now                    |
| ---------------------------------- | -------- | ---------------------- |
| tRPC: calls and reloads            | 0 of 124 | 124 of 124, 0 invented |
| tRPC: Trace steps                  | 8 of 66  | 66 of 66, 58 extra     |
| tRPC: Ripple places                | 9 of 76  | 70 of 76, 136 extra    |
| `ky`: requests to their route      | 0 of 21  | 21 of 21, 0 invented   |
| `ky`: requests sent, or sent again | 0 of 24  | 24 of 24, 0 invented   |
| `ky`: Trace steps                  | 3 of 12  | 12 of 12, 0 extra      |
| `ky`: Ripple places                | 3 of 29  | 21 of 29, 6 extra      |

The numbers in "Now" are from after the mistakes these repos showed were fixed. Most `ky` places that Ripple misses are
lines that only pass a value on, such as `return Response.json(data)`, which it leaves out on purpose, or a read with
`getQueryData`, which it does not follow.

It also found a real bug. In photography-website, `use-photo-editor.ts:36` reloads a list of 9 photos, but the screen asks
for 12, so the screen keeps the old list. Trace shows a gap there.

**Repos it had not seen.** Here a text search for calls stood in for a hand-written answer, so this shows whether a call
is found and joined to a procedure, not whether the whole trace is right. Calls to `setData` are not counted: they
change data that is already on the screen and send nothing.

| Repos                                                                                                  | First run  | What was missing                                   |
| ------------------------------------------------------------------------------------------------------ | ---------- | -------------------------------------------------- |
| Azon-Shop, cascade, hash, menufic, quenti, railtrack, t3-app-router-edge-drizzle, t3_stack_better_auth | 421 of 421 | Nothing                                            |
| create-t3-turbo                                                                                        | 17 of 18   | A client taken from TanStack Start's route context |
| uxie                                                                                                   | 36 of 41   | `utils.client`. Now 41 of 41                       |
| mytradingview (`ky`)                                                                                   | 21 of 21   | Nothing, for requests to its own routes            |

## Not covered

- SQL written as text inside a procedure (`$queryRaw`, ``execute(sql`…`)``). No gap is shown for it yet.
- A router that is in another repo: nothing is shown for its calls.
- Subscriptions, and callbacks given to `toast.promise`.
- In Ripple, data read with `getData` or `getQueryData`.
- A trace started inside a procedure does not show the checks before it.
- `ofetch` and `got`.
