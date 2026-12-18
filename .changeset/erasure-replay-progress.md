---
'@sssb/kit': minor
---

### The replay after a backup restore keeps its progress between ticks

**Kind.** migration

**Action.** required

**What changed.** Framework migration `0034_personal_data_replay_progress` adds two tenant tables,
`personal_data_replay_scans` and `personal_data_replay_targets`, where the replay of the erasure log after a backup
restore keeps how far it got. Before, a tenant whose values took longer to read than one tick's window started again
from the beginning on every tick, and its replay never finished. Each tick now goes on from where the last one stopped.
The scan also reads a table whose primary key is `id` by its id, all of the table's person columns in one pass, so its
time grows in step with the table's rows. Before, it sorted each column's values again for every page. The tables hold
nothing in the clear: what the scan matched, and where it stopped, are sealed under a key derived from
`ERASURE_LOG_KEY`.

**To adopt.** Run the migrator with the release. The migration changes no row and needs nothing before the new server.
An inventory table whose primary key is not `id` alone is still read by its values, which is slow on a large table. Give such a table
an `id` primary key, as the generated app's `1001_items.ts` has.
