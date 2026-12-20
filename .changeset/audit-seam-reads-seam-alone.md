---
'@sssb/kit': patch
---

### The audit-seam check reads most seams without loading the app, and the device-login proof never straddles a rate window

**Kind.** none

**Action.** none

**What changed.** The conformance suite's `audit-seam` check now reads `AppAuditAction` from the seam file alone when
that file decides the type itself (a union of literals, a `const` list, an alias of its own), rather than loading
every module the seam imports, which under a coverage run could take long enough to fail the check's timeout. A type
that reaches past the file (an import, a global, an interface another module adds to) is read from the app's program
as before. The RLS proof of the device login's rate windows runs its sequence again when a run crossed a window's
edge, so it no longer fails when the clock turns a window mid-run.
