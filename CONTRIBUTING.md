# Contributing

Read `docs/adr/` first — its Accepted decisions (`docs/adr/README.md` says which) are not relitigated in routine work. `CLAUDE.md` is
the same rulebook in agent-sized form.

SSSB is maintained by SafeInsights, and it is not SafeInsights-specific. The guard is the universality test in
`docs/development-approach.md` ("What SSSB ships"): vendor code ships only if essentially every product built on SSSB will use it or it demonstrates a class of
integration SSSB does not yet teach, a component only if it encodes a framework invariant, and
everything else is a recipe.

## Before you build a capability: it may be a recipe, not a feature

**SSSB deliberately ships less than it could, and the most expensive contribution here is the
one that was never going to be accepted.** Read **"What SSSB ships"** in
`docs/development-approach.md` before you write code. It defines the tests, and they are decidable
before you start:

- **Universality** — will every instance built on this use it?
- **New class** — does it demonstrate integration mechanics SSSB does not already teach?
- **Framework invariant (UI)** — does the component encode a rule, or is it generic presentation?

Vendor code must pass at least one of the first two; a UI component is judged by the third. Something
that fails is not rejected as an idea — it goes into `docs/recipes/` as a written plan, so the pattern
is recorded without the maintenance bill. `docs/recipes/sms-twilio.md` and `web-push.md` are worked
rejections of vendor adapters, and `list-kit.md` of a component; read one to see what the bar looks
like in practice. A well-argued "this should stay a recipe" is as useful a contribution as a feature.

Open a **Capability request** issue and get agreement before building. The four steps under "Adding an
adapter" below are how you implement one that has passed — not a green light on its own.

## Sending a change

- Branch, commit, open a PR against `main`. Every PR runs the full CI suite (`.github/workflows/checks.yml`).
- `pnpm verify` is the local gate and must be green before you push. It does **not** run everything CI
  does: `pnpm test:contract`, `pnpm jscpd`, `pnpm test:coverage` and the secret scan are CI-only, so run
  `pnpm test:contract` yourself for any migration or database change.
- **Adopters sending a fix:** your workspace installs SSSB's packages, so a fix to one is a PR here, built and
  tested against both apps in this repository, and it reaches you in a release. Until then `pnpm patch` can carry
  it in your workspace; drop the patch when you upgrade to the release that has the fix (`docs/adopting-reference.md`, "Changing SSSB
  itself").

## The ports rule (the one rule that matters most)

Vendor SDKs (`@clerk/*`, `@aws-sdk/*`, `@anthropic-ai/*`, `@sentry/*`, `posthog-*`, `mailgun.js`, `pg`)
may only be imported inside `packages/kit/src/adapters/`, or inside an app's own
`apps/<app>/src/adapters/real/` for a vendor SSSB has no port for. Everything else codes against the
interfaces in `@sssb/kit/ports/`, or the app's own port. The lint rules that enforce this are load-bearing, and
they see `import()` as well as `import`; if you hit one, you're about to couple the app to a vendor — add
to the port instead. (SSSB's ports and adapters are framework code: they live in the `@sssb/kit` workspace
package — ADR-0012. A port only your app calls, for a vendor that fails the first two tests above, lives
in your app instead: `docs/recipes/app-owned-adapter.md`.)

**Adding an adapter** for an existing port — once it has passed one of the two tests above:

1. Implement the interface from `packages/kit/src/ports/<port>.ts` in
   `packages/kit/src/adapters/<real|fake>/<name>.ts`.
2. Fakes must be honest: persist under `.data/` (`dataDir()` helper) or in memory, behave like the real
   thing at the port surface, and stay offline.
3. Real adapters that need credentials get: an env var registered in
   `packages/kit/src/adapters/real/index.ts`
   (`REQUIRED_ENV` — this powers `dev:real`'s fail-fast), a row in `docs/cutover-checklist.md`, and an
   `AUTHORED — CUTOVER` header comment until integration-verified.
4. Wire it in the registry (`packages/kit/src/adapters/index.ts`), add unit tests for the fake,
   and extend the e2e
   flow if user-visible.

**Adding a port**: only when the app needs a new capability — size the interface to the app's need,
never to a vendor's API. `/new-kit-port` (a Claude Code command in `.claude/commands/`) scaffolds the layout; a
port only an app calls is the app's, scaffolded by the plugin's `/sssb:new-port`.

## Everyday conventions

- Formatting is `.editorconfig` + Prettier — run `pnpm lint:fix`, never hand-format.
- Conventional commits, lowercase subject, ≤100 chars (commitlint hook enforces).
- UI strings go through next-intl; the lint rule catches literals. The catalog is split along the
  framework/app line — framework copy in `packages/kit/src/i18n/messages/*.json`, app copy in
  `apps/showcase/messages/*.json`, deep-merged at load.
- Screens are router-agnostic (props in, callbacks out; no Next imports) — framework ones in
  `packages/kit/src/components`, app ones in `apps/showcase/src/components`; route files under `apps/showcase/src/app` are
  thin wrappers plus fetch-glue.
- Tenant-scoped data access only through `db.withTenant()` — `getDb` (called, bound, destructured, indexed,
  or named as a string, as in `Reflect.get(db, 'getDb')`) is banned in every module under
  `apps/*/src`, in SSSB's screens and in SSSB's fixture (lint-enforced by `sssb/no-raw-db-handle`; only tests
  outside routes, screens and the fixture are exempt), and every tenant table carries the RLS policy pattern from
  `apps/showcase/src/app-config/db/migrations/1001_tickets.ts`. A `'use server'` action is an app module like any
  other, wherever you put it. If one module truly needs the raw client, add a named exception for that module,
  with its reason, in the app's `apps/<app>/lint-exceptions.mjs` (see `docs/adopting-reference.md`); never exempt a
  directory, and never edit `eslint.config.mjs` for it.
- New migrations: app tables go under `apps/showcase/src/app-config/db/migrations/` (numbered ≥ 1001) and extend
  `AppTables`; framework tables go under `packages/kit/src/db/migrations/` (0001–0999). Register
  in the neighbouring `index.ts` either way. The same migration code must pass `pnpm test:unit`
  (pglite) and `pnpm test:contract` (real Postgres).
- Before finishing any change: `pnpm verify`.

## Test layers

| Layer    | Command                | Engine                                                    |
| -------- | ---------------------- | --------------------------------------------------------- |
| unit     | `pnpm test:unit`       | Vitest + happy-dom; db tests on pglite                    |
| e2e      | `pnpm test:e2e`        | Playwright against `pnpm dev` (all fakes)                 |
| contract | `pnpm test:contract`   | Real Postgres (embedded locally, service container in CI) |
| demo     | `pnpm e2e:demo-static` | The built single-file shell from `file://`                |

A test that needs a scratch directory uses `makeTestTmpDir()` (from `@sssb/tools/testing/tmp-dir`, which `tests/support/tmp-dir.ts` re-exports): a raw
`mkdtemp` fails lint, and the unit and contract runs fail if a directory made that way is left behind
(`sssb check-tmpdir-leak`).
