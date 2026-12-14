---
'@sssb/kit': patch
'@sssb/tools': patch
---

### The static demo's own security address keeps its way on, and the no-tours swap writes a portable id

**Kind.** none

**Action.** none

**What changed.** In the static demo, a person pending a second factor who asks for your own security page (the
address `routes.security` names) is sent to the shell's bare one as before, but that address is no longer kept as where
they were going, so once their session counts the security page no longer offers Continue to itself. With
`staticDemoConfig({ tours: false })`, the module id the swap hands Vite is written with forward slashes, as Vite writes
its own on every platform.
