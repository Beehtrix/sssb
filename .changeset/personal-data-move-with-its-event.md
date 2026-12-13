---
'@sssb/kit': patch
---

### A personal-data request moves only with its audit event

**Kind.** none

**Action.** none

**What changed.** Asking for an erasure or a copy, and pausing, resuming or cancelling an erasure, now write their audit
event in the transaction that makes the move. If the event cannot be written the move is not made, the call throws as
before, and the same call made again starts anew. Before, the request had already moved, and its event was missing until
a later run or move recorded it, or for good. `openPersonalDataRequest` and `transitionPersonalDataRequest`
(`@sssb/kit/db/personal-data`) take an optional last argument, work to run in the same transaction.
