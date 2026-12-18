# SSSB app guide

The rules for an app built on SSSB (`@sssb/kit`). Paths are relative to the app's own directory, the package that
depends on `@sssb/kit`. `pnpm exec sssb guide` copies this file into your repository under a hash stamp: edit nothing in
the copy, rerun the command after an upgrade, and review the diff. Most rules are enforced by the `@sssb/eslint-plugin`
preset, SSSB's conformance suite or `sssb doctor`; keep the rest by hand.

## The seam

- The app extends the framework only through the `@sssb/app-config/*` seam, the modules in `src/app-config/`.
  Register new subjects, jobs, event kinds, tables and migrations there. Never edit or patch a framework base union or
  registry.
- Import `@sssb/kit` only by a published subpath, a key of its `exports` map, never by a path into the package
  (`sssb/no-path-into-kit`). Everything else in the package is internal. `node_modules/@sssb/kit/dist/api-index.md` lists
  every published subpath with the names it exports and a line each: search it before you read a source file.

## Vendors, environment and parameters

- Vendor SDKs (`@clerk/*`, `@aws-sdk/*`, `@anthropic-ai/*`, `@sentry/*`, `posthog-*`, `mailgun.js`, `pg`) are
  imported only in an app's real adapters, `adapters/real/` (and in what runs outside the request path: `next.config.*`
  for the Sentry build plugin, the contract tests in `tests/contract/`, the deployment in `infra/`). Everything else
  codes against a port: `@sssb/kit/ports/*`, or a port the app owns. SSSB's own real adapters
  (`@sssb/kit/adapters/real/*`) load their SDK too, so every module of the app outside `adapters/real/` (which may
  build on one) and the vendor carve-outs above, tests, stories and scripts included, reaches one only with `import()`
  when `!isSimulated`, never by an import declaration (re-exports included; a type-only `import type` or
  `export type`, which loads nothing, is allowed).
- A vendor SSSB has no port for gets a port the app owns, under `src`: the port module (`ports/<name>.ts`), a registry
  (`adapters/index.ts`) that takes the run mode from SSSB's `isSimulated` (`@sssb/kit/adapters/index`) and loads the
  real adapter only with `import()`, a fake, and the real adapter in `adapters/real/`, the one directory that imports
  the SDK. Nothing imports `adapters/real/` statically, and a fake never imports it at all. Add the SDK to the ban in
  the app's own `package.json`: `"sssb": { "vendors": ["stripe", "stripe/*"] }`.
- An LLM call (`llm.complete`, `llm.stream`, `llm.runToolLoop`) has a deadline of 25 s by default, under the 30 s the
  server function has. The deadline is per call: a route that makes two calls passes each a `timeoutMs` that keeps their
  sum under the function's limit. A provider rate limit, an overloaded provider and a call past its deadline all arrive as
  `LlmUnavailableError` (`@sssb/kit/ports/errors`), which `withPortErrors` answers with a 503 and `Retry-After`: let it
  propagate. A job handler run by the CodeBuild runner, where no person waits and the process lives longer, passes a
  longer `timeoutMs` on the request; a route, and a job the in-process runner runs inside the server's function, never
  pass more than that function allows. `stream` throws it from the iteration, after the text it had already delivered, so a route that has begun its
  response cannot change the status: say the failure in the response's body, and test that path with a fixture entry that
  has a `failure` (`{ "failure": { "reason": "overloaded" } }`), which the fake adapter replays as the deployed adapter
  fails.
- Read `process.env` only in `adapters/real/` (and never the run mode there), in Next's instrumentation hooks, in
  tests and in the app-root tool configs (Playwright, Vite). Every other module imports the resolved value: deployment
  parameters from `config/params.ts`, the run mode from `isSimulated`.
- The fences hold in `src/` and `config/`, so a module there loads no code they do not lint
  (`sssb/no-unfenced-import`): nothing of the app's from beside them (a `lib/`, `infra/`, `tests/`, a script, a root
  tool config), whether by a path or an alias of the app's own, nothing by a path beside the app, and no test, story or
  instrumentation hook. A module chosen when the code runs is refused, but for a template of data files (the app's
  catalog for a locale, as `src/app-config/messages.ts` loads it by a template). Code a route uses lives
  under `src/`. Type-only imports, data files (a catalog's `.json`, a stylesheet, an image), packages, and a test's or a
  story's own helpers are fine.
- A package of your own in the workspace (a shared package an app imports by its name, `@acme/shared`) keeps the same fences in
  every file (its tests spared as an app's are): no raw db handle, no `process.env`, no request origin, no vendor SDK, and no
  path out of it. The workspace root's `eslint.config.mjs` applies them, `configs.package({ root })` from
  `@sssb/eslint-plugin` over each directory of packages, and `pnpm exec sssb check-fences --packages` fails a package
  linted without them. A package owns no real adapters and takes no lint exceptions: an SDK is wrapped by an app's
  adapter, and what needs the raw db handle stays in an app. A package's own vendors go in its `package.json`
  (`sssb.vendors`), as an app's do. A workspace member no fence should hold (a documentation site no app imports) is
  named with its reason in the root `package.json`'s `sssb.unfencedPackages`, and nothing may load it.
- Deployment and service parameters exist only in `config/params.ts`. Secret values never enter the repository.
- A real-mode production build needs `CLERK_AUTHORIZED_PARTIES`, the origins the app is served from (cutover row
  `auth-dev`): unset, Clerk would accept a session token minted for any origin its instance serves. Without it the
  real-mode `next build` fails, and a server built without it answers every request with a 500. Set it wherever the
  real-mode build runs and on every deployment's server before you upgrade; `next dev` runs without it, with a notice.
- Build an absolute URL a visitor follows (a link in an email, a URL you store) on `publicOrigin(request)` from
  `@sssb/kit/adapters/edge-headers`, never on `request.url` or `nextUrl`: behind `SssbApp` their origin is the server's
  own bind address and port, never the visitor's host. Outside a request, in a job, it needs the server's `PUBLIC_ORIGIN`. Key what depends on
  the visitor's address (a rate limit, a lockout, an audit record's "from") on `clientAddress(request)`, and treat its
  `undefined` as unknown; never on `X-Forwarded-For`'s first entry, `X-Real-IP` or `CF-Connecting-IP`, which the visitor
  writes. `sssb/no-raw-request-origin` flags a direct read, its origin read anywhere, and, in a route handler, a
  redirect to the request's URL (`const u = request.nextUrl.clone(); u.pathname = '/x'; Response.redirect(u)`), which
  in the proxy Next keeps on the visitor's host.
- SSSB delivers an outbound webhook only to a public address: a host that is, or resolves to, a loopback, private,
  shared (`100.64.0.0/10`), link-local (the cloud metadata service's `169.254.169.254`), unique-local, multicast or
  reserved address, or an IPv6 form of one, is refused at every delivery, which connects only to the addresses it checked and
  follows no redirect. A route that registers an endpoint calls `checkWebhookTarget(url)` from
  `@sssb/kit/server-lib/webhook-dispatch` after it authorizes, and answers its refusal (`'invalid-url'`,
  `'no-public-address'`, which a name that does not resolve gets too) with a 400. Nothing allows a private target: a
  receiver inside your network is reached through a public address of its own. A delivery's recorded error, which the
  endpoint's admins read, names no address or socket error: `refused: no public address`, `connection failed`,
  `timed out`, an HTTP status.
- Declare which of SSSB's optional ports the app uses in `config/params.ts`'s `ports` (`llm`, `email`, `inboundEmail`,
  `jobs`, `storage`). A port the app does not use is `none`, never configured with placeholder values.
- A job handler never reads the seed (`@sssb/app-config/seed`), which a deployment does not have: it finds people with
  `ctx.auth.listMembers(orgSlug)`, and a person's locale with `ctx.resolveLocale`, where the runner provides one.
- A recurring app job runs on a schedule that a deployment must have too, and a deployment has no seed. A kind every
  team runs is named in the seam's optional `teamSchedules` export in `src/app-config/jobs.ts`, with its timing:
  `export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = { 'sweep-items': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } }`,
  with `ScheduleSpec` from `@sssb/kit/core/schedules` (`interval` in minutes, `daily` or `weekly`, all UTC). The
  scheduled tick gives every team that has none of that kind its schedule, a team created later included, first due at
  the next slot after that tick, and the seeder does the same at boot. A kind a team opts into gets its schedule from
  `ensureTeamSchedule` (`@sssb/kit/db/schedules`), inside the `withTenant` of the route that turns it on, after it
  authorizes. A team's schedule is turned off by setting `enabled` to false, never by deleting it, which the tick would
  undo for a kind `teamSchedules` names. The seed's `jobSchedules` are for the simulated world only: the conformance
  suite's `job-schedules` check fails an app kind the seed alone schedules. If the static demo shows the kind, pass the
  same map as `useDemoWorld`'s `teamSchedules`.
- An org slug names one team within a tenant; under a multi tenancy another tenant may hold it too. So every
  org-scoped call to the auth port (`listMembers`, `getMember`, `createInvite`, `updateMemberRole`, `removeMember`,
  `revokeInvite`, `updateOrgName`) names the tenant as its last argument, or as `tenant` in its input (`OrgTenant`,
  `@sssb/kit/ports/auth`): `auth.listMembers(user.orgSlug, { tenantSlug: user.tenantSlug })`, or `{ tenantId }` where
  the code has the id. Named by its slug alone, a slug two tenants hold names no team: no members, no standing,
  nothing to manage. A job's and an inbound-email handler's `ctx.auth` names their own tenant where the handler names none.
- A job kind's completion notifies its team's admins, whoever runs it and whatever it ends as. A routine kind, one a
  schedule runs every hour, says otherwise in the seam's optional `jobNotify` export in `src/app-config/jobs.ts`:
  `export const jobNotify: Partial<Record<AppJobKind, JobNotify>> = { 'sweep-items': 'failure' }`, with `JobNotify` from
  `@sssb/kit/core/jobs`. `'failure'` notifies only a failed job (one the in-process runner's sweep fails as lost included) and `'never'` nothing; a kind not
  named, and an app with no export, is `'always'`, and the framework's own kinds never notify. A refused run makes no
  `listMembers` call. If the static demo starts the kind, pass the same map as `useDemoWorld`'s `jobNotify`.
- A job kind is tried once unless the seam's optional `jobRetry` export in `src/app-config/jobs.ts` lets it retry:
  `export const jobRetry: Partial<Record<AppJobKind, JobRetry>> = { 'sweep-items': { attempts: 3, delaysMs: [60_000, 600_000] } }`,
  with `JobRetry` from `@sssb/kit/core/jobs` (at most 10 attempts and delays of at most 30 days, or the entry is ignored
  and the kind runs once; with no `delaysMs`, the webhook deliveries' backoff).
  Each attempt is a job row of its own, queued until its delay has passed (a service caller's job list leaves it out
  until then), and the scheduled tick starts it, so the tick's period (five minutes by default) is the floor under every delay. A retried handler runs again over whatever
  the failed attempt left behind: a kind that retries must be idempotent, and keys its side effects on
  `ctx.firstJobId`, the same on every attempt (`ctx.attempt` says which one it is). Only the last attempt's outcome
  notifies, so `jobNotify`'s `'failure'` means a failure with no attempts left. A job whose run was lost (the
  in-process runner's invocation ended, or a CodeBuild build ended without posting its webhook) is failed by the
  runner's sweep on the scheduled tick, and retried like any failure. If the static demo starts the kind,
  pass the same map as `useDemoWorld`'s `jobRetry`.
- Under the in-process jobs runner (`ports.jobs` `'in-process'`), a job that a schedule spawns or a retry starts runs
  inside the scheduled tick, in the server's function, before the tick's later work. A long one starves that work: it
  leaves the tick's job retries and webhook deliveries no time once it runs past their windows, and one that ends after
  about 20 seconds leaves the tick's personal-data work less than its windows (after about 21 seconds it starts no copy of a
  person's data, after 22 no erasure), so they wait for a later tick, for as long as that recurs: where every tick that would
  run them also runs such a job, they are never carried out. Only a copy the tick reached with too little time left
  to make it leaves a warning in the server's log (`export.deadline`); one it never reached leaves none. One that reaches the function's 30 seconds is cut
  off, and a later tick's sweep fails it as lost once it has been running five minutes. Keep such a kind to a few seconds, or run the app's jobs on the CodeBuild runner
  (`'codebuild'`, cutover row `job-runner`).
- A route that submits a job for a person passes `requestedBy: user.id` to `submitJob` (`@sssb/kit/db/jobs`): when the
  team has no admin to tell (a fixed org source, `params.auth`, has none), the job's end reaches the person who started
  it, and a job submitted without one reaches no one. Under a fixed org source SSSB's `Job` rule admits no one (its
  roles are `none` and `restricted`), so authorize such a submission on a subject of your own.
- `pnpm dev` stays hermetic: no docker, no credentials, no network. Never add `next/font/google`, telemetry, or
  anything that phones home.
- Anything that needs real credentials, accounts or money is a row in the workspace's cutover checklist, never a
  blocker: the app boots, and is tested, without it.
- `src/proxy.ts` default-exports the app's proxy wrapped in `withAuthProxy` from `@sssb/kit/adapters/proxy`, and its
  `config.matcher` sends it every page and every `/api` route: in real mode SSSB's auth adapter needs its provider's
  middleware to have seen the request, and `withAuthProxy` runs that middleware around your proxy (loading none of it
  in simulated mode). Never import the provider's middleware yourself. A page path has no dot in it (the generated
  matcher leaves those out, as static files), and Next buffers at most `proxyClientMaxBodySize` (10MB by default) of a
  body the proxy sees, so an upload limit above it raises
  `experimental.proxyClientMaxBodySize` in `next.config.ts` too.
- The locale layout (`src/app/[locale]/layout.tsx`) mounts `RealAuthProviders` from
  `@sssb/kit/adapters/real/providers` in real mode, loaded with `import()` when `!isSimulated`: SSSB's real
  sign-in and invite forms call the auth provider's client hooks, which throw outside it. The conformance suite's
  `real-auth-provider` check fails a page that reaches one of those forms through its imports unless a layout or
  template wrapping it reaches the provider.

## Data

- Tenant-scoped queries run only inside `db.withTenant()`. `getDb()` is banned in every module under `src` and
  `config` (`sssb/no-raw-db-handle`); tests are exempt, except a route's or a screen's. A module that truly needs the raw
  client is a named entry, with its reason, in the app's `lint-exceptions.mjs`: a path relative to the app, one
  existing file per entry, never a glob or a directory.
- A change made in the database writes its audit row in its own transaction: `await recordAuditEventIn(db, trx, {...})`
  (`@sssb/kit/db/audit`) inside the `withTenant` that makes the change, so both commit or neither does. It takes no
  `tenantId`: the tenant is the transaction's. Let what it throws end the transaction, never a `catch` that carries on.
  Where SSSB makes the change for you (`submitJob`, the webhook endpoints' functions, `recordAcceptance`), pass the
  audit row as its last argument, `(trx, row) => recordAuditEventIn(db, trx, {...})`. A change a provider makes (a
  role at the identity provider) has no transaction to share: record it with `recordAuditEvent(db, {...})` once the
  call has returned.
- Inside `withTenant`, use only the `trx` you are handed. A second `withTenant`, a `recordAuditEvent`, or any function
  that takes `db` and opens a transaction commits apart from yours on real Postgres; the simulated database, which has
  one connection, throws.
- A list that can grow pages through `@sssb/kit/db/keyset`, never a hand-rolled `LIMIT`/`OFFSET`. Parse the cursor
  with `parseDbKeysetCursor` and answer 400 when it is `invalid`; clamp the page size on the server; fix the
  `orderBy` column per route, never from the client. `orderBy` is optional for a table with a `created_at` and required
  for one without (one whose time column has another name); when you pass it, type `build`'s parameter
  (`(trx: Transaction<DB>) => …`) so TypeScript reads the table before it checks the column.
- App migrations live in `src/app-config/db/migrations/`, numbered 1001 and up (0001–0999 are the framework's), and
  are listed in `src/app-config/db/migrations/index.ts`. A new tenant table copies the RLS pattern of
  `src/app-config/db/migrations/1001_items.ts`, the generated app's first migration (once you have removed it, read it
  in SSSB's repository at your release), and its isolation proofs go in `src/app-config/db/rls-proofs.ts`.
  Grant `app_user` only the row privileges a route needs (SELECT, INSERT, UPDATE, DELETE), never `GRANT ALL`: TRUNCATE
  ignores row-level security, and the RLS coverage check fails it, TRIGGER, REFERENCES and MAINTAIN. It also holds
  each permissive policy's expressions to that migration's predicate,
  `tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`, alone or ANDed with more. A policy
  that isolates another way (through a join) is named with its reason in `rlsPolicyExceptions`, exported from
  `src/app-config/db/rls-proofs.ts` (`RlsPolicyExceptions`, `@sssb/kit/db/rls-proofs`), and proved there. Never grant
  a partition to `app_user`: query its parent, whose policies apply.
- A `SECURITY DEFINER` function runs as its owner, past row-level security, and EXECUTE on a new function goes to
  PUBLIC. So a migration that defines one revokes it (`REVOKE EXECUTE ON FUNCTION public.note_change() FROM PUBLIC`;
  a trigger still fires), or the RLS coverage check fails it, whatever schema it is in and whatever role passes
  `app_user` the EXECUTE. It fails one under an aggregate, a type or an operator family even when revoked, since
  Postgres calls those without asking the caller; and an invoker function whose settings carry `SET role`, which
  switches role as it runs. Where a route must call one, grant EXECUTE to `app_user` alone, name the function by its
  signature as the failure prints it, with its reason, in `rlsDefinerExceptions` beside `rlsPolicyExceptions`
  (`RlsDefinerExceptions`, `@sssb/kit/db/rls-proofs`), and prove there that it keeps to the request's tenant. An eraser
  `createPersonEraser` writes needs no entry: `provePersonEraser` proves it, and the check fails one nothing proves.
  Any other `SECURITY INVOKER` function runs as `app_user`, and the check does not read it. Never switch role in a
  function's body or a route (`SET ROLE`, `RESET ROLE`): inside `withTenant` that leaves `app_user` for the
  connection's own role, and no check can see it.
- A role is cluster-wide, so a migration that creates one of the app's own creates it only where it does not exist
  yet: a `DO` block that runs `CREATE ROLE reviewer NOLOGIN` only when
  `NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'reviewer')`. Keep it an ordinary role, before and after every
  migration: NOLOGIN, never CREATEDB, CREATEROLE, SUPERUSER, BYPASSRLS or REPLICATION, granted no privilege on a server
  parameter (`GRANT ... ON PARAMETER`), the owner of no database or tablespace, and a member of no role (at any depth)
  but `app_user` and the app's other named roles (`GRANT reviewer TO app_user` is fine;
  `GRANT pg_read_all_data TO reviewer` is not). Leave the framework's `app_user` ordinary too, since every later owner
  gets ADMIN on it as well: never change its attributes, give it no parameter privilege, database or tablespace, and grant it only
  the app's named roles, never a `pg_*` one; every migrate refuses an `app_user` that is not ordinary, owns a relation,
  schema, function or type, or is a member of a role that owns one or migrates, and a named role that is not ordinary, and says why. Name your role in `appRoles`, exported beside `appMigrations` from
  `src/app-config/db/migrations/index.ts`: `export const appRoles = ['reviewer'] as const`. The contract tests' owner
  pass grants a later database owner ADMIN on exactly those roles and `app_user`, as Aurora's master user holds on a
  role it created, and refuses a role that is not ordinary; the conformance suite's `app-roles` check fails a role the
  migrations create and `appRoles` does not name, a name they do not create, and a named role or `app_user` they leave
  more than ordinary. Never name `app_user` or a `pg_*` or `rds_*` role.
- After any migration or database change, run the contract tests on real Postgres (`pnpm test:contract` from the
  workspace root). After renumbering or renaming a migration, wipe
  the local `.data` first.

## Personal data

- `src/app-config/personal-data.ts` is the app's personal-data inventory (`AppPersonalData` from
  `@sssb/kit/core/personal-data`), and it is required. Every table the app's migrations create is in exactly one of
  `tables` (it names a person), `noPersonalData`, or `covers` (the app's `erase` hook takes care of it). Classify a new
  table in the change that creates it; the conformance suite's `personal-data` check fails one that is not. The module is
  bundled into client code too (`@sssb/kit/core/abilities` reads its policy, and the static demo imports it), so it
  imports types only, and a hook loads anything with a runtime (an outside tool's client) with `await import()` inside
  the hook.
- An entry says which columns name the person (`match`: `id` or `email`), what each column of a kept row becomes
  (`erase`: `pseudonym`, which the operator can find again, for evidence; `unlinked`, a token the key and the erasure
  log alone never lead back to; `blank`; `null`), whether the rows are kept or deleted (`rows`), and what goes into the person's copy of their data
  (`export`, required: a section and an explicit column list, never a secret). Keep records and cut the person out of them; delete only rows that
  are purely the person's own. "Unlinked" does not mean unjoinable inside the database: an audit row whose actor is the
  pseudonym and whose subject is a record can be joined to that record's unlinked column. That is the cost of keeping
  an evidence trail of what the person did; one token per person keeps the counting a coarse record needs.
- The framework carries the entries out as `app_user` inside `withTenant`, so `app_user` needs the UPDATE on every
  `erase` column, or the DELETE. A table that refuses those by design (append-only) gets an eraser that its migration
  generates with `createPersonEraser` (`@sssb/kit/db/person-eraser`) from the same spec, proved with
  `provePersonEraser` in `src/app-config/db/rls-proofs.ts`, and its entry says `eraser: 'generated'`.
- Storage objects, outside tools and anything provisioned for the person belong to the `erase` hook. It is idempotent,
  since every run calls it again, and answers `pending` while its part is unfinished. `precheck` answers "not yet" with
  a reason code (the person still owns live content, say) and never writes.
- The policy has no defaults: `selfErase` (`immediate`; `request`, for an operator's approval; or `none`), `holdDays`,
  `notifyDuringHold` and `selfExport`. A route starts and moves requests through `@sssb/kit/server-lib/personal-data`
  after authorizing: `authorize(user, orgId, 'erase', { type: 'User', ownerId: user.id })` for the person's own
  request, passed on with `by: 'self'`, and the `PersonalDataRequest` subject for approving, pausing, resuming and
  cancelling. Only the tenant's operators may do those, but for a team admin's pause during the hold (never of their
  own erasure) and the person's cancel of a request they started, while it is `requested` or `held`. The service
  refuses anyone pausing their own erasure, and checks a team admin's pause itself; who may cancel is the ability
  check's alone. The scheduled tick does the erasing, so a request moves on only where something ticks. Once an erasure
  runs, it deletes the notices its hold sent (`personal-data.erasure-held`), from every inbox. An erasure that has been
  tried five times without finishing, its last run failing at a step, or that has waited a day for the replay after a
  backup restore, is still retried, and its next run tells the tenant's operators once (`personal-data.erasure-stuck`, naming the
  request and the failing step's code), records `personal-data.erasure-stuck` (with how many were told), and logs a warning
  on every run after one of its failures while it stays stuck: alert on that line (`SSSB personal data: erasure <id> keeps failing`) to be paged. Nobody can turn
  the notice off: the preferences grid does not offer it, and a route of yours that stores a person's preferences
  answers 400 for it (`isMandatoryNotificationKind`, `@sssb/kit/core/notifications`). Under a fixed org source there
  are no operators, so only the event and the warning say it. An operator's approval of a person's own request, or start
  of one the person asked for, records `personal-data.erasure-approved`, naming them, with the move to `held`, whether
  or not the hold's notices then go out: SSSB owns that verb, so an app's audit verbs do not use it.
- Copies of people's data are stored under `personal-data/` in the app's bucket. `SssbApp` gives its bucket a lifecycle
  rule that expires them after 8 days, which removes a copy a database restore left without its row; a bucket you bring
  yourself needs the same rule on that prefix, and none on `personal-data-log/`, the erasure log.
- Under a fixed org source there are no team admins and no operators: the app's own admins start and approve requests
  through the app's own route, authorizing on a subject of the app's own. Don't mount SSSB's operators' handlers
  (below) there: they refuse everyone.
- Every finished erasure is logged in storage, keyed with `ERASURE_LOG_KEY` and holding nothing in the clear, and the
  scheduled tick replays the log after a database restore: whoever the restore brought back is erased again, under the
  same pseudonym. Keep the key for as long as the log: an erasure logged under a lost or rotated key is never replayed.
  The replay keeps its progress between ticks, so a large tenant's finishes over several. It reads each table the
  inventory lists by its `id` primary key, as the generated app's first migration has one: give every listed table that
  key alone, since any other is read by its values, slowly on a large table. With storage `none` no log is kept, so a
  restore brings erased people back for good. Erased data also stays in database backups until they age out: the app's
  privacy notice says how long backups are kept. The key is the server's alone: a job handler never reads or writes the
  log, so a CodeBuild job build (one the runner handed a `JOB_COMPLETION_TOKEN`, under the `codebuild` jobs runner)
  boots SSSB's registry without it, and without `WEBHOOK_SECRET`. Grant the build neither.
- To show a person a disputed agreement acceptance after their erasure, an operator's route (authorized with
  `manageAll`) passes the address they give to `findErasedPseudonyms` from `@sssb/kit/server-lib/personal-data`, with
  `erasureLog` from `@sssb/kit/adapters/index`; the acceptances kept under each pseudonym it returns are theirs. SSSB's
  `findAcceptancesPOST` (below) does this, authorizing `read` on a `PersonalDataRequest`, which only operators hold.
- A person's copy of their data is built from the same inventory: each entry's `export` columns of the rows that name
  them, filed under its `section`, plus whatever the `export` hook returns (`sections`, and `files` under `files/`).
  List columns, never `*`, and never a secret: a password or its hash, a token or its hash, an API key, a signing
  secret, a sealed or encrypted value, or a URL that carries one. The hook follows the same rule for what it reads
  from storage or another system. Give each section a title and a description in both catalogs under the app's
  `personalDataSections` namespace (`personalDataSections.<section>.title`); the copy's `README.html` shows them in the
  person's language where the deployment knows it, else in the default locale (a real deployment does not know it). A
  copy is built only where the app uses storage.
- A route asks for a copy with `requestExport` after `authorize(user, orgId, 'export', { type: 'User', ownerId })`,
  `ownerId` being the person whose copy it is: `user.id` for the person's own (`by: 'self'`), anyone's for an operator
  (`by: 'operator'`). It hands out a copy with `downloadExport` only after
  `authorize(user, orgId, 'download', { type: 'PersonalDataRequest', ownerId: request.subjectUserId })`, `request` being
  the export read with `getPersonalDataRequest` (`@sssb/kit/db/personal-data`); that admits the person alone, never an
  operator. The service gives every other caller of `downloadExport` the same not-found answer. The scheduled tick
  makes the copy, tells the person, and deletes it seven days later. Before it makes one, an export's run replays the
  tenant's erasure log, so whoever a database restore brought back is being erased again first; while that log cannot
  be replayed in full, no copy is made in the tenant (the export waits, its `last_error` `export.replay`). While an
  erasure of the person is running or settling, no copy is made or handed out, and a made one is deleted; during the
  erasure's hold the person keeps the copy they asked for before it.
- The app owes its people the surfaces. The generated app has them: each `route.ts` under `src/app/api/personal-data/`
  is one line that re-exports a handler from `@sssb/kit/server-lib/personal-data-handlers` (`route.ts` reads the
  person's own view, `ownDataGET`; `export/route.ts` asks for a copy, `askForOwnCopyPOST`;
  `export/[id]/download/route.ts` sends them to it, `downloadOwnCopyGET`; `erase/route.ts` asks for erasure with the
  address typed in full, `askToBeErasedPOST`; `requests/[id]/cancel/route.ts` cancels one they started,
  `cancelErasurePOST`), and the profile page (`src/app/[locale]/(protected)/profile/`) shows `YourDataSection` from
  `@sssb/kit/components/personal-data/your-data-section`, which follows the policy. Each handler opens with the
  cross-site guard, authorizes on its own path, then calls the service, and answers 409 for a lost race and 501 where
  the app keeps no storage. Your own rules go in the inventory's `precheck` and `erase` hook, not in the route: a route
  whose body you change is yours, and then you keep its rules yourself. A route of your own that acts on a request
  reads it first where who may act depends on it, and answers a request that does not exist, one the person may not
  act on and one that belongs to someone else alike (404), so no id can be probed. A route's `authorize` is the whole
  check wherever the service does not look at the actor (`cancelRequest`). The operators' side is the kit's too, one
  re-export each from `@sssb/kit/server-lib/personal-data-operator-handlers`, for an app with operators to mount:
  `openRequestsGET` (the list), `findPersonPOST`, `approveErasurePOST`, `resumeErasurePOST`, `copyForPersonPOST`,
  `eraseForPersonPOST`, `findAcceptancesPOST`, and `pauseErasurePOST` and `heldNoticeGET`, which a team admin may use
  too, from a held notice. Mount them under `src/app/api/personal-data/` (`requests/`, `requests/[id]/`, `find/`,
  `people/`, `acceptances/`, the id segment named `[id]`) and show `PersonalDataRequestsScreen` and
  `PersonalDataHeldNoticeScreen` (reached from the notice by `NotificationBell`'s `hrefFor`) from your own pages.
  SSSB's demonstration app mounts them; the generated app does not.
- An operator erases a person the identity provider does not hold (an invitee who never signed up, an outside sender
  of inbound mail) with `eraseWithoutAccountPOST`, mounted at
  `people/erase-without-account/` beside the others: by the person's address (never an id, which the erasers would
  match against records as well as people), with a reason from `PERSONAL_DATA_NO_ACCOUNT_REASONS`
  (`@sssb/kit/core/personal-data-view`), which the request's first event records. Pass the screen
  `onRequestEraseWithoutAccount` and it offers this when a search finds nobody. It is refused (409) where the provider
  holds the person, or another person's open erasure holds the address: erase them by their account. The erasure runs
  as any other, held first, but asks the provider nothing about a person it does not hold beyond revoking their
  address's invitations; if someone comes to hold the address before it starts erasing, it is blocked (`account-exists`) for
  an operator to cancel (an erasure the replay after a backup restore resumes is not: it erases the restored rows by the
  logged address). Whether the address is the person's who asked is for the operator to establish first, outside
  the app; only operators may do this, never a team admin. It is not for an account deleted at the provider directly:
  by address it leaves everything the account's id keys (its directory row, notices, audit actor, acceptances, your
  `match: 'id'` rows) while the request reads `done`.
  The copy's ready email links to `/<locale>/profile` (`personalDataPagePath`), and carries no
  link where the server has no `PUBLIC_ORIGIN`: set it. The scheduled tick makes the copy and runs the erasure, so a
  deployment with no tick answers requests and never carries them out. SSSB's recipe on personal data, in its
  repository, composes the routes, the hook and an outside tool.
- A person's display time zone, like their locale, is kept on their account with the identity provider: an erasure
  that keeps the account keeps it, and their copy of their data leaves it out. An IANA zone is a coarse location; say
  so in your privacy notice if you offer the setting.
- The people directory (`people_directory`) keeps, for each team a person acts in, the name and, only while the
  identity provider says it is verified, the primary address their own session carries, and when they were first and
  last seen there: recorded as they use the app, never from a listing of the identity provider's users. Under the
  provider's organizations it records a person with standing in a bound team; under a fixed org source nobody, unless
  the abilities seam exports `peopleDirectoryRecords` (a `PeopleDirectoryRule`, imported with `import type` from
  `@sssb/kit/core/people-directory` since the abilities module is bundled for the browser too; it names people by
  `userId` from your own data, and records only on `true`). A row stays while
  its team exists, until the person is erased: say so in your privacy notice. Their erasure
  deletes their rows, their copy lists them (`peopleDirectory`), and an account an erasure kept (`AUTH_ACCOUNT_ERASURE=keep`) may be recorded again when a later session of theirs acts in a team the rules admit them to. `params.auth.peopleDirectory: 'off'` records
  nothing more and names nobody from it, and keeps what was recorded for the erasure and the copy. Never read or write
  the table in your own code: names come through `loadPeopleNames` and `loadAuditActors` (UI).
- `expectPersonErased` (`@sssb/kit/testing`) asserts in the app's own tests that no text or json column of the tenant
  still holds a person's id or an address.
  The check's dynamic part erases each seed person and proves only what the seed holds: give the seed rows in a listed
  table, or prove its entry with `expectPersonErased` in a test of your own.

## Authorization

- Every exported route handler in a `route.ts` anywhere under `src/app`, not only under `src/app/api`, calls
  `authorize(...)` from `@sssb/kit/authz/authorize` on its own path: a mutation (POST, PUT, PATCH, DELETE) and a read
  (GET, HEAD, OPTIONS) alike, as `src/app/api/items/route.ts` does for both (the generated app's; once you have removed
  it, read it in SSSB's repository at your release). The conformance suite's `authz-mutations` check reads each
  handler: a string, a
  comment, a dead branch or a helper in another module does not count. Neither does a call whose denial cannot stop
  the handler: in an `async` helper or a callback whose promise the handler neither awaits nor returns, in a callback
  handed to a function the route file defines, in a callback a timer, a listener, `after()` or a `.catch`/`.finally`
  runs, or in a `try` whose `catch` does not rethrow. `await` the helper that authorizes, and let `withPortErrors`
  answer the 403. Over many items, `await Promise.all(items.map(...))`; `Promise.allSettled` does not count, and
  neither does a `.then(...)` chained after it.
- The check knows SSSB's `authorize` by the file it resolves to, never by how the import is spelled: the file
  `@sssb/kit/authz/authorize` resolves to from the app's directory through its installed `@sssb/kit`. Import it by that
  name. A tsconfig `paths` entry that sends `@sssb/kit/*` (or one module of it) to a file of your own makes every
  handler fail, and so does an app whose own package is named `@sssb/kit`; one that cannot resolve the kit at all fails
  the check with one line that says so. The same holds for SSSB's `auth` and `requirePersonCaller`.
- A route may instead be one line that re-exports a handler SSSB's kit declares,
  `export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'`: the check follows the
  re-export and judges the kit's own handler by these same rules, in the kit's source, with no exemption. Mount each
  under the verb its name ends with (any other method answers 405, but `HEAD`, which a `GET` handler takes). Such a route answers through the kit's
  `withPortErrors` (`@sssb/kit/server-lib/route-respond`), not through your `respond.ts`. Only a re-export is
  followed: a route that calls the handler from a function of its own is judged on that function, which must authorize
  itself and, for a mutation, open with the guard. A re-export of a handler
  from a module of your own is followed the same way and judged there.
- The actor `authorize(...)` is handed is the caller the handler resolved for its own request, or the call does not
  count: `const user = await auth.requireUser()` (or `auth.getCurrentUser()`) in the handler, `abilityActorFromUser`
  over such a user, a service route's `withServiceCaller` `actor`, the `actor` of `requirePersonCaller` (the next rule),
  a helper imported from another module that is handed nothing of the request (`await currentUser()`; no parameter,
  body, `headers()` or `cookies()`), or a module-level value. Never `auth.pendingSecondFactor()`, whose person has not
  passed a required second factor. Never a parameter of the handler or of another wrapper's
  function, a value read from the request (`(await request.json()).user`), or one captured from an enclosing function.
- The org of `authorize(user, orgId, action, subject)` and `abilityActorFromUser(user, orgId)` is the session's
  active org, since the person is judged with the role they hold there: `user.orgSlug`, or the id the kit's lookups
  resolve for it (`orgIdForSlug(db, tenantId, user.orgSlug)` from `@sssb/kit/db/org-lookup`, after
  `tenantIdForSlug(db, user.tenantSlug)` from `@sssb/kit/db/tenant-lookup`; `orgIdentityForSlug` too). Both lookups
  are the kit's, on each request, before `authorize`: they note in the process which row the session's slugs name, and
  the id is checked against that. For a person with standing anything else is refused with a 403 when it runs: another
  org's slug or id, and an id, or a tenant id, read with a query of your own or taken from a lookup cached across
  requests (`unstable_cache`, `'use cache'`). Such an id passes while another request has read the same rows in that
  process, so it can work in development and fail on a fresh server instance: the server's log then says that a row
  was never read (`SSSB authorize: refused an org…`). (A person without standing, role `none`, is in no org for any rule,
  so their org decides nothing.) The check
  fails an org taken from the request (a body, a path segment, the query string, an id looked up for a slug the body
  names). To act in another org a person switches to it, and a person who must be judged in an org their session is
  not in (a token bound to it) is built with `abilityActorFromCredential`, which reads their standing there. A unit
  test that mocks those lookups tells the kit which row the session's org is with `noteSessionOrg` from
  `@sssb/kit/testing/session-org`, passing the ids the mocks answer; never call it outside a test.
- A route a person may call with a token of your own in a header (a command-line tool's personal API token) as well as
  with the session resolves the caller with `requirePersonCaller(request, verifier)` from
  `@sssb/kit/server-lib/person-caller`, inside `withPortErrors`, and authorizes its `actor`:
  `const { actor, tenantId, org } = await requirePersonCaller(request, cliTokens)`, then
  `authorize(actor, action, subject)`. The verifier (`PersonCredentialVerifier`, `{ header, verify }`) lives in a
  module of its own and is imported by name (or as a namespace import's member, never a property of an imported
  object); one written in the route fails the check. Its `header` is `x-` and
  lowercase letters, digits and hyphens, never `Authorization`, which the distribution replaces; `verify(token)` returns
  the person, tenant, org and credential (`kind` one of your `AppPersonCredentialKind`s, `id` the token row's), or null.
  With the header present the token decides: one that does not verify, or a person no longer a member, is a 401, never
  the session. Without it, the session is read. Revoke a person's tokens when they leave a tenant: their standing is
  re-read by org, never which tenant their account names. The cross-site guard still runs first, so a token caller sends a JSON
  body on a POST, PUT or PATCH. Never resolve a token in a helper of your own: one that reads the header through
  `headers()` inside itself passes the check unseen, which is the shape this rule replaces. A login trade (a route that
  turns a one-time code a signed-in person approved into a token) acts as nobody: name it in `authz-exemptions.mjs`
  with a `calls` gate on the function that redeems the code.
- A service key's token must name the app in `aud`. Only a counterparty that cannot be changed is let off: an operator
  sets `no_audience_reason` on that one row of `service_keys`, saying who and why, and its tokens may then leave `aud`
  out, for at most five minutes each, on a route that admits them. A route admits them by passing
  `{ allowNoAudience: true }` as `verifyServiceCaller`'s options (`@sssb/kit/service-auth/verify`), which the wrapper
  that verifies a `service/` route's caller takes from the route and hands on: `withServiceCaller(handler, options)`.
  Every other route refuses such a token with the same 401 as any other failure, so a named key reaches only the routes
  that pass the option: pass it on the routes that counterparty calls, and on no other. Never set the reason for a
  caller you can change, nor on a key the counterparty also signs with for another service: whoever it sends such a
  token to can use it here. The identity then has `noAudience: true`.
- A token may be at most 15 minutes old, or 5 with no audience. A route that wants its callers' tokens younger passes
  `maxTokenAge`, in seconds, in the same options: the smaller limit applies, so a value above SSSB's changes nothing, and
  one that is not a finite number above zero throws on every request.
- A machine's payload over 1 MB, the most a request body may hold behind `SssbApp`, goes straight to the store:
  `mintMachineUpload` and `confirmMachineUpload` (`@sssb/kit/server-lib/machine-upload`), each called by a `service/`
  route of yours after it authorizes. Pass the owner from the verified `identity`, never from the request, and keep the
  name, the content type and the ceiling constants of the route's. Use only the key confirm returns: the upload's own
  key can still be written to. Mint with the id of the row the payload belongs to
  (`uploadId`), or record the id you are given in a row of your own when you mint: nothing expires a confirmed object, and
  without its id you can neither delete it nor find it in the `erase` hook. That row then has one upload, apart from
  confirms at the same instant, which can each keep an object; use the key your own route recorded. Delete each upload
  with `deleteMachineUpload` when you are done with it, and in the `erase` hook where it holds personal data;
  `storage.list(machineUploadsPrefix(spec, owner))` finds one that nothing names. Confirm copies
  the object within its own request, so keep the ceiling to what the store copies well inside 30 seconds.
- The check proves that a handler can reach `authorize(...)`, not that every path through it does, nor that it
  comes before the mutation. Call it before the mutation and before any `try` (except one whose `catch` always
  rethrows, as in the next rule), on a path every request takes: after `auth.requireUser()` and the lookups that give it the org, never
  inside a condition or a loop.
- Every mutation (POST, PUT, PATCH, DELETE) runs inside `withPortErrors(request, async () => …)` from
  `src/app/api/respond.ts`, which calls SSSB's cross-site guard, `refuseCrossSite(request)` from
  `@sssb/kit/server-lib/cross-site`, before anything else and returns its refusal: 403 to a request a browser marks as
  sent from another site (`Sec-Fetch-Site` other than `same-origin` or `none`), and 415 to a POST, PUT or PATCH that is
  not `application/json`, a body-less one included. The session is a cookie the browser attaches by itself, so without
  the guard a page on a sibling subdomain could send a plain-text POST, with no preflight, that runs as the person. Keep
  the guard's two lines (`const refused = refuseCrossSite(request)`, `if (refused) return refused`) as the first
  statements of your `withPortErrors`, and send `content-type: application/json` on every mutating `fetch`. The
  `authz-mutations` check fails a mutating handler whose first statement (after the simulated-mode 404, if it has one,
  with no `else`) is neither `return withPortErrors(request, …)` on its own request, its other arguments function
  literals or names, with an imported `withPortErrors` that opens with those two lines, nor those two lines themselves,
  an authorization exemption notwithstanding: nothing may run before the guard, a parameter's default included.
  A route whose caller is a machine, which sends no cookie, is spared while it passes its gate: under `webhooks/` a
  signature or shared-secret wrapper (Mailgun posts a form), under `service/` `withServiceCaller`; their wrappers map
  errors without the guard. A Server Action is not asked: Next aborts one whose `Origin` names another host, unless
  `serverActions.allowedOrigins` lists it.
- A person who may not act gets the same answer, status and body, whether or not a thing the request names exists:
  a row by its id in the path, an org by a slug in the body, anything a lookup keyed by request input finds. So no such
  lookup answers before `authorize` when the session alone can decide: authorize on the active org the session
  resolves to first, then look the thing up, scoped to the active org (another org's row is missing too). When the
  decision needs the row itself (a two-sided subject, whose requester and responder orgs only the row knows), the
  lookup comes first, and a missing row and a refusal are the one error:
  `if (!row) throw new NotFoundError()`, then
  `try { authorize(…) } catch (error) { throw error instanceof ForbiddenError ? new NotFoundError() : error }`, both
  errors from `@sssb/kit/ports/errors`, so `withPortErrors` gives both one answer. That `catch` always rethrows, so the
  check still counts the call. The check cannot see the order of a lookup and an `authorize`, so this rule is kept by
  hand; pin it with a route test that sends an existing id and a missing one as a person who may not act, and expects
  identical answers.
- A Server Action is a POST endpoint: every export of a `'use server'` file, and every function whose body opens
  with `'use server'`, calls `authorize(...)` by the same rules, lives under `src`, and can match no exemption. It
  resolves the user inside the action, `const user = await auth.requireUser()` as its first line, never from a closure
  or an argument: an inline action that closes over the `user` its page resolved replays the person as they were when
  the page rendered (Next encrypts the closure into the page), and an argument is whatever the client sends. The
  app serves routes and pages from `src/app` alone: a root-level `app/` directory, a `pages` directory beside `src` or
  inside it (the Pages Router), a file named `route.<ext>` with an extension the check does not read (`route.mts`), a
  page file below named with `.mts`, `.cts`, `.cjs`, `.mdx` or `.md` (`page.mdx`), or a `next.config` that sets
  `pageExtensions` at all (the check does not read custom extensions) fails it. A private folder
  (`_lib`), which Next does not route, holds no route or page the check reads; a Server Action there is still judged.
- An exemption is an entry in the app's `authz-exemptions.mjs` (`{ files, prefixes }`, keys relative to
  `src/app/api`), with a reason and a `mustMatch` gate; it covers every verb of the routes it names (a `reads-only`
  entry, reads only), each judged on
  its own. A mutating route outside `src/app/api` can match no exemption.
- A route or screen that reads org-scoped data authorizes the read too, as `src/app/api/items/route.ts`'s GET does
  (`authorize(user, orgId, 'read', …)`): the session's org says where a person is placed, not that they may read there.
  The role `none` (a fixed org source gives it to every signed-in user by default: `params.auth`) is placed in the home
  org with no standing in it. The check enforces it for route handlers and pages (the next rule), and does not guess
  which reads are org-scoped: a read handler that names an import (other than those below), a helper, `fetch` or
  `process.env` authorizes. A
  read of the caller's own things authorizes its self-only subject (`Notification`, `NotificationPref`), and a service
  caller its machine actor. A read handler that reads nothing passes without it: it names nothing from outside itself
  but inert globals (`Response`, `Date`, `URL`, `JSON`), a `const` bound to a primitive literal (not an object or
  array), `NextResponse`, `redirect`, `permanentRedirect` and `notFound` from `next/navigation`, and SSSB's `appMode`
  and `isSimulated`, so it works only on its request, as a liveness probe does, or a CORS preflight whose headers are
  written inline (under the `service/` prefix too, where any other read is wrapped by `withServiceCaller`). Any other read that is genuinely not org-scoped (a public one, a preflight whose headers object comes from a module,
  a provider's verification handshake) names an exemption with a `reads-only` gate,
  `{ kind: 'reads-only', names: { corsHeaders: '@/lib/cors' } }`: the read may then name, besides those inert
  values, only the listed imports (by exported name; not a default import), each from the module the entry pins it to,
  so the reason covers exactly what it reads; every name listed must be in use. A pin is the specifier the import
  writes when it is not relative and resolves (`'next/headers'`, `'@sssb/kit/adapters/fake/auth'`, an alias's
  `'@/lib/cors'`), or the path from the app's directory, with its extension, of the file the import resolves to or of
  the one that declares the name under that name (`'src/seed/index.ts'`); a pin that is the path of a file in the app
  is only ever a path. An import of the name from any other module fails the read and the entry. The gate holds for a handler that is a function: one exported as a
  wrapper's result (`export const GET = withPortErrors(…)`) cannot use it. A
  value of the route's own file (a headers object, a helper) cannot be listed, since code of the file can change it:
  put it in a module and list the import. Such an
  entry applies to reads only (a mutation at its path keeps the gate it had), and it is the one kind that may sit
  outside `src/app/api`, under `outsideApi: { files, prefixes }` with keys relative to `src/app`, or name one file
  under SSSB's `webhooks/` prefix (a provider's verification handshake). A key names a dynamic segment literally
  (`[locale]/feed.xml/route.ts`), and a route group's `(name)` or a slot's `@name` is not part of it, as it is not
  part of the URL. A route under an
  intercepting segment (`(.)x`, `(..)x`) fails the check: serve the handler from a route that does not intercept.
- A page is a read too. Every `page`, `layout`, `template`, `default`, `loading`, `not-found`, `global-not-found`,
  `forbidden` and `unauthorized` file under `src/app`, and every metadata route (`sitemap`, `robots`, `manifest`,
  `opengraph-image`, `twitter-image`, `icon`, `apple-icon`), with a route's extensions: its `default` export,
  `generateMetadata`, `generateImageMetadata`, `generateSitemaps` and `generateViewport` are each judged as a read
  handler is, and fail the check the same way. A `'use client'` component file is not judged: it reaches data only
  through routes (a metadata route always is). Besides the inert values above, a page reads nothing when it names only
  the session (`auth.getCurrentUser()`, `auth.requireUser()`, `auth.signInPath()`, `auth.refusal()`,
  `auth.pendingSecondFactor()` and `auth.listMyOrgs()`, never `auth` itself, another member of it, or an `auth` from any other module: `auth.listMembers`
  is a team's member list), its copy and locale (`setRequestLocale`, `getTranslations`, `getMessages` and `getLocale`
  from `next-intl/server`, `hasLocale` and `useTranslations` from `next-intl`, `routing.locales`), React's `use` (a sync
  page's `use(params)`; not `headers()` or `cookies()` from `next/headers`, whose Cookie and Authorization carry the
  session's credential: a page that reads them names them in its entry, `{ headers: 'next/headers' }`),
  `canInActiveOrg`, `isDemoMode`, `sameOriginPath`, `getTenantTheme`, Mantine's `mantineHtmlProps` and a default-imported stylesheet or
  image named by a relative specifier or a tsconfig `paths` alias, with no `?` or `#`, whose file exists and is not
  code beside one of the same name (a bare specifier, a package's asset included, is never one); a component it only
  renders as a JSX tag, declared in a `'use client'` module (a barrel's re-export is followed to it), in an installed
  package (under a `node_modules` at the app or above it, not a workspace link or a pnpm `file:` or `link:`
  dependency, which are your own code) or in SSSB's kit; a component of its own file it only renders, which is read as part of it; a real adapter's component it loads with
  `const { Form } = await import('…')` (alone, or in an awaited `Promise.all`) only to render it; and an imported Server
  Action it only hands on as a JSX attribute's whole value (`<form action={saveItem}>`, never called), declared in a
  `'use server'` module under `src` (a barrel's re-export is followed to it) or opening its own body with
  `'use server'`, written as such (an escaped `'use\x20server'` is no directive). A component it hands the action to may
  call it, even while rendering; that is safe because the check judges the action itself, which must reach `authorize`
  on its own path. Anything else it names
  (the seed, a port, a data helper, a server component of your own, in the app or a workspace package) means it
  authorizes, as `src/app/[locale]/(protected)/dashboard/page.tsx` would before reading the team's data, or, only if
  it reads nothing org-scoped, has a `reads-only` entry under `outsideApi` keyed by its file, as `authz-exemptions.mjs`
  names the sign-in page's, or an `outsideApi.prefixes` entry above it, which covers the pages under it as it covers the
  routes. A route group is dropped from the key, so a group's layout shares its parent's (`[locale]/layout.tsx`). A page
  under an intercepting segment (`(.)x`) can match no entry: it authorizes or reads nothing. `auth` used any other way,
  and a value of the page's own file, are refused outright: no entry can excuse them, so such a page authorizes. For a
  value of the file (a `const LINKS = [...]`), write it inline where the page uses it, or move it into a module and
  list the import in the page's entry; a `const` bound to a primitive literal is already inert.
- A component from an installed package, SSSB's kit or a `'use client'` module is out of the check's sight, as a
  helper in another module is. A server component of your own (in the app, or a workspace package it links or reaches
  by a path or an alias) is named instead, since it may load its own data: load the data in the page,
  authorize there, and hand the component the rows. A person the page's `authorize` refuses gets its `ForbiddenError`
  instead of the page, so a page a person without standing may open checks `canInActiveOrg` first and sends them
  where they have something to see.
- Team management is the kit's. Mount its handlers, one line each, from
  `@sssb/kit/server-lib/team-handlers` under `src/app/api/org/`, as the generated app does:
    - `invites/route.ts`: `inviteToTeamPOST` as POST;
    - `invites/[id]/route.ts`: `revokeInviteDELETE` as DELETE;
    - `members/[id]/route.ts`: `changeMemberRolePUT` as PUT and `removeMemberDELETE` as DELETE;
    - `route.ts`: `renameTeamPUT` as PUT.

    The generated app's team page, `src/app/[locale]/(protected)/org/`, shows them through `OrgScreen` and
    `useTeamActions` (`@sssb/kit/components/team-actions`). An invitation's link lands on `src/app/[locale]/accept-invite/page.tsx`,
    which renders `AcceptInvitationPage` (`@sssb/kit/server-lib/accept-invite-page`), and in simulated mode posts to
    `src/app/api/auth/accept-invite/route.ts`, which opens with the simulated-mode 404 and calls `acceptInvite`
    (`@sssb/kit/adapters/fake/auth`): an app that invites mounts both. Who may do what is `Membership`'s and `Org`'s rule:
    - a team's managers act;
    - an admin acts on anyone and grants any role but `none`, admin included;
    - staff never acts on an admin and never grants admin;
    - nobody acts on themselves;
    - the auth port refuses to take the team's last admin away (`LastAdminError`, a 409 `last-admin`).

    If a route of your own calls the auth port's `updateMemberRole`, `removeMember` or `revokeInvite`, it keeps the
    handlers' rules itself:
    - it reads the target in the session's active team's `auth.listMembers` (the active member, or the pending
      invitation), which lists a member whose account lost its standing too;
    - it passes the session's tenant (`tenant: { tenantSlug: user.tenantSlug }`) to the call, as to the list;
    - it authorizes `update` or `delete` on `Membership` with the target's `ownerId` and `memberRole` and, for a change,
      the `grantRole`;
    - it answers a refusal as a missing target;
    - it passes the role it read as `expectedRole`, so the change is refused (a 409) if an admin changed it meanwhile;
    - it asks for a recent second factor before it changes or removes a role.

    A team's name lives in its row and in its identity provider's organization, so rename both with `renameTeam`
    (`@sssb/kit/server-lib/team`), never the row alone. Whatever reads a team's name without a session reads the row.

- In `appAbilityRules`, grant org-scoped access through the `sameOrg` you are handed, never by a role alone: `sameOrg` is
  false for a person without standing, and a rule that grants because a role is not some other role would grant
  `none` too.
- Under a fixed org source (`params.auth.orgSource` `'fixed'`) everyone has the role `none` or `restricted`, and both
  are restricted (`AuthUser.restricted` and the actor's `restricted`), so `restricted` cannot tell your own admins from
  anyone else. Grant your own people from your own data (a field on the subject, such as its publishers; your own table
  in a route or screen) BEFORE any denial on `restricted`, in `appAbilityRules` and wherever a route or screen reads
  `user.restricted`: a check that denies on `restricted` first locks out everyone, your own admins included. Key that
  grant on `actor.userId`, never an email, which another product on a shared instance may let anyone claim. Every person
  credential reaches your rules (a token, an inbound email from an authenticated sender: the same `userId`), so a grant
  meant for the person at the keyboard also checks `actor.credential?.kind === 'session'`. Your rules see `none` in no
  org (`sameOrg` is false), so a grant that must be scoped to the home org needs `defaultRole: 'restricted'`. Before a
  route or page passes `authorizedByApp: true` to `loadPeopleNames` or `loadAuditActors`, it authorizes on such a
  subject of your own (your own admins, from your own data), never on `Membership`, which under `restricted` admits
  every signed-in person, another product's people included; an `appPeople` reader it passes keeps to the tenant and
  team of the `scope` it is handed.
- A team's audit trail shown as a list is read on `AuditEvent`: the team's admins and staff, operators through the
  staff org, and nobody else. Its route calls `authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))`
  (`@sssb/kit/server-lib/audit-list`) on its own path before it reads anything; its page sends a person
  `canReadAuditList(user)` refuses elsewhere, then authorizes the same. Under a fixed org source `AuditEvent` admits no
  one: export `auditListSubject` from `src/app-config/audit.ts`, returning a subject of your own that your rules grant
  to your admins (the rule above), never one of SSSB's. The conformance suite's `audit-seam` check fails one that
  admits a stranger: of role `none`, or `restricted` unless the org source is `provider`, in an org of nobody's, and of
  the source's `defaultRole` in your home org. Your `AppSubjectType` names no subject of SSSB's, or the kit does not compile. Under a fixed org source
  the list names people only from your `appPeople` reader (passed to `loadAuditPage`) or a `peopleDirectoryRecords`
  rule: with neither, every actor is "Someone" and the actor filter is hidden. The list passes `authorizedByApp`
  itself.
- An inbound-email handler (`src/app-config/inbound-email.ts`) matches a person only by `ctx.fromEmail`, which is null
  unless the message's `From` header names one plain address and the mail provider verified a DKIM signature made by
  that address's domain itself (`ctx.senderAuthenticated`). File anything else `unmatched`, or attribute it to a system
  actor of your own, never to a person found by `ctx.claimedFrom`, which anyone can write. A provider's webhook
  signature proves only that the provider posted the message. A route that feeds intake passes the `From` header as
  `from` and the provider's verdict as `senderVerdict` (for Mailgun, `mailgunSenderVerdict(form)` from
  `@sssb/kit/service-auth/mailgun`), never the envelope sender, which no signature covers. It passes the message's
  `Message-Id` as `messageId` (for Mailgun, `mailgunMessageId(form)`), so a provider's redelivery is answered from the
  first delivery's row and runs no handler; without one, every delivery runs the handler again. A handler runs at most
  once per message, so `ctx.emailId` is the key for any side effect it must not repeat. Answer
  `InboundRunInFlightError` (`@sssb/kit/inbound-email/intake`), a delivery that arrived while another runs the
  handler, with a 503, so the provider comes back later. A handler whose run was never recorded is filed `failed`, with
  a line in the server's log (`SSSB inbound email: <id> ran its handler, and its outcome was never recorded`) to alert
  on, and a person decides whether its work happened. Keep a handler's run inside `INBOUND_RUN_IN_FLIGHT_MS` (two minutes):
  past it, a redelivery takes the run for lost.
- An inbound address names the team's tenant, `<tenant-slug>.<org-slug>+<handler>@<domain>`: build the addresses you
  hand out with `formatInboundRecipient({ tenantSlug, orgSlug, handler, domain })` (`@sssb/kit/core/inbound-email`),
  `tenantSlug` the team's (`user.tenantSlug`). Intake looks the team up in that tenant alone. The single-tenant shape,
  `<org-slug>+<handler>@`, names the tenant a fixed tenancy configures, else the deployment's only tenant, and nothing
  once a multi tenancy has two, so never hand it out where a second tenant may come. Your mail provider's route matches both (`.*\+.*@<domain>`, or every
  address of the domain).
- Anything granted by email address, such as a role an admin pre-authorized for an address and a person takes up when
  they sign in, is granted only when `user.emailVerified` is `true` (`AuthUser`, from `auth.getCurrentUser()` or
  `requireUser()`): an unverified address is whatever the person who signed up typed, and a provider that lets one sign
  up without confirming it would hand your grant to anyone who types the address.
  `if (!user.emailVerified) throw new ForbiddenError('email address not verified')`, before the lookup by address, and
  compare `user.email` only after it. It is fail-closed: `false` when the provider says the primary address is unverified,
  says nothing, or has none, and only the primary address counts, never a secondary one. The check belongs to every
  path that grants by address, a credential's too: `getMember(orgSlug, userId)` carries the same field in
  `MemberStanding`, which is absent (read as `false`) from a stand-in that does not say. `auth.listMembers` does not
  carry it (the provider's member list does not say, and one call per member would): decide a grant from the person's own
  session or standing, never from a member list. Seed a person with `emailVerified: false` (`SeedPerson`) to see the
  refusing path in a simulated world.
- A person's second factor is `user.secondFactor` (`AuthUser`). Read it with `hasSecondFactor(user)` from
  `@sssb/kit/core/second-factor`, which reads an absent field as no factor and never counts backup codes alone. Setting
  one up, removing it and renewing backup codes go through a `SecondFactorClient` (`@sssb/kit/ports/second-factor`),
  which acts only on the signed-in person and asks for a fresh proof before a removal or a renewal, and before a
  set-up by a person who already holds a factor (a phone: a code texted to it, or a backup code). That set-up proof is
  asked in the page: someone holding a stolen session who calls the identity provider's own API is stopped only by the
  provider (cutover row `auth-second-factor`). The security page
  (`src/app/[locale]/(account)/security/page.tsx`) reads only the session and passes the person's `secondFactor` through
  to the screen, so by the page rules above it needs no `authorize`.
- A deployment requires a second factor of sessions with `params.auth.secondFactor`: `'off'` (the default), `'all'`, or
  `{ some: { orgs?, roles?, people? } }` (`people: true` asks the app's own `secondFactorRequiredFor`, exported from the
  abilities seam). Under `some` a person any of whose teams matches any scope is covered in every team of theirs, and
  standing in the operator org always covers. A mistyped org slug matches nobody, so it covers nobody: check the slugs.
  Under a multi tenancy a slug is not tenant-qualified, so it covers the team of that name in every tenant; and `roles`
  matches the person's role in a team, never the restricted flag (`user.restricted`) alone.
  The auth port enforces it on the server, from the session itself: a covered session that has not passed one is nobody
  to the app. `auth.getCurrentUser()` answers null and `auth.requireUser()` throws `SecondFactorRequiredError`, which
  `src/app/api/respond.ts` answers 401 `{ error: 'second-factor-required' }` (checked before `AuthRequiredError`, which
  it extends), with which a client can send the person to the security page rather than to sign in. In real mode a
  browser's `fetch` from such a session has been seen to answer 401 `unauthorized` instead, while a navigation gets
  `second-factor-required`: read either 401 as a refusal. Nothing in SSSB's clients reads that body yet: a session that
  becomes pending while a page is open sees its calls fail until the next navigation, which the sign-in page routes to
  the security page.
- What such a session still reaches: sign-in, accept-invite, sign-out, the security page, the identity provider's own
  browser API and, in simulated mode, the Simulator's enrolment routes. The security page stays out of `(protected)`, reads `auth.pendingSecondFactor()` (which
  answers who the person is and what they have set up, nothing to authorize with), and sits under no layout that
  redirects: the conformance suite's `second-factor-page` check holds it there. Its `(account)` layout may frame it for
  a person who is signed in (`auth.getCurrentUser()` answers one) and leaves it bare for a pending session; once that
  session counts, the frame appears around a page that mounts again, so the page passes a signed-in person's
  same-origin `returnTo` to the screen as `continueTo`, which offers it as Continue. The sign-in page sends a person whose
  `auth.refusal()` says `second-factor-required` to it, with `returnTo`. Once they have an authenticator app there, a
  code from it (the step-up's check, `SecondFactorClient.verify()`) lets them continue in the same session where the
  identity provider then counts it (Clerk does, with no new sign-in: cutover row `auth-second-factor`), with signing in
  again as the fallback.
- Before an action that outlives the session or reaches what a stolen session should not (minting a personal token,
  approving a command-line sign-in, granting someone a role, sending an invitation, creating a webhook endpoint), ask
  for a recent second factor on the route's own path, after `authorize(...)`, where the deployment requires one of the
  person: `if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })`, with
  `requireRecentSecondFactor` from `@sssb/kit/server-lib/second-factor`. It throws `SecondFactorStepUpError`
  (`@sssb/kit/ports/errors`) unless the session passed a second factor that recently. Called without the guard it is
  the stricter choice: it asks every person on that route for a recent factor, the setting off included, and sends one
  with no authenticator app to set one up first. Nothing holds your own routes to it: SSSB's own helpers step up only
  team management (above) and personal data (below). `src/app/api/respond.ts` already answers it, through the kit's
  `mapPortError`, with 403 `{ error: 'second-factor-step-up', maxAgeMinutes, enrol, signInAgain? }` (`enrol` is true for
  a person with no authenticator app: nothing set up, or a phone alone, which a step-up cannot ask for): add no mapping
  of your own for it (an error of your own goes in `mapPortErrors`, before the kit's). Make the call from the browser through
  `useSecondFactorStepUp` (`@sssb/kit/components/auth/second-factor-step-up`), which asks for a code on SSSB's own dialog
  and makes the call once more. Its client is the security page's: `useRealSecondFactorClient()` from
  `@sssb/kit/adapters/real/security-form` in real mode, `simulatedSecondFactorClient()` in simulated mode. Where the
  real client must be loaded with `import()` (a component that also serves simulated mode), render
  `RealSecondFactorClientBridge` from the same module and keep the client it hands back, as the generated app's
  `src/app/[locale]/step-up-glue.tsx` does. SSSB's own personal-data helpers ask for one in the last ten minutes wherever the deployment requires a second
  factor of the caller: asking for a copy and downloading it, and asking for, approving and resuming an erasure. A
  download is a navigation, which shows no dialog: have its route answer a `?check` request with
  `stepUpForPersonalData(user)` alone and a 204, after the same lookup and `authorize` as the download
  (`@sssb/kit/server-lib/personal-data-routes`), and let the browser navigate only after that 204, made through the
  hook's `run`.
- A step-up refuses a session that began before a second factor now on the person's account was added, however recent
  its check (`signInAgain: true`; `AuthUser.sessionPredatesSecondFactor`): someone holding only a stolen session could
  have added that factor, an authenticator app or a phone, through the identity provider's own API. The dialog asks for
  no code then and tells the person to sign out and sign in again. In real mode SSSB records the factors it sees on the
  account, and when it first saw each, in the account's private metadata under `sssbSecondFactorsSeen`, so a person
  signs in again once after adding a factor, and a person who already has one once after you upgrade, before a step-up
  passes. Leave that key alone
  in your own Clerk code, and never replace a user's private metadata whole (`replaceUserMetadata`), which drops it and
  sends everyone with a factor to sign in again.
- Turning the setting on revokes no token minted before, and credentials with no session, personal tokens and inbound
  mail, are not covered by it or by the step-up.
- An account with no factor set up is protected only once its owner sets one up: whoever holds its password can sign
  in as pending and enrol first.

## UI

- No hard-coded UI strings: all copy goes through next-intl, accessible names, placeholders, titles and alt text
  included (`sssb/no-jsx-literals`, `sssb/no-literal-a11y-copy`). The app's namespaces live in `messages/en.json` and
  `messages/es.json`; the framework ships its own catalog, and the two are composed wherever messages load, with
  `composeMessages` from `@sssb/kit/i18n/messages` (the static demo's `src/demo-static/messages.ts`): the app's over the
  framework's. The composed catalogs stay key- and placeholder-identical.
- To change the framework's copy (the sign-in screen's subtitle, the team switcher's label), put the key in your own
  catalog under its framework namespace, `"auth": { "signInSubtitle": "…" }`, in every locale: your message wins on the
  server, in emails, in a person's copy of their data and in the static demo. An override names a message the
  framework's catalog has, and may leave out the framework's arguments and tags but use no other, nor format one as a
  value it is not (a date as plain text); the conformance
  suite's `i18n-partition` check holds it there, and names an override whose key an upgrade renamed or removed.
- The deployment's theme tokens (primary color, radius) are `config/theme.ts`, held in `params.ui.theme` and exported
  by the identity seam as `themeTokens`. A tenant whose seed record sets its own keeps them (`themePrimaryColor`,
  `themeRadius`), and the conformance suite's `theme-tokens` check fails a seed token SSSB does not take. Never fork
  `getTenantTheme` to change either. The rest of its theme is SSSB's: text on a filled control, a link and an outline,
  light or subtle control clears WCAG AA's 4.5:1 in every color, and 7:1 as text where the reader's system asks for more
  contrast. Render it through `ThemeProvider` (`@sssb/kit/components/theme-provider`), never Mantine's provider, which
  writes none of SSSB's text colors (the `theme-provider` check). Anything else of your own (a palette, the text colors
  in `other.sssbText`, Mantine's other settings) goes in the identity seam's optional `themeOverride` export, plain data
  `getTenantTheme` merges over SSSB's, never in the layout (a `cssVariablesResolver` of your own is passed to
  `ThemeProvider`, which merges it over SSSB's): the `theme-contrast` check holds every theme the app renders (the
  deployment's and each seed tenant's, with your override, in the light scheme) to those minimums, and names the control
  that falls short. Opt out of it only with a reason.
- Screens are router-agnostic: they live in `src/components`, and the files under `src/app` are thin wrappers with no
  logic, so the `file://` static demo still builds.
- The signed-in page frame (the header, a sidebar, whatever surrounds the page) is one component,
  `src/components/app-frame.tsx`, taking `AppFrameProps` (`@sssb/kit/components/app-frame`). The protected layout
  renders it through its client glue, `src/app/[locale]/(protected)/frame-glue.tsx`, and the static demo passes it to
  `DemoShell` as `frame`. Change the layout there, never in one host. Each host wires the parts it hands over, so a part
  is written once and wired twice: a nav, say, is one router-agnostic component of links that takes a function from a
  page to its address, which the glue answers with a server path (`/${locale}/<page>`) and the static demo with a hash
  route (`#/<page>`), passing it as `nav`. The name goes home without loading the page when the glue passes its router's push as `onHome`. A frame that leaves `AppHeader` out keeps `data-testid="active-tenant"` on the tenant's name. A page of yours under
  `(protected)` gets its twin in the demo through `DemoShell`'s `appRoute` (read the route with `matchHashRoute`, from
  `@sssb/kit/demo-static/hash-route`).
- SSSB's page screens (`SecurityScreen`, `ProfileScreen`, `OrgScreen`, `AuditListScreen`, `PersonalDataRequestsScreen`,
  `PersonalDataHeldNoticeScreen`) are whole pages by default, each with its own `main` and `h1`. A frame that brings its
  own `main` renders `ScreenLayout` (`@sssb/kit/components/screen-layout`) once, around the page, in
  `src/components/app-frame.tsx`: `embedded` drops the screens' landmark, width and vertical padding on both hosts,
  and keeps their `h1`. `classNames` and `styles` style each part (`ScreenPart`: `root`, `heading`, `card`, `table`,
  `button`, and buttons by weight, `primaryButton`, `secondaryButton` and `dangerButton`), which carries `data-part`
  (a button's names both, `[data-part~="dangerButton"]`); `bare` drops the cards' border, padding and radius, leaving
  only the defaults of Mantine's Card stylesheet for your `card` class to replace, and buttons take their look from
  your Mantine theme. Parts reach the six screens' own cards and buttons, not the sections they hold from elsewhere (the
  profile's notification, agreement and personal-data sections, the team screen's webhook endpoints card, the security
  screen's set-up, confirm-identity and backup-code steps), which keep Mantine's look. Each screen takes the same keys
  as props, a prop winning. Where your page heads a screen itself, pass the screen `headingId`, your heading's id, and give that heading
  `tabIndex={-1}`: the screen renders no `h1`, and the security screen moves focus to yours where it would to its own.
- An audit row is shown through `describeAuditEvent` (`@sssb/kit/core/audit`): label each of your audit verbs in your
  catalog's `auditActions` namespace (`auditActions.<verb>`), as plain text, and name actors from
  `loadAuditActors(deps, user, { ids })` (`@sssb/kit/server-lib/audit-actors`), `ids` being the actors of the rows your
  server read for the team (at most 500), never ids a request sends. It authorizes the member list first, then names current members, former members of the team from the people directory (on the team's own rows only), and last the people of an `appPeople` reader of your own (your own table, by id). Under a fixed org source, which lists no members, pass `authorizedByApp: true` after your own authorization (Authorization): the directory, then your reader. `loadPeopleNames`
  (`@sssb/kit/server-lib/people-names`) names people by id the same way for any other screen. An operator acting on a team from the operator org is recorded only in the operator org, so that team's rows name them only if they are, or were, one of its members. Never look up an erased
  person's pseudonym (`erased:<uuid>`).
- A team's activity page is SSSB's list, not a query of your own (another surface that shows audit rows follows the
  bullet above). A `GET` route of yours parses the cursor (`parseDbKeysetCursor`) and the filters
  (`parseAuditListQuery`, `@sssb/kit/core/audit-list`), answering 400 for either it cannot read, and calls
  `loadAuditPage` (`@sssb/kit/server-lib/audit-list`) with them, the zone the screen sends as `tz`, a translator with
  no namespace over the merged catalog in the reader's locale (`getTranslations({ locale: user.locale })`) and a
  clamped limit; answer its `AuditListQueryError` with a 400. Your page parses the same filters from its URL, sending
  one it cannot read to the plain path, so the address never claims a filter that is not applied. Your `'use client'`
  glue renders `AuditListScreen` (`@sssb/kit/components/audit-list-screen`) and fetches your route with `tz` set to
  `useDisplayTimeZone()`, else the browser's zone. Search matches verbs by label or name, the shown names of the team's
  200 most recent actors, SSSB's writers and your `subjectSearch`, never a row's `detail`. Group your verbs for the
  filter with `auditVerbGroups` in `src/app-config/audit.ts`, labelling each group `auditGroups.<id>` as plain text in
  every catalog you ship, and list `auditGroups` (and `auditActions`, for your verbs' labels) in `APP_NAMESPACES` in
  `src/app-config/messages.ts`.
- The list never shows the rows of a person's copy of their own data (`PERSONAL_COPY_AUDIT_ACTIONS`,
  `@sssb/kit/core/audit`). Any other surface that reads `audit_events` leaves them out too, and authorizes on
  `auditListSubjectFor(user)` or a narrower subject, never `Membership` or `Org`, which every member may read.
- The list's detail lines and links are your hooks, which your route passes to `loadAuditPage` (`details`, by verb, for
  your own verbs only, SSSB's keeping their own; `subjectSearch`; and `appPeople` if you keep people of your own), never
  exports of a seam module, which the static demo bundles. A hook is handed rows an erasure did not touch, never their
  actors. It reads your tables only in `context.scope.orgId`, answers only for a subject `context.can('read', …)` admits
  (its `orgId` the row's `org_id`, never the slug), and names a person only through `context.personLabels`, called
  outside `context.withTenant`. Prove it with `expectAuditHooksScoped` (`@sssb/kit/testing`), handing it every hook
  your route passes; its seed must create real records in another team of the tenant, since a foreign row naming a
  record that does not exist passes without proving anything. What a hook should say
  about a change, record on the audit row as an id or a code (`detail`), never a name or an address.
- Times are shown in the display time zone, with the zone's short name; storage stays UTC. The zone is the person's
  own, else their team's, else `params.ui.timeZone` (an IANA name, which `SssbApp` passes as `DISPLAY_TIME_ZONE`, the
  one `pnpm dev` reads); with none set, every time renders as before. SSSB's notices name their days in the zone of
  whoever reads them: the bell in its reader's, an email or SMS in its recipient's team's, else the deployment's (a
  person's own zone lives on their account, which a deployment reads only in their session; the simulated world reads
  it). Schedule summaries keep UTC, and an app's own notification copy formats its own values. The locale layout renders `DisplayTimeZone` (`@sssb/kit/server-lib/display-time-zone`) inside
  `NextIntlClientProvider`, around everything that shows a time, and the static demo gives `DisplayTimeZoneProvider`
  (`@sssb/kit/components/time-zone`) a zone of its own, never by importing `config/params.ts`, which would put every
  parameter in its bundle. A component of your own formats an instant with `formatInstant` (`@sssb/kit/core/time-zone`)
  and `useDisplayTimeZone()`, or with next-intl's `useFormatter()` (for a person who chose their browser's zone, an
  outer provider's `formats`, `now` and `onError` do not reach it). A person sets theirs where `ProfileScreen` is given
  `initial.timeZone`, saved by sending the screen's values to `auth.updateProfile` as they are (`''`, "none of my own",
  clears it); an org admin sets the team's through a route of yours that authorizes `update` on the `Org` and calls
  `setOrgTimeZone` (`@sssb/kit/db/org-time-zone`), as `OrgTimeZoneCard` expects. Under a fixed org source the ordinary
  rule admits no one to update the `Org`: authorize on a subject of your own.
- Each notification kind the app registers has, in every locale, its preferences label and every key its
  `appNotificationCopy` returns that the channels the app delivers on use (the title and body for the bell and email,
  the subject and the link's label for email, `smsKey` for SMS), in the catalog's `appNotifications` namespace. The label is `kind<Name>`, the kind in
  PascalCase (`ticket.assigned` is `kindTicketAssigned`; `kindLabelKey`, `@sssb/kit/core/notifications`, derives it as
  the grid does). The conformance suite's `notification-copy` check reads the copy's keys by calling it with a stand-in
  payload, whose every field reads as the text `sample` and is strictly equal to no string or number (a method called on it returns it
  again, which is truthy), so name the keys without reading the payload: a copy that picks a key by a value
  (`p.status === 'failed'`) is checked for the branch the stand-in takes, the other branches are your own tests', and a
  key built from a value (`` `title${p.status}` ``) is asked for as `titlesample`. A copy that throws for it fails the
  check.
- SSSB's screens offer only what the app uses. The notification preferences grid (`NotificationPrefsSection`) offers
  the channels the app delivers on, which the notifications seam's optional `notificationChannels` export declares
  (`export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email']`; every channel without
  it), and the fan-out sends on no other: the declaration governs the delivery of every kind, SSSB's own included (a
  job's end, a copy of a person's data being ready), not only what the grid offers. The two notices of an erasure that
  must reach someone go out in-app as well, whatever it says: a held erasure's (`personal-data.erasure-held`), from
  whose entry in the bell a team admin pauses it, and the operators' alarm that one keeps failing
  (`personal-data.erasure-stuck`). They arrive in the bell, `NotificationBell` as your frame's `bell`: an app that
  announces held erasures, or whose operators read the alarm in the app, renders it. `notifyMember`
  answers `true` only when a channel took the notice, or when none was due (the member's own preferences turned the kind
  off, or left only email and they have no address). A channel you add (SMS through a provider, say) is
  delivered on only once it is listed. The Simulator shows its SMS tab only to an app that delivers on SMS. The grid
  offers every registered kind, less the held-erasure notice under `notifyDuringHold: 'none'`; pass `kinds` to offer
  fewer (`job.completed`, say, in an app with no job kinds) and `channels` to offer fewer channels, and `title` and
  `hint` to render one section per group of your kinds. The static demo's team page shows the webhook endpoints card
  unless the webhooks seam exports `webhookEndpoints = false`; on the server, your team page mounts the card or not.
- Notification emails use SSSB's template unless the notifications seam exports `notificationEmailHtml`
  (`NotificationEmailHtml`, `@sssb/kit/core/notifications`), which then makes the HTML part of every notification
  email, SSSB's kinds included, on the server and in the static demo alike; SSSB keeps the plain-text part, and
  invitations and the digest keep SSSB's templates. It is handed the kind, the locale and the copy already translated and
  HTML-escaped, with the link (when there is one) an absolute `http:` or `https:` URL, escaped the same way: interpolate
  them as they are, never escape them again, and never build markup from anything else a person typed. Keep it pure (no
  React, no DOM, no I/O, not `async`), since the seam is bundled for the browser too. A template that throws, or returns
  anything but a non-empty string, sends SSSB's template instead, with a warning in the server's log. A kind's link is
  the absolute `http:` or `https:` URL its caller passes as `actionUrl` (`notifyMember` and `notifyAdmins` take one, and
  the static demo's `world.notifyMemberOf` and `world.notifyAdminsOf` take it as a last `{ actionUrl }`); a relative
  one, or one with a user name or password in it, is dropped, with a warning naming the kind.
- Terms, privacy notice and copyright are yours: their text, any pages or settings for them, and the footer, in your own
  layout. SSSB's sign-in and invitation screens take them as an optional `legal` node, shown below the card: pass it
  wherever you render `SignInScreen`, `AcceptInviteScreen`, `AcceptInviteShell` or `AcceptInvitationPage`, in every branch of the page, and to
  `DemoShell` in your static demo. Make it a `'use client'` component, since a page
  may render one without authorizing, with its copy and accessible names from your catalog. Nothing renders without it.

## Tests

- Keep `src/sssb.conformance.test.ts` (SSSB's conformance suite) and `tests/contract/rls-contract.test.ts` (the
  contract runner on real Postgres). Leave a check out only by a named opt-out with its reason,
  `optOut: { '<check id>': '<why>' }`. `sssb doctor` fails when the Vitest config does not run them. The suite's
  `appDir` is the app's own directory: it refuses, while the file is collected, one that is not the package the suite
  file sits in.
- A test that needs a scratch directory calls `makeTestTmpDir()` or `makeTestTmpDirAsync()` from
  `@sssb/tools/testing/tmp-dir`, never `mkdtemp` directly. A script that runs Vitest as a gate goes through
  `sssb check-tmpdir-leak`.
- E2E specs live in `tests/e2e/` and reach the framework only through `@sssb/kit/testing/e2e` (`sssb check-e2e`).
  Playwright's `workers` stays 1: every worker shares one `.data` behind one dev server.
- Dead code fails `knip`. Never silence a finding with a broad ignore; add the narrowest entry, with its reason.

## The dev loop

- The simulated world's database is pglite, which `@sssb/kit` takes as a peer, `@electric-sql/pglite`
  `^0.5.11 || ^0.6.0`: the app declares it in its `dependencies` (a generated app starts on 0.6) and moves between the
  two when it chooses. Each pglite major runs its own PostgreSQL major (0.5 runs 18, 0.6 runs 19), and neither opens a
  world the other wrote: after a move, delete `.data/pglite` (or all of `.data`), or reset the world from the
  Simulator. The dev server says so if you forget, and a snapshot taken under the other is refused. A later pglite major
  joins the range only once SSSB has tested it, in a release that says so: never install one outside the range.
- Scheduled work runs in dev only when something ticks it: the app's `pnpm tick` calls the running dev server's cron
  route once, and `DEV_TICK_SECONDS=<n> pnpm dev` ticks it every n seconds. The ticker is off by default and stays off
  under e2e. The cron route (`src/app/api/webhooks/cron/route.ts`) stays behind `withWebhookSecret`: never add a
  bypass for the ticker.
- The Simulator panel on `pnpm dev` is SSSB's: `src/app/api/simulator/[...path]/route.ts` serves it and the locale
  layout renders it, both in simulated mode only. Each handler in that route file opens with the simulated-mode 404 and
  imports SSSB's handler after it; that first line is what exempts the route from `authorize(...)`, and SSSB's handler
  runs the cross-site guard itself. A simulated-only POST route of your own (a dev sign-in, a Simulator route you add)
  returns `withPortErrors(request, …)` right after that first line, so the guard refuses what a page on another site
  sends to a developer's machine without a preflight. The check asks this of every mutation under
  `src/app/api/simulator/` but the catch-all's, whose guard is in SSSB's handler. A simulated-only stand-in for
  something a browser posts a form to (an edge gate's password form) opens instead with the 404, then
  `const refused = refuseCrossSiteAcceptingForms(request)` and `if (refused) return refused` (from
  `@sssb/kit/server-lib/cross-site`): the same 403 to another site, and a form or multipart body let through; read the
  body with `request.formData()`, never `request.json()`, which a page can reach with a JSON body labelled a form. The check
  accepts that guard only right after the 404, so it never reaches a real build; put the route under
  `src/app/api/simulator/`, where the 404 also exempts it from `authorize(...)`. A simulated build can be hosted, which
  is why the cross-site rule stays.
- A simulated world signs anyone in without a credential, so SSSB bounds who can drive it. On every simulated server
  but a hosted demo (your `next dev`, an e2e build), `withAuthProxy` answers 403 `dev-host` to every page and route
  addressed to a name other than `localhost`, a name under it (`<name>.app.localhost`) or an IP address, since a page
  on a DNS name its owner points at your machine is same-origin to the browser and no other guard stops it: reach the
  server by one of those, never by a `.local` name or a tunnel's. A world keeps at most 20 snapshots (a save under a
  new name past that is 409). A hosted demo (`DEMO_MODE=1`), which anyone who reaches it drives, saves and deletes no
  snapshot and takes at most 200 inbound messages from the Simulator; it still resets, restores and loads presets. A
  simulated-only route of your own that hands out a secret every caller of a `webhooks/` route shares (a copy of a
  webhook-secret route) answers 404 on a hosted demo too, right after its simulated-mode 404:
  `if (isDemoMode) return new Response(null, { status: 404 })`, with `isDemoMode` from `@sssb/kit/adapters/index`.
- An app that serves many hosts under one parent domain, where a page on one posts a form to another, passes that
  parent to the same guard: `refuseCrossSiteAcceptingForms(request, { siblingsOf: 'app.localhost' })`, the parent
  written as a string literal there, which the check reads. A same-site post then passes only as a form navigation
  (`Sec-Fetch-Mode: navigate`) to a route addressed on a host exactly one label under the parent, whose `Origin` is
  `null` or such a host on the app's own scheme and port, and whose `Referer`, if any, is too. Every other same-site
  post, and every cross-site one, is still a 403. The parent has at least two labels: browsers treat a single label,
  `localhost` included, as a public suffix, so `list.localhost` to `page1.localhost` is cross-site and never passes;
  serve dev and e2e hosts as `<name>.app.localhost` instead. A top-level domain, a wildcard or an IP address throws,
  and the check refuses it. A post with `Origin: null` names no host, port or depth, so any page of the parent's site
  can send one: under `app.localhost`, a page another program on the machine serves under it, on any port; under a
  subdomain of a domain other products share, any of their pages. Choose a parent that is the whole site,
  `<app>.localhost` or a registrable domain only the app serves.
- In a linked git worktree the app's ports are derived per checkout, so parallel sessions never adopt each other's dev
  server; `pnpm exec sssb port`, run from the app, prints its port. An app declares its port slot in its package.json,
  `"sssb": { "port": { "name": "ledger", "default": 3800 } }`, and reads its override from `LEDGER_PORT`; its scripts and
  Playwright config name no slot (`sssb tick`, `sssb dev-tick`, `originForApp(__dirname)`), so they read it. Every app of
  a workspace needs a slot of its own, which `sssb doctor` checks: `pnpm exec sssb add-app <slug>` gives a new app one.
- Before finishing a change, run `pnpm verify` from the workspace root. Format with `pnpm lint:fix`, never by hand.
  Commit messages are conventional commits; the commit-msg hook runs commitlint.
