# SSSB app guide: Tests and the dev loop

Read this before writing tests, running the app in development, or ticking scheduled work. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps. The Simulator, the world clock and where simulated mode differs from a deployment are the `simulator` topic's.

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
  `...(process.env['CI'] ? { workers: 2 } : {})` in `playwright.demo.config.ts` (unset, Playwright picks by the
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
- In a linked git worktree the app's ports are derived per checkout, so parallel sessions never adopt each other's dev
  server; `pnpm exec sssb port`, run from the app, prints its port. An app declares its port slot in its package.json,
  `"sssb": { "port": { "name": "ledger", "default": 3800 } }`, and reads its override from `LEDGER_PORT`; its scripts and
  Playwright config name no slot (`sssb tick`, `sssb dev-tick`, `originForApp(__dirname)`), so they read it. Every app of
  a workspace needs a slot of its own, which `sssb doctor` checks: `pnpm exec sssb add-app <slug>` gives a new app one.
- Before finishing a change, run `pnpm verify` from the workspace root. Format with `pnpm lint:fix`, never by hand.
  Commit messages are conventional commits; the commit-msg hook runs commitlint.
