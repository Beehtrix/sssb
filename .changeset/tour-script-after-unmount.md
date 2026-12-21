---
'@sssb/kit': patch
---

### A tour's script and a Simulator notice stop with the host that started them

**Kind.** none

**Action.** none

**What changed.** A tour step's script that was still running when its engine unmounted could record a miss after it.
On a torn-down test page, where `window` is gone, that write was an unhandled `ReferenceError`, which failed a unit run
whose tests had all passed. Now:

- A cancelled script reads the page no more and reports nothing, and a wait for the page to come to rest ends when
  the page is gone.
- The engine records no miss once it has unmounted, and one an engine idles (another mounts beside it) stops its
  script too.
- The Simulator's notices, on a server host and in the static demo, set nothing once their host or world has
  unmounted: neither a notice pushed after it, nor the timer that takes one down. Under StrictMode's rehearsed unmount
  in development, a notice still goes away when its time is up.
