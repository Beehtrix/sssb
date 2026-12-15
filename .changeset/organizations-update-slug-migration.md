---
'@sssb/kit': minor
---

### A framework migration holds a team's slug change to the rule its creation follows

**Kind.** migration

**Action.** required

**What changed.** Framework migration `0033_organizations_update_slug` replaces the `organizations_tenant_update`
policy: an update that changes a team's slug may not take one another tenant's team holds, as a new team already may
not (0018). `app_user` holds no `UPDATE (slug)`, so no request changes a slug today; the policy holds if an app grants
it. An update that leaves the slug as it was is unaffected, so a team whose slug another tenant also holds is still
renamed and still has its time zone set.

**To adopt.** Run the migrator with the release, as usual. It changes no row, takes no lock beyond the policy's own
statement, and needs nothing before the new server.
