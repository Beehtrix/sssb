---
'@sssb/kit': patch
---

### `kitFetch` fails fast offline, lets a slow read finish, and frees its abort listeners

**Kind.** seam

**Action.** optional

**What changed.** A read whose connection fails was ridden out like a waking database, so one made offline threw only
after about a minute, with the waking notice up. Now a read with no answer at all is asked again twice in a row at
most, after the back-off's 1 and 2 seconds when nothing was retried first, and not at all while the browser says it is
offline. A read cut at its attempt timeout
(32 seconds, past what a server function runs by default) was sent again with the same timeout. Under a raised
`params.server.timeoutSeconds`, a read the server would have answered was cut and repeated until the 70-second cap,
doing the server's work again each time. Each attempt after a cut may now run twice as long, within what is left of the
cap: the second gets about 37 seconds, so a read the server takes longer than that to answer is still cut twice, and
throws. The
listener each attempt added to the caller's `signal` was left behind whenever the attempt was answered and then asked
again. None is added where the browser has `AbortSignal.any`; elsewhere only the answered attempt's stays, which ends
the body's download on the caller's abort.

**To adopt.** Nothing, unless a caller relied on a read riding out a lost connection: one that fails three times in a
row now throws after about 3 seconds (at once offline), where it was asked again for up to 70. Catch the error where the
call is made and offer the person a retry, as for any failed `fetch`.
