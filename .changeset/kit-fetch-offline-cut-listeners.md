---
'@sssb/kit': patch
---

### `kitFetch` fails fast offline, lets a slow read finish, and frees its abort listeners

**Kind.** none

**Action.** none

**What changed.** A read whose connection fails was ridden out like a waking database, so one made offline threw only
after about a minute, with the waking notice up. Now a read with no answer at all is asked again twice in a row at
most, after the back-off's 1 and 2 seconds when nothing was retried first, and not at all while the browser says it is
offline. A read cut at its attempt timeout
(32 seconds, past what a server function runs by default) was sent again with the same timeout. Under a raised
`params.server.timeoutSeconds`, a read the server would have answered was cut and repeated until the 70-second cap,
doing the server's work again each time. Each attempt after a cut may now run twice as long, within the cap. The
listener each attempt added to the caller's `signal` was left behind whenever the attempt was answered and then asked
again. None is added where the browser has `AbortSignal.any`; elsewhere only the answered attempt's stays, which ends
the body's download on the caller's abort.
