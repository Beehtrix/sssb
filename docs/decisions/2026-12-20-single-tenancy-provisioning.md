# The Migrator makes a single tenancy's tenant and home org rows

2026-12-20 · `feat/single-tenancy-provisioning` · safeinsights/sssb#1134

A deployment with `params.auth.tenancy` `'single'` and `orgSource` `'fixed'` needs its tenant row and its home org row
before anyone can sign in, and real mode seeds nothing. The cutover row `auth-tenancy` had an operator insert both by
hand. The Migrator now makes them, after its migrations (`packages/kit/src/db/single-tenancy.ts`, called by
`packages/kit/src/adapters/real/migrate-handler.ts`).

- **A step after the migrations, not a migration.** A migration runs once per database and cannot read the
  deployment's settings, which may change (a renamed slug). The step runs on every Migrator run, reads the auth settings
  the way the server reads them (`authSettings`), and is idempotent: both inserts are `ON CONFLICT DO NOTHING`, in one
  transaction. The settings are read before the Migrator connects, so a malformed one fails the deploy before anything
  is migrated; a well-formed slug that names the wrong row is refused after the migrations have committed, and the next
  run, with the setting put right, finds them already applied.
- **Not in `migrateToLatest`.** That function also builds the simulated world's database, the unit suites' and the
  contract runner's, whose tenants and orgs come from the seed or the test. A step there would add a tenant beside the
  seed's, or refuse a seeded world that holds others. Only the deployed Migrator provisions.
- **Only single with fixed.** Those two settings name both rows. A single tenancy over the provider's organizations
  needs its org rows bound to the provider's organizations by an operator (cutover row `auth-org-binding`), so a tenant
  row alone would not make it ready to sign in to; it keeps the manual step, as the issue scoped it. A multi tenancy
  names no row.
- **It fills an empty tenancy, and fails on a changed slug.** A review found that "make the row if it is missing" turns
  a changed or mistyped `homeOrgSlug` on a running deployment into a new, empty team that everyone then signs in to,
  away from their data, with no error anywhere: the rule `auth-tenancy.ts` keeps, that a half-configured deployment
  fails rather than quietly changing who sees what, would be broken by the Migrator. So the tenant is made only in a
  database with no tenant, and the home org only in a tenant with no org; a slug that names no row where others exist
  throws, naming what exists, and the deploy fails until the setting or the rows are put right. A deliberate move to a
  new slug inserts its row by hand first.
- **Runs take turns.** The rule above reads before it writes, so two Migrator runs at once (two deploys) could each read
  the other's half-made state: one could refuse its own slug, or two different slugs could both find an empty
  database. The step's transaction opens with a transaction-scoped advisory lock (`family.lockKey`), so the second run
  waits and decides from what the first committed. It runs in `transactionKeepingWorkError`, so a refusal is the error
  the deploy shows even when the rollback after it fails on the Data API.
- **The Migrator reads only the four settings.** `authSettings` is given `AUTH_TENANCY`, `AUTH_TENANT_SLUG`,
  `AUTH_ORG_SOURCE` and `AUTH_HOME_ORG_SLUG` and nothing else of the environment, so a migrator whose own infra also
  hands it a setting of the server's alone (a second factor's scope) is never refused over it.
- **A new row is named by its slug, and an existing row is never changed.** No setting carries a display name, and
  adding one (`params.auth.tenantName`, `homeOrgName`) would grow `params.auth`, `SssbApp`'s validation and the boot
  check for a value an operator sets once. The header names the home org by its row's name, so the cutover row says to
  rename it as the tables' owner if the slug will not do. A rename survives every later run.
- **Written by the migrating owner.** The step runs on the Migrator's own connection, never inside `withTenant`.
  `app_user` holds only SELECT on `tenants` and may insert a team only in its transaction's tenant; `organizations`
  enables row-level security without forcing it (migration 0018), so its owner writes past the policies, as the seed
  does. The contract test runs the step as a superuser and as a non-superuser owner, on `pg` and the Data API.
- **What `SssbApp` tells the Migrator.** Only the four settings the step reads (`AUTH_TENANCY`, `AUTH_TENANT_SLUG`,
  `AUTH_ORG_SOURCE`, `AUTH_HOME_ORG_SLUG`), and only under single with fixed (`migratorAuthEnvironment` in
  `packages/cdk/src/auth-tenancy.js`). Every other deployment's Migrator environment is what it was, and its step does
  nothing.
