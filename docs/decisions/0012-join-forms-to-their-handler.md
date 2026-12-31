# 0012: Join each form to the code that receives it

Date: 2026-12-31.

A form and the code that saves it share no variable. The page says `<input name="title" />`, the server says
`formData.get("title")`, and only the browser joins the two. So Ripple on the input found nothing on the server.

| Option                                              | For                                                | Against                                                               |
| --------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------- |
| Match the names as text across the repo             | A few lines                                        | Every form with a `title` or an `email` would look like the same one  |
| **Join each form to its handler, then match names** | Two forms with the same field names are kept apart | Names and handlers have to be found through the repo's own components |
| Run the app and record what is sent                 | Exact                                              | Needs a working app, with its accounts and keys                       |

**Chosen:** the second, in `throughline/forms.mjs`.

- **Which fields:** everything with a `name` inside the `<form>`, down through our own components. In
  `<FormInput id="title" />` the name is only known once `name={id}` is filled in.
- **Which code:** the `action`, the `new FormData(...)` in `onSubmit`, or the route in `action="/api/..."`.
- **A shared form component** is a form of its own at each place that uses it.
- **`form.append("file", ...)`** counts as a field too, and is followed to the route the form is sent to.
- **Reading:** `get`, `getAll`, `has`, `Object.fromEntries`, and own helpers such as `field(form, "email")`.

A change follows one field, so changing `title` does not name what happens to `text`.

## Checked against

The answers for five repos were committed before this was written.

|                                          | Before  | Now                  |
| ---------------------------------------- | ------- | -------------------- |
| Fields joined to each line that reads it | 0 of 74 | 74 of 74, 0 invented |
| Ripple places                            | 0 of 76 | 69 of 76, 265 extra  |

The first version found 61 of the 74 and invented 3; the rest came from fixes made on these same repos. Six of the seven
missed places only take a field out of an object, as in `const { title } = data;`, which Ripple leaves out on purpose. The
seventh is stored data read through a Prisma `include`. 180 of the extras are in ecommerce-template.

**Repos it was not tuned on:** there is no hand-written answer for these, so the result is set against a text search for lines
that read a form. In eleven repos that search found 57 lines, and the first version joined 39 of them. Two causes were
fixed, and it now joins 47:

- A component that is only `<form {...props} />` hid the inputs written inside it (openstatus, 3 of 9, now 9 of 9).
- A route that is handed its request in an object, `({ req }) =>`, was not seen to read it (Dub).

Of the ten that are left, seven are sent by something outside the repo, such as Slack or a sign-in provider. The other
three are Remix routes in documenso. openstatus is too big to open whole, so only its apps with forms were used.

## Not covered

- React Hook Form, which has [its own decision](0013-trace-react-hook-form-to-its-useform.md).
- Names worked out while running, such as `form.append(key, value)` or a name with a number in it.
- `new FormData(...)` made in another function than the one that runs on submit.
- Inputs outside the form that point to it with `form="id"`.
- Remix routes.
- A loop that picks fields by name is named, but not followed.
- What `safeParse` gives back is taken as a whole: changing one field also names where the errors of the others are shown.
