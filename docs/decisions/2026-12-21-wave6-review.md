# What the wave-6 whole-branch review left as it is

2026-12-21 · `fix/wave6-review-notes` · safeinsights/sssb#1124, safeinsights/sssb#1115

The whole-branch review of `int-p2-wave6` before its release found no HIGH finding. Its fixes are in this branch (the
docs) and `fix/wave6-review-code`. These are the findings it decided to leave, and why:

1. **A trade at the token cap and the person's erasure can deadlock, and Postgres breaks it.** Under
   `onCap: 'revoke-least-recently-used'`, a command-line or device-login trade spends its code, then updates the
   person's tokens past the cap; the erasure deletes the person's tokens, then their codes. When both run at once for
   one person, one is aborted with `40P01` after `deadlock_timeout`: the trade answers 500 and the person trades again
   (the code was not spent, since its transaction rolled back), or the erasure's step fails and the next tick retries
   it. No row is left wrong either way, and it needs a person erased while they are trading a login at the cap, so it is
   left as an accepted, self-healing abort rather than a lock order imposed on the eraser. The revoke-in-flight
   decision's lock-order note (2026-12-20) argues a mint against an app's own transaction; this is the mint against the
   eraser.
2. **Member removal's revocation does not take the per-person lock** (safeinsights/sssb#1159). The token verifier
   refuses a removed member's token at its first use and revokes it, so nothing acts with a token a racing trade mints;
   making the two revocations alike is a follow-up.
3. **The `webhook-endpoints` check reads routes, not Server Actions, and POSTs only.** A registration made another way
   is not seen; the check's header says so, and an app in that case opts the check out with its reason. Under a fixed
   org source SSSB's endpoint handlers admit no one, so such an app registers through a route of its own or opts out:
   the vendors-and-environment topic, the check's failure message and `/sssb:new-webhook-event` now say so.
4. **The showcase's static demo is 17,810 bytes under its budget** (1,242,190 of 1,260,000 at this head, the gate's
   low-headroom warning on). Raising a budget is the maintainer's call, so the review only reports it.
