# 0006: Follow Next.js server actions

Date: 2026-12-30.

A server action is a function marked `"use server"`. The browser calls it like any other function, and Next.js turns that
call into a request. Two things have to be worked out: which calls are requests, and which action a call runs.

## Which calls are requests

| Option | For | Against |
| --- | --- | --- |
| Every call to an action | One line | Wrong when server code calls it: then it is a plain function call |
| Ask what kind of component each call is in | Exact | A shared hook or helper is in no component |
| **Whether the file runs in the browser** | Follows the rule Next.js uses | A helper used on both sides counts as browser code |

**Chosen:** a file runs in the browser if it says `"use client"` or is imported by one that does. A form's `action={save}`
is always a request.

## Which action a call runs

Few repos write `save(data)`. Most write `const { execute } = useAction(save)` and later `execute(data)`. The hook is
shared, so its own code says only `action(input)`.

Throughline remembers what each function was given where it was made. `execute` comes with "`action` is `save`", so the
same hook leads to a different action on each screen. Ripple uses this too: a result goes back to the screen that asked,
not to every screen that uses the hook.

This handles a repo's own hooks and wrappers without knowing their names. React's `useActionState` and the
next-safe-action library are not in the repo, so what they do is written down in `trace.mjs` and `ripple.mjs`. For
next-safe-action, the checks a client runs first (`client.use(...)`) are part of the trace.

## Checked against

The answers for three repos were committed before this was written:

| | Before | First run | Now |
| --- | --- | --- | --- |
| Places that run an action | not supported | 63 of 63 | 63 of 63 |
| Trace steps | 5 of 52 | 52 of 52 | 52 of 52 |
| Ripple places | 17 of 31 | 17 of 31 | 30 of 31 |

Trace needed no fixes. Ripple did, so its score is not a first try. The missed place is a line that only takes a value out
of an object, which Ripple passes through without listing.

## Also fixed

- **Pages were blamed for clicks.** Dub's "forgot password" page was listed as deleting and adding tokens when it opened.
  The hook's setup was taken for the call.
- **One ripple could change the next.** Whether a value had come from the server was remembered between questions.
