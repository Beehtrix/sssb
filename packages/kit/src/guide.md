# SSSB app guide

The rules for an app built on SSSB (`@sssb/kit`). Paths are relative to the app's own directory, the package that
depends on `@sssb/kit`. `pnpm exec sssb guide` copies this file into your repository under a hash stamp, with its topic
files beside it: edit nothing in the copies, rerun the command after an upgrade, and review the diff. Most rules are
enforced by the `@sssb/eslint-plugin` preset, SSSB's conformance suite or `sssb doctor`, whose messages say what to do;
keep the rest by hand.

This core is what every change keeps, and it is always loaded. The detail is in topic files, read on demand: in your
workspace the `sssb-guide/` directory beside this copy (`sssb-guide/data.md`, say), and in `@sssb/kit` the `guide/`
directory beside `guide.md`. **Before you
touch what a row names, read its topic in full**: each rule there has bitten someone.

| Before you touch                                                                                                                 | Read                      |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| a vendor SDK, an LLM call, `process.env`, `config/params.ts`, a URL you build, a webhook target, an upload limit, `src/proxy.ts` | `vendors-and-environment` |
| a job kind, its handler, schedule, retries or who its end notifies                                                               | `jobs`                    |
| a query, a migration, a table, a database role or function, a paged list                                                         | `data`                    |
| a table or column that names a person, storage objects, erasing or exporting a person's data                                     | `personal-data`           |
| any `route.ts`, page, layout, Server Action, ability rule or authorization exemption                                             | `authorization`           |
| a personal API token, a service key, a machine upload, inbound email, a grant by email address                                   | `callers-and-tokens`      |
| team management, member roles, anything that shows or records audit events                                                       | `teams-and-audit`         |
| sign-in, the security page, the second-factor setting, an action that asks for a recent second factor                            | `second-factor`           |
| a screen, a page's look, copy, the theme, the page frame, times, legal text                                                      | `ui`                      |
| a notification kind, a channel, notification emails, the preferences grid                                                        | `notifications`           |
| tests, the dev server, the dev ticker, ports                                                                                     | `tests-and-dev-loop`      |
| the Simulator, the world clock, a hosted demo, a secret field's demo fill, where simulated mode differs from a deployment        | `simulator`               |

`node_modules/@sssb/kit/dist/api-index.md`, from the app's directory, lists every published subpath of `@sssb/kit` with the names it exports and
a line each: search it before you read a source file. SSSB's Claude Code plugin (`/sssb:new-entity`, `/sssb:new-slice`, `/sssb:new-job`,
`/sssb:new-notification-kind` and the rest) walks the common changes file by file.

## The seam

- The app extends the framework only through the `@sssb/app-config/*` seam, the modules in `src/app-config/`.
  Register new subjects, jobs, event kinds, tables and migrations there. Never edit or patch a framework base union or
  registry.
- An answer SSSB asks on the server alone that needs the deployment's parameters (`config/params.ts`) or server code
  goes in `src/app-config/server.ts`, the one seam module nothing the browser bundles imports (the personal-data
  topic's people directory is its first). A personal-data hook or a job handler reaches the app's own server code (its
  ports) through `context.app`, the seam's `appContext`, never by importing it, not even with `import()`.
- Import `@sssb/kit` only by a published subpath, a key of its `exports` map, never by a path into the package
  (`sssb/no-path-into-kit`). Everything else in the package is internal.

## Vendors and environment

- Vendor SDKs (`@clerk/*`, `@aws-sdk/*`, `@anthropic-ai/*`, `@sentry/*`, `posthog-*`, `mailgun.js`, `pg`) are imported
  only in an app's real adapters, `adapters/real/`, loaded with `import()` when `!isSimulated`
  (`@sssb/kit/adapters/index`), and in the few places that run outside the request path (the topic names them). Everything else codes against a port: SSSB's (`@sssb/kit/ports/*`) or one the app owns.
- Read `process.env` only in `adapters/real/`, Next's instrumentation hooks, tests and the app-root tool configs.
  Deployment parameters live only in `config/params.ts`; secrets never enter the repository.
- `pnpm dev` stays hermetic: no docker, no credentials, no network, nothing that phones home. Anything that needs real
  accounts or money is a row in the workspace's cutover checklist, never a blocker.

## Data

- Tenant-scoped queries run only inside `db.withTenant()`, using only the `trx` it hands you. `getDb()` is banned under
  `src` and `config` (`sssb/no-raw-db-handle`).
- A change in the database writes its audit row in the same transaction: `await recordAuditEventIn(db, trx, {...})`
  (`@sssb/kit/db/audit`).
- A list that can grow pages through `@sssb/kit/db/keyset`, never `LIMIT`/`OFFSET`.
- App migrations are numbered 1001 and up in `src/app-config/db/migrations/`, listed in that directory's `index.ts`. A tenant table
  copies the row-level-security pattern of the generated app's `1001_items.ts`, gets its isolation proofs in
  `src/app-config/db/rls-proofs.ts`, and grants `app_user` only the row privileges a route needs. After any database
  change, run `pnpm test:contract` from the workspace root.
- Every table the app's migrations create is classified in `src/app-config/personal-data.ts`, in the change that
  creates it (the conformance suite's `personal-data` check).

## Authorization

- Every exported handler in a `route.ts` under `src/app`, reads and mutations alike, calls `authorize(...)` from
  `@sssb/kit/authz/authorize` on its own path, on a path every request takes (never inside a condition, a loop or a
  `try` that swallows its refusal), before it changes anything, as the generated app's
  `src/app/api/items/route.ts` does. A page, layout or metadata route that reads data is a read too. The conformance
  suite's `authz-mutations` check reads every handler and page.
- The actor is the caller the handler resolved for its own request (`const user = await auth.requireUser()`), never a
  parameter or a value from the body. The org is the session's active org (`user.orgSlug`, or the id
  `orgIdForSlug` resolves for it), never one the request names.
- Every mutation a browser can send runs inside `return withPortErrors(request, async () => …)` from
  `src/app/api/respond.ts`, whose first lines are SSSB's cross-site guard; send `content-type: application/json` on
  every mutating `fetch`. (Machine callers under `webhooks/` and `service/` have wrappers of their own: the topic.)
- A person who may not act gets the same answer whether or not the thing the request names exists: authorize on the
  session's org first, then look the row up scoped to it (a two-sided subject, which only its row can judge, is the
  topic's exception).
- Before an action that outlives the session or reaches what a stolen session should not (minting a personal token,
  approving a command-line sign-in, granting a role, sending an invitation, creating a webhook endpoint), ask for a
  recent second factor after `authorize(...)`, as the `second-factor` topic says: nothing enforces it on your routes.
- Grant anything by email address only when `user.emailVerified` is `true`.
- A Server Action is a POST endpoint: it resolves the user inside itself and authorizes, like a route.
- A route may instead be one line that re-exports a handler SSSB's kit declares (team management, personal data); an
  exemption is an entry, with its reason and gate, in the app's `authz-exemptions.mjs`.

## Teams, jobs and notices

- An org slug names one team within a tenant, and another tenant may hold the same slug: every org-scoped call to the
  auth port names the tenant too (`auth.listMembers(user.orgSlug, { tenantSlug: user.tenantSlug })`).
- A route that submits a job for a person passes `requestedBy: user.id` to `submitJob` (`@sssb/kit/db/jobs`). A
  recurring kind every team runs is named in the jobs seam's `teamSchedules`, never only in the seed, which a
  deployment does not have; a job handler never reads the seed.
- Each notification kind has its preferences label and its copy's keys in every catalog, under `appNotifications`.

## UI

- No hard-coded UI strings: all copy, accessible names and alt text included, goes through next-intl, in
  `messages/<locale>.json` for each locale the app serves (the identity seam's `locales`), key- and
  placeholder-identical.
- Screens are router-agnostic, in `src/components`; files under `src/app` are thin wrappers, so the `file://` static
  demo still builds. The signed-in frame is one component, `src/components/app-frame.tsx`.
- Render the theme through SSSB's `ThemeProvider` (`@sssb/kit/components/theme-provider`), never Mantine's provider.

## Tests and the loop

- Keep `src/sssb.conformance.test.ts` and `tests/contract/rls-contract.test.ts`; leave a check out only by a named
  opt-out with its reason. Scratch directories come from `makeTestTmpDir()` (`@sssb/tools/testing/tmp-dir`). E2E specs
  live in `tests/e2e/`, reach the kit only through `@sssb/kit/testing/e2e`, and run with one worker.
- Dead code fails `knip`: never silence it with a broad ignore.
- Before finishing a change, run `pnpm verify` from the workspace root; format with `pnpm lint:fix`. Commit messages
  are conventional commits, lowercase, with a header line (type, scope and subject) of at most 100 characters (the
  commit-msg hook runs commitlint).
