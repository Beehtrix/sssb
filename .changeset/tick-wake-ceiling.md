---
'@sssb/kit': patch
---

### The scheduled tick no longer spends its whole time limit waiting on a database that does not answer

**Kind.** none

**Action.** none

**What changed.** The tick gives up on its first database call at its last start, which a raised
`params.server.timeoutSeconds` moves later with its windows: under a 180-second limit it waited up to 168 seconds on
a database that never answered. It now gives up after 30 seconds at most, then answers its 503, with nothing run, for
the scheduler to try again. On the RDS Data API transport a `DATABASE_RESUME_BUDGET_MS` raised past 25 seconds
moves that ceiling to the budget plus 5 seconds, so a slow resume the deployment allowed for is still waited out. A paused database's resume takes 12 to 14 seconds. Under the default 30-second limit
nothing changes: the tick still gives up at 18 seconds.
