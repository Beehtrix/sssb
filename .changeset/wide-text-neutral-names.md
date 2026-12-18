---
'@sssb/tools': patch
---

### The secret scan's UTF-16 pass reads a file whatever its name

**Kind.** none

**Action.** none

**What changed.** `sssb check-gitleaks --range` reads text stored as UTF-16 or UTF-32 by writing what it pulls out to
scratch files that `gitleaks dir` reads. It named each after the path it came from, and `gitleaks dir` skips a file by
an archive's extension (`.zip`, `.tar`, `.gz`, `.7z` and the like) whatever the config says, so a secret in UTF-16 text
committed under such a name passed. Each entry is now also written under one neutral name, beside its own path (which a few of gitleaks'
default rules read: one for Terraform files, one for Kubernetes YAML, one for NuGet's config, one for PHP), and a
finding of either copy counts, said once, naming the commit and path it came from.
