---
'@sssb/kit': patch
---

### A static demo no longer carries the actor-log bus's frame transport

**Kind.** none

**Action.** none

**What changed.** The part of the actor-log bus that listens to actors' frames and posts the tour's hold to them moved
into a module of its own, which the server's Simulator host installs. A static demo mounts its actors inline and has no
frames, so its single file no longer carries that code: about 1.4 KB of SSSB's showcase demo, which runs tours. Tours and
their actor cards behave as before on both hosts.
