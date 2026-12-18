---
'@sssb/kit': patch
'@sssb/create': patch
---

### The guide states three rules an agent had to guess

**Kind.** none

**Action.** none

**What changed.** The app guide's topics now say: in `personal-data`, what an erasure does to a row that names two
people (each `match` column in `erase` is rewritten only where it names the person, any other `erase` column on every
matched row, and `rows: 'delete'` deletes every matched row); in `data`, that the keyset's order column is a NOT NULL
`timestamptz`, so a list in the order of a date of your own keeps a `timestamptz` column for it; in `authorization`, that a
person a request names for a record (an assignee) must be a member of the session's team with standing, checked after
`authorize`. `/sssb:new-notification-kind` says the last too. Run `pnpm exec sssb guide` after upgrading.
