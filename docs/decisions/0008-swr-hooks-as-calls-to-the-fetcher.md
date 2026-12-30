# 0008: Treat a SWR hook as a call to its fetcher

Date: 2026-12-30.

`useSWR("/api/user", fetcher)` loads data for a screen. The address is in one place and the `fetch` in another, and
nothing in our code calls `fetcher("/api/user")`: SWR does. So the tool saw a fetcher nobody calls, and a route no screen
reaches.

| Option                                  | For                                                     | Against                                                       |
| --------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------- |
| Match the key to a route as text        | A few lines                                             | Guesses. Misses keys passed through functions, and the method |
| **One more call to the fetcher**        | The code that already follows `fetch` does all the work | Needs to know which fetcher each hook uses                    |
| Run the hooks and record their requests | Exact                                                   | Needs a working app, with its accounts and keys               |

**Chosen:** the second, in `throughline/swr.mjs`. The first is kept for one case: when a fetcher uses something we do not
read, such as axios, the key alone gives a **likely** link, and the reason says that only the key was read.

- **Which fetcher:** the one given to the hook, or the one set with `<SWRConfig>`.
- **Loading again:** `mutate("/api/user")` sends no request itself. It makes the hooks with that key send theirs again.
  This is **likely**, because it only happens when one of them is on the screen. A hook's own `mutate()` is **proven**.
- **Gaps:** a function that picks the keys, a key that no hook has, and an address that no route answers.
- **Shared answers:** two hooks with one key send one request, so a trace shows it once.
- **Ripple:** a change to a route's answer goes on in the `data` of each hook that loads it.

SWR's own types are not in a repo that is read without `node_modules`, so a small version is added, as for Drizzle.

## Checked against

The answers for three repos (saas-starter, Vercel's chatbot, Dub) were committed before this was written:

|                              | Before   | Now                    |
| ---------------------------- | -------- | ---------------------- |
| Requests sent, or sent again | 0 of 186 | 175 of 186, 0 invented |
| Trace steps (6 questions)    | 15 of 28 | 28 of 28, 0 extra      |
| Ripple places (8 lines)      | 4 of 76  | 76 of 76, 53 extra     |

The 11 missed are all in Dub. Eight use an address that comes out of React context, and three name the key through an
object that is passed around.

One of the answers was wrong and was removed: it said that votes reach a component of the chatbot that no screen shows.

One "gap" is a real bug in Dub: `delete-folder-modal.tsx` reloads `/api/folder/permissions`, but the key is
`/api/folders/permissions`, so nothing is loaded again.

**Repos it had not seen.** This is where the first version failed, so these numbers are from after the fixes:

| Repo               | First run  | Now                                          | What was missing                                           |
| ------------------ | ---------- | -------------------------------------------- | ---------------------------------------------------------- |
| inbox-zero         | 3 links    | 98 of 100 hooks match a separate text search | Keys made by a function, fetchers that take text or a list |
| satriabahari.my.id | 0 of 12    | 10 of 12, and 2 gaps                         | axios                                                      |
| aulianza.id        | 0, no gaps | 12 gaps                                      | Its routes are in the older `pages/api`                    |

## Also changed

- `/api/teams/${x}` used to match `teams/[id]` and also its neighbour `teams/count`. An unknown part is now taken to be an
  id. The link stays likely, and its reason names the neighbour.
- Ripple no longer says that everything a library's hook returns has changed when a value is only used inside a function
  that the hook runs later. In the chatbot this took away about 280 wrong places from one line.
- Ripple follows an answer through a library's wrapper around a route, as in Dub.

## Not covered

- React Query, and requests made with axios outside SWR.
- What `onSuccess` and `onError` do with the data.
- Which `<SWRConfig>` a hook is inside, when there are several. All are tried, and a trace shows the first as likely.
