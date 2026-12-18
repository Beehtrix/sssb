---
'@sssb/create': patch
'@sssb/tools': patch
---

### The starter's dashboard glue keeps a row added while the first page loads, once

**Kind.** scaffold

**Action.** optional

**What changed.** The starter's `src/app/[locale]/(protected)/dashboard/dashboard-glue.tsx` prepended a newly added
item to whatever the list held. If the person added one before the list's first page had landed, the list could show
it twice: the page was read after the insert and landed before the add's answer. Or the list could lose it: the page
was read before the insert, landed after the prepend, and replaced the list. The glue now remembers the rows added
on the page and puts back each one the first page lacks, once; it skips a prepend the list already holds; and "Show
older items" skips a row already shown. Two e2e specs in `tests/e2e/items.spec.ts` force each order with
`page.route`. `sssb remove-items` takes these out with the rest of the Items slice.

**To adopt.** In each glue you copied from the Items glue (a list that prepends what it just created), make the same
changes:

```tsx
function withAdded(page: Item[], added: Item[]): Item[] {
    const onPage = new Set(page.map((item) => item.id))
    return [...added.filter((item) => !onPage.has(item.id)), ...page]
}

// in the component
const added = useRef<Item[]>([])
// where the first page lands
setItems(withAdded(page.items, added.current))
// after the create answers
added.current = [item, ...added.current]
setItems((prev) => (prev.some((shown) => shown.id === item.id) ? prev : [item, ...prev]))
// where an older page is appended
setItems((previous) => {
    const shown = new Set(previous.map((item) => item.id))
    return [...previous, ...page.items.filter((item) => !shown.has(item.id))]
})
```

A list that reads the first page again after every change, and drops an answer for an older read, does not have the
race.
