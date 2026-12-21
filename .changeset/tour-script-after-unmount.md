---
'@sssb/kit': patch
---

### A tour's script and a Simulator notice stop with the host that started them

**Kind.** none

**Action.** none

**What changed.** A tour step's script that was still running when its engine unmounted could record a miss after it.
The engine's state was gone by then, and on a torn-down test page, where `window` is gone, that write was an unhandled
`ReferenceError` that failed a unit run whose tests had all passed. A cancelled script now reads the page no more and
reports nothing, and the engine records no miss once it has unmounted. The Simulator's notices, on a server host and in
the static demo, clear their timers when the host or the world unmounts, for the same reason.
