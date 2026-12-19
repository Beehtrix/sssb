# ADR-0012 — The framework/app line: registration through the app-config seam

- Status: Accepted
- Approver: JP Slavinsky
- Date: 2026-08-01

## Context

This repo is a template: generic machinery — ports and adapters, RLS tenancy, the authorization choke
point, jobs and schedules, service auth, webhooks in and out, notifications, agreements and gates, and
the Simulator harness — built alongside a demo app that exercises every one of them.

That arrangement has a characteristic failure, and it is not the one people expect. The infrastructure
layers stay clean; nobody writes the demo's vocabulary into a database adapter. What the demo welds
itself into are the **shared surfaces**: the `SubjectType` union, the `DB` schema type and migration
registry, the job-kind union and its handler map, the inbound-email handler registry, actor and staff-org
constants tied to seed slugs, the i18n catalogs, the notification and webhook-event vocabularies, and the
dev panel's tab list. Each one is a place where "the framework" and "the app" have to name each other,
and each one silently becomes app-shaped unless something prevents it.

The choice was to make the framework/app line **structurally real inside this repo** rather than to
publish a library. A library boundary is a distribution decision (ADR-0013); what was needed first was a
boundary that a compiler and a lint rule can check.

## Decision

### The line

**Framework** is the workspace package `packages/keel`, imported as `keel/…`: ports, adapters, core,
authz, db (base tables and migrations 0001–0999), i18n, service-auth, inbound-email, server-lib,
observability, email, theme, the framework screens, the framework's half of the message catalog, and the
simulated world (`keel/demo-static/*`).

**An app** is everything under `apps/<app>/src/`: route files (`src/app` — they stay there forever, Next
requires it), the registration seam (`src/app-config`), domain modules, its own cards and screens, its
half of the static-demo twin, its seed world, and its message namespaces.

**Repo scaffold** — configs, CI, docs, `CLAUDE.md`, `infra/` — stays top-level and belongs to neither.

### The seam

**Apps extend the framework only through registration modules in `apps/<app>/src/app-config/`, imported
by framework code as `@app-config/*`.**

A seam module is a plain, directly-imported module whose exports conform to framework-exported contract
types. No dependency injection, no TypeScript module augmentation, no runtime registration calls, no
barrels. That is a deliberate rejection of the usual answers: a DI container makes the wiring dynamic and
therefore unverifiable by the compiler, and module augmentation makes the extension point invisible at
the place it is used.

Framework→seam imports are type-only except for a short **enumerated** list of value imports: the ability
rules and staff org (`abilities`), the migration registry (`db/migrations`), the RLS proofs
(`db/rls-proofs`), the job-kind list and handler map (`jobs`), the notification kinds and copy function
(`notifications`), the webhook event kinds (`webhooks`), the inbound-email handlers (`inbound-email`),
the Simulator flag registry (`simulator`), the registered tours (`tours`), the seed re-export (`seed`),
the digest body source (`digest`), identity (`identity`, i.e. `APP_SLUG`), and the message loader
(`messages`). Everything else — actor ids, subject types, app table shapes — crosses as `import type` and
is erased. The list is short on purpose: each entry is a case where the framework must run app code, and
each was added one at a time with a reason.

### Composed unions

Framework mechanisms that need app vocabulary **compose** it — `X = FrameworkX | AppX` — for subjects,
job kinds, audit actions, notification kinds and webhook event kinds. The migration registry merges the
framework map (0001–0999) with the app's (≥1001). The i18n namespace partition (framework ∪ app, disjoint
and exact) is test-enforced.

**A literal keyed by a composed union is always a leak.** A framework component holding a
`Record<NotificationKind, string>` label map is holding a record over a type that by construction
includes whatever the _app_ registered; it compiles for the app that supplied the keys and for nobody
else. Derive from the union by convention instead of enumerating it. This rule generalizes to every one
of the five composed unions above.

Deny-by-default and choke-point mechanisms — `authorize()`, the mutation scan — stay framework-owned and
uncomposed. An app extends the vocabulary they range over; it never extends the mechanism.

### The fence

ESLint bans the app's `@/*` alias and `@app/seed` inside `packages/keel`; `@app-config/*` is the only
sanctioned door. The same blocks carry the vendor-SDK boundary and the `next/font/google` ban, and the UI
rules (i18n literals, a11y attribute literals, `getDb`, `process.env`) explicitly cover the package's
`components/**` so that moving a screen into the framework never silently drops them.

One trap is worth naming because it has bitten twice: `no-restricted-imports` **merges by key**, so a
later config block silently replaces an earlier one for matching files. Every block that redeclares it
must re-list the shared patterns. That is also why the public-surface rule below is its own rule id
rather than more patterns on that rule.

### The public surface

**`packages/keel/package.json`'s `exports` map is the public surface, and a lint rule enforces it.**

The map names **126 published subpaths**; the other **34 modules are internal**, reachable only by
relative import inside the package. Every entry is an explicit subpath pointing at one file — no
wildcards — so **the default for a new module is private**, which is the property that makes the map
worth having at all. The internals are the fake-db plumbing, the six real adapters the registry
constructs, five private sub-components, the framework migrations and their registry, `db/seed`,
`db/service-keys`, the demo world's private halves, and `i18n/namespaces`.

Two prior states are worth recording, because each looked like a boundary and was not:

- **A wildcard map publishes everything, which declares nothing.** It also blinds knip, because a module
  that is an entry point is never reported for unused exports — so the majority of the framework sat
  outside the dead-code gate.
- **A package boundary that every build tool is configured to skip is not a boundary.** `keel` resolves
  through aliases (tsconfig paths in the root and both apps, both vitest configs, each demo vite build),
  and an alias bypasses Node's `exports` resolution entirely. Even a perfectly narrowed map would have
  been documentation. The general lesson: **when a repo aliases a workspace package to its own source for
  convenience, the package manifest stops being enforcement and needs a lint rule behind it.**

So the enforcement is a local ESLint rule, `keel/public-surface`, which **reads the `exports` map itself**
— there is no second list to drift — and fails any `keel/<subpath>` the map does not publish, in static
imports, `import()`, re-exports, `require()` and `vi.mock()`. It applies repo-wide, because apps, repo
scripts, `infra` and the other workspace packages all resolve `keel/…` through the same alias.

Two measurement lessons from declaring the surface:

- **Usage is evidence of a contract, not the contract itself.** A dozen modules were published with no
  importer — the three ports no app happens to call yet (an adopter swapping an adapter implements
  against exactly those), the pinned model ids, the schedule vocabulary, the gate interstitial whose own
  docblock names its extension, two email templates, the SMS channel seam, the CDK migrator entry and the
  next-intl request config.
- **A surface measurement must follow dynamic `import()` and mock specifiers, not just static imports.**
  `adapters/real/*` turned out not to be registry-only: three of its modules are React client components
  an app route lazily imports by name, and they cannot come through `adapters/index`, which is
  `server-only`.

`includeEntryExports` in knip now means something sharper than it did under the wildcard: the entry
points **are** the declared surface, so it reads as "every symbol you publish must have a consumer."
`ignoreExportsUsedInFile` is limited to `interface`/`type` — public vocabulary a module also uses
internally is a deliberate seam, and functions stay fully checked.

Two call sites reach keel by **file path** rather than by subpath, and are outside the fence by
construction: each app's `next.config.ts` (next-intl's plugin wants a file) and `infra/stack.ts` (CDK
bundling wants a file). Recorded rather than papered over.

### The dependency manifest

`packages/keel` declares its own dependencies. It did not always, and the root manifest was silently
acting as its own — which works until the package moves.

Declaring them exposed a hazard that now constrains how the package may be extended: adding a
React-context library as a plain dependency **forks** it, giving keel a different resolution than the
apps and putting two provider instances in one bundle. The rule: **host-owned singletons (`react`,
`next`, `next-intl`, `@mantine/core`) are `peerDependencies`; everything keel owns outright is a
`dependency`.** Any dependency change is checked by comparing the resolved path of keel's copy against
the app's, not by whether the build passes.

### Unused capability = empty registration

An adopter who does not need a capability **registers nothing**. No scaffolding, no removal surgery. That
holds in every seam module but two, and both exceptions are recorded because they look like bugs:

- **`AppSubjectFields`** must be an `interface` (`AbilitySubject extends` it, and a mapped type cannot be
  extended), so an app with no extra subject fields declares an empty one and suppresses
  `@typescript-eslint/no-empty-object-type`.
- **`appNotificationCopy`** must exist even for an app registering zero kinds, because the framework's
  switch calls it unconditionally from `default:`. With both parameters `never`, returning one is the
  honest body.

There is a third form, for a capability whose honest empty state is _no function at all_: the app seeder.
`keel/db/seed.ts` resolves `@app-config/seed`'s `appSeedRows` by **lookup** rather than by named import,
so an app with no product corpus simply does not export it. The framework is the party that tolerates the
absence. (It is a lookup and not a boot hook because product rows must survive a Simulator world reset,
which wipes `.data/` and re-runs only the framework seeder.)

**A framework value that can only ever be correct for one consumer must not have a default.** The header
product name shipped as an optional prop with a fallback in keel's catalog; nothing failed, and every
signed-in header rendered the wrong product. **A default that resolves is indistinguishable from a
default that is right** — and no lint rule can see a translated key that is merely the wrong one. Make
the seam required so the compiler asks the question.

### App copy lives in the app's catalog

Where a framework subsystem renders app-registered vocabulary, the framework declares a **copy contract**
and the app satisfies it in its own catalog. `notificationCopy` stamps a namespace on what it returns —
`notifications` for framework kinds, `appNotifications` for app kinds — and every renderer resolves
`${namespace}.${key}`. Simulator actor cards carry title/description **strings** rather than keys, and an
app-registered flag's label is a fully-qualified `namespace.key`. The alternative, which shipped first
and was wrong, was app strings sitting in the framework's catalog: permitted by the namespace-partition
test, forbidden by this ADR.

### The simulated world belongs to the framework

Almost everything the static-demo twin re-implements in memory is framework machinery — notifications and
prefs, webhooks in and out, agreements, jobs and schedules, inbound email, audit, analytics, flags,
invites, SMS, the people/mail/continuity model, snapshots. A second app would otherwise write all of it
again. `packages/keel/src/demo-static/` owns the hash router, the in-memory world and the panel
composition; an app's twin is a composition root that adds its own rows and cards through
`DemoWorldOptions` plus a dashboard render prop, so the framework needs no app vocabulary.

Two findings there are not obvious and cost real time:

- **Importing a seam REGISTRY into the demo bundle is a trap.** Deriving the notified job kinds by
  importing the app's job registry pulled that module's handler graph — db, email, next-intl-server —
  into a bundle that has no server, and Rollup could not shake it out: the single-file demo grew 37% in
  one commit. The world derives the same gate structurally instead. **When the static demo grows
  unexpectedly, suspect a seam import before suspecting the feature.**
- **The split costs about 1.3% of bundle size, inherently.** Property names on an exported world object
  cross a module boundary, so esbuild can no longer mangle them the way it did when they were
  function-local bindings. The per-app byte budget (`pnpm check:demo-size`) was not raised to absorb it.

### keel's own tests run against keel's own app seam

The framework carries a conforming seam of its own, **`packages/keel/test-fixture`**: all 17
`@app-config/*` modules in the minimal shape, plus its own two-tenant seed world, one tenant table and
migration, one domain module per registered capability, an `en`/`es` catalog, an LLM replay fixture, and a
route tree. Its vocabulary is deliberately **neither app's** — tenants `harbor`/`lakeside`, orgs
`depot`/`annex`/`steward`/`wharf`, people `fixture-*`, table `dockets`, job kind `export-dockets` — so a
framework test that reacquires a dependency on an APP's world fails loudly instead of passing because two
worlds happened to share a slug.

The root `tsconfig.json` resolves `@app-config/*` there, so the root program — tests, scripts, the whole
of `packages/keel` including its stories — compiles against a seam no adoption step can delete.
`vitest.config.ts` runs keel's suite in a `keel` project aliased at the fixture. The seam-conformance
tests (the i18n partition/parity pair, the composed pglite RLS suite) still run under **every** app
project, which is what stops the fixture becoming the only world the seam is ever proved against.
`vitest.contract.config.ts` is untouched: the fixture is a third 1001+ migration set and must not go near
the contract database.

**Living outside `packages/keel/src` buys no exemption, and treating it as one was a defect.** The
fixture is outside `src/` because `src/` is what the `keel/*` alias resolves to, what the `exports` map
publishes from, and what ships — the fixture is none of those. But the ESLint fence was scoped to
`src/**`, which made `test-fixture/` the one directory in the package where importing an app's `@/*` or
`@app/seed` was legal. A type-only import there is erased at runtime and the root `tsc` resolves `@/*`
program-wide, so it would have passed lint, typecheck AND the test suite, and broken only at
`pnpm init-app --eject-showcase` — precisely the failure the fixture exists to remove. `.jscpd.json` had
the same hole.

Both are closed by **naming** the fixture in every gate, not by moving it: the fence, the duplication
scan, knip's `project`, and the root `tsconfig.json` all list `test-fixture/**` explicitly.
Deliberately NOT applied are `react/jsx-no-literals` and the a11y-attribute literal ban — those govern
user-visible copy, and the fixture has no components tree and its routes are scanned, never served.
**The general lesson: a directory's location enforces nothing. Every gate that is supposed to cover it
has to be seen matching it.**

### The authorization choke point, and what its exemptions promise

Every mutating API route must call `authorize(...)`, and a build-time scan
(`packages/keel/src/authz/authorized-mutations.test.ts`) fails any route that neither does nor has a
justified exemption. The scan walks every app's `apps/*/src/app/api` **and** the framework's own reference
tree, `packages/keel/test-fixture/api`, resolved package-relative so it exists in every checkout
regardless of which apps do. Exemption staleness is measured against the **fixture** tree, which is the
only honest reading once apps are pluggable: an adopter who ships no assistant route has not made the
"stateless model call" exemption a lie.

Because exemptions are matched **by relative path in every root**, a bare exemption would exempt an
adopter's same-named route from authorization entirely. So **every exemption carries a `mustMatch`** — a
pattern naming the gate its reason rests on, required by the interface and re-checked at run time by a
meta-case, because a type is not present when the suite runs. `profile/route.ts` must contain
`auth.updateProfile(`, a port call that takes no user id and therefore cannot express "update someone
else". An org-switch route must contain `auth.setActiveOrg(`, the call that enforces membership at the
port. A simulator or upload route must contain its `if (!isSimulated)` 404. A service or webhook route
must contain its signature wrapper.

The promise is therefore precise, and stops where it stops: **an exempted route must demonstrate the
mechanism its exemption claims, not merely sit at the exempted path** — and a gate proves the route is
the KIND the reason describes, never the reason's whole claim. `llm.complete(` shows a file is the
model-calling route, not that it persists nothing. The gates are strongest where the reason is mechanical
(a mode 404, a signature wrapper, a self-only port call) and weakest where it is about intent. **If you
are adding a route under an exempted path, the exemption is not permission** — read its reason and decide
whether your route is really the thing it describes.

The walk guard is per-root, so a mis-resolved root cannot hide behind another's results. It demands a
route file per root, not a _mutating_ one: requiring a mutation from every app root would fail this
framework test for an app that is legitimately read-only, which is a false accusation rather than a gate.
Non-vacuity of the exemption machinery is the fixture root's job.

### Naming: one proper noun per half

The package is **keel** — the structural member laid down first, that the whole hull is built onto and
nobody sees again. The fake world and the panel that surfaces it are both the **Simulator**, deliberately
sharing a name because the panel is the world's only surface, and the name is precisely true: the panel is
mounted if and only if `isSimulated`, and that flag swaps all seven ports at once, so whenever it is on
screen nothing outside it is real. The line between the two halves is `APP_MODE`, which is why the run
mode takes the Simulator's word: `AppMode = 'simulated' | 'real'`.

Two naming rules fell out, and they are the transferable part:

- **Name a package for its structural role, not for its most vivid surface.** The framework's working
  name was taken from its dev panel; that made one word mean three things in one repo, and picking a
  synonym for the same surface would have repeated the mistake, because the package is far broader than
  the world it simulates.
- **One proper noun per half; everything inside is named literally.** The Simulator's own tabs are
  People, Mail, Messages, Events, Jobs, Hooks, Errors, Snapshots and Tours, with app-registered tabs
  (Actors, in the showcase) slotting in between Hooks and Errors so the panel knows nothing of app
  content. The test that produced those names: **a name that gets glossed in the next line of copy is
  not earning its keep.**

Two words that look like exceptions and are not. **`Actors`** is the actor model, not the theatre —
autonomous entities that run on their own, hold private state and process one message at a time, which is
exactly what the tab offers — and it is already the authorization word (`AbilityActor`, the
`actor_user_id` audit column); those are not two meanings, because when an actor claims a job over the
service API it IS the authorization actor on the resulting audit row. **`fake`** stays the adapter kind:
in the test-double sense a fake is a working implementation with a shortcut, which is exactly what pglite
is for Postgres, so `if (isSimulated) → fakeDb` is two correctly-named concepts composing.

## Consequences

- The app registers through exactly the APIs a future real app would use. The acceptance criterion is
  checkable by grep: no app vocabulary inside framework directories.
- **New framework capabilities must ship their seam registration point, with an empty default, in the
  same slice** — the "fake in the same PR" invariant, extended to the extension surface.
- **`@app-config/*` is a bare specifier, so every tool that resolves it inherits a single choice of
  app.** That is the root cause behind two mechanical facts: `vitest.config.ts` needs one project per app
  plus one for the framework, and the contract runner stays single-app (two apps share migrations
  0001–0999 but diverge from 1001, so running one app's `migrateToLatest` over the other's database makes
  Kysely report corrupted migrations — a second contract run needs a second database, not just a second
  alias set).
- Ejecting the demo app leaves a green gate: `pnpm init-app <slug> --eject-showcase && pnpm install &&
pnpm verify` exits 0 end to end.
- The framework's own tests are proved against the fixture, and the seam is proved against real apps.
  Neither alone would be enough: the fixture cannot tell you a contract is awkward to satisfy, and an app
  cannot tell you the framework still works without it.
- Deferred deliberately: self-fetching tab components promoted into the framework (they would force the
  static twin to fake `fetch`), and per-capability package splits (a publish-time question, ADR-0013).

## Addendum — 2026-10-03: the fixture gets its own contract database

The Decision says `vitest.contract.config.ts` is untouched and the fixture "must not go near the contract
database". The first half no longer holds; the reasoning behind the second half still does. The fixture
now has a contract run of its own: a `keel` project in that config, aliased at the fixture seam, whose
harness creates a separate `keel_contract` database on the same server. It never touches the contract
app's database, so the "two 1001+ sets over one database" failure the Decision guarded against cannot
occur. The trigger was an engine-parity proof (a `date` column, `docs/decision-log.md` 2026-10-03) that is
only worth anything on real Postgres. The Consequences' "contract runner stays single-app" is now "one app
plus the framework's own seam". A second APP still needs its own project and database, and
`.claude/future-tasks/contract-suite-single-app.md` stays open for that.

## Addendum (2026-10-03): demo presets on the `simulator` seam

`@app-config/simulator` now also exports **`presets`** (`DemoPreset[]`, contract in `keel/core/presets.ts`),
read as a value by the static world, the Snapshots tab, `saveSnapshot`'s reserved-name check and the server
replay (`keel/server-lib/demo-presets.ts`). That is no new entry on the enumerated value-import list: it is
the same module, and the same kind of registration as its flags. The empty form is `presets = []`, which
renders no presets section. The fixture registers one preset in its own vocabulary, so keel's replay test
never borrows an app's world. A registered preset is seam-conformance-tested under every app
(`server-lib/demo-presets-seam.test.ts`) against the seed and registries it will replay into.

The public surface grows by three subpaths, `core/presets`, `server-lib/demo-presets` and `server-lib/invite`,
to **129**. The internal count is unchanged at 34.

## Addendum (2026-10-03, later): presets get their own seam module

`presets` moves out of `@app-config/simulator` into **`@app-config/presets`**, a new seam module and a new
entry on the enumerated value-import list above: the static world, the Snapshots tab, `saveSnapshot`'s
reserved-name check and the server replay all read it as a value. This supersedes the same-day addendum
above, which kept presets on `simulator` because that module was already on the list. `simulator` goes back
to the panel's extra tabs and feature flags (`flags`, `tabs`, `actorsHeldFlag`).

The reason is that a preset registry is its own subject. It is expected to grow to dozens of entries, one
file per preset, and it now carries composition: `DemoPreset.extends` names one other preset (single
inheritance) that is replayed first, and `expandPreset` in `keel/core/presets.ts` flattens the chain for
both hosts. Sharing a file with the panel's tabs and flags no longer described either. The empty form is
unchanged in meaning (`presets = []`, no presets section), and `presetProblems` validates the expanded
script, so an unknown base, a cycle, or a duplicate invite split across a chain fails the seam-conformance
test under every app.

The fixture's seam is now **18** modules (`presets.ts` added). It registers `busy-harbor` and a child,
`busy-harbor-lead`, which extends it, so keel's replay test proves inheritance in keel's own vocabulary.
The public surface and internal counts are unchanged.

## Addendum (2026-10-03, later still): preset operation kinds and `@app-config/preset-operations`

Demo-preset operation kinds become a registry the framework and the app both extend. Two seam changes:

- **`@app-config/presets` exports two more things.** `appPresetOperations` (`PresetOperationDefinition[]`,
  contract in `keel/core/presets.ts`) is the app's operation DEFINITIONS — argument schema, product
  rules, consumed names — read as a value by keel's seam-conformance suite. `AppPresetOperation` is a TYPE,
  composed into `PresetOperation = FrameworkPresetOperation | AppPresetOperation` exactly as job kinds
  compose; the empty form is `never` and `[]`. Definitions are pure, so the static demo may bundle the
  module as before. Nothing new on the enumerated value-import list: `presets` is already on it.
- **`@app-config/preset-operations` is a new seam module, SERVER-ONLY, and a new entry on the enumerated
  value-import list.** It exports `appPresetOperationHandlers`, the app's server halves keyed by kind,
  which `keel/server-lib/demo-presets.ts` composes over keel's (`{ ...framework, ...app }`, so an app
  entry with a framework kind's name replaces it). It is a separate module from `presets` because the
  static demo bundles `presets`, and a server half reaches modules (`server-only`, pglite) that stop that
  bundle loading. The static halves do not go on the seam at all: like the inbound-email twins, the
  static composition root supplies them through `DemoWorldOptions.presetOperations`, because they act on
  that root's own in-memory rows. The empty form is `{}`.

The contract is typed against the Standard Schema v1 interface (vendored as types in
`keel/core/standard-schema.ts`), not against a validation library, so the seam does not choose one for the
app; keel's own kinds happen to use Valibot.

The fixture's seam is now **19** modules (`preset-operations.ts` added). It registers one app kind,
`docket.flag`, which consumes a named result an `inbound` step produced, and a `flag` server half that
replaces keel's by name, so keel's replay test proves both in keel's own vocabulary.

The public surface grows by one subpath, `server-lib/preset-operations` (the server-half types, keel's
own halves to wrap, and `resolvePresetOrg`), to **130**. The internal count is **37**: `core/standard-schema` is new, and re-deriving it (non-test modules
under `src/` that the map does not publish) found two more that earlier figures missed —
`components/simulator/tab-mount` and `components/simulator/people-dimensions`, added on `main` while the
count stayed at 34. That number is now gated too: `public-surface.test.ts` holds the sentence in
`docs/adopting.md` to the walked count, as it already held CLAUDE.md's published count.

## Addendum (2026-10-03, later still: per-actor holds): `@app-config/actors` gains a value

`@app-config/actors` was type-only (`ActorId`); it now also exports **`actors`**, the registered actors as a
`readonly { id: string }[]` (the showcase's carries each actor's copy keys as well). keel's `actor.hold`
demo-preset kind must reject an actor id the app did not register, and its definition is pure, so
`PresetWorld` gains `actors` and the seam-conformance suite derives it from this list, the way it derives
people, teams, handlers and flags. The empty form is `actors = []` alongside `type ActorId = never`.

This is **not a new entry on the enumerated value-import list**: only a test reads the value. Framework
runtime code still takes `ActorId` as a type, and neither host's `actor.hold` half validates its argument
(the gate already has). The cost is that every registration must now provide the list, which is why the
starter gained `actors = []` and the fixture, whose registration was empty, now registers one actor
(`fixture-tug`): keel's replay test cannot prove that a hold is written, nor the gate that a known id passes
and an unknown one is named, against an empty list. The fixture hosts no panel, so the actor is only an id.

The fixture's seam is still **19** modules, and the public and internal counts are unchanged.

## Addendum (2026-10-03, last): the fixture's seam is no longer counted

The addenda above give the fixture's seam as 18 modules, then 19. Neither number came with a counting
rule, and different rules give different answers:

- top-level `app-config/` files alone;
- those plus the `db/` registrations;
- those plus the files under `presets/operations/`.

The body's "17" was already one off by the rule it seemed to use. So the count is dropped rather than
corrected. CLAUDE.md now says what the fixture registers ("every `@app-config/*` module the framework
reads"), and the seam-conformance suites, not a number, are what hold the fixture to it. The published
and internal counts above keep their numbers, because each has a stated rule and a test.

## Addendum — 2026-11-16: the scan walks each app's whole `src/app`

The section on the authorization choke point says the scan walks every app's `apps/*/src/app/api`. It
walks every `route.{ts,tsx,js,jsx,mjs}` under each app's whole `src/app`, because Next serves a `route.ts`
from anywhere there and not only under `api/`. Exemption keys are still paths relative to `src/app/api`, so
a mutating route outside `api/` can match no exemption and must call `authorize(...)` itself. The fixture
root, `packages/keel/test-fixture/api`, is unchanged, and so is the rest of the decision.

## Addendum (2026-11-16): an app may own ports and adapters

The Decision puts ports and adapters on the framework side of the line, and the fence allowed a vendor SDK
in one directory of product code, `packages/keel/src/adapters/` (plus two carve-outs outside the request
path, each app's `next.config.ts` and its contract tests). Meanwhile `docs/development-approach.md` sends
vendor code that fails the universality and new-class tests to the app, as a recipe. Together they left an
adopter's app nowhere legal to put the adapter. The case that surfaced it was a CDN key-value store signed
with SigV4A, needed by one adopter's app and by no other instance. Putting it in `packages/keel` instead
would contradict ADR-0013, because a port keel would never accept upstream would stay in the fork as a
merge conflict.

**An app may now own a port, its fake and its real adapter**, under `apps/<app>/src/`. This does not move
the line, because they are app code: keel still cannot import them (`@/*` is banned inside the package),
and an app's port is invisible to keel's registry. What changed is the fence, which is drawn once more
around the new directory with the same invariants:

- **Vendor SDKs** may be imported in `apps/<app>/src/adapters/real/` and nowhere else in the app. The
  app's registry (`adapters/index.ts`) and fakes are banned like the rest of the app. keel's fixture gets
  no such zone: `packages/keel/test-fixture/adapters/real/` is banned like the rest of the fixture.
- **`process.env`** may be read in that same `real/` directory, for the adapter's own configuration, but
  never `APP_MODE`, `DEMO_MODE` or `E2E_BUILD`. The registry cannot read `process.env` at all, and neither
  can the app's `config/`, so the registry takes the run mode from keel's `isSimulated`. Importing that also
  runs keel's fail-closed production guard and makes the registry server-only. That last step is
  convention: lint cannot follow an imported value to its source.
- **A real adapter is reached through the registry.** Inside the app's adapters directory, only the
  registry reaches `real/`, and only by `import()`: a static import from the registry, or any import from
  a fake, would load the vendor in simulated mode. The registry and fakes also may not import keel's own
  published real adapters statically. Outside the directory, a static import of `adapters/real` fails lint and a dynamic `import()` does not. That is the
  sanctioned way to load a real-mode-only component inside an `!isSimulated` branch, as the sign-in page
  already loads keel's. Such a component renders copy, so `react/jsx-no-literals` and the a11y-attribute
  literal ban now cover both adapter trees' `.tsx` files; keel's already complied.

**The vendor fence had a hole, now closed.** `no-restricted-imports` sees import and export declarations
and never `import()`. Before this change, `await import('@aws-sdk/client-s3')` passed lint in an app's
domain module, in a route, and in keel's own `server-lib`. The new rule `keel/no-dynamic-vendor-import`
reads the same `vendorSdkPattern` list and covers the same files minus the same two zones and the same two
carve-outs, the fixture included. It also sees vitest/jest's `importActual`-style loaders. Nothing in the tree used the hole, but app-owned registries make `await import('./real/…')` the
idiom one directory away.

**The static demo is not linted for this, and it is guarded.** If a screen the demo bundles imports an app
registry, `build:demo-static` succeeds. Measured with a scratch registry wired into the starter's twin: the
bundle contained keel's registry and its production guard, pglite, the scratch real adapter (dynamic imports
are inlined) and `server-only`'s throw, and came to 54 MB against an 880,000-byte budget. `check:demo-size`
failed it, and the static e2e failed after it. A lint ban would see only direct imports, and in practice the import arrives
through a domain module. keel's own screens have the same rule and the same backstop.

Rejected alternatives:

- **A key-value port in keel.** It fails universality, since few instances keep state at a CDN edge, and
  it fails new-class, since an authenticated outbound SDK call is what the storage, LLM and email adapters
  already teach. It would be the "one adapter per vendor an instance might someday want" drift that
  `docs/development-approach.md` warns against.
- **The whole of `apps/<app>/src/adapters/` as the vendor zone**, as requested. The registry and the fakes
  are what keep `pnpm dev` hermetic, and allowing them a vendor SDK or `process.env` would let an adopter
  write a fake that reaches the network, or a registry that picks its own mode.
- **App configuration through `config/params.ts` imports instead of `process.env`.** Secret values cannot
  live in the repo, and keel's own real adapters already read the environment. `params.ts` stays the record
  of non-secret values and secret names, with their cutover rows.
- **A worked example in the starter.** The starter is the minimum an adopter keeps, and a port nobody calls
  is dead code they would have to delete. A real adapter would also need a vendor dependency added purely
  for demonstration. keel's seven ports already demonstrate the shape, and the new directory is proved by
  `tests/lint/app-owned-adapters.test.ts`, which lints virtual files against the repo's real config.
  At the PR's final head, 28 single-fence mutations of `eslint.config.mjs` were run against it: 26 turned it
  red, and the other two removed carve-outs that only make the outcome independent of block order, as
  `eslint.config.mjs` says beside them.

`docs/recipes/app-owned-adapter.md` is the how-to, and `/new-port` now asks whose port it is first.

## Addendum (2026-11-16, later): the fences cover every extension, and selectors travel as sets

The trap named under "The fence" bit again, on `no-restricted-syntax` rather than
`no-restricted-imports`: the last block for routes, pages and components re-listed two of the three
`getDb` selectors, so `db['getDb']()` passed lint in a route handler. Selectors that implement one rule now
travel as one array (`getDbSelectors`, `runModeEnvSelectors`), so a block can drop a whole rule but not one
form of it. Re-listing shared PATTERNS on `no-restricted-imports` is unchanged.

Every fence in `eslint.config.mjs` also named `*.{ts,tsx}`, which left `.js`, `.jsx`, `.mjs`, `.cjs`,
`.mts` and `.cts` files on both sides of the line unfenced. The fences now take their extensions from one
constant, `SRC_EXT`, and hold for all eight. The carve-outs do not: each names what its runner loads (vitest's
`*.test.{ts,tsx}`, Ladle's stories, Next's four `next.config` names, Next's instrumentation hooks), so a
file nothing loads under that name keeps every ban. `tests/lint/extensions.test.ts` and
`tests/lint/tenancy.test.ts` pin both.

## Addendum (2026-11-16): `authorize()` judges actors that are not sessions

**Why.** `authorize()` took only a session's `AuthUser`, so a caller that was not a browser session
could not reach the choke point. An adopter (the sharing site's console) hit this with two callers. A
CLI holds a **personal API token**: it acts as the person who approved it, with that person's current
role, and removing the person stops their tokens at once. That is the console's design of record as its
token-branch worker reported it through the keel manager; its `main` has the token verifier only as a
seam. CI will hold a GitHub OIDC token: it is a
principal of its own, not a person. The console worked around this by building a stand-in `AuthUser`
for the token's owner, with placeholder role and locale. keel had one non-person path of its own,
the per-org service keys. They sat under a `service/` prefix exemption whose reason was "org-scoped by
construction", which gave a service route no per-action check and no rule anyone could read.

**Actors carry a credential.** An actor now records HOW it proved who it is, not only who it is. A
`Credential` is `{ kind, id }`. `id` names WHICH credential (a token's row id, a service key's id, the
inbound email's id), so an audit row can say which one acted. It is never a secret, and it is `null`
for a session. The kinds are composed unions, like every other framework vocabulary:

- `PersonCredentialKind = 'session' | 'inbound-email' | AppPersonCredentialKind`
- `MachineCredentialKind = 'service-key' | AppMachineCredentialKind`

The two `App…CredentialKind` types are new type-only exports of the abilities seam (`never` when
unused), so the console's `api-token` and `cli-login`, and later `github-oidc`, need no framework edit.
The two unions must not overlap: a type-level check in `keel/core/abilities` fails the build if an app
registers the same kind on both sides.

**Two kinds of actor.** `keel/core/abilities` exports `Actor = AbilityActor | MachineActor`.

- **A person.** `AbilityActor` gains an optional `kind: 'person'` and an optional `credential`, so every
  existing literal that states a session, or sets `manageAll: false`, still compiles and is still judged by
  the person rules. (A literal that could set `manageAll` without stating a session no longer compiles;
  see the review below.) A missing credential means
  "not stated", never "a session": such an actor doesn't wield `manageAll`, and the audit trail records
  no credential for it. The three literals in this repo that stand for a session (the two static shells
  and a preset check) now say so.
- **A machine.** `MachineActor` is `{ kind: 'machine', credential, principalId, activeOrgId }`, where
  `principalId` is `<credential kind>:<id>`. It has no `role`, no `restricted` flag and no `manageAll`.

**A person who reached the app without a session.** `abilityActorFromCredential(auth, { userId, org,
credential })` builds the person behind an inbound email or a personal token, and it owns the property
the adopter asked for: role and `restricted` are read from the auth port on every call, through a new
port method, `getMember(orgSlug, userId)` (see ADR-0003's addendum of this date).

- It takes no role, so a role can be neither cached in the credential nor derived from it.
- It returns `null` when the person is no longer an active member, so a removed person's credential
  fails on the next call. Tests prove both by changing the world between two calls.
- Such a person never wields `manageAll`. `defineAbilitiesFor` honours `manageAll` only for an actor
  that states a `session` credential, whatever else the actor says, and hands the app's rules the same
  effective value. The rule holds without trusting whoever built the actor.
- It refuses, at run time, to build from a `session` credential, which the type alone cannot stop if an
  app registers that name.

keel exercises this kind itself through inbound email. The sender is matched by address, as before,
and then becomes a person actor whose credential is the email. Their standing now comes from the same
place their session's does. Before, inbound email derived `restricted` from the role alone, while a
real-mode session read only the flag; both now use `isRestricted(flag, role)` (ADR-0003 addendum).

**Narrowing is by credential kind, in the app's rules.** The console needs "publisher administration
takes a browser session". The app's rules see `actor.credential.kind`, so that is one line in
`appAbilityRules`; the fixture's Docket rule does exactly this for `delete`. A per-CREDENTIAL ceiling
(one token allowed less than its owner) is not built, because nothing needs it yet. Its place is marked
in `defineAbilitiesFor`, where it would intersect `can()` for every caller.

**One choke point, two forms.** `authorize(actor, action, subject)` sits beside
`authorize(user, activeOrgId, action, subject)`. The second form is shorthand for the first with
`abilityActorFromUser` (which now records a `session` credential), so every existing call is unchanged.
The scan's `authorize(` pattern matches both forms, and its failure message now names the three
non-session constructors.

**Machines are judged by a separate table, and it denies by default.**

- **Base subjects** go to `frameworkMachineRules`, a record keyed by `BaseSubjectType`, so a new base
  subject fails the typecheck until someone decides what machines may do with it. Its one grant: Job
  `read`/`update` in the machine's own org, for keel's `service-key` credential only. That is what the
  job service API exists for.
- **App subjects** go to a new seam export, `appMachineAbilityRules`, which conforms to
  `MachineAbilityRules`. The empty registration returns `false`. The export joins the enumerated
  `abilities` value imports, since it is an ability rule.

Machines were not passed to `appAbilityRules`. Both apps' person rules let any member who is not
`restricted` author the app's own subjects (the showcase's tickets and attachments, the starter's items), so any role given
to a machine would hand it that authoring by default.

**Building a machine.**

- `abilityActorFromService(identity)` builds `service-key:<org slug>`, acting in its key's org. Its
  credential id is the `service_keys` row that verified the call (`ServiceIdentity` gains `keyId`).
- `machineActor({ kind, id, credentialId?, activeOrgId })` is for the app's own verifier. `kind` is typed
  to the app's machine kinds. At run time it also refuses keel's own kinds and `system` (which keel's
  background writers record as), a kind that is not a lowercase slug, and an empty id or org.

**Tenant.** The tenant binding is unchanged. An actor carries its org; the tenant comes from the
verified credential and still scopes every query through `withTenant`, and `authorize()` stays pure. A
credential that names its tenant, such as the console's `pages_<tenant slug>_…` tokens, already
resolves through `tenantIdForSlug`. A credential that does not is
`.claude/future-tasks/service-auth-flexibility.md`'s third item.

**Audit.** Framework migration `0014_audit_credential` adds two nullable columns to `audit_events`:
`credential_kind` and `credential_id`. NULL means "not recorded", which is true of every older row and
of writers that don't pass a credential. A NOT NULL default would have claimed a kind nobody can vouch
for. `app_user` keeps SELECT and INSERT only, because table-level grants cover added columns, and the
RLS proofs insert and read the new columns as `app_user` on both engines.
`auditActorOf(actor)` gives `{ actorUserId, credential }`. A person is recorded by user id, with
their credential. A machine is recorded by its principal id. Keel's inbound intake, the showcase's email handlers and the fixture's handler write it. The session routes still write `actorUserId` alone, so their rows record NULL.

**The migrator now runs unordered.** 0014 is the first framework migration added after both apps had
run their own (≥1001). It surfaced a defect in how the two numbered sequences compose: Kysely's default
strict ordering refused it on any database that had run an app migration ("corrupted migrations:
expected … 1001_items … but 0014_audit_credential was found"). So no framework migration could reach an
existing database, an adopter's deployed one included. CI never saw this, because every CI database
starts empty. A reused local world did. `migrateToLatest` now sets `allowUnorderedMigrations`: pending
migrations still run in name order, and a migration the database ran that has since disappeared still
fails.

The cost is a rule. A new framework migration runs after the app's migrations on an upgraded database
and before them on a fresh one, so it must have the same effect in either position. It names the
objects it touches, and never sweeps the catalog with `GRANT … ON ALL TABLES` or
`ALTER DEFAULT PRIVILEGES`. Strict ordering was also the only thing that refused an app migration
numbered into the framework range. Both are now a seam-conformance test,
`packages/keel/src/db/migrate.test.ts`, run against the fixture and every app:

- it holds every app migration to ≥1001, with no name shared with a framework one;
- it migrates an "old" database forward and compares it with a fresh one: RLS enabled and forced per
  table, policies (with roles), `app_user`'s table and column grants, columns, constraints, indexes,
  triggers and functions.

Under strict ordering the upgrade fails with the production error. A catalog-sweeping `GRANT` fails the
comparison, and so does a sweep that un-forces RLS on whatever tables exist. A migration that un-forces RLS
on a NAMED table is the same in either position, so the comparison passes it. `rls-pglite.test.ts` catches
that one instead ("has RLS but not FORCE ROW LEVEL SECURITY", via the RLS coverage proof).

The comparison's "old" database is built the way it really stood before the update. The registry, minus
the newest framework migration, is applied one migration at a time, and the build stops at the first app
migration that cannot run without it. An app migration that builds on a new framework migration arrives
with it, and the two apply together. A synthetic registry in the same file pins that case: an app index
on a column only the newest framework migration adds.

Unordered mode had also stopped Kysely refusing an app migration that runs after a later app migration,
as two branches' 1005 and 1006 can. So `migrateToLatest` runs a preflight first: a pending migration that
sorts before an executed one of its OWN sequence is refused, and only framework-before-app may run out
of order. The preflight leaves one Kysely behaviour alone: a database that ran a migration the registry
no longer has still gets the "is missing" error, not a misleading out-of-order one.

The preflight reads the migration table outside Kysely's lock. Two migrators running the SAME release
are safe. Two different releases migrating one database at the same moment could each pass the check
on a stale read. That is accepted: keel migrates once per deploy.

**The `service/` exemption is retired.** The showcase's one mutating service route,
`service/jobs/[id]/status/route.ts`, calls `authorize(actor, 'update', Job)` with the actor that
`withServiceCaller` now passes. The fixture's `service/jobs/route.ts` is the scan's machine route, named
as an invariant and no longer backed by an exemption. The body's "a service or webhook route must contain its signature wrapper" still holds for both: for
webhooks as the exemption's gate, for service routes as a gate required alongside `authorize(` (below). The cost falls on adopters: a mutating
route under `api/service/` must now call `authorize(...)`, and the scan's message says how.

What the old exemption also guaranteed is kept: under `service/` the scan requires `withServiceCaller`
**in addition to** `authorize(` (`REQUIRED_ALONGSIDE`). Otherwise a route could satisfy the scan by
authorizing a machine literal built from the request. The gate proves the wrapper is present, not that
the actor authorized is the one the wrapper built. That is the kind-not-claim limit stated above.

The broader fix was considered and not built. A lint rule banning `kind: 'machine'` literals outside
`keel/authz` would catch a fabricated actor anywhere. But keel has never guarded against a route
fabricating an `AuthUser` either, and the fixture's own routes build actors by hand to be scanned.

**What stays in the app.** keel owns the vocabulary, the constructors, the fresh standing, the
`manageAll` rule and the audit columns. A personal token's storage, hashing, issuance and revocation
stay in the app for now. They plausibly pass the universality test
(`.claude/future-tasks/personal-api-tokens.md`).

**Not done:**

- The session routes don't record their `session` credential yet.
- The naming section says a service caller claiming a job "IS the authorization actor on the resulting
  audit row". The first half is now true. The second is not, and was not before: a status report writes
  the job timeline, not `audit_events` (`.claude/future-tasks/machine-status-reports-unaudited.md`).

**JP's decision (2026-11-16).** The fork this work raised was put to JP: should a machine's powers come
from the app's abilities seam, or from per-credential grants stored with each key or token? He chose the
abilities seam: a deny-by-default `appMachineAbilityRules`, with no per-token scopes built and the place
for a later cap left marked. Retiring the `service/` exemption stands.

**An independent review, and what it changed (2026-11-16).** A cold review by a different model, with the
keel manager deciding each finding:

- **A possibly-true `manageAll` must state a session, in the type.** `AbilityActor` is now two shapes: one
  with `manageAll: false` and any credential (or none), and one with a session credential and any
  `manageAll`. A literal that could set `manageAll` without stating a session is a compile error. The run
  time keeps refusing it. It was already failing closed, but silently.
- **Session-only framework subjects.** Inviting or managing members (Membership), changing the org (Org),
  managing webhook endpoints (WebhookEndpoint) and accepting terms (AgreementAcceptance, a legal act) are
  refused to any person whose credential is not a stated session. An app widens one subject at a time on
  the seam, `nonSessionAdministration` (default `{}`); the export joins the enumerated `abilities` value
  imports. It can never widen to `inbound-email`, by type (`WidenableCredentialKind`) and at run time.
  Reads are not gated. Not listed: service keys (no route mints one, and they are no ability subject), the
  other self-only subjects, the system-managed ones, and Job (a product action).
- **A malformed actor is denied, not judged as a person.** Anything not a machine must be a well-formed
  person (`kind` 'person' or absent, a real role, boolean `restricted` and `manageAll`, a credential with a
  string kind), or it gets nothing. A machine that lost its `kind` had been judged as a person with no
  role. The person is judged as a copy made by NAMING each field, so an actor whose fields are getters or
  live on a prototype is judged by them, not by the empty result of `{ ...actor }`.
- **One row gives an org's id and slug.** `abilityActorFromCredential` takes an `OrgIdentity`, which is
  BRANDED: `orgIdentityForSlug` (`keel/db/org-lookup`) is its only producer, and the inbound intake gets
  `ctx.org` through it as well. A hand-paired `{ id, slug }` does not compile.
- **The handler reports the credential.** `InboundHandlerResult` carries `credential`, and the intake
  records exactly that, or NULL. A synthetic actor a handler names is no longer recorded as an email
  credential.
- **A banned person has no standing** (ADR-0003's addendum).

## Addendum (2026-11-16, last): the fence holds outside declarations

The framework/app fence and keel/core's framework ban were `no-restricted-imports` groups and nothing
else, so they never saw `import()`, `require()` or a type-position `import('…')`. In keel's fixture,
`export type T = import('@/domain/tickets').Ticket` linted clean: the type-only escape the fixture's fence
exists to stop. `keel/no-dynamic-app-import` and `keel/no-dynamic-framework-import-in-core` now hold both
fences there. They match each group through the same `ignore` matcher `no-restricted-imports` uses, so
the two halves of a fence read a specifier the same way, and `tests/lint/framework-fence.test.ts` checks
that specifier by specifier.

## Addendum (2026-11-16, later still): the fence holds each way a specifier reaches app code

The fence banned the app's `@/*` alias and `@app/seed`, but `../../../apps/showcase/src/domain/tickets` from
keel's fixture names the same file, and passed both halves of the fence. Each of three review rounds then found
another spelling that passed, so the fence is now built from the ways a specifier can reach app code rather than
from the spellings (`eslint.config.mjs`, the list above `bareTraversalPattern`):

- **The app's aliases** (`appCodePattern`), now a regex: `@` then any slash, or `@app`, slashes, `seed`. The `@/*`
  group did not match `@//domain/tickets`, which an app's tsconfig resolves into its `src/`.
- **A relative or absolute path, or a `file:` URL.** `keel/no-path-to-app-code` resolves it against the importing
  file, following symlinks, and reports it if it lands in `apps/` or `packages/seed/`. Every other path out of `packages/keel`
  stays open: keel's tests reach the repo's `tests/support/` helpers that way.
- **A `..` segment in a package or alias specifier** (`bareTraversalPattern`). `@app-config/../seed` leaves the
  seam for the seed, and `@scope/../../apps/…` resolves out of node_modules into app code. Only `./`, `../`, `/`
  and `\` begin a path (a `file:` URL is one too); `.x/…` is a package name.
- **A specifier through `node_modules`** (`nodeModulesPathPattern`). pnpm links the apps and the seed, among other
  workspace packages, into `node_modules/.pnpm/node_modules`.
- **An app's package by name** resolves to nothing from `packages/keel`: keel depends on no app package, and none
  is linked where keel's resolution looks.

Both patterns travel with `appCodePattern` as `appCodePatterns`, so no fenced block lists one without the
others, and the declarationless half reads them as `no-restricted-imports` does (a `regex` compiled with `iu`).
The path rule leaves a path through `node_modules` to its pattern. A specifier that two patterns match is two
findings, in both halves: the declarationless half reports every pattern a specifier matches, as
`no-restricted-imports` does, and no pattern exempts what another "already bans". The traversal ban once exempted
`@/…` and `@app/seed…` that way, and missed `@\..\..\apps\…` and `@//../../apps/…`, spellings the alias group does
not match. TypeScript's `import m = require('…')` is held too: `no-restricted-imports` sees it for the patterns, and
the path rule checks it itself. Out of reach of every import rule, as before: a computed specifier, a `data:` URL,
and a require not called by that name (`createRequire(…)(…)`, `module.require(…)`).

## Addendum (2026-11-17): an audit row can say why

The trail said who acted, what they did, to which subject, when, and (since 0014) with which credential.
It could not say why: a refused credential's reason (unknown, revoked, expired), or how many rows a purge
removed. The first adopter, the pages console, asked for both.

**The column.** Framework migration `0016_audit_detail` adds a nullable `detail jsonb` to `audit_events`.
NULL means "none recorded": every older row, and every writer that passes none. The grant is unchanged.
`app_user` keeps SELECT and INSERT only, and table-level grants cover the new column. The RLS proofs write
and read a nested detail as `app_user` on both engines, and prove that an UPDATE of it is refused.

**Never a secret, a token, a password or free-form personal data.** `app_user` holds no UPDATE or DELETE
on the table, so the app can never correct or redact a detail once written. Record a code or a count.

**The writer is the gate.** `recordAuditEvent` takes an optional `detail` (`AuditDetail`, `keel/db/audit`)
and checks it before it opens a transaction. The type admits only JSON (strings, numbers, booleans, null,
arrays and plain objects), so a Date, a function or an explicit `undefined` does not compile. At run time
the check goes in three steps:

1. What the caller passed must be JSON: no non-finite number, no class instance, nothing nested deeper
   than four levels, no `undefined` in an array. An object property left undefined is skipped, as JSON
   writes it.
2. It is serialized once, and that text must be at most 1024 bytes. The bound comes before any pattern
   reads a value: scanning a 60 KB string with the email pattern first took seconds. (The one exception
   is a key of up to 64 characters, shape-checked before it is shown in an error's path.)
3. The parsed text is checked again, and it is what gets written. A `toJSON`, a getter or a Proxy can make
   what is serialized differ from what was passed, so the rules below read the serialized form:
    - no NUL or unpaired surrogate in a string (Postgres's jsonb refuses both, and would fail the insert);
    - no key whose last word, or last two words joined, names a secret (`token`, `password`, `secret`,
      `cookie`, `pin`, `apiKey`, `accessKey`, `cardNumber`, `ssn` and the like; a trailing number or `v2`
      is ignored). A boolean or null under such a key passes (`missingToken: true`). A plural passes only as
      a number under a qualifying word (`revokedTokens: 3`), since a bare `otps: 482913` may be the code
      itself;
    - no key or string value shaped like an email address (international domains included), a JWT or a
      `Bearer` credential.

The error names the rule and the path, never the value, which may be the secret it refused. A key in the
path that is long or fails a shape check is withheld too.

These checks catch the likely accident, which is spreading a request, a member or an error into the detail.
They are not a scrubber: a secret under an innocent key, in an innocent shape, passes. The rule above is the
contract.

**A run-time denylist, not a lint rule.** A lint rule sees the literal keys at a call site. The accident it
would have to catch is a spread or a variable (`detail: { ...body }`, `detail: { error: err.message }`),
which only a run-time check sees. The denylist names secrets by their key, which is reliable. It does not
try to name personal data by key, which is not (a name, a note or an address can sit under any key). The
one personal-data shape keel itself handles, an email address, is caught by its value.

**No CHECK constraint.** jsonb rewrites numbers and whitespace (`1e2` reads back as `100`), so a byte bound
in SQL would measure a different text from the writer's, and the two could disagree about the same detail.

**Keel's own use: inbound intake.** The `inbound-email.received` row now records why the email was filed as
it was, in a closed vocabulary (`InboundReceivedDetail`, `keel/core/inbound-email`):

- `{ outcome: 'handled' }`;
- `{ outcome: 'unmatched', cause: 'no-handler' }` or `{ outcome: 'unmatched', cause: 'declined' }`;
- `{ outcome: 'failed', cause: 'handler-threw' }`.

The static twin records the same. A fourth cause, `{ outcome: 'failed', cause: 'intake-threw' }`, is the
server's alone: the handler returned, and intake's own recording of its result then threw, so the handler's
effect may already have happened. The handler's own reason never goes in: it is free text, and the
reference handlers (the showcase's and keel's test fixture's) write the sender's address into it. It stays on the `inbound_emails` row.

Intake now finds a handler only as an own entry of the registry. Before, `<org>+constructor@…` found
`Object.prototype.constructor` and was filed as a message its handler declined.

**Reading it.** The Simulator's Events tab shows `detail` inside the expanded row's JSON, as a React text
child, so it is escaped and never parsed as HTML. An adopter's own audit screen must do the same: render it
as text, never through `dangerouslySetInnerHTML` or a Markdown renderer.

**What an adopter does.** Nothing to copy. 0016 runs on the next migrator run, and existing rows read NULL.
To record a why, pass `detail` to `recordAuditEvent`.

## Addendum (2026-11-17): every app has its own contract database

The Consequences' "contract runner stays single-app", and the 2026-10-03 addendum's "one app plus the framework's own seam", no longer hold. `vitest.contract.config.ts` makes one project for every `apps/*` that has a `tests/contract` (`tests/support/contract-apps.ts`), plus keel's fixture. Each app's suite is `defineContractSuite` (`tests/support/contract-suite.ts`) over a database of its own, `<slug>_contract`, beside the fixture's two (`keel_contract`, `keel_data_api_contract`) on the one server. The starter carries its own suite and `config/params.ts`, so `pnpm init-app --eject-showcase` rescues nothing from the showcase. `.claude/future-tasks/resolved/contract-suite-single-app.md` is resolved (ADR-0014, step P11).

## Addendum (2026-11-17): the authorization scan judges each handler, not the file's text

**Why.** The scan matched TEXT. A route file passed if its comment-stripped source contained `authorize(` anywhere, or,
under an exemption, the gate's pattern anywhere. The review of `fix/audit-clock-and-cron-route` found that the
`webhooks/` exemption passed a file whose only `withWebhookSecret(` was in a string, and a guarded `POST` beside an
unguarded `DELETE`. The main rule had the same flaw. Each of these, dropped into the starter's api tree, passed main's
scan: `'authorize('` in a string beside an open `POST`; an authorized `POST` beside an open `DELETE`; `authorize(...)`
under `if (false)`, after a `return`, in a closure the handler never calls, and only in the `GET`. The same two shapes
passed `service/`'s `withServiceCaller` gate and `simulator/`'s `if (!isSimulated)` gate, and so did a local
look-alike of a gate and a 404 branch that mutates before it returns. Only a mention in a comment failed. The table is
in `.claude/future-tasks/resolved/authz-scan-exemption-matches-text-not-verbs.md`.

**The scan reads code.** `packages/keel/src/authz/route-scan.ts` parses and binds each route file with the TypeScript
compiler, finds its exported mutating handlers in every form Next accepts (a function, a `const`, `export { h as
POST }`, a re-export, `export *`), and judges each one on its own path. The rules are stated at the top of that file;
in short:

- **What counts as `authorize`.** A call to the `authorize` imported from `keel/authz/authorize` (a value import, by
  any local name, or through a namespace import of that module). A local function named `authorize` is followed like
  any other same-file function, so it counts only if it reaches the real one.
- **What counts as on the path.** The call sits in the handler's body before any statement control cannot get past:
  a `return`, `throw`, `break` or `continue`, or an `if`, `try`, `switch`, labeled block or loop that every way through
  leaves. It does not sit under a condition the scan can decide is false: a literal, `!`, `void`, or a `const` bound
  to one. A function literal passed as an argument counts, because it is assumed to be invoked (the
  `withPortErrors(async () => …)` idiom). So does a same-module function the path calls or passes, followed to any
  depth, unless the file reassigns or redeclares it. For a wrapper handler (`export const POST = withX(fn)`) only the
  functions handed to the wrapper are the per-request path; the wrapper call and its other arguments ran when the
  module loaded.
- **What is not followed, and so does not count.** A call into another module, an object method, a class body, a
  generator (calling one runs none of its body), and a parameter or destructuring default.
- **What is refused, which fails the handler with the reason.** A destructured export, a `let` or `var` handler, a
  handler the file reassigns or declares twice, and a handler that is a property of another value. An unresolvable
  re-export or `export *` is refused too (which verbs it brings is unknown). So is a re-export whose module has more
  than one candidate file (`impl.ts` beside `impl.js`, `impl.mjs` beside `impl/index.ts`, or a `package.json` the
  bundler may follow), since TypeScript and Next's bundler can pick different ones. Also refused: a re-export cycle, a
  re-export into a declaration file, a file that does not parse, and a file that is not an ES module or uses
  `export =`, `module.exports` or `exports`. Re-exports resolve through the root's tsconfig (its `paths`).

**Gates are per verb, bound to imports, and each says what "guarded" means.** `mustMatch` is now a structured gate,
checked on each exempted handler. Every name in it must be a value import kept under the name it is exported by: a
local look-alike (`const isSimulated = true`) or an alias (`import { identity as withWebhookSecret }`) is not the gate.
A namespace member reads under its own name (`respond.withWebhookSecret`). It has three kinds:

- `wrapped-by`: the handler IS the guard's call (`export const POST = withWebhookSecret(…)`). Used by `webhooks/`,
  and by `service/`'s required-alongside `withServiceCaller`. A function handler that calls the guard inside does
  not pass.
- `calls`: the handler reaches the port call. Used by profile, assistant, analytics, auth org and sign-out, and
  invite acceptance.
- `opens-with-simulated-404`: the handler's first statement is `if (!isSimulated)`, and its branch does nothing but
  return or throw a response built from literals (`new Response(null, { status: 404 })`, `Response.json({…})`, a
  thrown `Error` or imported error class). No parameter may run code before it (a default). Used by `simulator/`, dev
  sign-in and the upload endpoint. Next's `(request, { params })` signature is fine.

An exemption is an alternative to `authorize(...)`, never a ban on it: a handler under an exempted path that does not
pass the gate is judged like any other, so one that authorizes passes.

The finding warned that a per-verb rule might fail simulator routes that share one gate across verbs. None does:
every mutating simulator handler opens with its own gate. The contract in the body above stands. Every exemption
carries a `mustMatch`, which is matched by path in every root and proves the KIND of route, not the reason's whole
claim.

**What changed in the trees.** No app route was a false green: every route that passed still passes, with the same
verbs judged. The fixture changed in three ways. Its routes imported nothing for their gates: each defined a local
stand-in, which is a look-alike that no longer passes as the gate, so the stand-ins moved to
`packages/keel/test-fixture/api/stand-ins.ts` and the routes import them. `webhooks/jobs/route.ts` and
`service/jobs/route.ts` called their wrapper inside a function handler; they are now `export const POST = withX(…)`,
the shape every app route has, because `wrapped-by` requires it. And `dockets/[id]/route.ts` is new, named as an
invariant: two mutating verbs in one file, one of them authorizing through a same-file helper.

**Roots and policy are input.** `scanRoutes(roots, options)` and `judge(route, handler, policy)` take the roots (each
with its tsconfig) and the exemption map as arguments, so a conformance run in an adopter's repository can pass its
own (ADR-0014, proposed). `options.authorizeModules` names the module whose `authorize` counts. The policy stays in
`authorized-mutations.test.ts`.

**Limits.**

- The scan proves `authorize` is on the handler's path. It does not prove that `authorize` runs before the mutation,
  or on every path to it. A handler that returns a 400 early still reaches `authorize` on its other path, and that is
  the normal shape.
- A function literal passed to a call is trusted to be invoked.
- A gate is matched by the name it is imported and exported under, not by the module that exports it. An app may
  re-export keel's `isSimulated` from its own module, and the wrappers are the app's, so a module that exports a fake
  under the real name passes. As with a fabricated actor (the 2026-11-16 addendum above), the scan catches a route
  that lost its gate, not one written to fool it.
- An `async` same-file helper that calls `authorize` counts when the handler calls it, whether or not the handler
  awaits it. Not awaited, the helper's `ForbiddenError` becomes an unhandled rejection and the handler goes on. The
  lint config does not include `@typescript-eslint/no-floating-promises`, which would catch it.
- A gate still proves the kind of route, never the reason's whole claim.

## Addendum (2026-11-17): the seam is `@sssb/app-config/*`

ADR-0014 was accepted, and its P1 renamed the seam. The framework reads app registrations as
`@sssb/app-config/*`, not `@app-config/*`: one package with subpaths, because `@app-config/db/migrations` parses as
a package named `@app-config/db`. The framework itself is `@sssb/kit`, in `packages/kit`, imported as `@sssb/kit/…`.
Nothing else in this ADR changed. The seam is still plain modules, imported directly and checked by the compiler,
one module per capability, and inside this repository it still resolves through each app's own alias (now keyed
`@sssb/app-config`), with the root tsconfig pointing it at the framework's test fixture. `@sssb/kit` declares the
seam as an optional peer, the form an adopter's linked seam will take (ADR-0014, part 1).

## Addendum (2026-11-18): the deployment is the app's, and the migrator is resolved from it

ADR-0014's P9 moved the root `infra/` into each app (`apps/<app>/infra/`), so the repo scaffold no longer holds a
deployment that belongs to neither side of the line. The reusable part, the `SssbApp` construct, is `@sssb/cdk`
(`packages/cdk`), which does not depend on `@sssb/kit`. The second construction-time call site this ADR named, the
stack bundling the migrator from a file path in `packages/kit`, is gone: the construct resolves
`@sssb/kit/adapters/real/migrate-handler` from the app's directory, passes the app's seam to esbuild explicitly
(`--alias:@sssb/app-config=<app>/src/app-config`), and fails `cdk synth` unless the bundle carries the app's own
migrations. Each app's `infra/` is a CDK project, not app source: the app's vendor fence does not reach it
(`APP_INFRA_GLOB` in `eslint.config.mjs`), and nothing typechecks it but its synth.

## Addendum (2026-11-18): a denial counts only where it reaches the handler's outcome

The 2026-11-17 addendum's limits said that an `async` same-file helper that calls `authorize` counts whether or not the
handler awaits it. That is no longer so. The scan (`packages/kit/src/authz/route-scan.ts`) credits `authorize` only
where its denial reaches what Next awaits. `authorize` throws synchronously, so the denial goes up through any
synchronous frame. It is lost in three places:

- **An async boundary nobody awaits.** A call into an `async` function, or a call a function is handed to (a
  wrapper, `.then`, a timer), carries the denial only when that call's result is `await`ed or returned on the spot.
  Unawaited, behind `void`, chained, stored in a variable or passed on, the promise floats, and nothing inside it
  counts.
- **An array iteration method.** It drops an `async` callback's promise. It runs a sync callback in place, except a
  `map`, `filter` or `flatMap` on a receiver that is visibly an iterator (`ids.values()`), which runs nothing until
  consumed.
- **A `try` whose `catch` can do anything but rethrow, or whose `finally` can leave in the throw's place.**

A function handed to a call is still assumed to be invoked. It is now also assumed to carry its failure in the call's
result, which is why that result must be awaited or returned. The wrapper a handler IS
(`export const POST = withX(fn)`) is what Next calls, and stays trusted when it is imported. A callee whose code is in
the route's own file is not trusted: the scan does not follow a function through a parameter, so a function handed
to a same-file callee or a same-file wrapper counts for nothing. The decision log has the rejected alternative
(type-aware lint) and the shapes that newly fail.

**Limits.** These are in addition to the 2026-11-17 list, less its un-awaited item:

- A wrapper or callee imported from another module is trusted to carry the failure of what it is handed, as before.
  So is a call on a parameter, a global, or a local that holds anything but same-file code.
- Iteration methods are recognized by name. A `map`, `filter` or `flatMap` on an iterator held in a variable is taken
  for an array's, which runs its callback in place, though the iterator runs it only when consumed.
- An `authorize` named through `authorizeModules` must throw synchronously, as SSSB's does. A floating call to an
  async one would count.

## Addendum 2026-11-18: `AppSubjectFields` may be any object type

`AbilitySubject` is now `AppSubjectFields & { type; orgId?; ownerId? }`, an intersection, where it was an
`interface` that extended `AppSubjectFields`. The 2026-07-31 exception ("`AppSubjectFields` must be an interface, so an
app with no extra fields declares an empty one and suppresses `@typescript-eslint/no-empty-object-type`") no longer
holds: an app with none writes `export type AppSubjectFields = Record<never, never>`, and an app with fields may
declare an interface, a type alias or a mapped type. `appNotificationCopy` is the one seam module left that an empty
registration does not fully switch off.

## Addendum (2026-11-20): what the authorization scan reads, and what it does not prove

A baseline review of 0.4.0 found shapes the scan passed that authorize nothing, and code Next serves that the scan
never read. The scan now refuses the first and reads or refuses the second. The rules are below.

**What it reads now.** Besides every `route.*` handler under `src/app`:

- A directory under `src/app` reached through a symbolic link, at the path Next serves it.
- Server Actions: every export of a file that opens with `'use server'` and every function whose body opens with it,
  anywhere under the app's `src`. Each is judged as a POST handler and can match no exemption.
- It fails an app outright for what it cannot read: a `pages/api` or `src/pages/api` directory, a root-level `app/`
  directory, a file under `src/app` named `route.<ext>` that is not one of the extensions it parses (tests, stories and
  declarations excepted), and a `'use server'` file in the app outside `src`.

**What a denial must do.** The 2026-11-18 rule stands: a denial counts only where it reaches the handler's outcome.
It no longer counts in a callback that never carries its failure, whatever is awaited: a timer, `queueMicrotask`,
`process.nextTick`, `Promise.resolve`, `after()` from `next/server`, a `.catch`, `.finally` or listener callback, the
second argument of `.then`, an async callback to an iteration method, `Promise.allSettled`, `any` or `race`. An
awaited or returned `Promise.all` over a map whose callback is async, or returns the promise, does count.

**An exemption's `calls` gate** counts a call that runs on the handler's path, whatever a `try` does with its failure,
and no longer one that never runs (handed to a same-file function, in a lazy iterator, in a detached callback). It
proves the route is the kind that makes that port call, never that it does nothing else: the limit this ADR already
states.

**Limits.** In addition to the earlier lists:

- The scan proves a handler MAY reach `authorize`, not that every path does, nor that the call comes before the
  mutation. An early return, a non-constant condition, an authorize after the write and an empty loop all pass. The app guide says to call it before the mutation and before any `try`, on a path every request takes.
- `Promise.all(...).then(f)` is not followed through the `.then`, and a sync `forEach` on a receiver whose head is an
  import is trusted only when awaited or returned. Both refuse correct code, and the message does not name the shape; the app guide says what to write instead.
- A Server Action a workspace package exports is not read, and a re-export resolved through a package's `exports`
  conditions (`react-server` against `default`) is read as TypeScript resolves it, which may not be what Next serves.
- The simulated-mode opening accepts only a `Response`, `NextResponse` or a thrown global error (any global `...Error`) or an error from `@sssb/kit/ports/errors`, in a file that assigns to none of those globals. Tampering through
  `Object.defineProperty(globalThis, ...)` is not seen.

## Addendum (2026-11-27): reads are judged too

safeinsights/sssb#103. The scan judged POST, PUT, PATCH and DELETE only, while the app guide already said a route that
reads org-scoped data authorizes the read: a new org-scoped GET that forgot `authorize` passed every gate, and showed a
person with no standing (the role `none`) their org's rows. It now judges every verb Next routes to an exported handler:
GET, HEAD and OPTIONS by the same rules as a mutation, the same reachability, the same exemptions and gates (an entry
covers every verb of the routes it names, each judged on its own), and the `service/` gate required alongside.

**Which reads.** The issue proposed judging only a GET that visibly resolves an org (calls `orgIdForSlug`, the app's
own resolver, or a tenant-scoped db call with an org id). Rejected: a helper in another module that resolves the org
hides it, so the trigger fails open, and the showcase's service job poll, an org's jobs read through a domain helper,
was exactly that case. Every read handler is judged instead, deny by default as a mutation is, with one more way to
pass: a read that reads nothing. Its whole text, read lexically, names nothing declared outside it but an allow-list
of inert globals (`Response`, `Date`, `URL`, `JSON`, …: no `fetch`, `process`, `require`, `eval`, `Function`,
`Reflect` or `globalThis`), a `const` of the file bound to a primitive literal, and a few named imports (`NextResponse`;
`redirect`, `permanentRedirect` and `notFound` from `next/navigation`; SSSB's `appMode` and `isSimulated`). So only
inert values and the handler's own request are in reach, and any method may be called on them. A class, `import()`,
`import.meta`, `using` and a `constructor` or `__proto__` member fail it. It is a fact the analyser computes
(`readsNothing`), not a gate an entry names, so a liveness probe, or a CORS preflight whose headers are written
inline, needs no exemption. Like a gate,
it proves the KIND of handler: a member read through a computed key the scan cannot evaluate is not seen.

**Which action.** Any `authorize` call counts on a read, as on a mutation; the scan does not require the action to be
`'read'`. A read that checks a stronger action (`manage`) is correct, and reading the action argument means evaluating
an expression the scan does not evaluate.

**Self-only and machine reads** authorize their subject rather than being exempted: the showcase's notification feed
and preferences authorize the self-only `Notification` and `NotificationPref`, and its service job poll authorizes
`read Job` with its machine actor. The framework adds one exemption, `storage/[...key]/route.ts`, the simulated-mode
download twin of the exempt `storage-upload/route.ts`, under the simulated-mode 404 gate. The fixture carries an
authorized read, a machine read, a Simulator read, that download, and a probe that reads nothing.

**Limits.** A screen (a server component) that reads org-scoped data is not judged, nor is a metadata route
(`opengraph-image`, `icon`, `sitemap`, `robots`, `manifest`), which Next serves without a `route.ts`: the scan reads
route handlers and Server Actions only (safeinsights/sssb#221). The conformance check keeps its id, `authz-mutations`, since an app's `optOut` names it.

## Addendum (2026-11-27, later): a reads-only gate

safeinsights/sssb#220. Since reads are judged (the addendum above), three kinds of read that touch no org-scoped data
had no clean way through: a public read outside `src/app/api` (a feed), which no app exemption could name; a read that
names an inert value no gate describes (a preflight's headers object from a module, a probe reporting a deployment
parameter);
and a provider's verification handshake GET under `webhooks/`, which the framework's `wrapped-by` gate refused and an
app entry could not replace.

**One new gate kind, `reads-only`, with `names`.** It holds for a READ handler (GET, HEAD, OPTIONS) that reads nothing
but the names it lists: every name it refers to from outside itself is an inert value (the reads-nothing allow-list)
or one of `names`, an import by its exported name; a default import, whose local name the author chooses, cannot be
listed, and the reads one entry covers must import each listed name from one module. No value of the route's own file
can be listed (below). No global off the inert list counts (`fetch`, `process`), and no name can excuse an aliased or namespace import, a
class, `import()`, `import.meta`, `using` or a `constructor` member. It never holds for a mutation, and an entry whose
gate it is applies to reads only: at its path, a mutation is judged by the exemption it would have had without it.

**Where it may sit, and nothing else may.** An app may put a `reads-only` entry (and only that kind) outside
`src/app/api`, under a new key `outsideApi: { files, prefixes }` relative to `src/app`; and it may name ONE file
(not a prefix) per entry under the framework's `webhooks/` prefix, not under `simulator/` (whose guarantee, 404 in real mode, a
reads-only read does not keep), a framework exact entry or a required-alongside prefix (`service/`). Apart from keys now being matched by URL (below) and dynamic segments being allowed literally, everything else an
app's file could say before is unchanged, and
every other overlap with a framework entry still fails. A `reads-only` entry is stale unless its path has a read
handler.

**What it proves.** That the read touches nothing but its request, inert values and the listed names: the entry's
reason has to answer for exactly those names. Only imports can be listed. A value of the route's own file (a
headers object, a helper function, a destructured binding, a `declare`d ambient, an `import … = require(…)`) is
refused whatever is listed, since code of the file the scan does not walk can fill or change it: a top-level
`cache.db = db`, another handler's `cache.set(…)`, an `export { cache }`, a sibling binding of a destructuring, or a
caller of the handler itself that gets the object back. Four review rounds found each in turn while the rule let a
file's own values through; put such a value in a module and list the import. A listed import is not read (a helper in another
module is out of the scan's sight, as always), so listing a function that reads org data is a claim the reason makes,
which review judges, as it judges a `calls` gate's port call. A listed name no read handler the entry governs uses is
a problem, so a list cannot pre-approve one. The handler naming itself (`GET.load`) is refused whatever is listed.

**What it does not see.** A listed import can be changed by any module, the route's own file included (a top-level
`(feed as any).users = db`): the scan does not follow writes to an import. An inert global can be patched at load
without an assignment to its name (`Object.defineProperty(JSON, 'x', …)`, `eval`), a gap older than this addendum that
reading nothing has had since reads were judged, and so is reaching `Function` through a property descriptor
(`Object.getOwnPropertyDescriptor(…, 'constructor').value`). All are evasions a reviewer sees in the file, where the
scan's stance is to catch a route that lost its gate, not one written to fool it. "By URL" means the path Next gives
a route file, groups and slots dropped: a dynamic first segment that also answers `/api/…` (`src/app/[x]/service/y`
when no static route is there), a rewrite and `basePath` are not seen, as before.

**Route groups and slots.** The scan matches a route by its URL: a route group's `(name)` segment and a parallel
route's `@slot` segment are dropped from a route's path, and from an app's exemption key, before either is matched, as
Next drops them; two keys that name one route are both refused. Before this addendum, `api/(internal)/service/x` and
`api/@slot/service/x`, served at `/api/service/x`, escaped the `service/` required gate, a hole older than reads being
judged, which a reads-only entry would have widened. A route under an intercepting segment (`(.)x`, `(..)x`, `(...)x`),
which Next also serves at the URL it intercepts on a header the client sends, is refused outright: no path-keyed rule
can tell which URL it answers.

**Rejected:** treating `process.env` as inert (the app's lint, `sssb/no-process-env`, keeps it out of routes; a value
from the environment arrives through `config/params.ts`, an import a `reads-only` gate can name); letting any value
of the route's own file be listed (above); letting a `reads-only` entry under a
framework prefix fall back to the prefix's gate for a read it refuses (an exact entry wins, as before).

## Addendum (2026-11-27, last): pages are judged as reads

safeinsights/sssb#221. The two addenda above judge route handlers' reads; what Next renders on the server outside a
route handler was still kept by hand, and the first page the new check read showed why: the showcase's dashboard
handed the team's member names to anyone signed in, the role `none` included (safeinsights/sssb#259), and its org page
did the same.

**What is judged.** Under an app's `src/app`, every `page`, `layout`, `template`, `default`, `loading`, `not-found`,
`global-not-found`, `forbidden` and `unauthorized` file, and every metadata route (`sitemap`, `robots`, `manifest`, `opengraph-image`,
`twitter-image`, `icon`, `apple-icon`, an image one with Next's one-digit suffix), with the route extensions. Each
one's `default`, `generateMetadata`, `generateImageMetadata`, `generateSitemaps` and `generateViewport` export is a
read handler, labelled by its name. `generateStaticParams` (build time) and the value exports (`metadata`, `viewport`, segment options) are
not. `error` and `global-error` are not read: Next requires both to be client components. A component file whose prologue is
`'use client'`, or an export whose function sits in one, is skipped: it runs in the browser and reaches data only
through routes, which are judged. A metadata route is judged whatever its prologue: it runs on the server. A file named
for one of these with one extension the scan does not read (`.mts`, `.cts`, `.cjs`, `.mdx` or `.md`: `page.mts`,
`page.mdx`) fails, as an unread `route.<ext>` does, so does a `next.config` that sets `pageExtensions` at all (the scan
reads no custom extension, so it says so rather than pass), and so does a `pages` or `src/pages` directory (the Pages Router), where
before only `pages/api` did. A private folder (`_lib`), which Next does not route, is not walked for routes or pages
(the route walk read one before), though Server Actions there are still judged. Re-exports are followed and an unreadable page is refused, as for a route; `export *`
re-exports no `default`, as in JavaScript, so the lookup does not follow one through it.

**How a page passes.** As a read route does, three ways: it reaches `authorize(...)`; it reads nothing; or an app entry
whose gate is `reads-only` holds for it. Pages sit outside `src/app/api`, so the entry goes under `outsideApi`, whose
`files` may now name a page, layout or metadata route file. No other gate kind applies to a page, even under
`src/app/api`: `wrapped-by`, `calls` and the simulated-mode 404 each prove a route's shape, not a render's. A prefix's
required gate (`service/`) is required of a page under it. A page is matched by its URL as a route is (groups and slots
dropped), so a route group's layout shares its parent layout's key, one entry covers both and each is judged on its
own, and an `outsideApi.prefixes` entry covers the pages under it as well as the routes. A page under an intercepting
segment (`(.)x`, Next's modal pattern), which Next also serves at the URL it intercepts, is judged with no exemption
applying: it authorizes or reads nothing (an intercepting route is still refused outright).

**What a page may name and still read nothing.** Wider than for a route, and only for a page, because nearly every page
reads the session, its copy and its locale, and renders components:

- named imports, by exported name (PAGE_IMPORTS): `setRequestLocale`, `getTranslations`, `getMessages`
  (`next-intl/server`), `hasLocale` and `useTranslations` (`next-intl`), `canInActiveOrg` (`@sssb/kit/authz/authorize`), `isDemoMode`
  (`@sssb/kit/adapters/index`), `sameOriginPath` (`@sssb/kit/core/same-origin-path`), `getTenantTheme`
  (`@sssb/kit/theme`) and `mantineHtmlProps` (`@mantine/core`); and a default import of a static asset (a stylesheet
  or an image) as a value, decided by the file it names, not its text: only a relative specifier or a tsconfig `paths`
  alias, with no `?` or `#`, whose literal file exists with an asset extension, and which TypeScript's resolution does
  not land on code (`./members.css` resolves to a `members.css.ts` beside it) or a declaration other than the asset's
  own sibling `.d.css.ts`. A bare specifier (a package, `baseUrl`, a package's self-reference or `imports`, a bundler
  alias) is never one: it is counted as any default import is, so it is refused;
- imports allowed only through listed members (PAGE_MEMBERS): `auth.getCurrentUser()`, `auth.requireUser()`,
  `auth.signInPath()`, `auth.refusal()` and `auth.listMyOrgs()` (the caller's own session and placements), each only
  as a call's callee, and `routing.locales` (`@sssb/kit/i18n/routing`). The object used any other way, passed along,
  aliased, spread, destructured, read by a computed key, rendered as a tag, reached through a namespace or `import()`,
  any other member (`auth.listMembers`), or an `auth` or `routing` from any other module (an app's re-export), is
  refused outright, checked before anything else: no exemption's name can excuse it, so the page authorizes;
- an imported component it only renders, a reference that is a JSX tag's name, when it is declared in a client module
  (the module that declares it, followed through a barrel's re-exports, opens with `'use client'`), or is an installed
  package's (its file's real path runs through a `node_modules` whose parent is the app's directory or one of its
  ancestors, where a package manager installs, and through no pnpm `file:` or `link:` dependency; a `node_modules`
  folder below the app's root, under its `src`, is the app's code) or `@sssb/kit`'s (its real package directory, as the
  app resolves it, not trusted for an app inside it). What it renders is out of sight, as an imported helper is. Any other
  server component, the app's own or a workspace package's (linked into `node_modules`, whose real path is in the
  repository, or reached by a path or an alias), is counted under its name instead, since it may load its own data
  (an async `<MemberList slug={…} />` that calls `auth.listMembers` passed as reading nothing in the first draft; the
  second treated everything outside the app's directory as a package). A re-export that does not resolve or leads back
  to itself fails closed. Every component both reference apps render is a client one or the kit's or a package's;
- a component of its own file that it only renders, a function declared once and never reassigned or a `const` bound
  to a function literal: it is in sight, so its text is read as part of the page, by the same rules, once each;
- a module it loads with `import()` only to render what it takes from it, the shape the app guide gives a real
  adapter's form: `const { Form } = await import('…')`, or one element of an awaited global `Promise.all([...])`
  destructured the same way, every name plain and kept under its exported name, each used only as a JSX tag, from a
  client module or a package by the same rule (from a server module of your own, the name is counted). Any other `import()` is refused,
  in a page as in a route.

Each entry is a case both reference apps' pages or a typical adopter page have, and none carries org-scoped data. What
an app's pages read beyond them is the app's to name: the showcase names the default tenant's slug in its locale
layout, the simulated world's people and the seed's tenants on its sign-in page, an invite and its org on its
accept-invite page, and the seam's actor ids on the Simulator's actor frame; the starter (so every generated app)
names the seed's tenants in its two layouts and the simulated people on its sign-in page, in an
`authz-exemptions.mjs` it now ships. The showcase's dashboard and org page now authorize `read Membership` on the
active org, the slug anchoring both sides as the invite route's check does, and its profile page and protected layout,
which read the caller's own acceptances, authorize the self-only `AgreementAcceptance`.

**What it does not see.** What a package's component or a client component does: the scan does not follow an
import, so a package's server component that loads data passes unseen, and the rule is "load in the page, authorize
there". A page's top-level code (a `metadata` object built from a query at load). (A custom `pageExtensions` is not
read, so a `next.config` that sets it fails the check, and a page-named file with another extension than the scan's,
`page.page.tsx`, is not found.) And a `'use client'` component's server render: Next renders a client component on
the server too, so one could read server-side data during that render (a module-level read of something the server
holds); the skip rests on it running in the browser, where it reaches data only through a route or a Server Action,
both judged. That residual is accepted. Like a gate, reading nothing proves the kind of page.

**Decided: a person without standing does not reach the dashboard** (#259's open question). Every card on it reads
through a route that refuses them, and the member list is the team's. The page checks standing first with
`canInActiveOrg(user, 'read', 'Membership')` and sends a person without it to their own profile, the one page that is
theirs, then authorizes on the path every other request takes, so the scan counts the call and `listMembers` never runs
for them; the org page does the same. The first draft let the refusal throw, which Next answered with a 500 on the
page sign-in lands on. A "no standing" screen is safeinsights/sssb#265.

**Rejected:** following an imported component into its module (#221's option (c)), a cost that grows with the app,
left for a follow-up; growing INERT_IMPORTS instead of a page list, which would have widened every route; letting a
`reads-only` name excuse `auth` on a page, which would let an entry re-open the leak #259 found; an allowance for
`analytics.isFlagEnabled` and `next/og`'s `ImageResponse`, which neither app's pages needed once the pages that read
data authorized (an image metadata route names `ImageResponse` in its app's entry).

## Addendum (2026-11-27, after review): a reads-only name is pinned to its module

The whole-branch review of the three addenda above (its Z1, Z2 and Z4) found the page allow-list too narrow for pages
an adopter writes every day, and a `reads-only` gate weaker than the app guide said. This addendum amends both; the
text above stands as the record of what was first decided.

**A reads-only gate pins each name to a module.** The gate's `names` was a list of export names, and the scan compared
names only, so an entry written for `corsHeaders`, a constant headers object, also passed a read importing a different
`corsHeaders` (a query keyed by the request's `?org=`) from another module, while the guide promised each name came
"from one module, so the reason covers exactly what it reads". `names` is now a map of each exported name to its module,
`{ corsHeaders: 'src/lib/cors.ts' }`, and the gate holds only when every import of every listed name answers to its pin.
An import answers to:

- the specifier it writes, when that specifier is not relative, resolves, and resolves from the app's own directory to
  the file it resolves to from the importing file: a package (`'next/headers'`, `'@acme/ui'`,
  `'@sssb/kit/adapters/fake/auth'`) or an alias (`'@/lib/cors'`). A relative specifier names another module from each
  importing file, so it is never one; a `node_modules` nearer the importing file than the app's own cannot swap a
  package under its pin; and an uninstalled package answers to nothing. A specifier that is the path of a file in the
  app is never a specifier pin: that string is a path pin only, so a tsconfig `paths` entry spelled like a path
  (`"src/*": ["./evil/*"]`) cannot make `'src/lib/cors.ts'` answer to the file's pin;
- the path from the app's directory, `/`-separated and with its extension, of the file the import resolves to, and of
  the file that declares the export under the name imported, followed through re-exports as the client-component check
  follows one (`'src/seed/index.ts'`, or `'src/lib/cors.ts'` behind a `src/lib/index.ts` barrel). A barrel's
  `export { secretRows as corsHeaders }` makes `corsHeaders` the barrel's: the file declaring `secretRows` does not
  answer for it. A file outside the app's directory or through a `node_modules` has no path pin; it is named by its
  specifier.

An import the scan cannot place answers to nothing, so the gate fails closed. A pin is validated with the entry: a
non-empty string with no `.` or `..` segment, no leading `/` or `./`, no backslash and no surrounding space, under an
identifier key, in a map with at least one entry. A read that imports a listed name from another module fails, naming
the module it imported and the pin, and the entry fails beside it (an `authz-exemptions.mjs` problem), since a reason
written for one module does not cover another's export of the same name. This replaces the "more than one module"
check, which caught only a name two governed reads imported from two modules, never one read's wrong module. The format
changed before 0.10.0 shipped, so no released app wrote the list.

**What a pin still does not prove.** It names the module the reason was written for, not what that module does: an
edit to `src/lib/cors.ts` that makes `corsHeaders` read rows is still out of sight, as any helper in another module is.
A package pin trusts the package and its version as a whole. As with every gate, it proves the KIND of read.

**Four page shapes.** The page allow-list grows by two named imports, each a request-scoped reader with no org data:
React's `use` (next-intl's documented synchronous page unwraps its params with it; `use` only unwraps what it is
handed, and that value's names are judged) and `getLocale` (`next-intl/server`, the request's locale). Not `headers`
or `cookies` (`next/headers`): the request's headers carry its Cookie and Authorization, the session's credential, so
a page could render the credential into its HTML with a green scan; a page that reads them names them in its entry,
pinned to `next/headers`, with a reason. And a page may hand on an imported Server Action by reference, as the whole
value of a JSX attribute (`<form action={saveItem}>`), when the module that declares it is a `'use server'` file under
the app's `src`, or its function's own body opens with `'use server'`. The page does not call it, but a component it
hands it to may, even during the render; that is safe because the Server Action scan judges the action as the POST it
is, so it must reach `authorize` itself (with the may-reach limit above: any reachable `authorize` counts). Called by
the page, or used any other way, it is counted, as is any other import handed on as a prop. A directive (`'use server'`,
`'use client'`) is matched by its source text, as ECMAScript matches `'use strict'`: an escaped `'use\x20server'` is no
directive, so it is neither an action nor accepted by reference, and an escaped `'use client'` leaves a server component,
whose name a page counts. A module-level `const` of the page's file is still refused, by design (code of the file can change it); its
failure now names the ways through, inline or a module the entry lists.

**A route's read that reads nothing passes under a required gate.** `service/`'s gate (the handler is `withServiceCaller`'s
call) was checked before the reads-nothing pass, so an inline-headers CORS `OPTIONS` under `api/service/` failed with
no way through. A read that names nothing but inert values reads no data, so the wrapper that builds the actor it would
authorize adds nothing: the pass now comes first. Every other read there, and every mutation, still needs the wrapper.

## Addendum (2026-12-01): no exemption for a model-calling route

safeinsights/sssb#362. The framework's exemption map exempted every `assistant/route.ts` whose handler reached
`llm.complete`, `llm.stream` or `llm.runToolLoop`, as "a stateless LLM call" whose read tools stay in the caller's own
active org. Since reads are judged (the 2026-11-27 addendum), that reason is the one the guide rejects: the session's
org says where a person is placed, not that they may read there, and the role `none` is placed with no standing. A
route at that path that handed the org's rows to the model passed with no `authorize`, in any app, because the entry
is matched by path in every root. Its gate, an `llm.*` call, proved the route was the model-calling kind and said
nothing about whether it read.

The entry is removed, not narrowed. A model call over org data is an org-scoped read, authorized as any read is
(`authorize(user, orgId, 'read', subject)`), and a model call that reads nothing org-scoped passes as any read that
reads nothing does, or authorizes. The showcase's assistant route already authorized its read; the fixture's
`assistant/route.ts` now does too, and stays as the scan's model-calling read. The `calls` kind above is no longer
used by an assistant entry.

## Addendum (2026-12-01, later): an `authorize` call counts only with the caller it resolved

safeinsights/sssb#364. The scan checked an `authorize` call's callee and never its arguments, so it counted a call
whatever actor it was handed. Three idiomatic shapes passed with an actor the handler did not resolve: an inline
`'use server'` function in a page that authorizes the `user` the page got from `auth.requireUser()` while rendering
(Next encrypts the closed-over value into the page and replays it on every call, so a person removed, demoted or
signed out since keeps the action), a `'use server'` export that authorizes its own `user` parameter (the client
sends it), and a route that authorizes a `user` read from `request.json()`. The "Which action" paragraph above reads
the action argument as an expression the scan does not evaluate; the actor is now evaluated, as provenance only.

**The rule.** The first argument is traced through the handler's locals (every value one is bound to: initializer,
destructuring default, each simple assignment to a `let`, and its own element of an awaited `Promise.all([…])`),
property reads, element reads whose key brings in nothing of the request, `await`, ternaries and `&&`, `||`, `??`,
to where it was bound. It counts when it comes from the session (`requireUser` or `getCurrentUser` called on an
import, or on an ambient `declare` the file never assigns), from `abilityActorFromUser` or `abilityActorFromService`
whose first argument counts, from the `actor` or `identity` `withServiceCaller` hands its function, from a helper imported from another module (SSSB's other builders included) that is handed nothing of the
request, from a function of the same file every `return` of which counts (its parameters bound to what the call hands
them, unless it reassigns them), or from a module-level value. "Nothing of the request" means no parameter, `this`,
`arguments`, captured value, `next/headers` (its `headers()` or `cookies()`, a namespace import, or it loaded by
`import()` or `require()`) or module-level name the file assigns, directly or through a local, a module-level value or
a function or class of the file that reads one. It does not count from a parameter of the handler, the page or the
Server Action
(directly, or through the action's wrapper, which passes on the client's arguments), from another route wrapper's
parameter (a wrapper may hand on the request), from a name captured from an enclosing function the walk did not run,
from a callback's parameter (a list's element, a promise's value), from a parameter the function reassigns, from the
request, from a value built in place, or from a local written in a way the scan does not follow or declared twice. A
trace past a depth or step budget is refused, and a function is walked under a bounded number of bindings, so no file
can run the scan out of stack or time. A refused call is named in the failure.

**Decisions.** The issue left open whether an app's own helper counts (`const user = await currentUser()`). It does:
an app wraps the session that way, and the helper's code is out of sight as every imported helper's is, so it is
trusted to resolve the caller as `requireUser` does. What it is handed is judged instead, so `parse(await
request.json())` is refused, and so is a helper handed the request to read a bearer token from: such a route resolves
the caller with a wrapper that verifies it, as `withServiceCaller` does. A module-level value counts, against the
issue's "bound inside the handler": it is bound once when the module loads, so it is neither the client's nor another
request's, and a fixed machine actor (`const SYSTEM = machineActor({ … })`) is a legitimate one; a module-level `let`
or `var` the file assigns is refused, since it can hold another request's caller. Only `withServiceCaller`'s `actor`
and `identity` are trusted among wrappers' parameters: it builds them from the key it verified, and under `service/` the required gate proves
the handler is that wrapper. Another wrapper (`withPortErrors`) may hand its function the request.

**What it does not prove.** As with every gate, the KIND of actor: a helper that returns whatever it finds, or a
module that exports a mutable caller, is out of sight, and a write through a property (`Object.assign(user, body)`,
`session.user = body.user`) is not followed. The scan still proves may-reach, so one call with a resolved actor beside
another with a refused one passes.

## Addendum (2026-12-10): a handler the kit declares, re-exported by a route

safeinsights/sssb#472. A route may be one line that re-exports a handler SSSB's kit declares
(`export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'`). The scan already followed a
re-export to the function that declares the handler and judged that body (the Simulator's stage 1, decision log
2026-11-18); what it lacked was a way to see SSSB's `authorize` inside the kit's own source, which imports it relatively
(`../authz/authorize`), where the scan matched `authorize` only by the specifier written (`@sssb/kit/authz/authorize`).

**Decision.** A module the scan matches by name (`authorizeModules`, and `@sssb/kit/adapters/index` for the tripwire on
SSSB's `auth` read by a computed key) is also matched by IDENTITY in one case: a relative specifier, written in a file
whose real path is inside the kit's own `src` as the app resolves the package with Node's resolver, that resolves by real
path to the very file the spelled module resolves to and could load no other file beside it (`RootScanner.sameModule`,
`packages/kit/src/authz/route-scan.ts`). Paths are compared on the file system's own spelling (`realpathSync.native`),
since TypeScript answers a linked package's files in the case they have on disk.
Nothing else changes: the kit's handler is judged by every rule a route's handler is (reach, whose actor, the
cross-site guard through its imported `withPortErrors`), and no exemption, path-keyed entry or gate kind is added. An
app's own file is outside the kit's `src`, so an app's imports still count by their spelling alone; an app that makes
itself the kit (its package named `@sssb/kit`, or the kit linked into its tree) gains nothing, since the spelled import
already counts whatever that name resolves to.

**Rejected.** A handler factory with a `mustMatch` gate (`export const POST = personalDataRoutes.erase()`): a gate is
matched by name, from any module, and an exemption by path in every root, so a function of the same name in an app's
module would pass at that path; a wrapper's result also fails the cross-site guard. Identity through the app's own
resolver (any specifier that lands on the kit's file): a package whose `types` points at the kit's file and whose
`main` is its own could pass the scan with code Next does not serve. The kit importing itself by its package name:
no scan change, but the first self-import in shipped source, unproven under Vitest, Next's bundler and knip, and
spelling is the weaker identity. Identity as the ONLY match (which would close the hole of an app's `paths` alias spelled
`@sssb/kit/authz/authorize` pointing at a file of its own): a separate change, filed as an issue.

**What it does not prove.** As before, the KIND of route: the kit's handler reaches `authorize` with the session's
caller on some path. A handler mounted under another verb than its name's is judged under the verb it is exported as,
so a mutation mounted as `GET` would pass the scan without the cross-site guard: each kit handler refuses any other
method with a 405 (`refuseOtherMethod`, `@sssb/kit/server-lib/route-respond`), which its tests pin, not the scan.

## Addendum (2026-12-10, later): what the identity match rests on

From the release review of safeinsights/sssb#472. The addendum above says the kit is located "with Node's resolver".
More exactly, it is `require.resolve` as the process running the scan answers it: the conformance suite runs under
Vitest, which leaves Node's resolver alone, while a loader such as `tsx` rewrites it through a tsconfig's `paths`. The
"separate change, filed as an issue" there is safeinsights/sssb#478, which now also holds that point and the case of an
app that is itself the kit.

## Addendum (2026-12-11): a module is its file, never its spelling

safeinsights/sssb#478. The scan no longer matches `authorize`, SSSB's `auth` or `requirePersonCaller` by the
specifier an import writes. An import counts only when it lands, by real path, on the file the module resolves to from
the app's directory through its installed packages, located with TypeScript's resolver under fixed options
(`pinnedResolve`, `packages/kit/src/authz/route-scan.ts`), so neither a tsconfig's `paths` nor the process running the
scan moves it. A relative specifier lands by its own path alone, and never on a directory with a `package.json` of its
own; a bare one only when it names the module's own package, resolved with the app's own resolution (its `paths`
included), never through another package's `package.json`. Nothing counts where the module does not resolve from the
app (the `authz-mutations` check says so once), or where it resolves to the app's own code (in a package that holds
the app, or inside the app outside its `node_modules`), unless the root is SSSB's own fixture (`ScanRoot.insideKit`).

This replaces the first addendum of 2026-12-10's narrow identity match (a relative import from inside the kit's
`src`) and its "an app's own file … counts by its spelling alone". The rejected "identity through the app's own
resolver" there is taken up with its objection met: a package whose `types` names the kit's file and whose `main` is
its own is never read, by either rule. Nor is a directory's `package.json`, a `paths` entry with a second
substitution that loads something, a nearer `node_modules` copy of the kit, or a module inside the app outside its
`node_modules`. Left, by
a route written to fool the scan: a `paths` entry that sends the kit's own spelling to a directory whose `package.json`
names the kit's file as its `types`, and an alias the scan never reads (a bundler's own `resolve.alias`). The
`authz-mutations` check also says in one line when the app's tsconfig sends `@sssb/kit/authz/authorize` elsewhere.

## Addendum (2026-12-11): an app's catalog may override a framework message

The namespace partition stays as "Composed unions" states it: FRAMEWORK and APP namespaces are disjoint, and the
composed catalog's top-level keys are exactly their union. What changes is what an app's catalog may hold: besides
its own namespaces, a framework namespace with keys the framework's catalog already has, each an override of the
framework's message (safeinsights/sssb#517). Every load site composes the two halves with one helper,
`composeMessages({ framework, app })` in `packages/kit/src/i18n/messages.ts`, so the app's message wins at each: the
request config and a person's copy of their data on the server (both through `packages/kit/src/i18n/load.ts`), and
each app's static demo. The conformance suite's `i18n-partition` check holds an override to a message that exists, in
every locale, with no argument or tag the framework does not pass, each argument formatted as a value the framework
passes can be (`overrideProblems` in `packages/kit/src/testing/conformance/i18n.ts`). The framework's copy is
written for any app; the demonstration app's developer-facing sign-in subtitle is its own override.

**Rejected.** A separate overrides file or seam export (`loadAppOverrides`): a second door for the same catalog, which
every app would have to wire and every load site to read, where the app's catalog already reaches each one. Copy as
screen props (a `subtitle` prop on `SignInScreen`): it reaches one screen and leaves every other framework string,
the emails' included, fixed.

## Addendum (2026-12-17): `appNotificationCopy` is optional where no kind is registered

The 2026-07-31 exception ("`appNotificationCopy` must exist even for an app registering zero kinds") and the 2026-11-18
addendum's last sentence no longer hold (safeinsights/sssb#115). The framework reads the copy through the seam's
namespace, as it reads `notificationChannels` and `notificationEmailHtml`, so an app that registers no notification
kinds exports no copy function, and every seam module's empty registration is its whole off switch.

What the named import gave, the build still gives where it matters. The kit assigns the seam to a type that depends on
the app's kinds (`NotificationsSeamCopy`, `@sssb/kit/core/notifications`): with no kinds the export is optional, and
with one it is required and must take the app's kinds and payloads (`AppNotificationCopy`). An app that registers a
kind and forgets its copy fails to build, the error naming the missing export. A seam no type checker saw (an untyped
one, a test's mock) is told the same when the kind's copy is first asked for. The app's own copy function keeps its own
exhaustive `switch`, which is where its kinds are checked one by one.

## Addendum (2026-12-18): `@sssb/app-config/server`, a server-only seam module

A seam module the browser bundles cannot read what only the server holds: the deployment's parameters
(`config/params.ts`, which the static demo must never bundle) or a module that loads server code. The people
directory's rule, `peopleDirectoryRecords`, sat on the abilities seam, so an app whose admins come from its deployment's
parameters under a fixed org source could not name them, and they were recorded only once its own data did
(safeinsights/sssb#558).

**`@sssb/app-config/server` is a new seam module, SERVER-ONLY, and a new entry on the enumerated value-import list**,
as `preset-operations` became one: nothing the static demo or a client component imports reaches it. Its exports are
optional and found by lookup, so its empty registration is `export {}`. The first is `peopleDirectoryRecords`, the same
`PeopleDirectoryRule` as the abilities seam's: the directory asks both, the server's first, and records a person either
answers `true` for. The abilities seam's stays, for an app whose rule reads only its own data and for apps already on it.

It is one module for every such answer, not one per capability: the next one (an audit list subject that a deployment
parameter decides, safeinsights/sssb#557) goes here too. Every app has the file, as every seam module is required: an
app without it does not build. The fixture's seam is now **20** modules.

Unlike every other seam module, **the framework loads it with `import()` when it first needs an answer, never with a
static import.** A server seam may import the registry (`@sssb/kit/adapters/index`, for `isSimulated` or `db`), and the
registry builds the people directory's strategy while it loads, so a static import closes a cycle that breaks whichever
of the two modules loads first. For the same reason `sssb check-real-env`, which bundles the real adapters as CommonJS,
replaces the module with an empty one: the registry's top-level await cannot be bundled there, and the check asks the
module nothing.

## Addendum (2026-12-19): a framework `calls` gate is the kit's function, by its file

safeinsights/sssb#1001, safeinsights/sssb#1013. The addendum of 2026-11-17 said every name in a gate must be a value
import kept under the name it is exported by, and the scan took it from whatever module exported it (`gateName`). For
the framework's own `calls` gates that is no longer so: each
callee is pinned to the kit's file and the name it exports there (`KitCallee`, `packages/kit/src/authz/route-scan.ts`),
by the rule "a module is its file" (2026-12-11) already applies to `authorize`, so a function of an app's own under the
gate's name does not pass at the exempt path. A callee in a module the kit does not publish (the command-line login's
`redeemCliLoginCode`) is reachable only through the kit's own handler, re-exported. An app's own entries still name
their calls by name. Decision record: `docs/decisions/2026-12-19-calls-gate-pinned-to-kit.md`.
