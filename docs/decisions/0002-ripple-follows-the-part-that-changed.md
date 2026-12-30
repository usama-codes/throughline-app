# 0002: Ripple follows the part that changed

Date: 2026-12-30.

The old Ripple followed names. Changing `spent: ...` inside a list of budgets counted as changing the whole list, so it
named `budgets.length` and missed `row.spent`.

Now a change is a value and a **path** to the part that changed, such as `[any item] > spent`. Reading `row.limit` drops
the change and reading `row.spent` uses it. The path is carried through objects, lists, `map`, function calls, React
state and context, Convex and `fetch`, and through data saved in the database.

## Where it stops, on purpose

- **Choosing between two objects.** `big ? a : b` is named, but the parts of `a` and `b` are not followed, because every
  one would count as changed.
- **After the first use of stored data.** Saved data can be read anywhere, much later. The places that read it are named,
  marked "likely", and not followed further.
- **From the server to a form and back.** That needs someone to press save.
- **Calls that ignore the result.** If `f()` is called and nothing is done with what it gives, its callers are not
  affected.

## Result

Places found went from 48 to 68 of 72 on the first ten questions, and from 68 to 111 of 113 on seven written just before
the change. It still names more than the answers by hand do. See `evals/by-hand.md`.
