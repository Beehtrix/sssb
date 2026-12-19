---
'@sssb/kit': patch
'@sssb/create': patch
---

### The simulated world ages audit rows out by the period your server seam declares

**Kind.** scaffold

**Action.** optional

**What changed.** `params.audit.retentionDays` reached only a deployment (`SssbApp` sets `AUDIT_RETENTION_DAYS` from it), so under `pnpm dev` the scheduled tick's daily purge never deleted anything, even with the Simulator's clock advanced past the period. The simulated world now reads the period from your server-only seam's `auditRetentionDays` when `AUDIT_RETENTION_DAYS` is unset, so advancing the clock ages audit rows out, as the deployment's tick would. A seam that exports none behaves as before, and real mode reads the variable alone.

**To adopt.** In `src/app-config/server.ts`, add `import { params } from '../../config/params'` and `export const auditRetentionDays = params.audit.retentionDays`, as the generated app does. A period is a whole number of days from 30 to 36500, or left undefined to keep the trail forever.
