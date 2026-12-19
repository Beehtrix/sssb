---
'@sssb/eslint-plugin': patch
---

### `sssb/await-audit-list-check` passes React's `use` and a promise awaited later from a `const`

**Kind.** none

**Action.** none

**What changed.** The rule reported correct code that an adopter had no way to keep: `use(canReadAuditList(user))` in a sync server component, and the promise started early in a `const` and awaited later (`const p = canReadAuditList(user); …; return (await p) && other`, or `await Promise.all([p, other()])`). Both now pass: `use` when it is React's (imported from `react`), and the `const` when every read of it is awaited, returned or chained as a promise. A `const` read once as a value (`p ? … : …`), or never read, is still reported.
