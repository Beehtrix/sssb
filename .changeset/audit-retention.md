---
'@sssb/kit': patch
'@sssb/cdk': patch
---

### `params.audit.retentionDays`: the scheduled tick purges audit rows older than a period you set

**Kind.** operator

**Action.** optional

**What changed.** The audit trail was kept forever, and an app that had to keep it for a period purged it with a
database role of its own holding DELETE on `audit_events`. Set `params.audit.retentionDays` (a whole number of days
from 30 to 36,500), and `SssbApp` passes it to the server as `AUDIT_RETENTION_DAYS`; the scheduled tick then deletes the
rows older than that, last of its work, at most 1,000 per tenant per tick, through a database function only the
server's own connection may call (`app_user` cannot). Each team it purged gets an `audit.purged` row ("Audit retention
deleted audit entries older than the retention period"), and a tick that deleted anything logs
`SSSB audit retention: purged deleted=… tenants=… retentionDays=… more=…`, whose terms `@sssb/kit/core/log-terms`
exports as the record line `auditPurged` (`RECORD_LINE_TERMS`, `recordLine`), from which `SssbApp` builds no alarm.
The tick's answer says what it did (`auditRetention`), and `TickBudget` takes `maxAuditRetention` and
`auditRetentionWindowMs`. Every row goes at the same age, an erasure's and a person's copy's included; the erasure log,
the personal-data requests and the agreement acceptances are not touched. Left undefined, nothing changes.

**To adopt.** Add `audit: { retentionDays: undefined as number | undefined }` to `config/params.ts` (the starter
has it), and set the number for a deployment that keeps its trail for a period. A deployment not built by `SssbApp`
sets `AUDIT_RETENTION_DAYS` itself; a value outside the bounds purges nothing and logs an error on every tick.

**Now deletable.** A database role of the app's own with DELETE on `audit_events`, the migration that grants it, a
scheduled purge of the trail, and the contract test that proved it.
