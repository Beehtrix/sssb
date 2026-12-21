---
'@sssb/tools': patch
---

### `sssb check-gitleaks --range` reads a history of any size

**Kind.** none

**Action.** none

**What changed.** The wide-text pass read the scan's whole diff into one buffer, capped at 4 GiB, before parsing it,
so a large enough history would fail the scan. It now reads the diff as git writes it, a line at a time. On SSSB's own history its peak
memory fell by half or more (from about 630 MB).
