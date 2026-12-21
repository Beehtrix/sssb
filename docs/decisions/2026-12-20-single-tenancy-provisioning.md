# The Migrator makes a single tenancy's tenant and home org rows

2026-12-20 · `feat/single-tenancy-provisioning` · safeinsights/sssb#1134

A deployment with `params.auth.tenancy` `'single'` and `orgSource` `'fixed'` needs its tenant row and its home org row
before anyone can sign in, and real mode seeds nothing. The cutover row `auth-tenancy` had an operator insert both by
hand. The Migrator now makes them, after its migrations (`packages/kit/src/db/single-tenancy.ts`, called by
`packages/kit/src/adapters/real/migrate-handler.ts`).

- **A step after the migrations, not a migration.** A migration runs once per database and cannot read the
  deployment's settings, which may change (a renamed slug). The step runs on every Migrator run, reads the auth settings
  the way the server reads them (`authSettings`), and is idempotent: both inserts are `ON CONFLICT DO NOTHING`, in one
  transaction. The settings are read before the Migrator connects, so a wrong one fails the deploy before anything is
  migrated.
- **Not in `migrateToLatest`.** That function is shared by the simulated world, the unit suites and the contract runner.
  The simulated world seeds its tenants, and its seeder skips a world that already has rows; a tenant row the migrations
  made first would hide the seed. Only the deployed Migrator provisions.
- **Only single with fixed.** Those two settings name both rows. A single tenancy over the provider's organizations
  needs its org rows bound to the provider's organizations by an operator (cutover row `auth-org-binding`), so a tenant
  row alone would not make it ready to sign in to; it keeps the manual step, as the issue scoped it. A multi tenancy
  names no row.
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
  `packages/cdk/src/auth-tenancy.js`). Every other deployment's Migrator environment, and so its published version, is
  what it was: the deploy does not rerun it for this release.
