---
'@sssb/kit': patch
---

### The personal tokens section labels a token revoked after a restore or for a missing second factor

**Kind.** none

**Action.** none

**What changed.** A token revoked because a database restore was detected (`restore`) or because it was made without a second factor the deployment now requires (`second-factor`) showed its raw catalog key on the profile (`personalTokens.revokedReason.second-factor`). Both reasons now have a label in English and Spanish.
