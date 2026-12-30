# 0003: Questions need one small server

Date: 2026-12-30.

Everything else runs in the browser, but a Gemini key in a web page can be copied by anyone who opens it.

| Option | For | Against |
| --- | --- | --- |
| Each visitor brings their own key | No server, no shared limit | Someone trying the demo has to get a key first |
| Keep the old Python API | Already written | It needs the repo on its disk, and the engine now runs in the browser |
| **One function that holds the key** | Anyone can ask at once, and it fits free hosting | Everyone shares one daily allowance |

**Chosen:** one function, `throughline/ai/server.mjs`. On Vercel it runs as `api/ask.mjs`; on your own computer the
command line runs the same code.

## How a question is answered

1. The page sends names only: each action, and each file with what it defines. The AI answers with numbers from those
   lists, and any other number is dropped.
2. If it picked an action, Trace works out the steps, without AI.
3. If it picked files, the page sends their code, at most 2,000 lines. For a question about one line, code analysis
   chooses instead: the function around the line, what uses it and what it uses, also across the network.
4. Each statement must copy words from a line that was sent. If the line number is wrong but the words are on exactly
   one line, that line is used. Otherwise the statement is dropped, and the page says so.

The check proves that the line is real, not that the statement about it is true. The page says that too.

## Protecting the key

- The server writes the prompts. A visitor supplies a question and code, never instructions, and both have size limits,
  so it is hard to use as a free way to reach Gemini.
- Other websites' pages are refused, by their `Origin`. A script can fake that, so a public copy also needs a limit for
  each visitor.
- Nothing is stored here, and Gemini is asked not to store it either.

- On the public site, a Vercel firewall rule allows each visitor (by IP address) 30 `POST`s to `/api/ask` in ten minutes.
  It counts them before our code runs.

To deploy: `npx vercel deploy --prod`. The project needs `GEMINI_API_KEY`; there is no build step.

## Carried over from the first version

The prompts, the model (`gemini-3.5-flash-lite`) and the checks were built and measured in
[the first version](https://github.com/usama-codes/throughline/tree/main/docs/decisions) (its 0007, 0008 and 0010).
Search by meaning was tried there and lost: 10 of 14, against 14 of 14 for picking from a list.
