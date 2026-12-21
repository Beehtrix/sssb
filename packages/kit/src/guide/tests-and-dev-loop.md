# SSSB app guide: Tests and the dev loop

Read this before writing tests, running the app in development, ticking scheduled work, or the Simulator. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

## Tests

- Keep `src/sssb.conformance.test.ts` (SSSB's conformance suite) and `tests/contract/rls-contract.test.ts` (the
  contract runner on real Postgres). Leave a check out only by a named opt-out with its reason,
  `optOut: { '<check id>': '<why>' }`. `sssb doctor` fails when the Vitest config does not run them. The suite's
  `appDir` is the app's own directory: it refuses, while the file is collected, one that is not the package the suite
  file sits in. Where a check that sets its own timeout (`rls-pglite`, `migration-order`, `app-roles`, `personal-data`,
  `demo-presets`) times out on a slow or loaded machine, raise the suite's `timeoutMs` (the least time each of those tests gets, in
  milliseconds; every other check keeps your Vitest `testTimeout`) rather than opting the check out.
- A spec that opens a menu or a panel right after a navigation presses again until it is open: before React hydrates
  the page, a press reaches no handler, and `next dev` compiles a page on its first visit. Press only while it is closed
  (`aria-expanded` is not `true`), since a press on an opening menu closes it. The generated app's `openUserMenu`
  (`tests/page-frame.ts`) is the pattern. Never repeat a press that does something (a submit, a create): wait for its
  result instead.
- A test that needs a scratch directory calls `makeTestTmpDir()` or `makeTestTmpDirAsync()` from
  `@sssb/tools/testing/tmp-dir`, never `mkdtemp` directly. A script that runs Vitest as a gate goes through
  `sssb check-tmpdir-leak`.
- E2E specs live in `tests/e2e/` and reach the framework only through `@sssb/kit/testing/e2e` (`sssb check-e2e`).
  Playwright's `workers` stays 1: every worker shares one `.data` behind one dev server.
- A tour spec walks a tour with `walkTour` (or its parts, `startTour`, `runTo`, `onStep`) from
  `@sssb/kit/testing/e2e`, whose checks read a step's misses only once the bar says the step has settled
  (`data-step-settled`): the count is 0 when a step arrives and stays 0 until a miss lands, seconds later. Its three
  watchers stay on; turn one off only with a reason.
- On CI, run the static demo's tour specs with at most 2 workers, or tours starve and miss their targets: set
  `workers: process.env['CI'] ? 2 : undefined` in `playwright.demo.config.ts` (unset, Playwright picks by the
  machine's cores). Budget a tour test 45 s a step, `test.setTimeout(tour.steps.length * 45_000)`, since Playwright's
  default is 30 s for the whole test.
- Keep a smoke test that opens a page rendering every component of yours, once in each locale, and fails on any page
  error (`page.on('pageerror', …)`), so a component no other spec renders is still loaded in every language.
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
- The Simulator's world clock (Jobs tab: advance +1h, +1d, +1w) moves what the kit judges as an expiry, so advancing it
  past a personal token's, a device login's or a command-line login code's expiry refuses each, as production's clock
  would after the wait. It also moves schedules, retries, the personal-data routes and the `at` of audit rows, and ages
  audit rows out: the simulated world's tick purges the trail by the period the server-only seam declares
  (`auditRetentionDays`, which the generated app sets to `params.audit.retentionDays`; a deployment reads
  `AUDIT_RETENTION_DAYS` alone, and the period is left undefined by default, which keeps the trail forever). What it
  leaves on real time: a column default (`created_at DEFAULT now()`), every SQL function (the login sweep's `now()`,
  say), and the database's own clock for what the server's clock sets: `clock_timestamp()` (`family.writeTime()`), which
  a write's deadline is compared with, and `now()` (`family.realTime()`), which a webhook replay claim's expiry is; and
  the server's own clock (`Date.now()`) for a simulated download link's and an upload target's expiry, the session
  cookie's 7 days, and the session's first- and second-factor stamps that a step-up and the reverification window read.
  An expiry your own code hands the kit (a token's `expiresAt`, passed to `issuePersonalToken`) is judged on the world
  clock too, so take its starting instant from `db.now?.() ?? new Date()` (the database port's optional `now`, which the
  simulated database sets) and not from `Date.now()`: after a day's advance, `Date.now() + 1 hour` is already past. One
  your own SQL judges with `now()` stays on real time. Real mode has no world clock: every expiry is Postgres's `now()`.
- The Simulator panel on `pnpm dev` is SSSB's: `src/app/api/simulator/[...path]/route.ts` serves it and the locale
  layout renders it, both in simulated mode only. The route file is one line that mounts SSSB's handlers,
  `simulatorGET` and `simulatorPOST` from `@sssb/kit/server-lib/simulator-routes`: each opens with the simulated-mode
  404 and loads the Simulator after it, which is what exempts the route from `authorize(...)`, and SSSB's handler runs
  the cross-site guard itself. A simulated-only POST route of your own (a dev sign-in, a Simulator route you add)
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
  without `DEMO_MODE=1` (your `next dev`, an e2e build, a simulated build you host under any other name),
  `withAuthProxy` answers 403 `dev-host` to every page and route addressed to a name other than `localhost`, a name
  under it (`<name>.app.localhost`) or an IP address, since a page on a DNS name its owner points at your machine is
  same-origin to the browser and no other guard stops it: reach the server by one of those, never by a `.local` name or
  a tunnel's, and set `DEMO_MODE=1` on a simulated build you host. A world keeps at most 20 snapshots (a save under a
  new name past that is 409). A hosted demo (`DEMO_MODE=1`), which anyone who reaches it drives, saves and deletes no
  snapshot and takes at most 200 inbound messages from the Simulator; it still resets, restores and loads presets. Its
  world also has a size bound, `DEMO_WORLD_MAX_BYTES` of disk (512 MiB by default; set it below the host's free disk)
  and 50,000 files: past it, an upload, a send, an invitation and every database insert or update answer 507
  `demo-world-full` until the world is reset, and the Simulator's LLM tab is not served there, so no visitor reads
  another's prompts. A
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
- A secret of the app's own (an encryption key a person keeps) gets the demo fill as SSSB's codes do: a kind
  `app:<name>`, made with `defineDemoFillKinds` from `@sssb/kit/components/demo-fill/app-kinds`, with its keeper
  (`'password-manager'` or `'authenticator-app'`), its `entry` from the app's simulated world and, to offer to keep one
  the person was just given, its `save`. Hand it to SSSB's `SimulatorHost` as `demoFill` from a `'use client'` glue the
  locale layout loads with `import()` behind `isSimulated` (its server entry asks a route of yours under
  `src/app/api/simulator/`, 404 outside a simulated world), and to `DemoShell` as `demoFill` over your in-memory world.
  A person who holds two such secrets at once (two formats of a key) has two kinds, `app:age-key` and `app:rsa-key`,
  and each field names the one it takes.
  Its field renders `<DemoFill secret={{ kind: 'app:<name>' }} onFill={…} />`, and the screen that hands the person a
  new one `<DemoFill … offerToSave={value} />`; `frame` draws it in a frame of your own, keeping its heading and the
  line that says it is the demo's stand-in, and `testId` tells apart two controls of one kind on a page for specs and
  tours (`<testId>-fill`, `-save`, `-show`, `-copy`). Nothing a real build loads may import that module, the host or the static
  demo: the conformance suite's `simulated-only` check follows the imports of your routing files and seam modules,
  every one but an `import()`, which must sit behind `isSimulated`.
- In a linked git worktree the app's ports are derived per checkout, so parallel sessions never adopt each other's dev
  server; `pnpm exec sssb port`, run from the app, prints its port. An app declares its port slot in its package.json,
  `"sssb": { "port": { "name": "ledger", "default": 3800 } }`, and reads its override from `LEDGER_PORT`; its scripts and
  Playwright config name no slot (`sssb tick`, `sssb dev-tick`, `originForApp(__dirname)`), so they read it. Every app of
  a workspace needs a slot of its own, which `sssb doctor` checks: `pnpm exec sssb add-app <slug>` gives a new app one.
- Before finishing a change, run `pnpm verify` from the workspace root. Format with `pnpm lint:fix`, never by hand.
  Commit messages are conventional commits; the commit-msg hook runs commitlint.

## Where simulated mode differs

`pnpm dev`, the e2e runs and a hosted demo run SSSB's fakes, and a fake is kept to the real adapter's behaviour by
tests where it can be. These are the places it is not, on purpose or for want of a way to model it: a thing that works
in the left column and not in the right is not a bug in your app until you have read the row. The detail is in the topic
each row names. The static demo, which has no server, is a smaller twin again: SSSB's decision records, in its repository, say slice
by slice what it leaves out. Reverification and the second factor are the second-factor topic's, not this table's.

| Area                        | In simulated mode                                                                                                                                                                                                                                                                                                                            | In a deployment                                                                                                                                                                                                                   | Read                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Jobs                        | A submitted job runs to its end inside the request. The `jobs-held` flag (Snapshots tab) leaves it `queued` for the Jobs tab's Run pending to step forward. Nothing sweeps it: a held job stays `queued` until you step it or the builder console reports it, a job a restart cut short stays `running`, and nothing is ever failed as lost. | The in-process runner also runs it in the request; the CodeBuild runner leaves it queued until its build reports. Both runners' sweeps fail a lost job, which then retries as `jobRetry` allows and notifies as `jobNotify` says. | `jobs`                                  |
| The clock                   | The Simulator's world clock moves the expiries the kit judges, schedules, retries, the `at` of audit rows and the audit retention purge. Column defaults, SQL functions, write deadlines, a webhook replay claim's expiry, download links, upload targets, the session cookie and its second-factor stamps stay on real time.                | Every expiry is judged on Postgres's `now()`.                                                                                                                                                                                     | the clock bullet above                  |
| Email and the person's zone | A notification email is written in the recipient's own locale and names its days in their own display zone, which the fake auth port reads for anyone.                                                                                                                                                                                       | The port reads a person's locale and zone only from their own session, so a notice is in the app's default locale and names days in the team's zone, else the deployment's.                                                       | `notifications`                         |
| A digest nobody can receive | A team with no member who has an address and standing gets its digest at `<team>@digest.example`.                                                                                                                                                                                                                                            | Nothing is sent.                                                                                                                                                                                                                  | `notifications`                         |
| Deferred work               | `deferAfterResponse` runs the work inline, before the response, and records a `deferred_work` event.                                                                                                                                                                                                                                         | Next's `after()` runs it once the response is sent.                                                                                                                                                                               | `notifications`                         |
| The session                 | A signed cookie that lasts 7 days from each write: an org switch or a step-up writes it again and renews it. Signing out deletes the cookie and nothing else, so a copy of it works until it expires.                                                                                                                                        | The identity provider's session, whose lifetime the instance sets and which signing out revokes.                                                                                                                                  | `teams-and-audit`                       |
| Membership                  | `getMember` never says when a membership began (`memberSince`), so the rule that refuses a token issued before its person's current membership never fires. There is no banned account. A person who accepts an invitation has the team's agreements recorded then, unless their account belongs to another tenant, which records none.      | Clerk says when a membership began; a banned account has no standing; a person who joins meets the agreements gate on their first visit.                                                                                          | `callers-and-tokens`, `teams-and-audit` |
| Device login rates          | The server cannot know the visitor's address in dev, so the per-network rates do not apply: requests share one ceiling of 1,000 waiting per tenant.                                                                                                                                                                                          | Rates are per network (an IPv4 address or an IPv6 /64) behind `SssbApp`'s distribution.                                                                                                                                           | `callers-and-tokens`                    |
| Inbound mail                | A message composed in the Simulator is signed by its sender's own domain, so it passes sender authentication, unless the compose says it is not. Replay claims are held in memory.                                                                                                                                                           | The provider's verdict decides; claims are rows in the database, shared by every instance.                                                                                                                                        | `callers-and-tokens`                    |
| Webhook targets             | A host name that is not an IP literal or `localhost` is accepted without being resolved, and deliveries go to a catch store.                                                                                                                                                                                                                 | The name is resolved, and one that is private, does not resolve or answers slowly is refused (400).                                                                                                                               | `vendors-and-environment`               |
| The model                   | The fake replays the recorded fixture for the call's model, system prompt and messages (and a tool loop's tools): `maxTokens` is not part of that, so an answer is never cut at it, and `timeoutMs` is checked but never trips.                                                                                                              | `maxTokens` (1,024 when unset) truncates the answer, and a call past its deadline throws `LlmUnavailableError`.                                                                                                                   | `vendors-and-environment`               |
| Storage keys                | A key is a file path under `.data/storage`: `a/../a` and `a//b` collapse, one that escapes the directory throws, and one ending `.meta.json` or equal to `upload-secret` is refused.                                                                                                                                                         | Every one of those is a distinct, valid S3 key.                                                                                                                                                                                   | `vendors-and-environment`               |
| Races                       | The database is one connection behind a mutex: transactions never overlap, so a race between two requests cannot show. A second `withTenant` inside a transaction throws.                                                                                                                                                                    | A pooled connection (or Data API calls), so two transactions can overlap at READ COMMITTED.                                                                                                                                       | `data`                                  |

Where a row says the fake is stricter or looser than a deployment, trust the deployment: write the test that would
catch the difference against what the row names, and run the contract tests (`pnpm test:contract`) for anything that
touches the database.
