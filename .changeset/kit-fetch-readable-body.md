---
'@sssb/kit': patch
---

### `kitFetch` answers a retried read's response with its body still readable

**Kind.** none

**Action.** none

**What changed.** When a read was asked again and the call then ran out of time before another attempt (a wait that
woke too near the 70-second cap), `kitFetch` answered the last response after it had already cancelled that response's
body, so the caller's `res.json()` threw. A retried response's body is now let go only once a newer response replaces
it or the call ends with another outcome (an abort during the wait, say); the response the call answers is the
caller's to read.
