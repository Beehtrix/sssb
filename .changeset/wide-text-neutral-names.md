---
'@sssb/tools': patch
---

### The secret scan's UTF-16 pass reads a file whatever its name

**Kind.** none

**Action.** none

**What changed.** `sssb check-gitleaks --range` reads text stored as UTF-16 or UTF-32 by writing what it pulls out to
scratch files that `gitleaks dir` reads. It named each after the path it came from, and `gitleaks dir` skips a file by
an archive's extension (`.zip`, `.tar`, `.gz`, `.7z` and the like) whatever the config says, so a secret in UTF-16 text
committed under such a name passed. Every scratch file now takes one neutral name, and a finding still names the
commit and path it came from.
