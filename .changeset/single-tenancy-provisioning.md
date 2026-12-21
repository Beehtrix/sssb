---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### The Migrator makes a single tenancy's tenant and home org rows

**Kind.** operator

**Action.** optional

**What changed.** Under `params.auth` `tenancy: 'single'` with `orgSource: 'fixed'`, the Migrator now makes, after its
migrations, the tenant row `tenantSlug` names and, in it, the home org row `homeOrgSlug` names, where they do not exist
yet. A new row's name is its slug. It never changes a row that exists, so rows an operator inserted, or renamed, keep
their ids and names, and a second run changes nothing. It fills an empty tenancy only: a tenant slug that names no row
in a database holding other tenants, or a home org slug that names no org in a tenant holding others, fails the
Migrator (and the deploy) naming what exists, instead of putting everyone who signs in into a new, empty tenant or
team. Under any other auth settings it does nothing. `SssbApp` passes
the Migrator `AUTH_TENANCY`, `AUTH_TENANT_SLUG`, `AUTH_ORG_SOURCE` and `AUTH_HOME_ORG_SLUG` under that pairing alone, so
every other deployment's Migrator environment is unchanged. Its log names both rows and whether each was `created` or `kept`.

**To adopt.** Nothing on `SssbApp`. A deployment that runs `@sssb/kit/adapters/real/migrate-handler` from infra of its
own sets those four variables on its migrator, as on its server. To show another name in the header than the home
org's slug, rename the row as the tables' owner: `UPDATE organizations SET name = '…' WHERE slug = '…'`. To move a
deployment to a new slug on purpose, insert the new row as the tables' owner before the deploy that sets it.

**Now deletable.** A cutover step, script or custom resource that inserts the single tenancy's tenant and home org rows
by hand.
