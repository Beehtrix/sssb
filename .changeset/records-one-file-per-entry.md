---
'@sssb/create': patch
'@sssb/tools': patch
---

### The doc steward writes a decision or a build note where the repository keeps them

**Kind.** none

**Action.** none

**What changed.** The `sssb:doc-steward` agent of SSSB's Claude Code plugin proposed a decision-log entry and a build
note as additions to one log each. It now writes each as a dated file of its own where a repository keeps its records
that way, and never appends to a log the repository has frozen; a repository that keeps one log is served as before.
SSSB's own records moved to one file per entry (`docs/decisions/`, `docs/build-notes/`), and the doc-path gate's
documented exemptions (`@sssb/tools/doc-paths`) name them.
