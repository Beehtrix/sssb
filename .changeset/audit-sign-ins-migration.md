---
'@sssb/kit': patch
---

### Framework migration 0041 adds two partial indexes on the audit trail for its sign-in rows

**Kind.** migration

**Action.** none

**What changed.** Migration `0041_audit_sign_ins` adds `audit_events_sign_in_session_key`, a partial UNIQUE index on
`(tenant_id, org_id, (detail->>'session'))` for the verb `sign-in.succeeded`, which keeps a browser session to one row
per team, and `audit_events_sign_in_failed_idx` on `(tenant_id, credential_id, at)` for `sign-in.failed`, which the
refused tokens' rate limit reads. Both are built with a plain `CREATE INDEX` over a verb no row held before, so they
build at once. `app_user` keeps SELECT and INSERT on `audit_events` and nothing more.
