---
'@sssb/kit': patch
---

### `kitFetch` refuses an `attemptTimeoutMs` that is no time

**Kind.** none

**Action.** none

**What changed.** An `attemptTimeoutMs` of `NaN`, zero or a negative number became a timer of no time, cutting every attempt of a read at once until the cap ran out. `kitFetch` now rejects such a call with a `RangeError` before it asks anything. A write sent once (not `repeatable`), which no attempt timeout applies to, is sent whatever the option says.
