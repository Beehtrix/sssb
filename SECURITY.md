# Security policy

## Reporting a vulnerability

Report privately through **[GitHub Security Advisories](https://github.com/safeinsights/sssb/security/advisories/new)**.
Please do not open a public issue for a vulnerability.

Include what you did, what happened, and what you expected. A failing test or a `curl` is worth more
than a paragraph. You will get an acknowledgement within a week.

This is a small project maintained in spare time. There is no bounty, and no guaranteed fix window.
What you will get is a straight answer about whether it is a real issue and what is going to happen
about it.

## What is in scope

SSSB's whole point is that a security-relevant shape is built in rather than bolted on, so
the interesting reports are about that shape being wrong:

- **Tenant isolation.** SSSB's own tenant-scoped content tables carry `tenant_id` — a
  convention, not the guarantee; the guarantee is the reachability check described below. Postgres
  row-level
  security enforces it with `ENABLE` + `FORCE ROW LEVEL SECURITY` and both a `USING` and a `WITH CHECK`
  clause. All access runs inside `db.withTenant()`, which first sets the role to `app_user` for the
  transaction (`set_config('role', 'app_user', true)`, the same as `SET LOCAL ROLE`) so the policy
  cannot be bypassed by a superuser connection. **A way to read or write across tenants is the
  most serious thing you can find here.** The proofs live in `packages/kit/src/db/rls-proofs.ts` and
  run against pglite, against real Postgres, and against real Postgres through the RDS Data API
  transport's emulator.

    **The word "every" above is enforced, not asserted.** `packages/kit/src/db/rls-coverage.ts` reads
    the database catalog after the registered migrations have run and fails if **anything `app_user`
    can reach** — in any schema, of any relation kind — lacks RLS, lacks `FORCE`, has no policy, has a
    permissive policy that does not hold rows to the tenant predicate
    (`tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`, alone or ANDed with
    more; an app names a policy that isolates another way, with its reason, and proves it), or grants
    `app_user` any table privilege but `SELECT`, `INSERT`, `UPDATE` and `DELETE` (`TRUNCATE` ignores
    row-level security). A partition granted to `app_user` directly is held to the same, since a
    query naming it applies its own policies rather than its parent's. It asks about reachability rather than about a
    `tenant_id` column on purpose: a naming convention is not a mechanism, and a table keyed on
    `org_id`, a table in another schema, and a view over a protected table were each demonstrated to
    leak while a convention-based check stayed green. Reachability is the INHERITED kind: privileges
    pass through role membership, so the check asks `pg_has_role` rather than matching grants written
    directly to `app_user` — a table granted to a role `app_user` merely belongs to was demonstrated
    to leak while an earlier, direct-grant version of this same check stayed green. A view or
    materialized view cannot carry RLS at all, so a reachable one must be named as a deliberate
    exemption. A `SECURITY DEFINER` function runs as its owner, past row-level security, so every one
    `app_user` can reach fails too: one it may execute (EXECUTE goes to PUBLIC unless a migration
    revokes it), one Postgres calls for it without checking EXECUTE (an aggregate's, a type's or an
    operator family's support), and an invoker function whose settings switch its role. SSSB's own
    person eraser, an app's eraser written by `createPersonEraser` and proved in the same run, and one
    the app names with its reason and proves, pass. The check runs on both engines.

    It exists because it was needed: a tenant-scoped table created without its six-line RLS block
    previously passed every gate while permitting cross-tenant reads and writes.

    **A precondition SSSB cannot check for you.** RLS — including `FORCE` — is bypassed
    outright by a role holding `SUPERUSER` or `BYPASSRLS`. The `SssbApp` construct (`packages/cdk/src/sssb-app.js`) wires `DATABASE_URL` to the
    database's master credentials, so on that path the application connects as the table owner and
    `FORCE` is what stands between it and every tenant's rows. Confirm the role you deploy with has
    neither attribute — `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user` —
    and see the `db-role-not-superuser` row in `docs/cutover-checklist.md`. A report that RLS is
    bypassable by a superuser connection is a known non-finding; a report that SSSB encourages
    deploying as one is very much in scope.

    `app_user`, the role every `withTenant` transaction runs as, is checked for you: migration 0001
    adopts an `app_user` that already exists on the server, so every migrate refuses one that is
    not ordinary (`SUPERUSER`, `BYPASSRLS` or another attribute, a member of a predefined or
    attributed role, the owner of a relation, schema, function or type outside the system schemas, or a
    member of a role that owns one or migrates; `packages/kit/src/db/app-roles.ts`), and an app's named role that
    is not, before the migrations and after them. It is a check at each migrate: a role altered
    between deploys is refused at the next one.

    **Three framework tables are deliberately exempt from tenant isolation on READS**, and a report
    that any tenant can read them is a known non-finding. All are INFRA tables read while resolving who
    is calling — before a tenant context exists — so `app_user` holds a cross-tenant `SELECT` on each
    that no policy narrows: `tenants` (`packages/kit/src/db/migrations/0001_tenants.ts`), the tenant
    registry itself; `organizations` (`packages/kit/src/db/migrations/0003_organizations.ts`), which
    holds a team's slug, display name, the identity provider's id for the team
    (`packages/kit/src/db/migrations/0026_org_provider_binding.ts`) and the team's display time zone
    (`packages/kit/src/db/migrations/0027_org_time_zone.ts`); and `service_keys`
    (`packages/kit/src/db/migrations/0005_service_keys.ts`), which holds PUBLIC key material, and an
    operator's note on a key whose tokens may carry no audience (0031) — its boundary is cryptographic, a caller
    proving possession of the matching private key.

    `tenants` and `service_keys` are `SELECT`-only. `organizations` also grants `INSERT` (of a team's
    tenant, slug and name), `UPDATE` (of its name, and of its display time zone since 0027) and `DELETE`,
    and nothing on its provider id (so a request never binds or rebinds a team to a provider
    organization: the owner does), so a request can create, rename and delete teams
    (`packages/kit/src/db/migrations/0018_organizations_write.ts`) and set a team's zone (0027), and those writes are
    NOT exempt: row-level security confines each to the request's own tenant (a write with no tenant
    context lands nowhere), a team may not be created with, or renamed onto, a slug another tenant's team
    holds (0018, 0033; the inbound mail address names the tenant as well as the slug, so where mail is filed never
    depends on it, safeinsights/sssb#211), and `TRUNCATE`, which ignores row-level security, is not granted. Which person may write which team of their tenant is
    `authorize()`'s decision (below). The table's owner is not held to those policies (RLS is enabled,
    not forced): it is the privileged path that seeds teams, and a request never writes as it.

    The coverage check proves all of this from the catalog. An exempt table may hold no privilege but
    `SELECT` unless its entry declares the write, and each declared write must be held, on a table with
    row-level security enabled and an owner whose privileges `app_user` does not hold, admitted by some
    permissive policy, and every permissive policy that admits it must hold rows to the tenant
    predicate in each expression that write evaluates. It reads the ACLs —
    table grants **and column grants**, every privilege other than `SELECT` — rather than
    `has_table_privilege`, because that function reports table-level privileges only, and a
    column-level `GRANT UPDATE (name)` was demonstrated to let `app_user` rewrite every row of the
    tenant registry while the check reported nothing. The exemption list, with each table's declared
    writes, lives in that same file and is pinned by an assertion, so changing either fails until this
    section is updated too. A way to make any of them leak something beyond the above — to write
    another tenant's team, or to reach tenant CONTENT through them — is very much in scope.

- **Authorization.** `authorize()` is the single choke point for resource-level decisions. A build-time
  scan fails any mutating API route that neither calls it nor carries a justified exemption.
- **Service-to-service auth.** RS256 JWTs, audience-pinned, with a required `iat`/`exp` and a maximum
  age. Key material is per-org. One exception, off until an operator names a key for it with a reason
  (`service_keys.no_audience_reason`, `packages/kit/src/db/migrations/0031_service_key_no_audience.ts`): that key's
  tokens may carry no audience, for a third as long, on the routes that admit them (`allowNoAudience`, which a route
  passes to `verifyServiceCaller`); every other route refuses them. A token that does carry one must name this app on
  every key. A token is not single-use: whoever captures one can use it until it expires, at most 15 minutes after it
  was issued, or 5 where it carries no audience, or less where the route sets `maxTokenAge`.
- **Webhook signatures.** Outbound deliveries are signed; inbound webhooks are verified before the
  handler runs, including freshness and single use. Timestamp freshness is the primary, stateless guard; inside the
  window each verified request is claimed in the database every server instance shares
  (`webhook_replay_claims`, `packages/kit/src/db/migrations/0035_webhook_replay_claims.ts`), so a captured request
  sent to several instances at once runs its handler once. That table is not tenant-scoped and is not `app_user`'s:
  the server writes it as the database owner before any tenant is known, and no request transaction can read or
  write it (the framework's isolation proofs hold that). Recorded limits, not findings: a claim is released when the
  handler throws or answers 5xx, so a captured copy of a message whose handler fails can run it again inside the
  window; a claim lapses on the database's clock, a minute after the signature's window closes on the server's, so a
  database clock more than a minute ahead shortens it; simulated mode keeps the claims in the process; an app's own
  Mailgun wrapper that still calls the deprecated synchronous `verifyMailgunWebhook` keeps them in the process too,
  with a warning in the server's log; and one that calls `verifyAndClaimMailgunWebhook` without awaiting it still
  refuses a bad signature, which throws at the call, but claims nothing.
- **The production fail-closed guard.** A production build refuses to boot with fake adapters. See
  below — this is the one most worth understanding before you report on it.

## The simulated world, and why `/api/simulator/*` is unauthenticated

In simulated mode SSSB ships a **deliberately unauthenticated** developer surface: you can
read any caught email, become any person without a password, jump the world clock, and reset
everything. That is not an oversight — it is what makes the local development loop work with no
credentials and no network, and it is documented behaviour.

It is gated by **mode, not by role**, and the mode is fail-closed:

- A production build (`NODE_ENV=production`) that would use fake adapters **throws on boot** rather
  than serving them (`packages/kit/src/adapters/index.ts`). A deployment must set `APP_MODE=real`.
- The only ways past that guard are `DEMO_MODE=1` and `E2E_BUILD=1`. Both are explicit opt-ins that
  cannot be triggered by forgetting something, and the `SssbApp` construct fails `cdk synth` unless the
  server's final environment pins `APP_MODE=real` and carries neither flag
  (`packages/cdk/src/sssb-app.test.js` sees it fail).

Inside a simulated world the surface is still bounded (safeinsights/sssb#203):

- On every simulated server but a hosted demo (a developer's `next dev`, an e2e build), every page and route answers
  only a request addressed to `localhost`, a name under it or an IP address (`packages/kit/src/adapters/dev-host.ts`),
  so a page on a DNS name rebound to the developer's machine cannot drive their world. A demo build (`DEMO_MODE=1`) is
  not guarded, wherever it runs.
- A world keeps at most 20 snapshots. A hosted demo saves and deletes none and takes at most 200 inbound messages from
  the Simulator, and the showcase's `webhook-secret` route, which hands out the cron route's credential, answers 404
  there.
- A hosted demo's world may take at most `DEMO_WORLD_MAX_BYTES` of disk (512 MiB by default) and hold at most 50,000
  files across its live directories, the database's included (`packages/kit/src/adapters/fake/world-budget.ts`): past
  either, the writes that grow the world are refused with 507 until the world is reset, so no visitor can fill the
  host's disk or its inodes, whether through the Simulator or through the app, signed in as anyone
  (safeinsights/sssb#829). Each write is charged before it lands; the database's indexes, dead rows and write-ahead log
  are counted when its files are read again, at most every two seconds, so a burst can overshoot by those. A hosted
  demo also keeps no visitor's prompts to the assistant, and shows no LLM tab.

**In scope:** any way to reach a simulator route, or fake adapters generally, in a build that has not
explicitly opted in, and any way past the bounds above. That is a real vulnerability and we want to hear about it.

**Not in scope:** the simulator surface being open in a build that _has_ opted in — a demo deployment
is a shared world by construction, and `docs/cutover-checklist.md` carries a row (`demo-url`) requiring
that exposure decision to be recorded before any public demo URL ships.

## Also not in scope

- **Adapters marked `AUTHORED — CUTOVER`.** These are written against a vendor SDK and have never been
  run against the real service. They are typechecked, not verified, and say so in a header comment.
  Their cutover row names the proof each one owes.
- **`PLACEHOLDER_` values** in `apps/showcase/config/params.ts`. They are placeholders, not secrets.
- Findings that require an attacker to already have local filesystem or shell access to a developer's
  machine.
- Dependency CVEs with no demonstrated path to exploitation here — Dependabot already watches those.

## For adopters

If you have built on SSSB, a vulnerability in **your** deployment is yours to handle; this
policy covers SSSB. But if the root cause is a shape SSSB gave you, please report it
here too, because every other adopter has the same shape.
