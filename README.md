# Throughline

**Understand a TypeScript codebase by asking it questions, not by staring at a graph.**

Open a repo and Throughline draws its screens, server code and data tables. Then ask what happens when someone clicks a
button, or what a change to one line could affect. Every answer links to real lines of code.

**[Try the live demo](https://throughline-gray.vercel.app)**, with nothing to install: pick one of the example repos or paste a
link. Or [open one directly](https://throughline-gray.vercel.app/?repo=usama-codes/lost-and-found-app&run=1).

![A question answered from the code, with the lines behind it](docs/images/ask.png)

## What it does

- **Trace:** ask "what happens when a user creates a goal?" and get the steps in order, from the click to the database.
- **Ripple:** click a line and see what a change there could affect, directly and indirectly, with a reason for each.
- **Ask:** anything about the repo, a file or a line. Each statement shows the line it came from.
- **Map:** which screens use which server code and data. A question lights up only its own part.

![What a change to one line could affect, by file](docs/images/ripple.png)

Code analysis finds the connections, not AI. Each one is **proven** or **likely**, and what cannot be followed is shown
as a gap. The AI (Google Gemini) does two jobs: it matches a question to an action or to files from a list, and it
explains code. An explanation must quote the code it was given, or it is left out. That proves the line is real, not
that the explanation is right.

All of Codeflow's own views are here too: dependency graph, treemap, ownership, security scan and more.

## Try it

Needs [Node.js](https://nodejs.org) 20 or newer. There is nothing to install or build.

```bash
git clone https://github.com/usama-codes/throughline-app.git
cd throughline-app
node cli/codeflow.mjs path/to/your/repo
```

Or open the page and paste the link of a public GitHub repo, or choose a ZIP file.

To ask in plain English, get a [Gemini key](https://aistudio.google.com/apikey) (free ones work) and set
`GEMINI_API_KEY` first. Everything else works without it.

**Your code:** it is read in your browser. A plain-English question sends names from the repo, and then the code needed
to answer, to Google. On a free key Google may use that to improve its products, so use a paid key for private work.

**Limits of the live demo:** it runs on free plans. Each visitor can send 30 AI requests in ten minutes, and a question
about a whole repo uses two. Everyone shares one daily allowance; when it runs out, everything except the AI still works.

## How it works

```
Your browser                                              Server (api/ask.mjs)
  Codeflow's page   reads the repo
  Web worker        TypeScript itself, run on the repo      holds the Gemini key
    links             fetch, tRPC, SWR -> server code       writes the prompts
    database          code -> the table it uses             checks every quote
    trace, ripple     follow values and calls
  Map and panel     <- plain-English questions only ->
```

The hard part is following a request across the network. `useMutation(api.goals.create)` and
`` fetch(`/api${path}`) `` are not function calls, so an editor's "find references" stops there. A server action has the
opposite problem: `execute(data)` looks like an ordinary call, and nothing at that line says it is a request or names the
action. Throughline works out which server code each one runs.

## Measured results

Answer keys were written from the source first, then compared with what the tool found.

| What | Repos | Result |
| --- | --- | --- |
| `fetch` to its Next.js route | lost-and-found-app, taxonomy | 42 of 42, none invented |
| Code to its database table | raqam-ai (Convex), lost-and-found-app (Mongoose) | 258 of 258, none invented |
| Code to its database table, Prisma | taxonomy, umami | 227 of 227, none invented |
| Code to its database table, Drizzle | saas-starter, next-saas-stripe-starter, Vercel's chatbot, morphic | 166 of 166, none invented |
| Drizzle: Trace, steps found | 10 requests in three of these | 53 of 53, and 9 extra |
| Drizzle: Ripple, places found | 9 lines in the same three | 47 of 49, and 180 extra |
| SWR: data a screen loads, or loads again | 186 places in saas-starter, Vercel's chatbot and Dub | 175 of 186, none invented |
| SWR: Trace, steps found | 6 requests in the first two | 28 of 28, none extra |
| SWR: Ripple, places found | 8 lines in all three | 76 of 76, and 53 extra |
| React Query: requests sent, or sent again | 252 places in a Trello clone, ecommerce-template, next16-team-chat and umami | 250 of 252, and 3 invented |
| React Query: Trace, steps found | the same four repos | 67 of 68, and 331 extra |
| React Query: Ripple, places found | the same four repos | 84 of 85, and 399 extra |
| tRPC: calls joined to their procedure, and reloads | 124 places in threads-clone, photography-website and nextjs-sessionauth-template | 124 of 124, none invented |
| tRPC: Trace, steps found | the same three repos | 66 of 66, and 58 extra |
| tRPC: Ripple, places found | the same three repos | 70 of 76, and 302 extra |
| `ky`: requests to their route, and reloads | 45 places in nextjs-15-social-media-app | 45 of 45, none invented |
| `ky`: Trace, steps found | the same repo | 12 of 12, none extra |
| `ky`: Ripple, places found | the same repo | 21 of 29, and 6 extra |
| Server actions: where the browser runs one | 63 places in a Trello clone, saas-starter and Dub | 63 of 63, none invented |
| Server actions: Trace, steps found | 11 requests in the Trello clone and Dub | 52 of 52, none extra |
| Server actions: Ripple, places found | 7 lines in all three | 30 of 31, and 36 extra |
| Functions passed in: each one that a prop or argument can be | 127 pairs in raqam-ai, threads-clone, menufic and airbnb-clone | 117 of 127, none invented |
| Functions passed in: Trace, steps found | 8 requests in three of these | 81 of 81, and 47 extra |
| Functions passed in: Ripple, places found | 5 lines in all four | 31 of 32, and 278 extra |
| Form fields: input to each line that reads it | 74 pairs in the Trello clone, saas-starter, nextjs-sessionauth-template, Vercel's chatbot and ecommerce-template | 74 of 74, none invented |
| Form fields: Ripple, places found | 14 lines in the same five repos | 69 of 76, and 281 extra |
| React Hook Form: field to each line that gets it | 129 pairs in taxonomy, airbnb-clone, nextjs-15-social-media-app, threads-clone and nextjs-prisma-boilerplate | 129 of 129, none invented |
| React Hook Form: Ripple, places found | 18 lines in the same five repos | 112 of 119, and 328 extra |
| Monorepo: Trace, steps found | 8 requests in two repos | 28 of 28, none extra |
| Monorepo: Ripple, places found | 6 lines in the same two repos | 39 of 39, and 19 extra |
| Monorepo: calls to functions shared between packages | 26 functions in Dub | 90 of 90 |
| Trace: steps found | 10 requests in two repos | 54 of 55, and 2 extra |
| Ripple: places found, first 10 lines | the same two repos | 68 of 72, and 254 extra |
| Ripple: places found, 7 lines written before it was rebuilt | the same two repos | 111 of 113, and 90 extra |
| Plain English: picks the right action | 24 questions, three repos | 21 (2 missed, 1 got no answer) |
| Questions about one place in the code | 24 questions, three repos | 23 (1 got no answer) |
| Questions about a whole repo | 40 questions, three repos | 37 (2 wrong, 1 got no answer) |

"Right" for a question means that it points to the code the key names. "No answer" means the free AI was too busy.

**Read these with care.** The keys were written by an AI assistant that helped build this, at the owner's request, and
no outsider has checked them. The network, Convex and Mongoose scores are from after their first mistakes were fixed; the
Prisma one is from its first run; the monorepo ones, and Ripple through server actions, are from after the mistakes they
showed were fixed. For Drizzle, the first run found 163 of 166 tables, all 53 steps and 41 of 49 ripple places. Trace and
Ripple have tests for Prisma but no scored answers yet. The SWR rows are from after fixes too, and one wrong answer in the
key was removed. Expect less on a new repo: SWR support found 3 links in inbox-zero at first, and 98 of 100 after
[what it showed was fixed](docs/decisions/0008-swr-hooks-as-calls-to-the-fetcher.md).
The React Query rows are from after fixes, and one wrong answer in the key was corrected. On new repos it found nothing in
Chirp until axios was added, then 11 of 11 requests in breadit on the first run. Most of its extra trace steps are true
database reads that the key left out ([details](docs/decisions/0009-react-query-hooks-by-type-and-key.md)).
The tRPC and `ky` rows are from after fixes too. On ten new tRPC repos, the first run joined 474 of 480 calls to their
procedure, counted against a text search and not a hand-written key ([details](docs/decisions/0010-trpc-by-type.md)).
The passed-in functions were scored after fixes as well. On eight new repos, 5 of 58 answers read by hand were wrong at
first, all with one cause, and none of 36 after it was fixed ([details](docs/decisions/0011-passed-in-functions-by-use.md)).

Form fields were tuned on the five repos they are scored on: the first version found 61 of the 74. On eleven repos it was
not tuned on, it joined 39 of the 57 lines that read a form at first, and 47 after two fixes. Seven of the last ten are sent
from outside the repo ([details](docs/decisions/0012-join-forms-to-their-handler.md)).
React Hook Form's Ripple row is from after fixes: the first version found 93 of the 119. On fifteen repos it was not tuned on,
the first run crashed on one and joined 380 of the 432 field names in the others, counted against a text search. After fixes
it is 769 of 803 in all fifteen ([details](docs/decisions/0013-trace-react-hook-form-to-its-useform.md)).
Method: [evals/by-hand.md](evals/by-hand.md).

```bash
node evals/score.mjs path/to/raqam-ai                                      # everything without AI
node --env-file .env evals/score-questions.mjs path/to/repos repo:unseen   # asks Gemini
npm test
```

## Known limits

- TypeScript with the Next.js App Router, Convex, Mongoose, Prisma or Drizzle. Other databases are not recognised yet.
- For Prisma and Drizzle, SQL written as text is not read, and tables reached only through `include`, `with` or a nested
  write are not listed. What a sign-in library does with the database is not seen either.
- A monorepo with many apps can be too big for the browser's memory. openstatus (3,877 files, 53 projects) is.
- `fetch`, axios, `ky`, SWR, React Query, tRPC, Convex calls and server actions are followed across the network, not
  `ofetch`, `got` or tRPC subscriptions. Routes in the older `pages/api` folder are not read.
- A tRPC router must be in the same repo as the screens that call it.
- Form fields are followed for plain forms, `FormData` and React Hook Form. Formik, TanStack Form, Remix routes and field
  names worked out while running are not.
- In a monorepo, a package is followed to its source, but not to files that are only made by a build.
- Large repos are slow: Dub (2,320 files) takes about a minute and a half to open by name, and 1 GB of memory.
- A function handed to a component as a prop is followed, unless it is added with `cloneElement` or comes from a library's
  callback. When more than eight places give one, Trace says so and does not list them.
- Ripple lists more than a person would: many of the extra places are true but minor.
- Questions about a whole repo read at most six files, so an answer spread over many can be incomplete.

## Built on Codeflow

Throughline is a fork of [Codeflow](https://github.com/braedonsaunders/codeflow) by Braedon Saunders (MIT). Thank you.

| From Codeflow | Built for Throughline |
| --- | --- |
| The page (`index.html`): opening repos, themes, every view except Map | `throughline/`: the engine, Trace, Ripple, the map, the question box and the AI part |
| `card/`, most of `cli/` and `vendor/` | `api/`, `evals/`, `docs/decisions/`, `tests/throughline-*` |
| Its tests | Small hooks in `index.html` and `cli/`, marked `Throughline` |

Its own guide is [in its repo](https://github.com/braedonsaunders/codeflow#readme). `throughline/vendor/` holds
[TypeScript](https://github.com/microsoft/TypeScript) (Apache 2.0) and the types of
[Convex](https://github.com/get-convex/convex-backend), with their licences.

An [earlier version](https://github.com/usama-codes/throughline) was built on CodeBoarding.
[Why it moved](docs/decisions/0001-build-on-codeflow.md), and the other [decisions](docs/decisions).

[MIT License](LICENSE)
