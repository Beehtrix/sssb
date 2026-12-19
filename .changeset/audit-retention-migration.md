---
'@sssb/kit': minor
---

### Framework migration 0038 adds the audit purge's function and an index on the trail

**Kind.** migration

**Action.** required

**What changed.** Migration `0038_audit_retention` adds `sssb_purge_audit_events`, the `SECURITY DEFINER` function the
scheduled tick's audit purge calls, with EXECUTE revoked from PUBLIC and granted to no role, and the index
`audit_events_tenant_at_idx` on `(tenant_id, at, id)`, built with a plain `CREATE INDEX` over the whole of
`audit_events`, so every write to the trail (every audited change) waits while it builds. It changes nothing until a
deployment sets `params.audit.retentionDays`.

**To adopt.** On a deployment with a large trail, run the upgrade's migrator at a quiet time. Required only of an app
that created an index named `audit_events_tenant_at_idx`, or a function `sssb_purge_audit_events(timestamptz, integer)`
(one of that name with other arguments is a separate function, and fails nothing), of its own: 0038 fails on it, so
drop or rename yours in a release still on 0.34, deployed before you upgrade.
