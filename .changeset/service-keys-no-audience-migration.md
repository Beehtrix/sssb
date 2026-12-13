---
'@sssb/kit': patch
---

### A framework migration adds a column to the service keys

**Kind.** migration

**Action.** none

**What changed.** Framework migration `0031_service_key_no_audience` adds a nullable text column, `no_audience_reason`,
to `service_keys`. It is NULL on every key, which changes nothing, and the table's grants cover it: `app_user` may only
read it. The server reads the column whenever a service caller's token is checked, so it must be migrated before the new
server runs, as for every release.
