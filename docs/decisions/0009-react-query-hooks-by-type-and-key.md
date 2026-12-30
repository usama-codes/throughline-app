# 0009: Know React Query hooks by their type, and join them by key

Date: 2026-12-30.

React Query keeps the two halves of a request apart. `useQuery({ queryKey, queryFn })` loads something, and
`invalidateQueries({ queryKey })`, often in another file, makes it load again. Only the key joins them. A mutation is
split too: `useMutation({ mutationFn })` sends nothing until someone calls `mutate`.

| Option                                   | For                                                               | Against                                                       |
| ---------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Search for `useQuery(` as text           | A few lines                                                       | Convex has a `useQuery` too. Misses hooks wrapped in our own  |
| **Know a hook by its type, join by key** | Works under any name, and through our own hooks and key factories | We must write React Query's rules for matching keys ourselves |
| Run the app and record its cache         | Exact                                                             | Needs a working app, with its accounts and keys               |

**Chosen:** the second, in `throughline/react-query.mjs`. As for SWR, a small version of the library's types is added,
because a repo is read without its `node_modules`.

- **A query** runs its `queryFn`. `enabled` becomes the condition, and `enabled: false` means that nothing is loaded.
- **A mutation** is followed from the call to `mutate`: `onMutate`, `mutationFn`, `onSuccess`, `onError`, `onSettled`.
- **Loading again:** a key matches every key that starts with it, unless `exact` is set. This is **likely**, because it
  only happens when something on the screen uses the data. Two keys that share only an unknown id do not match.
- **Ripple:** a route's answer goes on into `data`, and what is given to `mutate` goes on into the request.
- **Gaps:** a key nothing uses, a mutation that cannot be read, and a function in which no request was found.

## Checked against

The answers for four repos (nextjs-trello-clone, ecommerce-template, next16-team-chat, umami) were committed before this
was written:

|                              | Before   | Now                    |
| ---------------------------- | -------- | ---------------------- |
| Requests sent, or sent again | 0 of 252 | 250 of 252, 3 invented |
| Trace steps                  | 4 of 68  | 67 of 68, 331 extra    |
| Ripple places                | 47 of 85 | 84 of 85, 399 extra    |

- **Invented:** all three are one button in umami. Part of its address is a prop, which we do not follow, so it fits
  several routes. They are marked likely.
- **Extra trace steps:** 253 are in umami. Most are database reads for signing in, which are true but were not in the key.
- **Extra ripple places:** 338 are in ecommerce-template.
- **One answer was corrected:** for `useTwoFactorVerifyMutation.ts:14` the key said "loads" for a request that is sent.

The numbers in "Now" are from after the mistakes these repos showed were fixed.

**Repos it had not seen:**

| Repo                       | First run | Now                                              | What was missing                  |
| -------------------------- | --------- | ------------------------------------------------ | --------------------------------- |
| Chirp                      | 0         | 34 links                                         | It sends everything with axios    |
| breadit (after that fix)   | 11 of 11  | 11 of 11                                         | Nothing                           |
| nextjs-15-social-media-app | 0, silent | 0 of its requests, but a gap where one is needed | It sends them with `ky`, not read |

airbnb-clone was tried too, but it has no requests of this kind to find. quenti, uxie, vibe-code-stack-for-ceos and
nextjs-prisma-boilerplate use tRPC or the older `pages/api` folder for most of their server code, and no React Query
request was linked in any of them.

## Also changed

- **axios** is followed everywhere: `axios.get(...)`, `axios({ url })`, and `axios.create({ baseURL })`.
- Functions that make an address, such as `apiUrl("/user")`, are read.
- An address that fits more than eight routes is a gap. Before, one unknown word gave a link to each of 13 routes. This
  costs the two requests that are missed above.

## Not covered

- `ky`, `ofetch` and tRPC.
- Defaults and callbacks set once for the whole app on `new QueryClient(...)`.
- An address that comes to a component as a prop.
