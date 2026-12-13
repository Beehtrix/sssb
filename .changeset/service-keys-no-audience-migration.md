---
'@sssb/kit': minor
---

### A framework migration adds a column to the service keys

**Kind.** migration

**Action.** required

**What changed.** Framework migration `0031_service_key_no_audience` adds a nullable text column, `no_audience_reason`,
to `service_keys`. It is NULL on every key, which changes nothing, and the table's grants cover it: `app_user` may only
read it. The new server reads the column on every service caller's request, so until the database is migrated, every
service caller gets a 500. Nothing else does, and nobody is let in.

**To adopt.** Required for an app that machines call with a service token (`verifyServiceCaller`): run the migrator before
the new server takes any traffic. Other apps run it with the release as usual.
