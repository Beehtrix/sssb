# The 0.35 release notes say what an upgrade can break, and the login trade has one home

2026-12-19 · `fix/wave2-review-notes` · int-p2-wave2's review

The whole-branch review of int-p2-wave2 found release notes that filed conditional breakage as optional, a sample
that did not compile, and a guide line that sent an app to build the login trade SSSB now ships. The changesets were
corrected in place, since none had been released.

- **A change that breaks only some apps is still Action required, and says which.** The new framework names (the
  tables, indexes and function of migrations 0039 and 0040, the subject `PersonalToken`, the credential kind
  `api-token`, the audit group `sign-ins`, the exemption at `cli-login/token/route.ts`, the `params.audit` and
  `params.server` groups `SssbApp` now validates whole) break an app that already used the name, and nothing else. By
  `.changeset/README.md`'s rule (an adopter who does nothing breaks) each such entry is required, with a To adopt that
  opens "Required only of an app that ...", so an app without the name reads past it in one line.
  `listAuditActorIds` returning `system:` ids is the same: a caller that assumed people breaks.
- **A colliding table is renamed on 0.34, before the upgrade.** A framework migration sorts before every app migration,
  so a rename shipped with the upgrade runs after 0039 has already failed. The sample renames only where the new name
  is not there yet, so on a fresh database (where 0039 has made SSSB's own `personal_tokens`) it does nothing. Run on
  pglite in three orders (deployed 0.34, fresh 0.34, fresh 0.35) and against the control, an upgrade without it,
  which fails with `relation "personal_tokens" already exists`.
- **An app's own `sign-in.succeeded` rows move to a verb of its own, tenant by tenant.** `audit_events` forces
  row-level security, so even its (non-superuser) owner sees no row until `app.current_tenant` is set: the find query
  and the migration sample set it per tenant. Run on pglite as a non-superuser owner: duplicate sessions failed 0041's
  unique index, the owner saw no rows with no tenant set, and after the sample the index built. An app could have
  written the verb, since SSSB wrote neither `sign-in.*` verb before 0.35 and never refused an app's verb of that name.
- **Index builds lock the trail's writes.** 0038 and 0041 build with a plain `CREATE INDEX` over all of
  `audit_events`, a partial index included, so the entries say to run the migrator at a quiet time, as 0029's did
  in v0.21.0.
- **Seam changes left Framework migrations.** `personal-api-tokens-seam.md` and `cli-loopback-login-seam.md` hold the
  subject, credential kind, exports, routes and page; the migration entries keep the tables. The README's "two
  sections, two files".
- **The login trade.** The guide's `callers-and-tokens` topic and `docs/adopting-reference.md` now say the command-line
  login's trade is the kit's handler at `cli-login/token/route.ts`, which an app's entry may not overlap, and put an
  app's own trade (a device login) at another path.
- **The paging sample compiles.** `nextAuditListPosition` takes a `string`, and `hasNext`'s comparison does not narrow
  `nextCursor` inside the callback, so the sample guards it as the showcase's glue does. Compiled against the starter's
  tsconfig, after the old sample failed with TS2345.
- **The cited activity glue reads through `useKitFetch`.** It is the reference the paging entry points to, so it now
  rides out a waking database and a refused session like the starter's glue, and aborts a read a newer one replaces.
  `activity-glue.test.tsx` pins it, and was seen red against the plain `fetch`.
- **Smaller corrections.** Sign-in rows are written whether or not the people directory is on; the entry says so and
  asks for a privacy-notice line. Two entries filed as `scaffold` touched no starter file and are `seam`.
  `audit-retention.md` names `@sssb/create`, whose template gained the `audit` group.
