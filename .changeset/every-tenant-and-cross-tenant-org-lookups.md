---
'@sssb/kit': patch
---

### An every-tenant query and a cross-tenant org lookup by slug

**Kind.** seam

**Action.** optional

**What changed.** `allTenantIds(db)` (`@sssb/kit/db/tenant-lookup`) lists every tenant's id, for work with no caller
tenant, and SSSB's own drains and sweeps use it. `orgsForSlugInEveryTenant(db, orgSlug)` (`@sssb/kit/db/org-lookup`)
finds the team holding a slug in every tenant, as `{ tenantSlug, org }` with `org` an `OrgIdentity`, for a caller that
does not know the tenant yet, in real mode as in a simulated world (safeinsights/sssb#120).

**To adopt.** Where your own code walks every tenant, call `allTenantIds(db)` and read each inside `withTenant`. Where a
caller names a team by slug and no tenant, call `orgsForSlugInEveryTenant(db, slug)`, refuse when it finds none or
more than one you cannot choose between by what the credential proves, then authorize on the org you chose.

**Now deletable.** A hand-written `selectFrom('tenants').select('id')` that walks every tenant.
