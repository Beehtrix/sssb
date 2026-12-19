---
'@sssb/kit': patch
---

### The contract runner says its embedded Postgres exited before it was ready, not "undefined"

**Kind.** none

**Action.** none

**What changed.** When the contract suite's embedded Postgres exits during its start, `embedded-postgres` rejects with no reason, and the error read `did not start (undefined)`. It now reads `did not start (it exited before it was ready)`, followed by the last of the server's log as before.
