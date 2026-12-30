# Answers written by hand

These are what Ripple and Trace are scored against. Write new ones from the code in your
editor, **before** looking at Throughline, or the score means nothing.

Read this exact version of the code, because line numbers move:
`~/.throughline/repos/raqam-ai` (091721c) and `~/.throughline/repos/lost-and-found-app`.

## Example trace (not scored)

**Repo:** raqam-ai
**Question:** What happens when a user deletes a budget category?

1. `app/(clerk)/(app)/budgets/page.tsx:599` the Delete button calls `handleDeleteCategory`
2. `app/(clerk)/(app)/budgets/page.tsx:176` which calls `deleteBudgetCategory`
3. `hooks/useBudgets.ts:138` which calls the server: `budgets.deleteCategory`
4. `convex/auth.ts:47` the server reads `users`, to know who is asking
5. `convex/budgets.ts:201` reads `budgetCategories`, to check it belongs to them
6. `convex/budgets.ts:208` deletes from `budgetCategories`

## Example ripple (not scored)

**Repo:** raqam-ai
**Line:** `hooks/useBudgets.ts:97`, `spent: bc.spent`
**Change:** `spent` becomes wrong, or is renamed

Directly, code that reads `spent`:
- `app/(clerk)/(app)/budgets/page.tsx:85` adds it into `totalSpent`
- `app/(clerk)/(app)/budgets/page.tsx:325` the bar for each category
- `app/(clerk)/(app)/dashboard/page.tsx:319` the bars on the dashboard
- `app/(clerk)/(app)/transactions/page.tsx:215` adds it into `projectedSpent`
- `components/dashboard/AskRaqam.tsx:40` and `:41` choose the most stretched budget

Indirectly, code that uses those results:
- `app/(clerk)/(app)/budgets/page.tsx:87`, `:194`, `:293`, `:297` through `totalSpent`
- `app/(clerk)/(app)/transactions/page.tsx:216`, `:217`, `:224`, `:230` through `projectedSpent`
- `components/dashboard/AskRaqam.tsx:43` the suggestion for that budget

## The scored answers

They are in [by_hand.json](by_hand.json): 10 traces and 10 ripples, five of each from both repos.

- **Who wrote them:** an AI assistant (Claude), by reading the code and searching its text, at the repo owner's
  request. It had helped build Throughline and had seen the actions list of raqam-ai before, so they are not an
  outsider's answers. A person should still check them.
- **Order:** they were committed before Throughline was run on any of these questions.
- **Ripple lines** were drawn at random (seed 20261230) from server and shared code. The first five in each repo that
  are not a plain schema line such as `type: String` were used.
- `may` lists steps that are true but not needed, such as the function in between or an undo after an error.
