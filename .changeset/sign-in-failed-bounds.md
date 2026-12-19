---
'@sssb/kit': patch
---

### A team's `sign-in.failed` rows are capped, and a long-dead or left token's refusals are not recorded

**Kind.** none

**Action.** none

**What changed.** A refused personal API token's `sign-in.failed` row was bounded only per token (one in 15 minutes),
and a person's dead tokens are kept until their erasure, so a holder of many could write rows into a team's trail
without an aggregate bound, after leaving the team too. Now one person's tokens write about 20 such rows per team in
any 15 minutes, and a team takes about 500, every person's together. Both are checked in the same insert, without a
lock, so refusals written at the same instant can pass a cap by about their number. A `standing` row is never capped.
Past a cap, the server's log says so at most once a minute, naming the team by its id. Also,
a token that stopped (was revoked, or expired) more than 7 days ago writes none; and a token revoked because its owner
left the team (revocation reason `standing` or `member-removed`) writes none, beyond the one `standing` row of the
refusal that found them gone. The caller's 401 is the same either way.
