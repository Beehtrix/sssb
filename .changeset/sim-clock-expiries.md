---
'@sssb/kit': patch
---

### The world clock expires tokens, logins and codes in the simulated world

**Kind.** none

**Action.** none

**What changed.** In `pnpm dev` the Simulator's world clock now reaches the expiries the kit judges in the database: advancing it past a personal API token's, a device login's or a command-line login code's expiry refuses each, as production's clock would after the wait, where it used to expire nothing (the static demo already did). Real mode is unchanged: every expiry is still Postgres's `now()`. Column defaults (`created_at DEFAULT now()`) and SQL functions stay on real time, and so do a simulated download link's and an upload target's expiry, the session cookie's 7 days and the session's second-factor stamps, which the server judges on its own clock: advancing the world does not expire them. An expiry your own code passes to `issuePersonalToken` is judged on the world clock as well, so one computed from `Date.now()` is refused with `invalid-expiry` once the world has been advanced past it; `db.now?.() ?? new Date()` gives the world's instant (the app guide's clock bullet).
