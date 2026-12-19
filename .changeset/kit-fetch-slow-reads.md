---
'@sssb/kit': minor
---

### `kitFetch` rides out a slow or failing read, not only a 503

**Kind.** scaffold

**Action.** optional

**What changed.** `kitFetch` and `useKitFetch` (`@sssb/kit/components/kit-fetch`) asked a read again only after a 503
`database-unavailable`, and showed `WakingNotice` only then. A first read after a database pause can instead hang inside
the server's own wait and then succeed, and gateways fail other ways. Now a read (a GET or HEAD, or a write marked
`{ repeatable: true }`) is asked again after a 503 `database-unavailable`, a 502, 504 or 408, a dropped connection, or
an attempt cut at 32 seconds, past the 30 a server function may run (`attemptTimeoutMs`, a new option of `kitFetch`
and `useKitFetch`), for up to 70 seconds in all. The notice
shows once a read has taken 3 seconds, whatever it is waiting on. A write not marked repeatable, or whose body is a stream, is sent
once and never cut, as before. A read whose connection keeps failing throws its last error.

**To adopt.** Nothing. A client of your own that retried gateway errors, timed out attempts, or showed a waking notice
for slow reads can call `useKitFetch()` instead.

**Now deletable.** A hand-rolled fetch wrapper that retries 502, 504, 408 and network failures, cuts each attempt with
an `AbortController` and a timer, or shows a "waking" notice after a few seconds of a slow read.
