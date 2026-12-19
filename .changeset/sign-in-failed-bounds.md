---
'@sssb/kit': patch
---

### A team's `sign-in.failed` rows are capped, and a long-dead or left token's refusals are not recorded

**Kind.** none

**Action.** none

**What changed.** A refused personal API token's `sign-in.failed` row was bounded only per token (one in 15 minutes),
and a person's dead tokens are kept until their erasure, so a holder of many could write rows into a team's trail
without an aggregate bound, after leaving the team too. Now a team takes at most 100 such rows in any 15 minutes, every
token's together, checked in the same insert (past it the server's log says so, at most once a minute, naming no team);
a token that stopped (was revoked, or expired) more than 7 days ago writes none; and a token revoked because its owner
left the team (revocation reason `standing` or `member-removed`) writes none, beyond the one `standing` row of the
refusal that found them gone. The caller's 401 is the same either way.
