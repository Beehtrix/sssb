---
'@sssb/kit': patch
---

### Framework migration 0038 adds the audit purge's function and an index on the trail

**Kind.** migration

**Action.** none

**What changed.** Migration `0038_audit_retention` adds `sssb_purge_audit_events`, the `SECURITY DEFINER` function the
scheduled tick's audit purge calls, with EXECUTE revoked from PUBLIC and granted to no role, and the index
`audit_events_tenant_at_idx` on `(tenant_id, at, id)`, built with a plain `CREATE INDEX`, so writes to `audit_events`
wait while it builds. It changes nothing until a deployment sets `params.audit.retentionDays`.
