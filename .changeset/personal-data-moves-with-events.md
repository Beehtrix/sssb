---
'@sssb/kit': patch
---

### An export's end and the replay's reopening commit with their events; the conformance suite refuses a nested transaction

**Kind.** none

**Action.** none

**What changed.** An export moved to `cancelled` or `expired` (by its own run, or by an erasure dropping the person's
exports) now commits in one transaction with its `personal-data.export-cancelled` or `-export-expired` event, and the
replay after a backup restore reopens an erasure together with its `-requested` event. An event that cannot be written
leaves the move unmade, for a later run, instead of a trail that names the wrong person or cause. The conformance
suite's `personal-data` check now refuses a transaction an app's `erase` or `precheck` hook opens inside another, with
the simulated database's message, and its failure line says what the hook threw. Such a hook used to wait on the one
connection until the test timed out: a suite that timed out now fails at once and says why; none that passed fails.
