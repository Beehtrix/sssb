---
'@sssb/kit': patch
'@sssb/tools': patch
---

### An agreement's heading is read in linear time, and `sssb check-gitleaks`'s canary is uniform

**Kind.** none

**Action.** none

**What changed.** `AgreementBody` (the agreement gate's body) read a block that starts with `#` with a pattern whose
time grew with the square of the white space after the `#` when the block did not end where a heading ends: a body
holding 100,000 tabs there took about 15 seconds to render. It now reads every block in linear time, and renders the
same headings and paragraphs as before. `sssb check-gitleaks` makes its canary from characters drawn uniformly, where a
byte taken modulo 62 favoured eight of them.
