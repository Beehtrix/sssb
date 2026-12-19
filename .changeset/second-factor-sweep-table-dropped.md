---
'@sssb/kit': patch
---

### Framework migration 0037 drops the second-factor sweep's table

**Kind.** migration

**Action.** none

**What changed.** `second_factor_sweep`, the progress of the second-factor sweep that this release removes, is
dropped by framework migration `0037_drop_second_factor_sweep`. Migration 0036, which created the table, stays in the
list, so a database that ran it still migrates. A fresh database creates the table in 0036 and drops it in 0037. The
table held no person's id. Your app's migrations (1001 and up) are not affected.
