---
'@sssb/kit': patch
---

### The replay after a backup restore reopens erasures in batches

**Kind.** none

**Action.** none

**What changed.** The replay of the erasure log after a backup restore now reopens its common case in batches of 25:
erasures whose request the restored database lost, and whose person its scan found by id. Each batch is one
transaction, one statement for the requests and one for their events, where each entry took about three transactions
before. Every other case is still replayed one entry at a time, as before. The scheduled tick's default bound on the
replay rises from 100 entries to 1,000 (`maxErasureReplay`), since its one-to-two-second window now bounds it first. On
local Postgres, a million rows and a thousand entries now replay in 5 one-second ticks, down from 34: 4 for the scan,
then all thousand entries in one.
`@sssb/kit/db/audit` gains `recordAuditEventsIn`, `recordAuditEventIn` for several events in one statement.
