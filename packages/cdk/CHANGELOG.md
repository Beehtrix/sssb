# @sssb/cdk

## 0.39.0

### Minor Changes

- The Migrator makes a single tenancy's tenant and home org rows

The release notes: https://github.com/safeinsights/sssb/blob/v0.39.0/docs/releases/v0.39.0.md

## 0.38.0

### Minor Changes

- A deployment cap on a person's live personal API tokens, and revoking them on your own transaction

The release notes: https://github.com/safeinsights/sssb/blob/v0.38.0/docs/releases/v0.38.0.md

## 0.37.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.37.0/docs/releases/v0.37.0.md

## 0.36.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.36.0/docs/releases/v0.36.0.md

## 0.35.0

### Minor Changes

- `params.audit.retentionDays`: the scheduled tick purges audit rows older than a period you set
- A longer server timeout is one parameter, and the tick's windows follow it

The release notes: https://github.com/safeinsights/sssb/blob/v0.35.0/docs/releases/v0.35.0.md

## 0.34.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.34.0/docs/releases/v0.34.0.md

## 0.33.0

### Minor Changes

- `SssbApp` alarms on the kit's warning lines, alerts where `alerts` says, and keeps its logs for `logRetention`
- A cron tick's database alarm fires on a failed tick, and the stateful snapshot covers `serverCode`

### Patch Changes

- `SssbApp` takes a cron tick with retries, extra tick rules, a domain, a web ACL and the server's code as props

The release notes: https://github.com/safeinsights/sssb/blob/v0.33.0/docs/releases/v0.33.0.md

## 0.32.0

### Minor Changes

- The app guide is a short core your agents always load, with topic files they read on demand

### Patch Changes

- An API index of `@sssb/kit`, and a README in each package
- SSSB's packages cite nothing a workspace cannot open

The release notes: https://github.com/safeinsights/sssb/blob/v0.32.0/docs/releases/v0.32.0.md

## 0.31.0

### Minor Changes

- `SssbApp`'s database refuses connections without TLS
- A stack deploy no longer puts the server's placeholder back over its live code

The release notes: https://github.com/safeinsights/sssb/blob/v0.31.0/docs/releases/v0.31.0.md

## 0.30.0

### Patch Changes

- A synth prints no bundle summary, and a generated workspace's jscpd names its clones without printing them

The release notes: https://github.com/safeinsights/sssb/blob/v0.30.0/docs/releases/v0.30.0.md

## 0.29.1

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.29.1/docs/releases/v0.29.1.md

## 0.29.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.29.0/docs/releases/v0.29.0.md

## 0.28.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.28.0/docs/releases/v0.28.0.md

## 0.27.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.27.0/docs/releases/v0.27.0.md

## 0.26.2

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.2/docs/releases/v0.26.2.md

## 0.26.1

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.1/docs/releases/v0.26.1.md

## 0.26.0

### Patch Changes

- The storage bucket expires machine uploads that were never confirmed
- A machine caller can send its token as `Authorization: Bearer` through the distribution

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.0/docs/releases/v0.26.0.md

## 0.25.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.25.0/docs/releases/v0.25.0.md

## 0.24.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.24.0/docs/releases/v0.24.0.md

## 0.23.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.23.0/docs/releases/v0.23.0.md

## 0.22.1

### Patch Changes

- @sssb/tools@0.22.1

## 0.22.0

### Patch Changes

- @sssb/tools@0.22.0

## 0.21.0

### Minor Changes

- 27e6197: ### The people directory records people from their own sessions

    **Kind.** operator

    **Action.** optional

    **What changed.** The auth port now records each signed-in person in the people directory (migration 0028), from
    their own session, in the team it acts in: their name and, only while the identity provider says it is verified, their
    primary address. A name that is the person's id or holds an `@` (an identity provider may put the address in place
    of a missing name) is recorded as none. It writes at most once an hour per person per team per server process (at
    once when the name or address changes), waits at most a second for the database, never fails a request over it, and
    writes nothing while an erasure of the person runs or once the sighting is two minutes old. A session still owing
    a second factor the deployment requires, a refused one, and a token or inbound-email caller are never recorded. Under
    the identity provider's organizations it records a person with standing in a bound team; under a fixed org source,
    nobody unless the app's `peopleDirectoryRecords` rule admits them (the seam entry in this release). New setting
    `params.auth.peopleDirectory`, which `SssbApp` passes on as `AUTH_PEOPLE_DIRECTORY`: `'sign-in'` (the default) or
    `'off'`, which records nothing.

    **To adopt.** Nothing is required. The directory holds people's names and verified addresses: say so in your privacy
    notice. An app that names people from a table of its own and wants none kept sets
    `auth: { …, peopleDirectory: 'off' }` in `config/params.ts`.

    **Now deletable.** What naming people from the directory replaces is under "Name people by id, from the people
    directory, under either org source", in this release.

### Patch Changes

- @sssb/tools@0.21.0

## 0.20.2

### Patch Changes

- @sssb/tools@0.20.2

## 0.20.1

### Patch Changes

- @sssb/tools@0.20.1

## 0.20.0

### Minor Changes

- 06fbeaa: ### A deployment's display time zone: `params.ui.timeZone`

    **Kind.** operator

    **Action.** optional

    **What changed.** `SssbApp` reads `params.ui.timeZone`, an IANA name such as `America/Chicago`, refuses one that is not
    (and any key under `ui` it does not know) at synth, and sets `DISPLAY_TIME_ZONE` on the server. The server throws on a
    `DISPLAY_TIME_ZONE` that is not a zone name. Left out, nothing is set and times render as before.

    **To adopt.** To show times in one zone to everyone whose team and profile set none, add
    `ui: { timeZone: 'America/Chicago' }` to `config/params.ts`. A deployment not built by `SssbApp` sets
    `DISPLAY_TIME_ZONE` itself. `pnpm dev` reads `DISPLAY_TIME_ZONE` alone, not `params.ui.timeZone`: set it in your dev
    environment to see the zone there. If your `config/params.ts` already has a `ui` block of its own and passes it to
    `SssbApp`, move or rename its keys: `SssbApp` now refuses any key under `ui` but `timeZone` and `theme`.

- 86bb486: ### Theme tokens from deployment config

    **Kind.** seam

    **Action.** optional

    **What changed.** A deployment can set its primary color and radius in config: `params.ui.theme`, which
    `getTenantTheme` reads through a new optional export of the identity seam, `themeTokens`, and `SssbApp` checks at synth.
    Each token is the tenant's own seed value, else the deployment's, else what it was before; it holds under every org
    source. `SeedTenant`'s `themePrimaryColor` and `themeRadius` are now optional, `getTenantTheme`'s slug may be left out,
    and the token types are published at `@sssb/kit/core/theme-tokens`. A conformance check, `theme-tokens`, fails an app whose
    `params.ui.theme` and `themeTokens` differ. With neither set, pages render as before and the check passes.

    **To adopt.** Add `config/theme.ts`:

    ```ts
    import type { ThemeTokens } from '@sssb/kit/core/theme-tokens'

    export const theme: ThemeTokens = { primaryColor: 'violet', radius: 'sm' }
    ```

    Put it under `ui` in `config/params.ts` (`ui: { theme }`, beside any `timeZone`), and in `src/app-config/identity.ts` write `export { theme as
themeTokens } from '../../config/theme'` (both are needed: the app renders the export, synth checks the parameter,
    and the conformance check holds them together). A tenant whose seed record sets a token keeps it, so leave the token
    out of the record of a tenant that should take the deployment's. Code of yours that reads `themePrimaryColor` or
    `themeRadius` from a `SeedTenant` must now allow for `undefined`.

    **Now deletable.** A seed record added or edited only to give a deployment its look; a hand-merged theme override
    around `getTenantTheme` for the primary color or radius.

### Patch Changes

- @sssb/tools@0.20.0

## 0.19.0

### Minor Changes

- 0f3a47b: ### A deployment can require a second factor of every session, or of some

    **Kind.** operator

    **Action.** optional

    **What changed.** `params.auth.secondFactor` (the server's `AUTH_SECOND_FACTOR`) says which signed-in sessions must
    have passed a second factor. `'off'` is the default, and nothing changes. `'all'` requires it of every session. With
    `{ some: { orgs?, roles?, people? } }`, a person's sessions need it when any scope matches any of their teams: `orgs`
    (team slugs), `roles` (the person's role in a team) and `people: true` (the app's own rule,
    `secondFactorRequiredFor`, exported from its abilities seam). A person covered in one team is covered in all of them,
    since some of what a session reaches is the person's across teams. Under `some`, standing in the operator org, whose
    manage-all reaches every team, always requires it. It is enforced in the auth port, on the server, from the
    session itself: Clerk's factor-verification age (`fva`), never whether the person has set a factor up. A session
    without one is nobody to the app, so every page, layout and API route treats it as signed out, and `requireUser`
    throws `SecondFactorRequiredError` (a 401). Only the security page and the simulated enrolment routes reach the person
    (`auth.pendingSecondFactor()`). A session passes only when the person also has a factor set up. Personal tokens
    and inbound mail have no session and are not covered. `SssbApp` refuses a setting that is half there or means nothing:
    `some` with no scope; under `orgSource: 'fixed'`, `orgs` or `roles`. The server refuses to start with `people: true`
    when the app exports no rule.

    **To adopt.** Leave it out (or `'off'`) to change nothing. To require it, set it in `config/params.ts`:

    ```ts
    auth: { tenancy: 'multi', orgSource: 'provider', secondFactor: 'all' }
    // or: secondFactor: { some: { orgs: ['ops'], roles: ['admin'] } }
    ```

    Then turn on Clerk's authenticator-app and backup-code strategies (cutover row `auth-dev`). Turn it on only once your app's security page is reachable by a person without a second factor (out of `(protected)`) and its sign-in page sends such a person there, which this release's scaffold change describes: until then, they are sent to sign in and cannot get past it. To name people,
    export `secondFactorRequiredFor` from `src/app-config/abilities.ts`
    (`SecondFactorRule`, from `@sssb/kit/ports/auth`) and set `people: true`. Name people by user id, never by email, and
    read through `ctx.db`: the module is bundled for the browser too, so it imports types only. Anything but `false`
    requires a second factor. Before you mint a personal token, approve a command-line sign-in, or grant anything that
    outlives the session, ask for a recent second factor where the setting covers the person:
    `if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })` (the entry "Ask
    for a recent second factor before a sensitive action").

    **Now deletable.** A hand-rolled check of `hasSecondFactor(user)` in a layout that sends people to the security page
    (it never covered API routes).

### Patch Changes

- Updated dependencies [768684c]
    - @sssb/tools@0.19.0

## 0.18.0

### Patch Changes

- @sssb/tools@0.18.0

## 0.17.0

### Patch Changes

- @sssb/tools@0.17.0

## 0.16.0

### Patch Changes

- @sssb/tools@0.16.0

## 0.15.0

### Minor Changes

- c646159: ### An erasure log in storage, its key, and the replay after a backup restore

    **Kind.** operator

    **Action.** required

    **What changed.** Every finished erasure now writes an entry to storage at
    `personal-data-log/<tenant id>/<request id>.json`, holding keyed hashes of the person's id and addresses (under the new
    secret `ERASURE_LOG_KEY`), the evidence pseudonym and the day, and nothing in the clear. The scheduled tick reads the log
    and erases again anyone a database restore brought back, under the same pseudonym (its answer gains `erasureReplay`).
    `findErasedPseudonyms` (`@sssb/kit/server-lib/personal-data`) finds the pseudonym of a disputed agreement acceptance
    from the address a person gives. A real deployment that uses storage now requires the key; `SssbApp` creates it in
    Secrets Manager and gives the server its ARN, `ERASURE_LOG_KEY_SECRET_ARN`, and `@sssb/tools`' deployment check
    (`secretGrantProblems`) now allows the server's read on that one secret beside the cluster's own, and nothing more.

    **To adopt.** On `SssbApp`, deploy the stack (`cdk deploy`) before the new server code: it creates the secret and sets
    the variable. Elsewhere, set `ERASURE_LOG_KEY` on the server to a random string of at least 32 characters, from a
    secret store, and keep it: an erasure logged under a lost or rotated key is never replayed after a restore. Every process that boots the real
    registry with storage needs the key, or the ARN and the right to read it: the server, and a CodeBuild job runner too;
    `@sssb/tools`' deployment check accepts the read on the server's role alone, so a stack whose runner is given the key
    fails it until safeinsights/sssb#405 is settled.
    With `params.ports.storage` `none`, nothing is required and no log is kept. Then work through the cutover rows
    `erasure-log-key` and `erasure-restore-drill`, and say in your privacy notice how long database backups are kept.

### Patch Changes

- d219103: ### What an erasure does to the identity provider's account

    **Kind.** operator

    **Action.** optional

    **What changed.** A new auth setting, `params.auth.accountErasure` (`AUTH_ACCOUNT_ERASURE`), says what an erasure does
    to the identity provider's account: `'keep'` (the default) leaves it and removes only your app's footprint (its
    memberships of your teams, its invitations, the team it last had open); `'delete'` deletes it, unless the account also
    belongs to an org outside your tenant's. Under a fixed org source (`params.auth.orgSource: 'fixed'`, a single tenancy)
    your tenant has no provider orgs to place an account by, so `'delete'` deletes only an account whose tenant claim names
    your tenant, and keeps one that claims none, which on a shared instance may be another product's user, as under
    `'keep'`; set the claim on your people's accounts if you want theirs deleted. Under the provider's org source the
    account's orgs decide, claimed or not. `SssbApp` checks the value at synth, and the server at boot.

    **To adopt.** Nothing, unless you want erased accounts deleted from your identity provider: set
    `params.auth.accountErasure: 'delete'` in `config/params.ts`, and only if your app owns its provider instance (never on
    one shared with another product).

- d12a3e3: ### Copies of people's data expire in the bucket

    **Kind.** operator

    **Action.** optional

    **What changed.** `SssbApp`'s storage bucket expires objects under `personal-data/` after 8 days, the life of a copy of
    a person's data plus its cleanup window, so a copy a database restore left without its row does not stay. The erasure
    log under `personal-data-log/` is untouched. The rule changes the bucket in place. CloudFormation now owns the bucket's
    lifecycle configuration: the deploy that adds this rule replaces whatever rules the bucket had (S3's
    `PutBucketLifecycleConfiguration` replaces a bucket's configuration whole), so a rule added by hand outside the stack
    is lost: add it in the stack instead, with `addLifecycleRule` on the construct's `storageBucket`.

    **To adopt.** A deploy replaces any lifecycle rule added to the bucket by hand: move such a rule into the stack first.
    Otherwise nothing on `SssbApp`: the next deploy adds the rule. A deployment that brings its own bucket adds an
    expiration rule on the prefix `personal-data/` after 8 days, and none on `personal-data-log/`.

- Updated dependencies [d219103]
- Updated dependencies [c646159]
- Updated dependencies [6ae3252]
- Updated dependencies [0037343]
- Updated dependencies [6ae3252]
- Updated dependencies [4530aa2]
    - @sssb/tools@0.15.0

## 0.14.0

### Patch Changes

- @sssb/tools@0.14.0

## 0.13.0

### Minor Changes

- c041b9a: ### The scheduled tick wakes the database first, and answers 503 when it cannot finish

    **Kind.** operator

    **Action.** optional

    **What changed.** On a cluster that pauses (Aurora Serverless v2 at minimum capacity 0), the tick's first database call
    waited for the resume, 12 to 14 seconds, past the schedules' 6-second window, so a cold tick spawned nothing and still
    answered 200. The tick now wakes the database first (one small read) and counts the sweep's, the schedules' and the
    retries' windows from its answer; no delivery starts after 16 seconds from the request's start, and nothing else after
    18, so a tick still ends inside the server's 30 seconds. A tick on a database that is up runs as before. The tick's JSON
    gains `wakeMs`. `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`) now throws `DatabaseUnavailableError` when
    the wake fails or does not answer by 18 seconds (nothing ran), and `ScheduledTickIncompleteError` when the tick ran but
    a wake of a second or more left a drain no time to start anything, or the jobs port's sweep threw. The new
    `scheduledTickResponse` answers those with a 503 and `Retry-After: 5`, and `SssbApp`'s tick function invokes the server
    once more after it (after a 500 too, which is what a route that calls `runScheduledTick` itself now answers); its
    timeout is now two minutes.

    **To adopt.** Make the cron route one line, so a failed tick is a 503 the scheduler retries rather than a 500:

    ```ts
    import { scheduledTickResponse } from '@sssb/kit/server-lib/scheduled-tick'
    import { withWebhookSecret } from '@sssb/kit/service-auth/webhook'

    export const POST = withWebhookSecret(() => scheduledTickResponse())
    ```

    The route's test: a test that matches the whole body with `toEqual` adds `wakeMs: expect.any(Number)` (one that uses
    `toMatchObject` needs nothing). If the test mocks `@sssb/kit/adapters/index`, the tick now calls the database's
    `ready()` and reads one row of `tenants` before anything else, so the mock's `db` must be a working one (the fake
    database is). To pin the new answer, hand the mock a database whose `ready()` rejects and expect a 503 with
    `retry-after: 5` and `{ ok: false, error: 'database-unavailable' }`. A scheduler of your own that POSTs the route should
    run it again on a 503. The tick gives up on its wake at 18 seconds whatever `DATABASE_RESUME_BUDGET_MS` says.

    **Now deletable.** A warm-up call or a separate earlier schedule that wakes the database before the tick.

### Patch Changes

- @sssb/tools@0.13.0

## 0.12.0

### Patch Changes

- @sssb/tools@0.12.0

## 0.11.0

### Patch Changes

- @sssb/tools@0.11.0

## 0.10.2

### Patch Changes

- c68305c: ### Dependency floors raised to November's releases

    **Kind.** none

    **Action.** none

    **What changed.** The packages' own dependency ranges move up to current releases, with no peer range changed.
    `@sssb/kit`: `@anthropic-ai/sdk` `^1.14.0`, the six `@aws-sdk/*` clients `^3.1179.0`, `@clerk/nextjs` `^7.10.10`,
    `@formatjs/icu-messageformat-parser` `^3.5.23`, `@mantine/form` `^9.8.2`, `@sentry/nextjs` `^11.20.0` and `jose`
    `^6.2.18`. `@sssb/eslint-plugin`: `ignore` `^7.0.17` (from `^5.3.2`; the patterns the preset and your
    `sssb.vendors` entries use match as before), `typescript-eslint` `^8.74.0` and `eslint-config-prettier` `^10.1.9`.
    `@sssb/tools`: `postcss` `^8.5.34`. A newly generated workspace's app asks for `@mantine/core` `^9.8.2`, `next-intl`
    `^4.16.2` and `vite` `^8.4.0`, and its infra for `aws-cdk-lib` `^2.278.0` and `aws-cdk` `^2.1149.0`. Sentry 11.20
    installs two more default integrations on Node, `ClickHouse` and `PiAi`; SSSB's privacy baseline keeps only the
    default integrations on its allowlist (Sentry 10's, and their two 11.x successors), so it drops both and what Sentry
    collects is unchanged.

    **To adopt.** Nothing is required. The new floors resolve on the next `pnpm install` after the upgrade; a workspace
    that lists one of these packages itself keeps its own range.

- Updated dependencies [c68305c]
    - @sssb/tools@0.10.2

## 0.10.1

### Patch Changes

- @sssb/tools@0.10.1

## 0.10.0

### Minor Changes

- 7794ad6: ### The pg transport connects over verified TLS

    **Kind.** operator

    **Action.** required

    **What changed.** On the `pg` transport the server and the Migrator now connect to Postgres over TLS that checks the
    server's certificate chains to a trusted root and names the host it connects to (libpq's `verify-full`). Before, TLS
    was only what `DATABASE_URL` asked for, which on `SssbApp` was nothing, and the URL the Migrator builds from the
    secret carried none. Two optional variables set it: `DATABASE_SSL_MODE` (`verify-full`, the default when unset or empty, or `disable`) and
    `DATABASE_SSL_ROOT_CERT` (the absolute path of a PEM file whose certificates are then the only roots trusted). `SssbApp`
    sets both on the server and the Migrator, trusting the Amazon CA bundle in the Lambda Node.js runtime
    (`/var/runtime/ca-cert.pem`). A `DATABASE_URL` that sets `sslmode`, or any other `ssl*` parameter or `uselibpqcompat`,
    is refused at boot, because `pg` would let it override the mode. The Data API transport is unchanged.

    **To adopt.** On `SssbApp`, upgrade `@sssb/kit` and `@sssb/cdk` together, then **deploy the upgraded stack
    (`cdk deploy`) before you ship the server's new code.** The stack sets the two variables on the server and the Migrator;
    the server's code is what your pipeline ships (`aws lambda update-function-code`). The order matters one way only: the
    new code under the old stack's environment has no root file, so it verifies against Node's own roots, which do not hold
    Amazon RDS's, and every database connection fails; the old code ignores the new variables, so a stack deployed first
    changes nothing until the code follows. Then run the Migrator, the first thing to connect with the new settings, and
    ship the code once it succeeds.

    If the Migrator cannot connect over TLS, the way back while you find out why is `DATABASE_SSL_MODE=disable` on both
    functions, which connects as the previous release did, with `DATABASE_SSL_ROOT_CERT` taken off them too: the stack sets
    it, and a root file beside `disable` is refused at boot. In your stack, assign the `SssbApp` it creates and deploy:

    ```ts
    const sssbApp = new SssbApp(stack, 'Default', { ... })
    for (const fn of [sssbApp.server, sssbApp.migrator]) {
        fn.addEnvironment('DATABASE_SSL_MODE', 'disable')
        ;(fn.node.defaultChild as cdk.CfnResource).addPropertyDeletionOverride('Environment.Variables.DATABASE_SSL_ROOT_CERT')
    }
    ```

    This is the one time `disable` belongs on a deployed database, and only until the cause is fixed: take it out then. Then prove TLS on the deployed
    cluster: `pnpm exec sssb doctor` reports a framework cutover row named `db-tls` that your workspace's
    `docs/cutover-checklist.md` does not mention (the file was written when the workspace was generated, before the row
    existed). Add it beside the others, in their shape:

    ```md
    - [ ] `db-tls`: On `pg`, the server and the Migrator reach the database over TLS that verifies its certificate (`DATABASE_SSL_MODE`: `verify-full` when unset, never `disable` deployed; `DATABASE_SSL_ROOT_CERT`: the roots)
    ```

    and close it once the deployed cluster proves it: with `rds.force_ssl` set to 1 in its parameter group the Migrator
    still returns `{ ok: true }` and the app still serves; `pg_stat_ssl` (joined to `pg_stat_activity`, run as the master user)
    shows TLS on every connection the app holds; and both Lambdas show `DATABASE_SSL_MODE` as `verify-full` or unset, since
    `pg_stat_ssl` shows encryption, not that the certificate was checked. (SSSB's own checklist, in SSSB's repository, has
    the full row.) A deployment of your own (another Postgres host) sets `DATABASE_SSL_ROOT_CERT`
    to its host's root bundle unless its certificate chains to a root Node trusts, and removes `sslmode` and the other
    `ssl*` parameters from `DATABASE_URL`. A real-mode run against a local Postgres with no TLS sets
    `DATABASE_SSL_MODE=disable`; never set it on a deployed database but as the stopgap above. A Lambda deployed from a container image may not have
    `/var/runtime/ca-cert.pem`: put the RDS bundle in the image and point `DATABASE_SSL_ROOT_CERT` at it.

    Two more settings are refused: `NODE_PG_FORCE_NATIVE` at boot (pg's native client ignores `DATABASE_SSL_MODE`), and a
    `CONTRACT_DATABASE_URL` that sets `sslmode` or another `ssl*` parameter, when the contract run opens its first
    connection, for the reason a `DATABASE_URL` that sets one is. The contract run connects without TLS, so a server that
    accepts only TLS connections cannot serve it.

    **Now deletable.** An `?sslmode=...` query string appended to `DATABASE_URL` by hand, and a `NODE_EXTRA_CA_CERTS`
    setting added only so the database's certificate would verify.

### Patch Changes

- Updated dependencies [b026b89]
- Updated dependencies [3eddf36]
- Updated dependencies [71f299e]
- Updated dependencies [cc6d105]
- Updated dependencies [71cafa0]
    - @sssb/tools@0.10.0

## 0.9.1

### Patch Changes

- @sssb/tools@0.9.1

## 0.9.0

### Minor Changes

- 7fdb607: ### `PUBLIC_ORIGIN`, and the visitor's address from `SssbApp`'s edge

    **Kind.** operator

    **Action.** required

    **What changed.** `SssbApp`'s viewer-request CloudFront Function now also writes `x-sssb-viewer-address`, the address
    CloudFront took from the visitor's connection, over any a visitor sent, and the construct sets `SSSB_EDGE=cloudfront` on
    the server, which tells `@sssb/kit`'s `publicOrigin` and `clientAddress` to believe that header and `x-forwarded-host`.
    Without `SSSB_EDGE` (in `pnpm dev`, or on a host of your own) neither reads a forwarded header, and the server refuses
    `SSSB_EDGE` off Lambda. A new optional server setting, `PUBLIC_ORIGIN`, is the origin `publicOrigin` returns wherever
    it is set, in a request and outside one. A malformed `PUBLIC_ORIGIN`, or an `SSSB_EDGE` other than `cloudfront` or off
    Lambda, fails `sssb check-real-env` and the server's boot, naming cutover row `domains-and-certs`. `cdk synth` now
    fails a behavior that reaches the server without `sssbApp.forwardedHost` on `viewer-request`, on any distribution in
    the construct's stack, an origin group's included.

    **To adopt.** Redeploy with this `@sssb/cdk`. Once the deployment has a custom domain, set the server's `PUBLIC_ORIGIN`
    to its origin, a bare origin with no trailing slash (`PUBLIC_ORIGIN=https://app.example.org`), so every link names it
    rather than the host a visitor came in on; set it too wherever a job, or the cron route the scheduled tick calls, builds
    a link. If synth now fails naming a behavior, give that behavior the function:
    `functionAssociations: [{ function: sssbApp.forwardedHost, eventType: FunctionEventType.VIEWER_REQUEST }]`. Without it,
    a visitor writes the host and address the server believes. Never set `SSSB_EDGE` yourself.

### Patch Changes

- 27d0a99: ### Corrections from the release review

    **Kind.** none

    **Action.** none

    **What changed.** SSSB's plugin commands `/sssb:new-actor` and `/sssb:a11y-review` now describe the `pnpm dev`
    Simulator panel as this release builds it: `SimulatorHost` takes an app's own tabs (`extraTabs`), and a generated
    app's panel has every framework tab but Actors, and Tours until the app registers one. The starter's Simulator route
    comment names Tours. A comment in `@sssb/cdk`'s viewer-request function no longer says `clientAddress` reads
    `X-Forwarded-For`. Two client races in the Simulator host that this release added, never released, are fixed: a poll
    of the dev ticker no longer overwrites a start or stop, and the Snapshots tab's refreshes no longer land out of order.

- @sssb/tools@0.9.0

## 0.8.0

### Patch Changes

- @sssb/tools@0.8.0

## 0.7.0

### Patch Changes

- @sssb/tools@0.7.0

## 0.6.1

### Patch Changes

- c4ae69b: ### The Migrator Lambda loads

    **Kind.** operator

    **Action.** optional

    **What changed.** `SssbApp`'s Migrator crashed as it loaded, before migrating anything, with `Dynamic require of
"events" is not supported`, on both network shapes: esbuild's ESM bundle of the handler inlines `pg`, whose CommonJS
    `require` of Node's own modules has nothing to call in an ES module. The bundle now starts by defining `require` with
    Node's `createRequire`. Every Node.js function `SssbApp` builds (the Migrator, the body-hash Lambda@Edge, the scheduled
    tick) is now loaded in Node by SSSB's tests, so a bundle that cannot load fails CI.

    **To adopt.** If your first migrate on 0.6.0 failed this way, upgrade `@sssb/cdk`, run `cdk deploy` (which rebuilds the
    Migrator's bundle), and invoke the Migrator again; it migrates from where the database stands, which is empty. Nothing
    else changes, and a stack that has not deployed yet only needs the upgrade.

    **Now deletable.** A `bundling.banner`, or a `format` override, added to the Migrator through an escape hatch to make it
    load.

- @sssb/tools@0.6.1

## 0.6.0

### Patch Changes

- dd8e783: ### `SssbApp` sets the auth settings from `params.auth`

    **Kind.** operator

    **Action.** optional

    **What changed.** `SssbApp` reads an optional `params.auth`, the `AuthTenancyParams` type, and sets the server's
    `AUTH_TENANCY`, `AUTH_TENANT_SLUG`, `AUTH_TENANT_METADATA_KEY`, `AUTH_ORG_SOURCE`, `AUTH_HOME_ORG_SLUG` and
    `AUTH_DEFAULT_ROLE` from it. It validates them at synth: an unknown key or choice, a malformed slug, a choice without its
    slug, a slug or role its choice does not use, a fixed org source without a single tenancy, or a default role other than
    `'none'` or `'restricted'` fails `cdk synth`.
    Left out, it sets nothing, and the framework keeps its defaults.

    **To adopt.** For one tenant per deployment, add `auth: { tenancy: 'single', tenantSlug }` to the params your infra
    passes to `SssbApp`. For an identity provider used without organizations, add `orgSource: 'fixed', homeOrgSlug` to that (and
    `defaultRole: 'restricted'` if not `'none'`). The entry "Two auth settings: where the tenant comes from, and where orgs
    come from" says what each does.

- e93d7ed: ### Shipped comments describe no particular adopter

    **Kind.** none

    **Action.** none

    **What changed.** Two comments in shipped source, one in the CDK construct and one in the generator's template, now speak of adopters in general. No behaviour changes.

- @sssb/tools@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [9d56c29]
- Updated dependencies [9d56c29]
    - @sssb/tools@0.5.0

## 0.4.0

### Minor Changes

- 3867cc8: ### An app that stores no files needs no S3 bucket

    **Kind.** operator

    **Action.** required

    **What changed.** The storage port is one of SSSB's optional ports, with the switch `STORAGE_PROVIDER` (`s3` or
    `none`). With `none` the port is absent: real mode no longer requires `STORAGE_BUCKET`, never loads the S3 SDK, and a
    call through the port (or a job handler's) throws an error naming the switch. `AWS_REGION` is now required only by
    what calls AWS: storage on `s3`, `JOBS_RUNNER=codebuild` and `DATABASE_TRANSPORT=data-api`. An unset switch is `s3`, so
    a deployment that sets nothing requires exactly what it did. `SssbApp` sets the switch from `params.ports.storage`, and
    with `none` builds no storage bucket, sets no `STORAGE_BUCKET` and grants the server no S3 access; with `s3` or left
    out, the bucket keeps its logical id. `SssbApp`'s `storageBucket` is therefore `Bucket | undefined`.
    `required-env.json` lists `STORAGE_PROVIDER`'s choices, and `AWS_REGION` under `JOBS_RUNNER`'s `codebuild`.

    **To adopt.** Add `storage` to the `ports` in `apps/<app>/config/params.ts`: `'s3'` if your app stores files
    (uploads, attachments, job artifacts), else `'none'`. Infra code that reads `app.storageBucket` handles `undefined`
    (TypeScript now says where). Before switching a deployed stack to `none`, copy out what its bucket holds: a
    `production: true` deployment retains the bucket outside the stack, and any other deletes it with its objects. A
    deployment that does not use `SssbApp` sets `STORAGE_PROVIDER` itself.

    **Now deletable.** A placeholder `STORAGE_BUCKET`, and a bucket created only so that real mode would start.

- 587112b: ### Object storage on any S3-compatible store: `STORAGE_PROVIDER=s3-compatible`

    **Kind.** operator

    **Action.** optional

    **What changed.** The storage port has a third choice beside `s3` and `none`: `s3-compatible`, for Cloudflare R2, MinIO
    and Backblaze B2, through the same S3 adapter. It is a choice of its own, never inferred from `s3` reading an endpoint.
    It requires `STORAGE_BUCKET`, `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY_ID`,
    `STORAGE_SECRET_ACCESS_KEY` and `STORAGE_UPLOAD_TARGET` (`post` if the store accepts a presigned POST, which
    `createUploadTarget` is, or `none` if it does not, as Cloudflare documents for R2: `createUploadTarget` then fails with
    an error that names the setting, and every other method works), and fails at boot naming each one missing. It reads
    `STORAGE_FORCE_PATH_STYLE` (`true` or `false`) when set, which MinIO needs. It does not use `AWS_REGION` or the AWS
    key pair, which Lambda reserves. `SssbApp` accepts `params.ports.storage: 's3-compatible'`, builds no storage bucket
    and grants no S3 access for it. `required-env.json` lists the choice, so this is a `minor`; an app that keeps `s3`,
    `none` or no choice requires exactly what it did and keeps its bucket's logical id. Three cutover rows are new:
    `storage-compatible-store`, `storage-compatible-credentials` and `storage-compatible-live`.

    **To adopt.** Nothing, unless you want it. To use R2, MinIO or B2: set `ports: { storage: 's3-compatible' }` in
    `apps/<app>/config/params.ts`, add the six settings to the server's environment from your infra (`app.server`; the
    key pair kept out of the repository), and work the three cutover rows. Switching a deployed stack from `s3` takes its bucket
    out of the stack (retained in production, deleted elsewhere), as `none` does: copy the objects first. A store without
    presigned POST cannot take a browser upload through `createUploadTarget` yet.

    **Now deletable.** A hand-written storage adapter, or a copy of `createS3Storage` with an endpoint, that only pointed
    SSSB's storage port at another S3-compatible store.

### Patch Changes

- Updated dependencies [a6e849e]
    - @sssb/tools@0.4.0

## 0.3.0

### Minor Changes

- 5165838: ### `SssbApp` takes request bodies through CloudFront, and pins the server's `HOSTNAME`

    **Kind.** operator

    **Action.** required

    **What changed.** A deployed app answered 403 to every `POST`, `PUT` and `PATCH`: its Function URL sits behind
    CloudFront's origin access control, and Lambda refuses a request there whose body hash (`x-amz-content-sha256`) is
    missing, which CloudFront never adds. `SssbApp` now runs a Lambda@Edge function on the default behavior's origin
    request that sets that hash from the body, so request bodies up to 1 MB reach the server, and a larger one answers 413.
    The server's environment also sets `HOSTNAME=0.0.0.0`, where Next's standalone server listens: with `127.0.0.1`,
    requests through the auth provider's proxy fail. Lambda@Edge lives in us-east-1 only, so an environment-agnostic stack
    now deploys to us-east-1 only (elsewhere CloudFront refuses the function and the deploy rolls back), and a stack with
    an explicit region outside us-east-1 gets the function in a second stack in us-east-1, `edge-<region>-…`, carrying the
    stack's tags.

    **To adopt.** Upgrade and run `cdk diff`. It shows, for the stack: a new `BodyHash` function with its role and a
    version, the distribution's default behavior gaining a `LambdaFunctionAssociations` entry (`origin-request`,
    `IncludeBody`), and `HOSTNAME` added to the `Server` function's environment; no stateful resource changes. A stack with
    an explicit region outside us-east-1 also gets a cross-region reader custom resource, and a new stack in us-east-1:
    run `cdk bootstrap aws://<account>/us-east-1` first. `cdk deploy` with no stack name then refuses (the app has two
    stacks): name your stack, which deploys the us-east-1 one first, or pass `--all`; `--exclusively` skips it. An
    environment-agnostic stack deployed outside us-east-1 must take an explicit `env` before upgrading. A teardown can now
    fail on the edge function while CloudFront drops its replicas (up to a few hours): delete the stack again then. Leave
    `HOSTNAME` out of your deploy pipeline's `run.sh`.

    **Now deletable.** A Lambda@Edge function of your own that sets `x-amz-content-sha256` on the distribution's default
    behavior, with its role and the escape-hatch override (`LambdaFunctionAssociations`) that attaches it: keeping the
    override replaces `SssbApp`'s association with yours. An `export HOSTNAME=0.0.0.0` in your `run.sh`.

- e70d0d7: ### `SssbApp` sends HSTS and safe security headers

    **Kind.** operator

    **Action.** required

    **What changed.** The three behaviors `SssbApp` builds (the app's pages, `/_next/static/*` and `/assets/*`) now carry
    AWS's managed SecurityHeadersPolicy:

    - `Strict-Transport-Security: max-age=31536000`;
    - `X-Content-Type-Options: nosniff`;
    - `Referrer-Policy: strict-origin-when-cross-origin`;
    - `X-Frame-Options: SAMEORIGIN`;
    - the legacy `X-XSS-Protection: 1; mode=block`.

    Each yields to a header your app sends itself, except nosniff, which is always sent. A managed policy takes none of
    your account's 20 custom response headers policies.

    `hstsIncludeSubdomains: true` adds `includeSubDomains` to HSTS. It builds a custom policy with the same headers (one of
    the 20). Pass `responseHeadersPolicy` to use a policy of your own on those behaviors instead; it replaces the whole
    set. The policy in use is exposed as `responseHeadersPolicy`: give it to any behavior you add yourself, which gets
    none otherwise.

    **To adopt.** Upgrade and run `cdk diff`. It shows `ResponseHeadersPolicyId` set on the distribution's default
    behavior and on `/_next/static/*` and `/assets/*`, and, with `hstsIncludeSubdomains: true`, a new `SecurityHeaders`
    response headers policy. No stateful resource changes. Before deploying, check three things:

    - **Framing.** If another site frames your app, send a CSP `frame-ancestors` naming it from the app, or pass a policy
      of your own. `SAMEORIGIN` refuses other sites' frames.
    - **Content types.** Your deploy pipeline must upload the static files with their real `Content-Type`, since `nosniff`
      makes a browser refuse a script stored as anything else.
    - **Your own policy.** If you already attach one by escape hatch (`ResponseHeadersPolicyId` overrides on the
      distribution), either pass it as `responseHeadersPolicy` and delete the overrides, or delete both and take SSSB's.
      If you keep the overrides, they replace SSSB's policy behavior by behavior.

    **Now deletable.** A response headers policy of your own that adds only HSTS, nosniff, a referrer policy and frame
    options, and the escape-hatch overrides that attach it.

- e214c18: ### Machine callers send their credential in its own header, which CloudFront passes through

    **Kind.** operator

    **Action.** optional

    **What changed.** `withWebhookSecret` (`@sssb/kit/service-auth/webhook`) reads the shared secret from
    `x-sssb-webhook-secret`, and `verifyServiceCaller` (`@sssb/kit/service-auth/verify`) reads a service token from
    `x-sssb-service-token`, each exported as a constant (`WEBHOOK_SECRET_HEADER`, `SERVICE_TOKEN_HEADER`). The header wins
    when present; `Authorization: Bearer …` is still accepted when it is absent. The reason: `SssbApp`'s CloudFront signs
    every request it passes to the server's Function URL, and its signature replaces the `Authorization` header, so a
    credential sent there through the public host never reached the route and every such call answered 401. `pnpm tick`
    and `SssbApp`'s scheduled tick send the new header.

    **To adopt.** Every caller of your webhook and service routes that goes through your deployment's public host (a
    scheduler, a build's completion callback, a service) sends `x-sssb-webhook-secret: <secret>` or
    `x-sssb-service-token: <jwt>` instead of `Authorization: Bearer …`. A caller that reaches the server another way may
    keep `Authorization`, but the header works everywhere.

    **Now deletable.** A workaround that delivered a webhook secret or service token around CloudFront because
    `Authorization` never arrived.

- fca2628: ### Real mode requires only the optional ports your app uses

    **Kind.** operator

    **Action.** optional

    **What changed.** Each of SSSB's optional ports has a switch the server reads at boot: `LLM_PROVIDER` (`anthropic`
    or `none`), `EMAIL_PROVIDER` (`mailgun` or `none`), `INBOUND_EMAIL_PROVIDER` (`mailgun` or `none`) and `JOBS_RUNNER`
    (`codebuild`, `in-process` or `none`). A port switched to `none` is absent: real mode no longer requires its settings
    (`ANTHROPIC_API_KEY`; `MAILGUN_DOMAIN`, `MAILGUN_API_KEY`, `EMAIL_FROM`; `MAILGUN_WEBHOOK_SIGNING_KEY`;
    `JOBS_CODEBUILD_PROJECT`), never loads its SDK, and a call through it throws an error naming the switch. An unset
    switch is its first value, so a deployment that sets none requires exactly what it did. `SssbApp` sets the switches
    from a new, optional `params.ports` (`llm`, `email`, `inboundEmail`, `jobs`), and refuses a port or a value it does not
    know. `required-env.json` now also lists what each choice requires.

    **To adopt.** Add `ports` to `apps/<app>/config/params.ts`, beside `database`, with `none` for each port your app
    does not use, e.g. `ports: { llm: 'none', email: 'none', inboundEmail: 'none', jobs: 'in-process' }`; `SssbApp`
    already receives `params`. A deployment that does not use `SssbApp` sets the variables itself. Then delete the
    placeholder values you set for the ports you switched off.

    **Now deletable.** Placeholder values (`unused`, `unused-by-<app>`) set for `ANTHROPIC_API_KEY`, the Mailgun
    variables, `EMAIL_FROM` or `JOBS_CODEBUILD_PROJECT` only so that real mode would start.

- fca2628: ### Jobs and scheduled work without CodeBuild: the in-process runner and `SssbApp`'s scheduled tick

    **Kind.** operator

    **Action.** optional

    **What changed.** `JOBS_RUNNER=in-process` (`params.ports.jobs: 'in-process'`) runs each job's registered handler in
    the server, from the request or the scheduled tick that started it, records its terminal status and, for one of the app's own job kinds,
    notifies its org's admins before that call returns: no CodeBuild project and no jobs webhook route. A job shares that invocation's time limit (30
    seconds on `SssbApp`); longer work stays on `codebuild`. `SssbApp` takes a new option, `scheduledTick: { webhookSecret,
every? }`: an EventBridge rule (every five minutes unless `every` says otherwise) runs a function that reads that
    secret and invokes the server directly with a POST of `/api/webhooks/cron`, the route behind `withWebhookSecret` that
    `pnpm tick` calls in development. It goes through neither CloudFront nor the Function URL. Without the option nothing
    changes in your stack.

    **To adopt.** To run jobs without CodeBuild, set `jobs: 'in-process'` in `params.ports`. To run your scheduled work,
    pass the secret your server's `WEBHOOK_SECRET` holds (a plain string secret):

    ```ts
    new SssbApp(stack, 'Default', { ...props, scheduledTick: { webhookSecret } })
    ```

    The construct grants its function read on that secret and invoke on the server; getting the value into the server's
    `WEBHOOK_SECRET` stays yours. Close the `scheduled-tick` cutover row with its proof after the first deploy.

    **Now deletable.** A ticker of your own (an EventBridge rule and a Lambda that POSTs a route of yours with the webhook
    secret) whose route only does what a registered job kind and a `job_schedules` row would; and a route of your own that
    runs scheduled work in the server because SSSB's real jobs port started every job as a CodeBuild build.

### Patch Changes

- edfac82: ### `SssbApp` tells the app the host the viewer asked for, and redirects plain HTTP everywhere

    **Kind.** operator

    **Action.** optional

    **What changed.** CloudFront sends the server's Function URL its own `Host`, and forwarded a viewer's
    `X-Forwarded-Host` as sent, so what reads that header in a deployed app (Clerk's request URL, Next's server-action origin
    check, next-intl's domain redirects) saw the Function URL's host, or one the viewer chose. `SssbApp` now runs a
    viewer-request CloudFront Function on the default behavior that sets `x-forwarded-host` from the `Host` CloudFront
    received (lowercased, any port dropped) and `x-forwarded-port` to 443, overwriting what the viewer sent, and drops a
    viewer's `Forwarded`. Next's own `request.url` names the server's own address (`localhost` and its port), not the viewer's host. It is exposed as `forwardedHost`: associate it with any behavior of your own
    that reaches the server. The `/_next/static/*` and `/assets/*` behaviors now redirect HTTP to HTTPS, as the default
    behavior already did.

    **To adopt.** Upgrade and run `cdk diff`. It shows a new `ForwardedHost` CloudFront Function, the distribution's
    default behavior gaining a `FunctionAssociations` entry (`viewer-request`), and `ViewerProtocolPolicy` on the two static
    behaviors changing from `allow-all` to `redirect-to-https`. No stateful resource changes. If you added a behavior of
    your own that reaches the server, associate `forwardedHost` with it on `viewer-request`.

    **Now deletable.** A CloudFront Function of your own that sets `x-forwarded-host` from the viewer's `Host`, and the
    escape-hatch override (`FunctionAssociations` on the default behavior) that attaches it: keeping the override replaces
    `SssbApp`'s association with yours.

- Updated dependencies [b28bc3b]
- Updated dependencies [641ddba]
- Updated dependencies [e214c18]
- Updated dependencies [3dc7b50]
- Updated dependencies [b6a652f]
- Updated dependencies [b6a652f]
- Updated dependencies [1780691]
- Updated dependencies [9940da2]
    - @sssb/tools@0.3.0

## 0.2.0

### Minor Changes

- ddadf65: ### `@sssb/tools` is a peer of `@sssb/cdk`, so tarballs install with no `overrides`

    **Kind.** scaffold

    **Action.** required

    **What changed.** `@sssb/cdk` takes `@sssb/tools` as a peer at its own version instead of depending on it, so no SSSB
    package depends on another. A release candidate's tarballs now install by URL as the notes say with pnpm 11's default
    `blockExoticSubdeps` on and no `overrides`: before, the notes' `overrides` made pnpm refuse `@sssb/tools` as an exotic
    subdependency (`ERR_PNPM_EXOTIC_SUBDEP`), and without them pnpm looked for it on npm. The release notes' install
    lines and `pnpm create @sssb --sssb <dir>` no longer write `overrides`, and the starter's `infra/package.json` declares
    `@sssb/tools` beside `@sssb/cdk`. `SssbApp` refuses to synth beside an `@sssb/tools` that is not its own version
    (pnpm only warns about a peer at another version).

    **To adopt.** In every package that depends on `@sssb/cdk` (each app's `infra/package.json`), add `@sssb/tools` at the
    same release (the same tarball URL, or `file:` path, as your other packages use for it). Then delete the `@sssb/*`
    entries from `overrides` in `pnpm-workspace.yaml` (the whole block if nothing else is in it) and any
    `blockExoticSubdeps: false` you set for SSSB's tarballs, run `pnpm install`, and commit the lockfile.

    **Now deletable.** A `blockExoticSubdeps: false` setting kept only for SSSB's tarballs, and `overrides` that map
    `@sssb/*` packages to their tarballs.

- ### Each app's deployment lives in the app, on the `SssbApp` construct

    **Kind.** scaffold

    **Action.** required

    **What changed.** The root `infra/` is gone. Each app has its own `apps/<app>/infra/` (`app.ts`, `cdk.json`,
    `lib/tags.ts`, a `package.json` named `<app>-infra`), and the stack is built by `SssbApp` from the new
    `@sssb/cdk` package, a construct composed inside a stack of the app's own. `SssbApp` resolves the migrator from the
    app's `@sssb/kit`, passes the app's seam to esbuild explicitly, and fails `cdk synth` unless the server's final
    environment is fail-closed and the migrator's bundle carries the app's migrations, among other checks.

    **To adopt.** Copy `apps/starter/infra/` into `apps/<your-app>/infra/`, rename its package to `<your-app>-infra`,
    and carry over any edits you made to the old root `infra/` (your tags in `lib/tags.ts`; your own constructs beside
    `new SssbApp(stack, 'Default', { appDir, slug, params, environment, production })` in `app.ts`). Keep the id
    `Default`: it keeps every logical id the old stack had. In `pnpm-workspace.yaml` list `apps/*/infra` instead of
    `infra`, ignore `apps/*/infra/cdk.out/`, and run `pnpm --filter './apps/*/infra' --fail-if-no-match synth` where
    CI ran the old synth. The workspace root must install `esbuild`; the construct bundles locally.

    **Now deletable.** A root `infra/` whose `stack.ts` and `check-shapes.ts` are copies of SSSB's, and any
    `init-app` rewrite of paths in them.

- daa8637: ### The seam is a workspace package, so `pnpm add` keeps it linked

    **Kind.** seam

    **Action.** required

    **What changed.** An app's seam declared as `"@sssb/app-config": "link:./src/app-config"` is unlinked from the app's
    `@sssb/kit` by the next partial install for the app, `pnpm add <pkg>`, `pnpm remove <pkg>` or `pnpm update <pkg>`,
    whether run from the root with `--filter` or in the app's directory: `sssb doctor` then fails ("runs on a seam not its
    own") and typecheck fails inside the kit, and `pnpm install` does not bring it back. The seam is now a workspace
    package with a name of its own, which the app takes under the name the framework imports, and pnpm keeps that linked.
    `sssb doctor` fails an app that still declares its seam as a `link:`, even while it is linked, and says what to
    change; it also fails an app whose declared seam is another app's, and one whose `workspace:` seam names no workspace
    package, or more than one (an adopter who skips step 1 sees this).
    The conformance suite's `seam-map` check holds the seam's `package.json` to the name the app declares it by. A
    workspace `pnpm create @sssb` writes has the new form, and the plugin's commands say `pnpm --filter <app> add <pkg>`
    again.

    **To adopt.** For each app (`apps/<app>`, whose `package.json` name is `<name>`):

    1. In `pnpm-workspace.yaml`, add the seams to `packages`: `- apps/*/src/app-config`, or each app's
       `apps/<app>/src/app-config`.
    2. In `apps/<app>/src/app-config/package.json`, change `"name": "@sssb/app-config"` to `"name": "<name>-app-config"`
       (any name no other package of the workspace has; leave `exports` and `type` as they are).
    3. In `apps/<app>/package.json`, change `"@sssb/app-config": "link:./src/app-config"` to
       `"@sssb/app-config": "workspace:<name>-app-config@*"`.
    4. Run `pnpm install` and commit `pnpm-lock.yaml`, then `pnpm sssb:doctor` (or
       `pnpm exec sssb doctor --app apps/<app>`). This also repairs a seam a
       `pnpm add` already unlinked; no clean install is needed.
    5. If your `knip.json` lists `src/app-config/**` among an app's entries, knip now counts those files as the seam's own
       workspace: move them to `"apps/<app>/src/app-config": { "entry": ["**/*.ts"] }`.

    **Now deletable.** Any rule or note telling authors to edit `package.json` by hand instead of running `pnpm add`, to
    restore `pnpm-lock.yaml` after one, or to delete every `node_modules` and the lockfile to relink the seam.

### Patch Changes

- 1bf4396: ### A production stack keeps its database secret

    **Kind.** operator

    **Action.** optional

    **What changed.** `SssbApp` retained the Aurora cluster, its writer, its subnet group and both buckets when
    `production` is true, but the cluster's generated master secret (`DbSecret…`) kept `DeletionPolicy: Delete` and
    `UpdateReplacePolicy: Delete`. Deleting or replacing a production stack therefore kept the database and deleted the only
    credentials to it. The secret now takes the same policy as the cluster: `Retain` for both in production, `Delete` for
    both otherwise. Its logical id (`DbSecretCF6D79B0`) is unchanged, and the stateful snapshot is too. No KMS key or
    rotation schedule exists to retain beside it: the cluster and the secret use the account's AWS-managed keys, and the
    buckets S3's own.

    **To adopt.** Nothing breaks if you do nothing. Take `@sssb/cdk` and run `cdk diff` against a production stack: the only
    change is the two policy attributes on the secret, which CloudFormation applies without touching the secret, its value
    or the cluster (a policy attribute is not a property, so there is no replacement). A non-production stack's template is
    byte-identical to before. After you take it, deleting a production stack leaves the secret behind with the cluster, as
    it has always left the cluster: delete the secret by hand (Secrets Manager, `aws secretsmanager delete-secret`) when you
    also delete the retained database for good, since a retained secret keeps costing its monthly charge.

- 7cd28e2: ### SSSB's packages are on npm, and a release is a plain version

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `@sssb/kit`, `@sssb/tools`, `@sssb/eslint-plugin`, `@sssb/cdk` and `@sssb/create` are public, and
    SSSB's release flow publishes them to npm with provenance at one version. Release candidates (`-rc.N` tarballs on a
    GitHub prerelease) end here: this release's notes carry every change since the first candidate, and later releases are
    plain `0.x.y` versions on npm only. `pnpm create @sssb` now fetches the generator from npm, and the workspace it writes
    depends on each package at `^` its version.

    **To adopt.** In each workspace package that depends on an `@sssb/*` package by a release-candidate tarball URL (or a
    `file:` path), replace the URL with the version, and drop any `overrides` you kept for them:

    ```json
    {
        "@sssb/kit": "^0.2.0",
        "@sssb/tools": "^0.2.0"
    }
    ```

    Then `pnpm install`, commit the lockfile, and run `pnpm exec sssb doctor`: it reports a workflow or plugin marketplace
    pin that is not this release's commit, and you move each pin it names. Staying on a candidate's tarballs keeps working,
    but no later release ships as tarballs.

    **Now deletable.** Tarball URLs copied from a prerelease's notes, the `sha512` checks made against them, and any
    `overrides` or `file:` paths that pointed `@sssb/*` at a downloaded tarball.

- 8e5fd17: ### A dashed slug names a database Aurora accepts

    **Kind.** none

    **Action.** none

    **What changed.** `SssbApp` names the app's database from its slug with each dash as an underscore (`acme-corp`
    becomes `acme_corp`): the cluster's default database, the server's `DATABASE_NAME` or `DATABASE_URL`, and the
    migrator's `DATABASE_NAME`, which the framework's migrate handler now prefers to the secret's `dbname` on `pg`. Aurora
    PostgreSQL's database names allow no dash, so an app with a dashed slug synthesized and then failed at deploy. A slug
    with no dash names the same database as before, so no existing deployment's database changes. A slug whose name the
    engine reserves (`user`, `select`) or that runs past 63 characters is refused at synth.
    `databaseNameFor(slug)`, exported from `@sssb/cdk`, gives the same name to infra that does not use the construct.

- ### The VPC's `Name` tags change in place on the first deploy on `SssbApp`

    **Kind.** operator

    **Action.** optional

    **What changed.** With the stack's resources now inside the `SssbApp` construct (id `Default`), every logical id is
    unchanged, but CDK's `Name` tag on the VPC, its subnets, route tables, gateways and elastic IP now carries the
    construct path (`<Stack>/Default/Vpc…` instead of `<Stack>/Vpc…`). The first deploy updates those tags in place;
    nothing is replaced.

    **To adopt.** Before that deploy, point anything that finds these resources by their `Name` tag (a
    `Vpc.fromLookup` by `Name`, a cost report, a script) at the new value, `<Stack>/Default/Vpc…`. A deployment that
    nothing looks up by tag needs no change.

- Updated dependencies [03a2ae1]
- Updated dependencies [dca7aa4]
- Updated dependencies [7cd28e2]
- Updated dependencies [e574680]
- Updated dependencies [846d11d]
- Updated dependencies [835e887]
- Updated dependencies [7a1c762]
- Updated dependencies [3dd44f2]
- Updated dependencies [362056f]
- Updated dependencies [38bf6d3]
- Updated dependencies [daa8637]
- Updated dependencies [df41bde]
- Updated dependencies
- Updated dependencies [ff2c4d8]
    - @sssb/tools@0.2.0

## 0.2.0-rc.2

### Minor Changes

- ddadf65: ### `@sssb/tools` is a peer of `@sssb/cdk`, so tarballs install with no `overrides`

    **Kind.** scaffold

    **Action.** required

    **What changed.** `@sssb/cdk` takes `@sssb/tools` as a peer at its own version instead of depending on it, so no SSSB
    package depends on another. A release candidate's tarballs now install by URL as the notes say with pnpm 11's default
    `blockExoticSubdeps` on and no `overrides`: before, the notes' `overrides` made pnpm refuse `@sssb/tools` as an exotic
    subdependency (`ERR_PNPM_EXOTIC_SUBDEP`), and without them pnpm looked for it on npm. The release notes' install
    lines and `pnpm create @sssb --sssb <dir>` no longer write `overrides`, and the starter's `infra/package.json` declares
    `@sssb/tools` beside `@sssb/cdk`. `SssbApp` refuses to synth beside an `@sssb/tools` that is not its own version
    (pnpm only warns about a peer at another version).

    **To adopt.** In every package that depends on `@sssb/cdk` (each app's `infra/package.json`), add `@sssb/tools` at the
    same release (the same tarball URL, or `file:` path, as your other packages use for it). Then delete the `@sssb/*`
    entries from `overrides` in `pnpm-workspace.yaml` (the whole block if nothing else is in it) and any
    `blockExoticSubdeps: false` you set for SSSB's tarballs, run `pnpm install`, and commit the lockfile.

    **Now deletable.** A `blockExoticSubdeps: false` setting kept only for SSSB's tarballs, and `overrides` that map
    `@sssb/*` packages to their tarballs.

### Patch Changes

- @sssb/tools@0.2.0-rc.2

## 0.2.0-rc.1

### Patch Changes

- Updated dependencies [7a1c762]
- Updated dependencies [3dd44f2]
    - @sssb/tools@0.2.0-rc.1

## 0.2.0-rc.0

### Minor Changes

- ### Each app's deployment lives in the app, on the `SssbApp` construct

    **Kind.** scaffold

    **Action.** required

    **What changed.** The root `infra/` is gone. Each app has its own `apps/<app>/infra/` (`app.ts`, `cdk.json`,
    `lib/tags.ts`, a `package.json` named `<app>-infra`), and the stack is built by `SssbApp` from the new
    `@sssb/cdk` package, a construct composed inside a stack of the app's own. `SssbApp` resolves the migrator from the
    app's `@sssb/kit`, passes the app's seam to esbuild explicitly, and fails `cdk synth` unless the server's final
    environment is fail-closed and the migrator's bundle carries the app's migrations, among other checks.

    **To adopt.** Copy `apps/starter/infra/` into `apps/<your-app>/infra/`, rename its package to `<your-app>-infra`,
    and carry over any edits you made to the old root `infra/` (your tags in `lib/tags.ts`; your own constructs beside
    `new SssbApp(stack, 'Default', { appDir, slug, params, environment, production })` in `app.ts`). Keep the id
    `Default`: it keeps every logical id the old stack had. In `pnpm-workspace.yaml` list `apps/*/infra` instead of
    `infra`, ignore `apps/*/infra/cdk.out/`, and run `pnpm --filter './apps/*/infra' --fail-if-no-match synth` where
    CI ran the old synth. The workspace root must install `esbuild`; the construct bundles locally.

    **Now deletable.** A root `infra/` whose `stack.ts` and `check-shapes.ts` are copies of SSSB's, and any
    `init-app` rewrite of paths in them.

- daa8637: ### The seam is a workspace package, so `pnpm add` keeps it linked

    **Kind.** seam

    **Action.** required

    **What changed.** An app's seam declared as `"@sssb/app-config": "link:./src/app-config"` is unlinked from the app's
    `@sssb/kit` by the next partial install for the app, `pnpm add <pkg>`, `pnpm remove <pkg>` or `pnpm update <pkg>`,
    whether run from the root with `--filter` or in the app's directory: `sssb doctor` then fails ("runs on a seam not its
    own") and typecheck fails inside the kit, and `pnpm install` does not bring it back. The seam is now a workspace
    package with a name of its own, which the app takes under the name the framework imports, and pnpm keeps that linked.
    `sssb doctor` fails an app that still declares its seam as a `link:`, even while it is linked, and says what to
    change; it also fails an app whose declared seam is another app's, and one whose `workspace:` seam names no workspace
    package, or more than one (an adopter who skips step 1 sees this).
    The conformance suite's `seam-map` check holds the seam's `package.json` to the name the app declares it by. A
    workspace `pnpm create @sssb` writes has the new form, and the plugin's commands say `pnpm --filter <app> add <pkg>`
    again.

    **To adopt.** For each app (`apps/<app>`, whose `package.json` name is `<name>`):

    1. In `pnpm-workspace.yaml`, add the seams to `packages`: `- apps/*/src/app-config`, or each app's
       `apps/<app>/src/app-config`.
    2. In `apps/<app>/src/app-config/package.json`, change `"name": "@sssb/app-config"` to `"name": "<name>-app-config"`
       (any name no other package of the workspace has; leave `exports` and `type` as they are).
    3. In `apps/<app>/package.json`, change `"@sssb/app-config": "link:./src/app-config"` to
       `"@sssb/app-config": "workspace:<name>-app-config@*"`.
    4. Run `pnpm install` and commit `pnpm-lock.yaml`, then `pnpm sssb:doctor` (or
       `pnpm exec sssb doctor --app apps/<app>`). This also repairs a seam a
       `pnpm add` already unlinked; no clean install is needed.
    5. If your `knip.json` lists `src/app-config/**` among an app's entries, knip now counts those files as the seam's own
       workspace: move them to `"apps/<app>/src/app-config": { "entry": ["**/*.ts"] }`.

    **Now deletable.** Any rule or note telling authors to edit `package.json` by hand instead of running `pnpm add`, to
    restore `pnpm-lock.yaml` after one, or to delete every `node_modules` and the lockfile to relink the seam.

### Patch Changes

- 8e5fd17: ### A dashed slug names a database Aurora accepts

    **Kind.** none

    **Action.** none

    **What changed.** `SssbApp` names the app's database from its slug with each dash as an underscore (`acme-corp`
    becomes `acme_corp`): the cluster's default database, the server's `DATABASE_NAME` or `DATABASE_URL`, and the
    migrator's `DATABASE_NAME`, which the framework's migrate handler now prefers to the secret's `dbname` on `pg`. Aurora
    PostgreSQL's database names allow no dash, so an app with a dashed slug synthesized and then failed at deploy. A slug
    with no dash names the same database as before, so no existing deployment's database changes. A slug whose name the
    engine reserves (`user`, `select`) or that runs past 63 characters is refused at synth.
    `databaseNameFor(slug)`, exported from `@sssb/cdk`, gives the same name to infra that does not use the construct.

- ### The VPC's `Name` tags change in place on the first deploy on `SssbApp`

    **Kind.** operator

    **Action.** optional

    **What changed.** With the stack's resources now inside the `SssbApp` construct (id `Default`), every logical id is
    unchanged, but CDK's `Name` tag on the VPC, its subnets, route tables, gateways and elastic IP now carries the
    construct path (`<Stack>/Default/Vpc…` instead of `<Stack>/Vpc…`). The first deploy updates those tags in place;
    nothing is replaced.

    **To adopt.** Before that deploy, point anything that finds these resources by their `Name` tag (a
    `Vpc.fromLookup` by `Name`, a cost report, a script) at the new value, `<Stack>/Default/Vpc…`. A deployment that
    nothing looks up by tag needs no change.

- Updated dependencies [e574680]
- Updated dependencies [846d11d]
- Updated dependencies [835e887]
- Updated dependencies [362056f]
- Updated dependencies [38bf6d3]
- Updated dependencies [daa8637]
- Updated dependencies [df41bde]
- Updated dependencies
- Updated dependencies [ff2c4d8]
    - @sssb/tools@0.2.0-rc.0
