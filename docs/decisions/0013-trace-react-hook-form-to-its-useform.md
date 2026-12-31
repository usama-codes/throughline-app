# 0013: Trace every React Hook Form call back to its own `useForm()`

Date: 2026-12-31.

With React Hook Form, `register("title")` in one file, `errors.title` in another and `data.title` in the function given
to `handleSubmit` are the same field, joined only by a name in quotes. No `<form>` or `FormData` is involved, so the work in
[0012](0012-join-forms-to-their-handler.md) does not see it.

| Option                                     | For                                                | Against                                                                 |
| ------------------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------- |
| Match the names as text                    | A few lines                                        | Every form with an `email` would look like the same one                 |
| **Trace each call to its own `useForm()`** | Two forms with the same field names are kept apart | The form has to be followed through props, hooks and context            |
| Use the types that React Hook Form gives   | TypeScript does the work                           | Repos are read without their libraries installed, so there are no types |

**Chosen:** the second, in `throughline/hook-form.mjs`.

- **Which form:** `register`, `watch`, `control`, `errors` and the rest are followed back through names, props, our own hooks,
  `useFormContext()` and contexts the app made itself, until a `useForm()` that is imported from React Hook Form.
- **Which name:** a shared `<Input id="email" register={register} />` is read once for each place that uses it, so each name
  stays with its own form.
- **Lists:** `items.${index}.price` is the price of any row.
- **Putting values in:** `defaultValues`, `values`, `reset`, `setValue`, `field.onChange` and the rows of `useFieldArray`.
- **Rules:** a line of a Zod schema reaches its own field, in the form and where the server checks it.
- **From the server:** what is loaded into a form stops at its inputs. Going back takes someone pressing save.

Two things were missing in Ripple for every kind of code, and were added: a value given to a state setter that came in as a
prop (`<Search onSearch={setTerm} />`), and the Zod rules.

## Checked against

The answers for five repos were committed before the engine work.

|                                         | Before    | Now                    |
| --------------------------------------- | --------- | ---------------------- |
| Fields joined to each line that gets it | 0 of 129  | 129 of 129, 0 invented |
| Ripple places                           | 18 of 119 | 112 of 119, 328 extra  |

The first version already had the 129, but 93 of the 119. The seven that are missed only pass the whole object on, as in
`const body = schema.parse(json);`, which Ripple leaves out on purpose. Most extras are the shared `ui/form.tsx` that shadcn
adds, and what is loaded again after saving.

Older answers: none was lost. A form is now a way through, so some lists are longer: a saved post reaches the editor it is
opened in, and that editor's toolbar.

**Repos it was not tuned on:** there is no hand-written answer for these, so the result is set against a text search for
quoted names and for lines that get one, in fifteen repos.

|                                   | First run  | After fixes |
| --------------------------------- | ---------- | ----------- |
| Names that are joined to a reader | 380 of 432 | 769 of 803  |
| Lines that get a field            | 348 of 387 | 468 of 496  |

The first run is for fourteen of them: on the fifteenth, documenso, it crashed. What it showed, all fixed:

- A component that shows itself sent the search for its form round in circles (documenso).
- `index` in `rows.map((row, index) => ...)` has no type without the libraries, so `items.${index}.name` was not a name.
- `useFormState({ control })`, a form in a context of the app's own, and a renamed `setValue` were not followed (Dub).
- The list of joins named `errors.rows[i].price` as reading other parts of a row. Of 60 joins read afterwards, none was wrong.

Many of those left have nothing to join: names in commented-out code, a box to type "delete" in that only a rule checks, and
values that no input fills in. The others are under "Not covered".

## Not covered

- Names that come from a list or are worked out while running, such as `actions.${i}.${field.name}`.
- The second function given to `handleSubmit`, which gets the errors.
- `setError`, `trigger` and `dirtyFields`.
- The shared `<FormMessage />` finds its error through a context. It is named, but as every field's, not one field's.
- Some forms shared far down the page: ten fields in documenso's canvas toolbar are not joined to theirs.
- Forms of other libraries, such as Mantine, Formik and TanStack Form.
