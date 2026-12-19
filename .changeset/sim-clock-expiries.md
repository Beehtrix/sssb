---
'@sssb/kit': patch
---

### The world clock expires tokens, logins and codes in the simulated world

**Kind.** none

**Action.** none

**What changed.** In `pnpm dev` the Simulator's world clock now reaches every expiry the kit judges: advancing it past a personal API token's, a device login's or a command-line login code's expiry refuses each, as production's clock would after the wait, where it used to expire nothing (the static demo already did). Real mode is unchanged: every expiry is still Postgres's `now()`. Column defaults (`created_at DEFAULT now()`) and SQL functions stay on real time. If your own code sets an expiry it passes to `issuePersonalToken`, take its starting instant from `db.now?.() ?? new Date()` and not from `Date.now()`: after the world is advanced a day, `Date.now() + 1 hour` is already in the past and the call is refused with `invalid-expiry`.
