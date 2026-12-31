# 0011: Look up a passed-in function where the component is used

Date: 2026-12-31.

A delete button does not know what it deletes. It calls `onDelete()`, and the page that shows it decides what that is.
Until now Trace stopped there: "onDelete is passed in, so what it runs is not known here".

| Option                                        | For                                         | Against                                                      |
| --------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| Match the prop's name as text                 | A few lines                                 | Every `onClose` in the repo would look like the same one     |
| **Look up every place the component is used** | Finds the real function, through any rename | Needs an index of all uses, and care not to mix up the pages |
| Run the app and record the calls              | Exact                                       | Needs a working app, with its accounts and keys              |

**Chosen:** the second. `throughline/uses.mjs` lists where each component is shown and each function is called. It is
only built when a trace needs it.

- **Coming from a page,** a component is followed with what that page gives it, so opening `/reservations` shows only the
  query for reservations.
- **Starting inside the component,** every place that uses it is looked up. One function: it is followed. Several: each is
  a step that says "used in GoalsPage". More than eight: one gap, since a list of every use of a button says nothing.
- **Handed on:** when a place only passes on its own prop, the places that use that one are looked up in turn.
- **Known to be nothing:** a React setter or a library's function reaches no code of ours, so there is no step and no gap.
- **Gap:** when what is given cannot be read, Trace still says so.

Ripple already looked one level up. It now uses the same lookup.

## Checked against

The answers for four repos were committed before this was written.

|                                                | Before   | Now                    |
| ---------------------------------------------- | -------- | ---------------------- |
| Calls joined to the function that can be there | 0 of 127 | 117 of 127, 0 invented |
| Trace steps                                    | 10 of 81 | 81 of 81, 47 extra     |
| Ripple places                                  | 31 of 32 | 31 of 32, 259 extra    |

All ten missed calls are in airbnb-clone, and have one cause: its `Modal` adds a prop to its children with
`cloneElement`. The answers leave out `lib/` and the word lookup `t(...)`; the tool also names those.

It also finds the three steps [0005](0005-link-packages-in-memory.md) missed.

**Repos it had not seen:** Chirp, uxie, quenti, ecommerce-template, next16-team-chat, morphic, umami and documenso. There is
no hand-written answer for these, so two things were checked.

- **Is there an answer?** They have 783 calls to a prop named like `onSave` or `handleSave`. On the first run 757 had an
  answer, 15 had more than eight, and 11 kept a gap.
- **Is it right?** On the first run, 5 of 58 answers picked at random were wrong. All five took the picking function in
  Zustand's `useStore((s) => s.save)` for the one that runs. After that was fixed, 36 new ones, some from other repos,
  all read as right.

## Not covered

- Props added with `cloneElement`.
- A function that a library hands to a callback, such as `onChange` from React Hook Form's `render`. It stays a gap.
- A passed-in function that is itself given to a timer or a list, as in `setTimeout(onClose)`, when a trace starts inside
  the component.
- In a monorepo, a shared component is only joined to the apps it is opened with.
