---
'@sssb/kit': minor
---

### The real-mode security page takes `continueTo`, `headingId` and the layout keys

**Kind.** seam

**Action.** optional

**What changed.** `RealPendingSecurityScreen` (`@sssb/kit/adapters/real/pending-security-screen`) takes `continueTo`, a
path on your origin for a person who is signed in: the screen offers it as Continue, as it does to a pending person
whose session now counts. `SecurityScreen` already took it (the screens' changeset). The wrapper also takes
`headingId`, `embedded`, `bare`, `classNames` and `styles`, which it hands to the screen, and `RealSecurityScreen`
(`@sssb/kit/adapters/real/security-form`) takes every prop of `SecurityScreen` but `client`, so a real-mode page can
embed the screen in your frame and head it with your own heading. Nothing changes unless you pass one.

**To adopt.** Nothing, unless your layout frames the security page for a signed-in person (the starter's does now: see
its own changeset). Then, on that page, check `returnTo` with `sameOriginPath` (`@sssb/kit/core/same-origin-path`) and
pass the path to the screen as `continueTo`, in simulated mode (`SecurityScreen`) and in real mode
(`RealPendingSecurityScreen`). Pass `headingId` where your page heads itself.

**Now deletable.** A wrapper that reads the security page's `returnTo` into your own continue link.
