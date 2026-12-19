---
'@sssb/kit': minor
'@sssb/cdk': minor
'@sssb/create': minor
---

### `params.audit.retentionDays`: the scheduled tick purges audit rows older than a period you set

**Kind.** operator

**Action.** required

**What changed.** The audit trail was kept forever, and an app that had to keep it for a period purged it with a
database role of its own holding DELETE on `audit_events`. Set `params.audit.retentionDays` (a whole number of days
from 30 to 36,500), and `SssbApp` passes it to the server as `AUDIT_RETENTION_DAYS`; the scheduled tick then deletes the
rows written before the start of the UTC day that many days ago, last of its work, at most 1,000 per tenant per tick,
through a database function only the server's own connection may call (`app_user` cannot). Each team where it purged
anything but its own earlier markers gets an `audit.purged` row ("Audit retention: deleted audit entries older than the
retention period"), and a tick that deleted anything logs
`SSSB audit retention: purged deleted=… tenants=… retentionDays=… more=…`, whose terms `@sssb/kit/core/log-terms`
exports as the record line `auditPurged` (`RECORD_LINE_TERMS`, `recordLine`), from which `SssbApp` builds no alarm.
The tick's answer says what it did (`auditRetention`), and `TickBudget` takes `maxAuditRetention` and
`auditRetentionWindowMs`. An erasure's rows and a person's copy's go at the same age as the rest, but not while their
request is open or has a run due, since SSSB reads them as the request's state; the erasure log, the personal-data
requests and the agreement acceptances are not touched. Left undefined, nothing changes.

**To adopt.** `audit` is now a group of `params` that `SssbApp` reads, and it refuses any key in it but
`retentionDays` at synth (`SssbApp: params.audit has no <key> (it takes retentionDays)`): an app that kept settings of
its own under `params.audit` moves them to a group of another name before it upgrades. Add
`audit: { retentionDays: undefined as number | undefined }` to `apps/<app>/config/params.ts` (the starter has it, so an
app `@sssb/create` generates has it too), and set the number for a deployment that keeps its trail for a period. A deployment not built by `SssbApp`
sets `AUDIT_RETENTION_DAYS` itself; a value outside the bounds purges nothing and logs an error on every tick.

**Now deletable.** A database role of the app's own with DELETE on `audit_events`, the migration that grants it, a
scheduled purge of the trail, and the contract test that proved it.
