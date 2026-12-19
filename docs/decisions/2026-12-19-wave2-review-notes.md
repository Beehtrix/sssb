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
  so a rename shipped with the upgrade runs after 0039 has already failed. The entries list every schema-wide name
  0039 and 0040 create (the table, its primary key's and unique constraint's indexes, the owner index, 0039's trigger
  function); check and foreign-key constraint, policy and trigger names are per table. The sample renames the table
  and each index only where the new name is not there yet, so on a fresh database (where 0039 has made SSSB's own
  `personal_tokens`) it does nothing. Run through SSSB's real migrations on pglite as a non-superuser owner, for both
  tables, with an app table that holds the `_hash_unique` constraint: deployed 0.34 then upgraded, fresh 0.34 then
  upgraded, and fresh 0.35 all pass; the controls, no rename (`relation "personal_tokens" already exists`) and a
  rename that leaves the constraint (`relation "personal_tokens_hash_unique" already exists`), fail. The claims
  recheck found the constraint missing from the first version of the list.
- **An app's own `sign-in.succeeded` rows move to a verb of its own, tenant by tenant.** `audit_events` forces
  row-level security, so even its (non-superuser) owner sees no row until `app.current_tenant` is set: the find query
  and the migration sample set it per tenant. Run on pglite as a non-superuser owner: duplicate sessions failed 0041's
  unique index, the owner saw no rows with no tenant set, and after the sample the index built. An app could have
  written the verb, since SSSB wrote neither `sign-in.*` verb before 0.35 and never refused an app's verb of that name.
- **Index builds lock the trail's writes.** 0038 and 0041 build with a plain `CREATE INDEX` over all of
  `audit_events`, a partial index included, so the entries say to run the migrator at a quiet time, as 0029's did
  in v0.21.0, and 0041's header no longer says its indexes build at once. 0038's entry is required for the same reason
  as 0039's: an app's index `audit_events_tenant_at_idx`, or a function of the purge's name and signature, fails it.
- **The notes say to read the required entries first.** The standing "Upgrading to this release" section
  (`upgradeSection`, `scripts/release-notes.mjs`) told a reader to move the packages and then read the entries, which
  is too late for a change that must be deployed on the release being left. It now says to read the entries marked
  "Action: required" first and make their changes before the steps, and `docs/adopting-reference.md`'s "Upgrading,
  step by step" says the same.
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
  rides out a waking database and sends a refused session to sign in, as the starter's dashboard and profile glues do,
  and aborts a read a newer one replaces. `activity-glue.test.tsx` pins both: a 503 `database-unavailable` followed by
  the page must be read again and shown, which fails against a plain `fetch` (with or without the signal), and the
  aborts have a test of their own.
- **An adopter's own assertions on SSSB's output stay optional.** The sign-in rows entry (a test that counts audit
  rows now finds one more) and the menus entry (an e2e that found the bell's panel by `role="menu"`) say what changes,
  but stay optional: ADR-0014 part 10's list of what breaks is the build, SSSB's gates, the seam's contract, migrations
  and the deployment, and a test of the app's own that asserted SSSB's rendered output is none of them. A conformance
  check, a lint rule, a compile error or a runtime refusal is, which is why the `sign-ins` group and the colliding
  names are required.
- **Smaller corrections.** Sign-in rows are written whether or not the people directory is on; the entry says so and
  asks for a privacy-notice line. Two entries filed as `scaffold` touched no starter file and are `seam`. The
  starter's new `audit` group has a Scaffold entry of its own (`audit-retention-params.md`), as `server-timeout`'s has.
