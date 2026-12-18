# Build notes

> **Frozen on 2026-12-18** (safeinsights/sssb#932). New build notes are files of their own,
> `docs/build-notes/<yyyy-mm-dd>-<slug>.md`, so that two pull requests never edit the same file; `pnpm notes [term]` lists those and
> this file's entries together, newest first. This file keeps every entry written before, unchanged, and is never
> appended to: `tests/docs/records.test.ts` pins its content.

Important things learned while building — the "wish someone had told me" file.

**Reading older entries.** These are dated and append-only: an entry was true when written and is
never edited to match today's tree, so a later entry supersedes an earlier one rather than replacing
it. Two vocabulary changes affect entries written before 2026-07-31 — the dev/demo panel was called
**Backstage** before it became the **Simulator**, and `isFakeMode` became `isSimulated`. Paths in old
entries may name files that have since moved; the doctrine docs under `docs/` are what the path gate
holds to today's tree.

- **pnpm ≥10 blocks dependency postinstall scripts by default.** The fix is an
  `allowBuilds` map in `pnpm-workspace.yaml` (not the older `onlyBuiltDependencies`). If an install "works"
  but a tool later misbehaves, check whether its build script was blocked.
- **`minimumReleaseAge: 2880`** (the supply-chain guard) means brand-new package releases (<2 days old) resolve
  to the previous version. Expected; don't fight it when pinning "latest".
- **House style source of truth:** `.editorconfig` (4-space, 120 cols, LF) + minimal `.prettierrc.json`
  (`semi: false, singleQuote: true`). Prettier 3 reads `.editorconfig` for indent — don't add `tabWidth` to
  the prettier config.
- **Do not make local development depend on docker.** Real-Postgres testing runs on `embedded-postgres`
  binaries, which need no daemon and no privileges; docker-based jobs belong in CI, where the runner
  already has it. A laptop that cannot run docker (or a VM without nested virtualization) is a normal
  environment, not an edge case, and the hermetic-dev invariant means it has to work there.
- **kysely 0.29 moved `Migrator` to the `kysely/migration` subpath export.** The community `kysely-pglite`
  dialect package (last published 2024) still imports it from the root and fails to load — we hand-roll a
  small dialect instead (`spikes/kysely-pglite/src/pglite-dialect.ts`).
- **Postgres GUC empty-string trap:** after any transaction has `SET LOCAL` a custom GUC,
  `current_setting(name, true)` returns `''` (not NULL) on that session, and `''::uuid` throws. RLS policies
  must wrap it in `NULLIF(..., '')` to stay fail-closed-by-empty instead of fail-closed-by-error.
- **A git token without the `workflow` OAuth scope cannot push ANY commit that touches
  `.github/workflows/`** — and the rejection is sticky: adding a later commit that removes the file does
  not help, because the offending commit is still in the range being pushed. The offending commit must
  not exist in the pushed history at all, so the fix is a rebase, not another commit.
- **eslint-plugin-react breaks under ESLint 10 when `settings.react.version` is `'detect'`** (the detection
  path calls the removed `context.getFilename`). Pin an explicit version (`'19.2'`) in eslint config.
- **Mantine's default `primaryShade` (6) fails WCAG AA for white-on-primary** (filled buttons). We set
  `primaryShade: 8` in `getTenantTheme`, and tenant hues must be chosen to pass at shade 8 (teal can't;
  demo-org uses grape). The axe e2e smoke is what catches regressions here.
- **ESLint flat config merges rule config by object key**: a later block declaring
  `no-restricted-imports` for a subset of files REPLACES the earlier vendor-SDK ban for those files —
  no error, no warning. Always re-include shared patterns (see `vendorSdkPattern` in eslint.config.mjs)
  and keep the planted-violation probe in the phase checklists.
- **Clerk v7 replaced the v6 `useSignIn` API** (`{ isLoaded, signIn, setActive }`) with a signals-based
  one (`{ signIn, errors, fetchStatus }` + `signIn.password()`/`finalize()`); the old API moved to a
  `legacy` export. Any pattern written against v6 needs translation when cribbing.
- **jsx-a11y/aria-role fires on ANY JSX attribute named `role`** — including your own props. Name such
  props `roleName`.
- **E2E against `next dev` needs generous expect timeouts** (we use 15s): first hits compile routes
  on-demand and parallel workers pile up compile latency.
- **Killing a `pnpm dev` wrapper PID orphans the real `next-server` child.** Orphans then compete for
  the single-connection pglite and poison later runs. Use `pkill -f next-server` when cleaning up.
- **Playwright flaking with `net::ERR_ABORTED; maybe frame was detached` and 30s timeouts, while the
  server logs show millisecond responses, is a PARALLELISM symptom** — the request was fine and the
  browser went away. Memory pressure on a small machine is one cause; a shared world between workers is
  another, and this repo turned out to have the second (see the 2026-07-31 entry that measures it, which
  supersedes the memory explanation this entry originally gave).
- **Never import `@sentry/nextjs` unconditionally** — even with `enabled: false` the import wires
  OpenTelemetry request hooks into every dev compile and measurably slows `next dev`. Both
  instrumentation files gate the dynamic import on `NEXT_PUBLIC_SENTRY_DSN`.
- **`scrubEvent` is pure and SDK-free, so the scrub proof runs anywhere** — `/dev/errors` imports it into
  a client component and the `file://` static shell to scrub a synthetic event entirely in the browser,
  no server or DSN. That's the whole point of keeping event scrubbing out of the Sentry adapter.
- **A Server Component can't pass a function prop to a Client screen** (only Server Actions cross that
  boundary). Since `src/components` screens are shared with the static shell (which has no server), the
  house answer is the "glue" pattern: the RSC page passes serializable data to a `'use client'` glue,
  and the glue supplies the callbacks (fetch → reload) — see `header-glue.tsx`, `analytics-dev-glue.tsx`.
- **The protected layout is an RSC that does NOT re-run on client-side navigation**, so server-side
  page-view capture there only sees full loads. Mount a `'use client'` `usePathname` beacon instead; give
  its `fetch` `keepalive: true` (a fast route change otherwise aborts the in-flight beacon → ECONNRESET)
  and make the receiving route parse the body fail-safe (`request.json().catch(() => ({}))`) so an
  analytics beacon can never 500.
- **Analytics events are an append-only JSONL log** (`.data/analytics/events.jsonl`), not one-file-per-item
  like the email catch store — events are high-volume and small. Reader splits lines, skips blanks,
  sorts newest-first, caps to the last 500.
- **Mantine `Switch` puts `data-testid` on the root label, not the `<input>`** — Playwright `.click()`
  toggles it fine, but `toBeChecked()` won't resolve; assert the resulting behavior (the flag-gated
  banner) instead. And a glue that `window.location.reload()`s after a toggle races a follow-up nav
  click — for a cross-page assertion use a full `page.goto()`, which can't be superseded by the stale reload.
- **knip dead-code gate baseline (`knip.json` has no comments, so the rationale lives here).** _Partly
  superseded — see the ADR-0012 PR-2 entry later in this file: once the framework moved into
  `packages/keel` with a wildcard `exports` map, the `migrate-handler` and migrations `entry`
  patterns below became redundant and were removed. The reasoning is kept because the same traps recur
  whenever a new non-statically-reachable entry point is added._
    - `src/instrumentation.ts`, `src/instrumentation-client.ts`, `src/proxy.ts` are NOT listed in
      `knip.json`'s `entry` — knip's Next.js plugin already detects them; adding them back trips its
      own "redundant entry pattern" config hint.
    - `src/adapters/real/migrate-handler.ts` IS a root-workspace `entry` — it's the migrator Lambda
      handler (ADR-0001, `AUTHORED — CUTOVER`), reached only via a `path.join(__dirname, …)` string in
      `infra/stack.ts`'s NodejsFunction bundling, which knip can't trace as a static import.
    - `src/db/migrations/*.ts` are a root-workspace `entry` — `src/db/migrations/index.ts` pulls each
      migration in with `import * as m0001 from './0001_tenants'` and assigns the whole namespace
      object into a `Record<string, Migration>` (structural typing, not per-export access), so knip
      can't see `up`/`down` as "used" by destructuring. Marking the files as entries (rather than the
      blanket `ignoreExportsUsedInFile`) relies on knip's default of not reporting unused exports on
      entry files themselves.
    - `src/styles/generated/**` is a root-workspace `ignore` — panda-codegen output, committed (so the
      static demo build doesn't need to run `panda codegen`), same directory eslint already excludes.
    - `infra`'s workspace gets an explicit `entry: ["app.ts"]` — `cdk.json`'s `"app"` field points at
      `app.ts` but knip has no CDK plugin, so without this the whole CDK stack (`app.ts`, `stack.ts`,
      `lib/tags.ts`, and the `aws-cdk-lib`/`constructs` deps they pull in) reads as unreachable.
    - Top-level `ignore: ["spikes/**"]` fully suppresses the `spikes/*` glob; `spikes/kysely-pglite` is
      a proof harness (not shipped code) whose Kysely migration file hits the same namespace-import
      false positive as `src/db/migrations` — not worth an `entry` carve-out for throwaway code.
    - Genuinely dead code deleted, not ignored: `src/i18n/navigation.ts` (a `next-intl` `createNavigation`
      wrapper from the initial scaffold — every actual redirect in `src/app` builds `` `/${locale}${path}` ``
      by hand instead of using it; zero imports anywhere), `getCaughtEmail` in
      `packages/keel/src/adapters/fake/email.ts` (no caller — `/dev/mailbox` only ever lists all
      caught emails, never fetches one by id), the `clsx` dependency (zero imports in `src/`), and the
      `@testing-library/react` devDependency (added at scaffold time, but there are no React component
      tests yet — Vitest units are core-logic-only and Playwright covers the DOM).
    - `export` dropped (symbol kept, only used within its own module) on `tenantsForPersona`
      (`packages/keel/src/adapters/fake/auth.ts`), `hashLlmRequest`/`fixturePath`/`LlmFixtureEntry`
      (`packages/keel/src/adapters/fake/llm.ts`), `TenantsTable`
      (`packages/keel/src/db/schema.ts`) and `NotesTable` (`src/app-config/db/schema.ts`) — for both,
      only `DB` is consumed outside the file — and `LlmMessage` (`packages/keel/src/ports/llm.ts` —
      callers only ever reach it through `LlmRequest['messages']`).
    - `postcss` moved from an implicit transitive dependency to an explicit devDependency —
      `postcss.config.cjs` (panda's PostCSS plugin) needs it resolvable and knip's config-file
      convention check flags that as an "unlisted dependency" the same way it would for `server-only`
      or `@pandacss/dev` if those went missing.
- **Coverage collection (`@vitest/coverage-v8`) is CI-only, report-only, for now.** `pnpm verify` and local
  `pnpm test:unit` stay uninstrumented (no v8 overhead in the inner loop); `pnpm test:coverage` runs in the
  `lint-typecheck-unit` CI job and appends a markdown table to the job summary from
  `coverage/coverage-summary.json`. No `thresholds` in `vitest.config.ts` yet — a self-tightening ratchet
  (`thresholds` + `autoUpdate: true`, set roughly 2% below the established CI baseline) lands in a later
  commit once a handful of CI runs establish that baseline; `autoUpdate: true` means vitest rewrites
  `vitest.config.ts` in place as coverage improves, so expect churn there — commit those threshold bumps
  rather than reverting them. knip did NOT flag
  `@vitest/coverage-v8` as unused (vitest's own dependency-checking already accounts for provider packages
  it loads by name), so no `ignoreDependencies` entry was needed — if a future knip upgrade starts flagging
  it, that's the false positive to add there.
- **jscpd (duplication) and gitleaks (secrets) are CI-only, never in local `pnpm verify`.** Duplication
  findings need human judgment (a mechanical threshold shouldn't block the inner loop) and gitleaks needs a
  binary download that would break hermetic local installs. `.jscpd.json`'s `pattern: "src/**/*.{ts,tsx}"`
  isn't anchored to the top-level `src/` — it also matched `spikes/kysely-pglite/src/**`, so `spikes/**` was
  added to its `ignore` list (same carve-out knip already makes for that proof harness) once the promoted
  originals (`packages/keel/src/db/with-tenant.ts`,
  `packages/keel/src/adapters/fake/pglite-dialect.ts`) showed up as clones of their
  spike sources. One real clone remains under the 2% threshold and is left for later judgment rather than
  refactored here: `requireUser`/`requireRole`/`signInPath` are byte-identical between
  `packages/keel/src/adapters/fake/auth.ts` and `packages/keel/src/adapters/real/auth.ts` —
  extracting them needs a shared default
  keyed off `getCurrentUser`, which is more than a trivial extraction. The gitleaks binary version is
  hand-pinned in `checks.yml` (currently v8.30.1) — dependabot's `github-actions` ecosystem only bumps
  action refs, not a version string inside a `run:` step, so nudge to bump it occasionally. Local gitleaks
  use is optional via `brew install gitleaks`.
- **`next/headers`' `cookies()` throws `` `cookies` was called outside a request scope `` when hit
  directly from a Vitest test** — confirmed by probing it directly against this Next version. Any
  fake-adapter code that reads/writes cookies (session, Backstage viewpoint) needs
  `vi.mock('next/headers', () => ({ cookies: async () => ({ get, set, delete } over an in-memory
Map) }))` to be unit-testable at all; see `packages/keel/src/adapters/fake/backstage.test.ts` and
  `packages/keel/src/adapters/fake/auth.test.ts` (the latter is the first unit test file fake auth
  has ever had).
- **Backstage continuity state (`.data/backstage/state.json`) is shared, persistent, and keyed by
  persona id** — exactly like `profile-overrides.json` and the analytics flags file, it survives
  across e2e spec files within one `pnpm test:e2e` run. A remembered active tenant or `lastPath`
  left behind by one spec (e.g. switching persona-admin to Demo Org) bleeds into any later spec
  that signs in as the same persona expecting a fresh state (`tenancy.spec.ts` assumed
  persona-admin always starts in Alpha). `tests/e2e/backstage-panel.spec.ts` clears the file in
  both `beforeAll` and `afterAll` — clearing only on one side isn't enough, since a prior spec's
  leftovers can corrupt this spec's own assertions and this spec's leftovers can corrupt the next.
- **A sandboxed reading-pane iframe (`sandbox=""`) kills anchor clicks by design** — that's the
  point (no script execution, no navigation from inside untrusted-ish email html), but it also
  means the Backstage Mail tab's "open the invite link" affordance can't just work inside the
  iframe. `mail-app.tsx` parses the message html with `DOMParser` (client-side only, guarded by
  `typeof DOMParser === 'undefined'` so this 'use client' component never trips over the browser
  API missing during SSR), extracts every `a[href]`, and renders each as a real button below the
  iframe; the CALLER decides what an extracted href is allowed to do (the real glue
  `window.location.assign`s same-origin targets — a path starting with `/`, or an absolute URL
  whose origin matches `window.location.origin` (needed once the invite email's accept link
  became a real fully-qualified URL in slice 3, not just slice 2's relative placeholder); the
  static-demo glue maps `#/...` hashes through its own `go()`) — the component stays agnostic to
  which routing scheme is in play.
- **`.data/auth/personas.json` (the dynamic-personas overlay, new in slice 3) joins the same
  shared-persistent-file club as `.data/backstage/state.json`** — `tests/e2e/accept-invite.spec.ts`
  clears both in `beforeAll`/`afterAll` for the same reason as the continuity state above.
  `.data/auth/invites.json` is deliberately NOT cleared: it's never purged by any spec (mirroring
  the fake email store), so specs use a unique invite email per run instead and a lingering
  invite from an earlier run is harmless clutter, not a correctness risk.
- **`PGliteDriver.destroy()` (`packages/keel/src/adapters/fake/pglite-dialect.ts`) was always a
  no-op, and the raw PGlite client wasn't even cached** — only `{ db, ready }` lived on
  the fake-db global (`globalThis.__appFakeDb`), so nothing in the codebase could actually close the
  pglite instance.
  That's a hard blocker for Scenes' world reset: `.data/pglite` can't be safely wiped out from
  under an open connection. `packages/keel/src/adapters/fake/db.ts` now also caches the raw
  `client` and exports
  `closeFakeDb()` — await `ready` first (swallowing its rejection; never close mid-migration), then
  `client.close()`, then delete the global cache. Because `instance()` is lazy, the very next
  request after `closeFakeDb()` transparently re-creates, re-migrates, and re-seeds a fresh pglite
  instance — no server restart needed. `resetWorld`/`saveScene`/`restoreScene`
  (`packages/keel/src/adapters/fake/backstage-admin.ts`) all call it before touching `.data/pglite`
  on disk.

- **Specs that wipe `.data` mid-suite need their own Playwright project, sequenced after the
  parallel one** — `fullyParallel: true` means any spec that deletes shared fake-adapter state
  (Scenes' world reset being the extreme case) can yank files out from under every other spec's
  assertions. The `destructive` project in `playwright.config.ts` (`dependencies: ['chromium']`,
  own `tests/e2e/destructive/` dir the main project ignores) makes Playwright run it strictly
  after the whole main suite. Related gotcha: after a same-URL `window.location.assign` reload,
  neither `waitForURL` (already matching) nor waiting for an element to detach (the new document
  mounts an identical one, so polls can miss the teardown window) is reliable — stamp a property
  on the old `window` and `waitForFunction` for it to vanish.
- **A fully sandboxed iframe (`sandbox=""`) swallows clicks with zero feedback** — users read a dead
  "Accept invitation" button as "the app is broken", not "the preview is inert". If you sandbox rendered
  HTML, either bridge the clicks out (`allow-scripts` + postMessage to the parent, which applies its own
  navigation policy — the frame stays an opaque origin and still can't navigate anything itself) or label
  the pane as a preview. We do the former in `packages/keel/src/components/backstage/mail-app.tsx`.
- **`localhost` and `127.0.0.1` are different origins AND different cookie hosts.** Switching between them
  looks like "signed out and my panel state is gone" (cookies + localStorage are per-host), and absolute
  URLs minted against one origin fail same-origin checks on the other. Backstage's link handler now says so
  out loud (notice strip) instead of silently dropping the click; the invite accept URL is still built from
  `request.url`, so demo on the host you invited from.
- **`react-hooks/set-state-in-effect` disables must sit immediately before the offending call.** Moving a
  guarded call from `if (x) void f()` into a block body (`if (x) { void f(); ... }`) detaches the
  `eslint-disable-next-line` from the call it was excusing; the comment moves inside the block with it.
- **next-intl's `getTranslations({ locale, namespace })` works in route handlers** — that's how the invite
  email is localized outside any page context (the email itself is rendered with plain string props).
- **Initials avatars are white-on-dark, not hash-colored — WCAG AA forced the choice.** Mantine's
  `color="initials"` (light variant) renders the hue as colored text on a light tint that lands
  ~3.7–4.4:1 for many hue+initials combinations (grape/violet/blue/indigo all fail axe for some
  hashes); `autoContrast` doesn't help (its luminance threshold isn't 4.5:1-aligned) and the plain
  gray placeholder is ~4.26:1 too. `packages/keel/src/components/auth/preview-row.tsx` pins the
  avatar placeholder to white on `dark-6` (~15:1) so any initials pass. Also: an open Mantine `Menu`
  trips axe `region`
  (it portals to `document.body`, outside landmarks) and `aria-required-children` (its autofocus
  `role="presentation"` helper sits inside `role="menu"`) — framework quirks, so the open-popover a11y
  test (`a11y.spec.ts`) is scoped to `color-contrast` and disables transitions (a mid-fade frame reads
  as a false contrast failure). `Menu.Label` defaults to dimmed gray-6 — override to `gray.7`+ for AA.
- **The org remodel changes on-disk `.data/` shapes — wipe or Scenes-reset after pulling it.** The fake
  session JWT claim moved `tenant`→`org`; `invites.json` uses `orgSlug` (was `tenantSlug`); dynamic
  `personas.json` entries now carry `memberships[]` (no flat `role`); `keel/state.json` remembers
  `activeOrgSlug` (was `activeTenantSlug`). Readers fall back gracefully (a stale/absent claim resolves to
  the persona's first membership), but a dev mid-upgrade can see a persona "stuck" in an odd org until the
  files refresh — `rm -rf .data` or run the Backstage Scenes reset. Old Scenes snapshots are invalidated.
- **A drag handle needs pointer capture, or the drag dies the instant the cursor crosses an iframe.** The
  Backstage resize seam sits right next to the Mail tab's sandboxed reading-pane iframe; without
  `setPointerCapture` on `pointerdown`, `pointermove` events landing inside the iframe never reach the seam
  (different browsing context) and the drag silently stops tracking. Capturing the pointer on the seam
  element fixes it; while dragging, the content pane also gets `pointerEvents: 'none'` so a fast drag can't
  refocus into the iframe at all.
- **ARIA prohibits naming a generic element** — `axe`'s `aria-prohibited-attr` fails on an `aria-label` (or
  `aria-labelledby`) placed on a plain `<div>`/`Box` with no ARIA role, because a nameless generic element
  isn't allowed a name. Give the element a role that accepts naming (`role="group"` for the Backstage persona
  chip) rather than dropping the label.
- **An iframe pointed at another route under the SAME `[locale]` layout re-mounts everything that layout
  mounts — including Backstage itself.** The actor host pages
  (`src/app/[locale]/backstage/actors/[actor]`) live inside the same layout that dynamic-imports
  `BackstageGlue`; without an explicit guard, each actor iframe would mount its own nested panel and
  polling loop. `BackstageGlue` now checks `usePathname()` first and renders bare `children` for any
  `/backstage/actors/` path, delegating the panel and all its hooks to an inner component so rules-of-hooks
  stays intact. Worth remembering for any future full-page route nested under a layout that mounts global
  chrome.
- **A same-origin iframe route cold-compiles on its first hit in dev mode — budget Playwright timeout for
  it.** Each Backstage actor frame is its own Next.js page; the first request against a freshly started dev
  server pays Next's on-demand compile for that route on top of the app shell's, easily blowing the default
  30s Playwright timeout. `tests/e2e/destructive/actors.spec.ts` sets `test.setTimeout(120_000)` on every
  test in the file for this reason — do the same for any spec that's first to touch a route nobody's hit
  yet in that dev-server process.
- **`display: none` on a custom-styled native input hides it from BOTH gates that would normally catch
  an a11y regression.** The artifacts dropzone's hidden `<input type="file">` first shipped with
  `display: none`; `axe` only audits the accessibility tree, so an element that isn't in it (because
  it's `display: none`) simply has nothing to flag, and e2e's `setInputFiles` targets the input handle
  directly, bypassing focus and the keyboard path entirely — both gates stayed green while keyboard/AT
  users had no way to open the file picker. Caught by manual review, not either automated gate. Fix:
  the standard visually-hidden-but-focusable technique (absolute position, a 1px box, clipped overflow
  — never `display: none` or `visibility: hidden`) on any custom-styled native control. Worth a
  deliberate keyboard walkthrough for any future hand-rolled input, since neither axe nor
  `setInputFiles`-based e2e will notice this class of bug.

## Playwright reuseExistingServer trusts whatever owns :3000

`playwright.config.ts` sets `reuseExistingServer: !process.env.CI`. If another project's dev server
happens to be squatting the port (a stale `next dev` from a sibling repo, say), local e2e will silently
run against the wrong app — symptoms are uniform 500s or assertions about pages that don't exist. Check
`lsof -nP -iTCP:<port> -sTCP:LISTEN` before debugging "impossible" e2e failures.

**Largely solved as of 2026-07-31** — this note nominated "parameterizing the port via `PORT` env" as
the durable fix, and that is now what happens: `scripts/ports.mjs` derives every port from the checkout
path, so a linked worktree under `.claude/worktrees/` gets its own and cannot collide with the main
checkout or another session. The main checkout keeps :3000/:3100 so the runbooks stay true, which means
this failure is still reachable between the main checkout and a foreign repo — the `lsof` check above
is still the first thing to run.

## CI-only checks aren't in `pnpm verify` — gitleaks bit us

`pnpm verify` runs typecheck/lint/unit/e2e/demo, but CI (`.github/workflows/checks.yml`) _additionally_ runs
coverage, jscpd, and **gitleaks**. The service-auth slice added a literal `WEBHOOK_SECRET` fixture in
`packages/keel/src/service-auth/webhook.test.ts` to exercise the real-mode branch; gitleaks'
generic-api-key rule flagged it (2 findings) and turned `main` red _after_ merge, since the local gate never
runs gitleaks. Fix: a narrow, justified `.gitleaks.toml` allowlist scoped to that one file

- that exact placeholder string. Note gitleaks scans full history, so an allowlist (applied to every
  commit at scan time) is the only fix for an already-committed fixture — renaming the current line
  leaves the historical commit flagged. To reproduce locally: download the pinned gitleaks binary and
  run `gitleaks git --redact --config .gitleaks.toml`. Consider adding gitleaks to a pre-PR step.

## tenancy.spec.ts:73 flakes on CI first-attempt (retry-green) since the dashboard grew a jobs poll

`notes are scoped to the active org` intermittently fails its first CI attempt and passes on retry
(the `e2e` job stays green). It began with the jobs slice, which added an ExportCard to the dashboard
that fetches `/api/jobs` on mount and polls every 3s while a job is non-terminal — the extra async
work most plausibly delays the org-switch reload enough that Playwright occasionally samples a stale
frame before asserting `not.toContainText(researchNote)`. Not a notes-scoping regression (no slice
touched notes/org logic; it's caught by the assertion's own retry). Not locally reproducible (local
e2e runs single-worker).

It worsened: after the llm-tools merge the suite got heavy enough that `switchOrg`-based tests
(`tenancy.spec.ts:73`, `org-requests.spec.ts:92`) started exhausting Playwright's retries and turned
the main `e2e` job red twice in a row. The traces showed the real mechanism: the timeout was on the
MENU ITEM click, meaning the trigger click landed before React hydrated (each of these tests clicks
the switcher immediately after a cast/reload) and was silently swallowed — the menu never opened, so
the item click stalled for the whole test timeout. Fixed by extracting a hydration-safe
`pickOrg(page, slug)` helper (`tests/e2e/support/org-switcher.ts`) that retries the open until the
item is actually visible — the same `expect(async … ).toPass()` idiom the note/request helpers
already used — and using it at every `org-switcher-item` click site. If a switcher test flakes
again, the failure will now point at a real post-switch assertion, not the menu.

## Editing the assistant's system prompt or tool description silently falls back to the wrong fixture answer

`lookupToolLoop` (the fake llm adapter's tool-loop path) hashes `{model, system, messages, tools}`
to match a fixture entry, same as the single-turn path — but unlike the single-turn path, a
tool-loop purpose with a `response`-only default entry (`assistant-demo.json` has one) degrades a
hash-miss to a SILENT one-turn text answer instead of a loud "no matching fixture" error. So
editing `ASSISTANT_SYSTEM` or `LIST_MY_NOTES_TOOL.description` (`src/app/api/assistant/tool.ts`)
without also updating the fixture doesn't crash anything — the assistant just quietly stops using
the tool and answers with the generic default. Only `tool.test.ts`'s fixture-contract test (which
asserts the recorded conversation, not just "some" response, comes back) catches the drift. If you
touch either string, run that test before trusting the change.

## Unit job has no CI retry — pglite's cold-init cost turned into an occasional timeout flake

The first test in a worker to touch the fake DB pays pglite's cold migrate-and-seed cost in-process
(see the `PGliteDriver.destroy()` note above — `instance()` is lazy, so this can happen on any
DB-touching test, not just the first file). Under full-suite parallel load that occasionally
exceeded Vitest's 5s default `testTimeout` and flaked the unit job. Unlike `e2e` (which retries on
CI), the unit job has zero retry budget, so one slow worker turned `main` red. Fix: `vitest.config.ts`
now sets `testTimeout: 20_000` globally — generous headroom without masking a genuinely hung test. If
a DB-touching test still times out at 20s, treat it as a real hang, not cold-init.

## Sharp edges from the jobs, schedules, webhooks and notification slices (2026-07)

_This section grew past its original heading. It started as notes on scheduled jobs and became
the general "wish someone had told me" list for that stretch of the build — RLS scans, jsonb on
two engines, timestamp columns, isomorphic signing, fake-adapter fan-out, inbound webhook
signatures, render purity. Skim the bold lead-ins; they are the index._

- **`react-hooks/purity` forbids `Date.now()` during render.** The static-demo world clock needs
  "real now + offset" both to display and to decide what's due. Calling `Date.now()` in the render
  path trips the purity lint. Fix: capture the anchor ONCE in a lazy `useState(() => Date.now())`
  initializer (the one place an impure read is allowed) and read `mountedAtMs + offset` everywhere —
  render-pure, and consistent with the seed schedule's `next_run_at` basis (also computed at mount).
- **An iframe in server-rendered HTML holds up the host page's `load` event.** Making the Simulator's
  actor frames mount from page load put two same-origin iframes into every page's SSR output. A
  document's `load` waits for its subframes, so every page — and every Playwright
  `waitForURL(..., 'load')` — also waited on two dev-server builds of the actor page. The e2e suite went
  from 1.7m to 3.1m with two minute-long timeouts. Mounting background iframes just after the host's own
  `load` (`tab-mount.ts`'s `pageLoaded`) brought it back to 1.8m with none (2026-10-03).
- **`react-hooks/purity` can blame a `Date.now()` you didn't touch.** In
  `packages/keel/src/demo-static/world.ts`, adding any CALL on a seed person's `memberships` inside
  `useDemoWorld` (an inline `.map`, or a module-level helper taking the array) made the rule flag the
  `Date.now()` in `startJob`, ~400 lines away, inside an event handler. Passing the array through
  untouched (`orgs: p.memberships`) and shaping it in the consumer clears it. If purity fires on a line
  you didn't change, look for a new call on a captured value in the same hook (2026-10-03).
- **A raw cross-tenant scan of a FORCE-RLS table only _appears_ to work on pglite.** The due-scan's
  first draft read `job_schedules` via `db.getDb()` with no tenant set — green everywhere locally
  because pglite's default role is a superuser that bypasses RLS. On a real Postgres role (Aurora's
  master user included) FORCE RLS defeats even the table owner's bypass, so that scan returns zero
  rows and schedules silently never fire; the contract suite can't catch it either (it connects as a
  superuser too). Pre-merge review caught it; `runDueSchedules` now enumerates `tenants` raw (no RLS
  on that table — the `tenant-lookup` precedent) and reads each tenant's due schedules INSIDE
  `withTenant`, which needs no privileged role in any mode. The lesson generalizes: any system-wide
  scan of a FORCE-RLS table must be shaped as tenants × withTenant, never a raw read that "works on
  my machine". (`listWorldJobs`/`listSchedulesForWorld` stay raw deliberately — they are
  fake-mode-only god-views that 404 in real builds.)
- **`next_run_at` is the first required (no-default) timestamptz column**, typed `Date | string` in
  the Kysely schema: you INSERT a `Date` (from `computeNextRunAt`) or an ISO string, and it reads back
  as a `Date` on both engines (normalise with `toIso` / `new Date()`). Don't mark it `Generated<>` —
  that would make it optional on insert, but nothing defaults it.
- **Seed idempotency without a natural unique key.** `job_schedules` has no column tuple worth a
  UNIQUE constraint (an org can have many schedules of a kind), so `seedDb` uses check-then-insert for
  the demo digest rather than `onConflict`. `next_run_at` must be set once at creation and thereafter
  owned by the scheduler — re-running the seed must NOT reset it, which check-then-insert guarantees.
- **The e2e resets the world first, on purpose.** A destructive spec that advances the clock leaves
  `next_run_at` advanced in pglite; to stay deterministic across local re-runs, the spec POSTs
  `/api/backstage/reset` at the start so the seed recomputes a next_run_at within a week, making the
  `+1w` advance cross it every time. It runs in `tests/e2e/destructive/` (it mutates the shared world
  clock, spawns cross-tenant jobs, and writes mail).
- **A JS array into a `jsonb` column breaks on real Postgres but "works" on pglite.** Same
  family as the FORCE-RLS trap above. `node-postgres` serializes a JS ARRAY as a Postgres ARRAY literal
  (`{a,b}`), NOT JSON — so inserting `event_kinds: ['job.status_changed']` straight into a jsonb column
  throws `invalid input syntax for type json` on real Postgres, while pglite accepts it, so the unit
  test passes and the contract test would break. Plain OBJECTS are fine (node-postgres JSON.stringifies
  them — `jobs.payload`/`schedules.spec` rely on that); only ARRAYS bite. Fix:
  `packages/keel/src/db/jsonb.ts`'s `jsonb(value)` helper wraps the value as a JSON string with an
  explicit `::jsonb` cast, unambiguous on both engines. Use it for any array-valued jsonb column; the
  RLS proof suite exercises it so the contract job catches a regression.
- **`packages/keel/src/db` must not import `@/adapters` — it drags `server-only` into happy-dom
  unit tests.** The webhook drain needs a dispatcher that selects fake-vs-real by
  `isFakeMode` (from `@/adapters`, whose barrel starts with `import 'server-only'`). Importing that
  anywhere in `packages/keel/src/db`'s graph made EVERY `packages/keel/src/db` unit test
  throw "This module cannot be imported from a Client Component" — vitest runs in happy-dom, where
  `server-only` resolves to its throwing client build. Fix: the drain takes the dispatcher as a
  PARAMETER (the `runDueSchedules`-injects-`JobsPort` shape), importing only its TYPE from
  `packages/keel/src/server-lib` (erased at runtime). Routes — which already use `@/adapters` —
  pass the real `dispatchWebhook`; the drain's unit test passes the fake directly. Keep
  `packages/keel/src/db` adapter-free.
- **A pure isomorphic HMAC beats Web Crypto for the `file://` twin.** Signing must run in the
  server AND the static demo (the twin "really signs"). `node:crypto` can't bundle into the vite
  `file://` page; `crypto.subtle` is async and its secure-context guarantee on `file://` is
  browser-dependent. A plain-TS SHA-256/HMAC over bytes (`TextEncoder` is a global everywhere) is
  synchronous, isomorphic, and dependency-free. Hand-rolling a crypto primitive is normally a smell, but
  a colocated test cross-checks every output against `node:crypto` (block-boundary, long-key, unicode
  cases) — the primitive is pinned, so this is safe. Tests may import node builtins even under the
  core-is-pure lint (it bans vendor/framework imports, not `node:*`).
- **A fake adapter that fans out notifications must import the fan-out DYNAMICALLY.** The
  notification fan-out (`packages/keel/src/server-lib/notify.ts`) transitively imports
  `@/adapters` (through `deferAfterResponse` and the sms seam), and `@/adapters` imports `fakeJobs`. So
  a STATIC `import { notifyJobTerminal } from '@/server-lib/notify'` inside
  `packages/keel/src/adapters/fake/jobs.ts` would close the loop
  `@/adapters → fake/jobs → notify → @/adapters` and leave `isFakeMode`/port bindings in
  the TDZ at module-eval. The fake executor uses `await import('@/server-lib/notify')` at call time —
  the exact `dispatchWebhook`-imports-`fakeDispatchWebhook` trick from the webhook drain — and builds the fan-out
  deps from the fake adapters it already imports (`fakeDb`/`fakeEmail`/`fakeSendSms`/`personaLocale`).
  Routes, which already live on `@/adapters`, import `notify` statically and pass `makeNotifyDeps()`.
- **`Generated<string>` timestamp columns reject a `Date` in `.doUpdateSet` / `.set`.** The
  `notification_prefs.updated_at` upsert typed as `Generated<string>` won't take `updated_at: now`
  (a `Date`) — Kysely's insert/update value type for a defaulted `string` column is `string | undefined`.
  Pass `now.toISOString()`. (Contrast `notifications.read_at`, typed `Date | string | null` in the
  schema on purpose, which DOES accept a `Date` in `.set`.) Match the column's schema type to what you
  write, or convert at the call site.
- **Firing job-completion notifications from the always-on fake executor is a blast-radius risk.**
  `executeJob` runs inline for EVERY fake job in EVERY test, so notifying on completion adds
  admin emails/SMS/in-app rows to unrelated suites. Two guards keep it safe: it fires ONLY for the
  user-facing `export-notes` kind (the internal `digest-email` never notifies), and the whole call is
  best-effort in a `try/catch` (`notifyTerminal`) so a notification failure never fails the job. Mail
  assertions elsewhere key off specific subjects/recipients (never a global count), so admin
  notification mail doesn't perturb them — but a new test that counts a mailbox must scope to a subject.
- **Mailgun's inbound HMAC concatenates `timestamp + token` (no separator)** — different from the
  outbound webhook's Stripe-style `{t}.{body}`. Don't reuse `signWebhookBody` blindly; inbound email added `hmacSha256Hex` +
  `mailgunSignature` + `verifyMailgunSignature` to `packages/keel/src/core/webhook-signing.ts`, all
  cross-checked against `node:crypto` in the colocated test. The pure recompute + freshness live in
  core; the signing-key lookup and the token replay guard (stateful) live in
  `packages/keel/src/service-auth/mailgun.ts`.
- **`audit_events.org_id` is NOT NULL, so unresolved inbound can't be audited.** Intake records
  `inbound-email.received` (and the note handler `note.created`) ONLY for STORED rows, which always have a
  resolved org. An unparseable/unresolved recipient is dropped with a 200 and no row/audit at all — there
  is no tenant/org to file it under in the single-domain template. Don't try to audit a null-org intake.
- **The `webhooks/` authorize-exemption `mustMatch` is a per-file gate, so a new webhook route with a
  DIFFERENT verifier fails the scan until the regex is widened.** The inbound-email route uses
  `withMailgunSignature`, not `withWebhookSecret`; `authorized-mutations.test.ts` required generalizing
  the prefix `mustMatch` to `/with(?:WebhookSecret|MailgunSignature)\s*\(/`. If you add a third webhook
  auth mechanism, widen it again (the exemption is enforced, not prose).
- **World-list `created_at` is typed `string` (schema `Generated<string>`) but reads back a `Date` on
  real pg** (the webhooks.ts precedent). `r.created_at instanceof Date` is a TS error because
  the static type is `string`; use a local `iso(value: unknown)` helper so the runtime `Date` from real
  Postgres normalizes without a type error.
- **A note created by inbound email must audit for the RESOLVED org, not the signed-in viewpoint**
  (static twin). The twin's `logAudit` hardcodes the active tenant/org + signed-in persona;
  `composeInbound` can't reuse it because an inbound note lands in whatever org the address names (often
  not the one you're viewing) and is attributed to the SENDER. It writes the audit row with explicit
  `seedOrg.tenantSlug`/`seedOrg.slug` + the matched persona id instead — matching the server intake.
- **`next-intl` dynamic message keys need a cast.** ``t(`inboundStatus_${status}`)`` where
  `status` is a runtime string won't typecheck against next-intl's literal key union; cast to one known
  key (`as 'inboundStatus_handled'`). All four `inboundStatus_*` keys exist in both locales (the
  messages-parity test enforces identity), so the runtime lookup is always present.
- **A fake-world display constant that looks like a deployment param isn't one.**
  `DEMO_INBOUND_DOMAIN` (`packages/keel/src/core/inbound-email.ts`) is the address domain
  Backstage's "compose inbound" and the static twin build under — it stays in
  `packages/keel/src/core`, not `config/params.ts`, because
  it's simulated-world display data, not a deployment parameter (the real inbound domain is
  `config/params.ts`'s `mailgun.domain`, and the real webhook only ever parses the domain a message
  arrives on). Don't move it to `config/params.ts` if you go looking for it there.
- **knip flags unused exported TYPES, not just values.** `GateScope`/`GateBehavior` in
  `packages/keel/src/core/gates.ts` were referenced only internally (by the `Gate`/`PendingGate`
  interfaces), which compiles fine under `tsc --noEmit` but trips knip's "Unused exported types". They're
  the gate seam's
  public vocabulary, so the fix was to genuinely CONSUME them rather than drop the export or add a knip
  ignore: `gatesForAgreements` annotates `const scope: GateScope` and `const behavior: GateBehavior`.
  `PendingGate` was NOT flagged — knip counts a type used as a function return type as consumed.
- **Mantine `Alert` needs `closeButtonLabel` to stay axe-clean.** The advisory-agreement
  banner uses `withCloseButton`; without a label the close button has no accessible name, which the
  a11y sweep (demo-org personas see this banner) would flag as `button-name`. `closeButtonLabel={t(...)}`
  (a real Mantine `Alert` prop) fixes it — the demo-banner has no close button so this was new here.
- **A gate must not create a redirect loop; render the interstitial IN the layout, don't redirect.**
  Early temptation is to `redirect('/agreements')` from the protected layout for a pending
  gate — but the resolution route would itself be under `(protected)`, re-trigger the gate, and loop.
  The layout instead renders the interstitial IN PLACE (children ↔ interstitial swap), and the accept
  POST lives under `/api` (outside the layout) + reloads. signin/accept-invite are outside `(protected)`
  already. Net: no route needs allowlisting in v1 and no loop can form. If a future rider DOES resolve
  on its own route (e-sign), that route must live outside `(protected)` or be explicitly allowlisted.
- **A brand-new invited persona would hit a block-all gate — clickwrap-on-join is the fix.**
  Pre-accepting SEED personas keeps their sign-ins green, but a dynamically-created invited persona
  (accept-invite specs, real AND static) has no seeded acceptance and lands in tenant alpha, so the
  block-all ToS would replace the dashboard the specs assert on. Recording acceptance of current
  agreements at invite-accept time (both hosts) keeps those specs green without editing them and is
  product-honest. Watch for this whenever a new persona can be born into a gated tenant.
- **Inexplicable mass e2e failures? Check who owns port 3000 before debugging anything.** Playwright's
  webServer reuses an existing server on :3000 in dev, so a FOREIGN dev server squatting the port (e.g.
  another repo's `next dev` left behind by a different session) makes the whole suite run against the
  wrong app: `toBeVisible` failures on pages that "obviously" render, partial passes, and
  `ERR_CONNECTION_REFUSED` phases while the foreign server recompiles — none of it reproducible once
  the port is free. Diagnostic: `lsof -nP -iTCP:3000 -sTCP:LISTEN` (a `next-server` version that isn't
  this repo's is the tell); kill it and rerun. Observed 2026-07-23 during the round-2 completion pass —
  two full verify runs burned on it.
- **A framework migration that ALTERs an app table breaks when the app table is renumbered later.**
  Moving `notes` to app migration `1001` (from `0002`) surfaced that `0003_organizations` did
  `ALTER TABLE notes ADD org_id` — a framework migration reaching into what is now an app table that
  runs LATER (1001 > 3), so migrate-to-latest failed with `relation "notes" does not exist` and cascaded
  into "relation tenants does not exist" across every DB test. Fix: the `org_id` column moved into
  `1001_notes`'s own `createTable` (notes now runs after `organizations`). Lesson: after renumbering a
  migration, grep the OTHER migrations for `ALTER TABLE <that table>` — the numbering convention (framework
  0001–0999, app ≥1001) only holds if app tables reference framework tables and never vice versa.
- **Wipe `.data` after any migration rename/renumber.** The persisted local pglite dev DB records applied
  migration NAMES; renaming `0002_notes`→`1001_notes` makes Kysely see a previously-applied migration that
  no longer exists (corrupt-history error). `rm -rf .data` before re-running `pnpm verify`/`test:contract`.
  Safe only pre-cutover (no real data yet).
- **The eslint merge trap struck again for the framework/app fence (PR 1a).** `no-restricted-imports` and
  `no-restricted-syntax` REPLACE (not merge) per file-match, so the fence had to re-list `vendorSdkPattern`
  in every framework block that adds `appCodePattern`, adapters needed their OWN block (appCode only, since
  they legitimately import vendor SDKs), and the app/component `no-restricted-syntax` blocks had to re-list
  `getDbSelector`/`processEnvSelector` when layering on the new `a11yLiteralSelector` (with a stories/tests
  carve-out expressed as `ignores`). Shared const selectors keep the duplication honest.
- **knip entry added: `src/app-config/db/migrations/*.ts`** (`knip.json`, PR 1a). Mirrors the existing
  `src/db/migrations/*.ts` entry — migration files export `up`/`down` consumed only via `import * as m`
  namespace through the registry index, which knip can't trace to individual members, so each migrations
  dir is declared an entry point. Narrowest justified addition; no broad ignores.
- **`vi.mock()` paths are module specifiers too (PR 2).** The package move's import rewrite covered
  `import`/`export … from`/`import()`/`require()` and left `vi.mock('@/adapters')` alone — 31 test files
  went green on typecheck and then failed at runtime with `server-only`'s "cannot be imported from a
  Client Component" (the un-rewritten path resolved to a DIFFERENT module id than the one under test, so
  the mock silently didn't apply and the real adapter barrel loaded). Any future path surgery must sweep
  `vi.mock`/`vi.doMock`/`vi.importActual` as well as import statements.
- **The framework package reaches out of its own tree in exactly two places (PR 2).**
  `packages/keel/src/{core/webhook-signing,service-auth/verify,adapters/fake/{auth,backstage}}.ts`
  import the repo-root `config/app.ts` (host identity, ADR: repo scaffold stays top-level), and
  `db/rls-pglite.test.ts` imports `tests/rls/proofs.ts` (the engine-agnostic proof suite the contract test
  also runs). Both are relative escapes (`../../../../…`) — deliberate and documented rather than
  papered over with an alias: at publish time they become a config injection point and a package-internal
  test helper respectively.
- **Panda's `include` must list the package (PR 2).** `panda.config.ts` globs source files to extract
  styles; a tree it doesn't list is invisible. Nothing broke this time (the components use Mantine, not
  Panda's `css()`), which is exactly why it would have been a silent trap later.
- **next-intl's plugin only auto-discovers `./src/i18n/request.ts` (PR 2).** With the request config
  inside the package, `createNextIntlPlugin()` must be given the path explicitly
  (`createNextIntlPlugin('./packages/keel/src/i18n/request.ts')`) or the app boots with no messages.
- **A split message catalog needs merging at EVERY load site (PR 2)** — the next-intl request config, the
  static demo shell (`src/demo-static/main.tsx`), and Ladle's global provider (`.ladle/components.tsx`).
  Miss one and that surface renders raw keys for half the app; the parity/partition tests only cover the
  catalogs themselves, not the wiring, so the e2e + static-demo runs are what catch it.
- **knip config for the package: `{ "project": ["src/**"] }` and nothing else (PR 2).** Entries for
  `src/db/migrations/*.ts`, `src/adapters/real/migrate-handler.ts` and `src/i18n/request.ts` were all
  reported as redundant — the package's wildcard `exports` map already makes every module an entry. That
  same wildcard is why knip cannot see dead code inside the package; see the ADR-0012 addendum.
- **Actor copy is app content living in a framework namespace (PR 2, known wrinkle).** Actors register
  through the seam (`src/app-config/actors.ts`) but their `titleKey`/`descriptionKey` resolve inside the
  framework's `backstage` namespace, so adding an actor means editing the FRAMEWORK catalog
  (`packages/keel/src/i18n/messages/*.json`) — the one place the catalog split didn't cleanly
  separate ownership. Left alone deliberately in the mechanical move; fixing it means either an
  app-owned actor namespace resolved by full key path, or seam-supplied label lookups.
- **A `dependencies` link between Playwright projects orders them; it does not serialize either one**
  (2026-07-30, `refactor/rename-framework-to-keel`). The `destructive` e2e project exists because its
  specs mutate the shared world under `.data`, and `dependencies: ['chromium']` correctly stops them
  racing the main suite. What it does not do is stop the eight destructive specs racing EACH OTHER —
  `fullyParallel` still applies within the project, and `test.describe.configure({ mode: 'serial' })`
  only orders the file it appears in. Every one of those specs resets scenes, clears mail, toggles
  webhook failures or jumps the world clock, so one spec's "reset world" can pull the floor out from
  under another spec's signed-in page — which surfaces as a bare navigation timeout with nothing in the
  logs to connect it to its cause. **This was invisible locally for the life of the repo** because
  `workers: process.env.CI ? undefined : 1` serializes everything on a laptop; it only appears on CI
  runners, intermittently, so it reads as flake. Playwright has no per-project worker count, so the fix
  is two passes in `test:e2e` with the destructive one pinned to `--workers=1 --no-deps`. The general
  lesson: **a config knob that makes a suite reliable locally can also make a real concurrency bug
  unreachable locally** — when local and CI differ on parallelism, the difference is a place bugs live.
- **A package that reaches out of its own tree only works while it has one consumer** (2026-07-30,
  `refactor/apps-restructure`). ADR-0012 knowingly shipped two relative escapes from
  `packages/keel/src` to the repo root and called them accepted warts. They were accepted for a good
  reason — there was exactly one host, so the escape was invisible — but that is also what made them
  invisible: nothing in the build could distinguish "the framework legitimately needs this" from "the
  framework is coupled to this particular app". The lint fence bans the app's `@/*` alias inside the
  package, which is why the escapes were written as `../../../../config/app` in the first place; a path
  that climbs out of a package is the shape a fence expressed in aliases cannot see. If you add a fence,
  ban the relative escape too, or you have only moved the coupling somewhere quieter.
- **The shared RLS proof suite was coupled to the demo app, so deleting the demo broke the framework's
  own tenancy proof** (2026-07-30, same branch). `tests/rls/proofs.ts` asserted on `notes`,
  `org_requests` and `artifacts`. That is the exact operation an adopter performs on day one, and it
  would have taken out `pnpm test:contract` — the anti-drift suite — with no obvious connection between
  cause and symptom. Worth generalizing: **anything the template tells an adopter to delete must not be
  load-bearing for anything the template tells them to keep.** The negative controls are the subtle part
  — the proof that isolation assertions are not passing vacuously lived only on an app table, so a naive
  split would have left the framework half unable to prove its own assertions meant anything.
- **`includeEntryExports` is the knob when a package's `exports` map blinds knip** (2026-07-30, same
  branch). A wildcard `exports` map makes every module an entry point, and knip does not report unused
  exports on entry files — so the dead-code gate silently stopped covering the whole framework when it
  became a package. Narrowing `exports` is the intuitive fix and is useless here (136 of 141 modules are
  genuinely imported from outside). Pair `includeEntryExports: true` with
  `ignoreExportsUsedInFile: { interface: true, type: true }` so public vocabulary a module also uses
  internally stops being a false positive while functions stay fully checked. This supersedes the
  earlier note in this file claiming the framework reaches out of its own tree in exactly two places —
  it now reaches out in none.
- **A squash merge of a base branch breaks every PR stacked on it, and the symptom is NO CI rather than a
  red X** (2026-07-30, `refactor/rename-framework-to-keel`). Squash-merging a PR rewrites its commits into
  one new commit on `main`, so a branch stacked on the original commits now carries changes that also
  exist on main under a different SHA. GitHub marks the stacked PR `mergeStateStatus: DIRTY`, and — this
  is the part that wastes the time — **it then cannot compute a merge commit, so the `pull_request`
  workflow never runs at all.** `gh pr checks` says "no checks reported", the checks tab is empty, and it
  reads as a broken workflow or a GitHub outage. `gh pr view --json mergeStateStatus` is the one-command
  diagnosis; `git rebase --onto origin/main <old-base-tip> <branch>` is the fix, dropping the
  now-duplicated commits. If you stack PRs here, rebase each one immediately after its base merges rather
  than waiting for CI to tell you — it won't.
- **Backstage Cast restores where a person last was, so an e2e helper must not assume where it lands**
  (2026-07-31, `refactor/extract-demo-world`). `castTo` in the notifications destructive spec waited for
  `/en/(dashboard|org)`, but the same test navigates Ada to `/en/profile` before casting away — so
  casting back legitimately restores profile. Whether the assertion held depended on whether the
  continuity write had landed before the cast, which is exactly the kind of race that reads as flake:
  intermittent in CI, green on a laptop, and it survived several PRs before failing three retries in a
  row. The helper now accepts any protected route, because what it actually needs to know is that the
  switch completed on a signed-in page — the nav click immediately after is what reaches the dashboard.
  **Continuity restore is a feature; tests that switch persona must treat the landing route as
  unknown.**
- **Narrowing a duplication-gate glob can FAIL the gate without any new duplication** (2026-07-31,
  `refactor/apps-tree`). Moving the app to `apps/showcase` meant rewriting `.jscpd.json`'s pattern, and
  the obvious rewrite — `src/**` → `apps/*/src/**` — dropped `packages/keel/src` out of scope. No code
  changed, no clone was added, and jscpd went from passing to **2.38% against a 2% threshold**, because
  a ratio's denominator matters as much as its numerator: keel's ~17k clean lines had been diluting the
  app's duplication. The scope that means what the gate is supposed to mean is all first-party source,
  `{apps/*/src,packages/*/src}/**` — 1.21%, green. Generalizable: **when a percentage-based gate changes
  verdict during a pure move, check what left the denominator before believing the number.** The same
  trap applies to coverage thresholds.
- **A tool plugin can be inherited from the root workspace and silently deactivate when a dependency
  moves** (2026-07-31, same branch). Moving `@ladle/react` from the root `package.json` into
  `apps/showcase` deactivated knip's Ladle plugin for `packages/keel`, which had been inheriting it — so
  keel's 11 story exports became "unused" the moment the dependency moved, with nothing in the diff to
  suggest why. Fixed by declaring what the stories are on keel's workspace
  (`"ladle": { "entry": ["src/**/*.stories.tsx"] }`) rather than ignoring them. Related pre-existing
  defect found while chasing it: `pnpm ladle` has not shown keel's stories since the ADR-0012 extraction,
  because Ladle's default glob is cwd-relative — see `.claude/future-tasks/`.
- **Next's standalone output nests under the app path in a monorepo** (2026-07-31, same branch).
  `server.js` is no longer at `.next/standalone/server.js` but at
  `.next/standalone/apps/<app>/server.js`, so any script that hard-codes the flat path breaks the moment
  the app stops being at the repo root. `scripts/serve-standalone.mjs` now discovers it. The deploy zip
  has the same shape — `docs/runbooks/deploy.md` carries the caveat.
- **A gate that reads the filesystem must be independent of build state** (2026-07-31,
  `refactor/apps-tree`). The doc-path guard checked `apps/showcase/dist-demo/index.html` — a legitimate
  citation, since that single file IS the artifact you hand a stakeholder — and passed locally, where a
  build had produced it, then failed on CI's clean checkout. The gate's verdict depended on whether
  someone had recently run `pnpm build:demo-static`, which makes it worse than no gate: it fails for a
  reason unrelated to the change under review. It now skips any path with a build-output segment
  (`dist-demo`, `.next`, `coverage`, `playwright-report`, `test-results`, `node_modules`, `.data`).
  Verified all three ways — green with the output present, green with it absent, still red on a genuinely
  broken path.
- **A bare-specifier alias can only ever name ONE app, and every tool that resolves it inherits that
  choice** (2026-07-31, `feat/starter-app`). `@app-config/*` is the seam the framework resolves app
  vocabulary through, and it was defined once in the root `tsconfig.json`, once in `vitest.config.ts`
  and once in `vitest.contract.config.ts` — all three pointing at `apps/showcase`. Adding
  `apps/starter` did not break any of them; it made them silently wrong, because keel's tests kept
  resolving the showcase's registrations no matter which app was nominally under test. The fix is
  per-app scoping wherever the alias appears: `vitest.config.ts` became three projects (`showcase`,
  `starter`, `repo`) each with its own alias set, and the app tsconfigs already had their own. Two
  tools cannot be scoped this way and are worth knowing about: **knip** resolves the alias from the
  root tsconfig, so `apps/starter`'s seam modules read as unreferenced files and had to be declared
  `entry` (`src/app-config/**/*.ts`, `src/seed/*.ts`) — that is the narrowest accurate description,
  since those modules exist to be imported by the framework across an edge knip cannot see, but it does
  put the starter's seam outside the dead-code gate. And **the contract runner** cannot be split at
  all without a second database: two apps share framework migrations 0001–0999 but diverge from 1001,
  so running the second app's `migrateToLatest` over the first's database makes Kysely report corrupted
  migrations. `apps/starter` therefore proves its RLS on pglite only, through the same composed runner.
- **The framework's own scheduled-work example queried an app table** (2026-07-31, same branch).
  `keel/jobs/digest-email.ts` read `.selectFrom('notes')` — a showcase table — so the framework did not
  compile against a second app at all. The static twin had had the seam for this since the world moved
  into the package (`DemoWorldOptions.digestBodies`); only the server handler had been left reading the
  demo's schema directly. The lesson is narrower than "check for app names": the twin and the server
  path are two implementations of one behaviour, and when only ONE of them has a seam, the other is the
  one that is wrong. Same shape, second instance: `notification-prefs-section.tsx` held a
  `Record<NotificationKind, string>` label map, a type that by construction includes app-registered
  kinds, and it had grown a hard-coded `'org_request.received'`. A literal keyed by a composed union is
  always a leak waiting to be found; it is now derived by the convention it already followed.
- **A second app costs ~13 duplicated glue files and the DRY gate noticed** (2026-07-31, same branch).
  jscpd went from ~1.7% to **1.91% against a threshold of 2** when `apps/starter` landed. Every clone
  pair is framework glue that Next.js requires to live in the app's `src/app` tree — the locale and
  protected layouts, the sign-in picker glue, the header glue, `api/auth/{dev-signin,org,signout}`,
  `api/respond.ts` — plus the RLS boilerplate the docs tell you to copy from `1001_notes.ts`. Nothing
  was weakened to make it pass, but a third app breaks this gate. The fix when that happens is to
  promote the framework's route glue into keel as re-exportable handlers (`export { POST } from
'keel/routes/auth/dev-signin'`), not to raise the threshold.
- **A package `exports` map enforces nothing when the repo aliases the package to source** (2026-07-31,
  `refactor/keel-public-surface`). `keel` resolves through aliases in `tsconfig.json`, both app
  tsconfigs, `vitest.config.ts`, `vitest.contract.config.ts` and each `vite.demo.config.ts` — and an
  alias bypasses Node's `exports` resolution completely. So narrowing the map from its wildcard to 120
  explicit subpaths changed no resolution at all: `pnpm typecheck` and `pnpm build` cannot tell the
  difference, which is exactly why the wildcard survived four addenda claiming the map "makes the public
  surface real". The enforcement is a local ESLint rule (`keel/public-surface` in `eslint.config.mjs`)
  that READS the map, so the manifest stays the single source of truth and there is no second list to
  drift. Generalizable: **whenever a manifest and a resolver disagree about who is in charge, the
  manifest is documentation** — check which one your build actually consults before trusting a boundary.
- **Measure a public surface by following dynamic imports, or you will misclassify** (2026-07-31, same
  branch). A static `import … from` scan said no app touched `adapters/real/*`, which made the whole
  directory look registry-internal. Three of its modules are React client components that app routes
  reach by `await import('keel/adapters/real/sign-in-form')` — they CANNOT come through
  `adapters/index`, which is `server-only`. Making the directory internal on the static reading would
  have broken real-mode sign-in with a boundary violation nobody's typecheck would catch (the alias
  resolves it anyway). The same sweep has to cover `vi.mock()` specifiers, which resolve exactly like
  imports; the fence rule checks all four forms for the same reason.
- **Narrowing the entry points is what gives knip dead-CHAIN detection** (2026-07-31, same branch). With
  every module an entry, two orphan internals where A imports B report only A's unused export — B looks
  used (by A) and is itself an entry, so it is never named. With the 29 internals no longer entries,
  both are reported as unused files. Also worth knowing: knip honours a `@public` JSDoc tag, which
  replaced the file-level `ignore` for the CDK migrator's Lambda handler — a symbol-level annotation at
  the point of truth keeps the rest of that file inside the gate, which a file glob cannot do.
- **`infra/` is outside every gate, so its paths rot silently** (2026-07-31, same branch).
  `infra/stack.ts` had bundled the migrator Lambda from `../src/adapters/real/migrate-handler.ts` ever
  since the framework moved to `packages/keel` — a path that has not existed for a week. The root
  `tsconfig.json` excludes `infra`, `pnpm typecheck` never compiles it, and CDK synth is not in
  `pnpm verify`, so nothing looked. If you move framework files, grep `infra/` by hand.
- **A symlinked working directory gives Next two module instances, and the symptom names the wrong
  thing** (2026-07-31, `feat/init-app`). The adoption acceptance test copies the repo somewhere and runs
  `pnpm verify` in the copy. Put that copy under `/tmp` on macOS — which is a symlink to `/private/tmp` —
  and `pnpm test:e2e` fails deterministically with `` `cookies` was called outside a request scope ``
  from the fake auth adapter, 9 of 10 auth-flow tests down, the run taking 9 minutes instead of 35
  seconds. Next resolves modules under both spellings of the path, so the request handler and the adapter
  hold different instances of `next/headers`, and `cookies()` reads an AsyncLocalStorage context
  belonging to the other one. **The error names the adapter, which is innocent.** Ruled out in order —
  the change under test (an unmodified clone reproduces), a stale `.next` (a cold worktree passes in
  35s), the Node version (identical on the pinned 24.18.0 and on 24.12.0), duplicate `next` copies (same
  `.pnpm` hash) — before the location itself turned out to be the variable: the same clone fails under
  `/tmp` and passes under `~/dev`. Linux CI never sees it. Generalizable: **when a bug appears only
  outside your usual checkout, suspect the PATH before the code**, and when an AsyncLocalStorage-backed
  API says "outside a request scope", look for two copies of the module in the graph.
- **Renaming a migration is still the trap the notes said it was, and `.data` is still the fix**
  (2026-07-31, `feat/support-desk`). `1001_notes` → `1001_tickets`, `1002_org_requests` →
  `1002_escalations`, `1003_artifacts` → `1003_attachments`: Kysely keys applied migrations by NAME, so
  after a rename it sees three unapplied migrations next to three orphaned records and re-runs them
  against tables that already exist. Wipe `apps/showcase/.data` before the first boot, and run
  `pnpm test:contract` yourself — it is not in `pnpm verify`, and it is the only thing that runs the RLS
  proofs against real Postgres.
- **A blanket `s/request/escalation/` across the e2e suite renames Playwright's own API** (2026-07-31,
  same branch). `page.request`, `context.request` and the `{ request }` fixture all became
  `page.escalation`, and the failure surfaced 40 lines later as `Property 'escalation' does not exist
on type 'Page'`. The house rule already says a codemod is verified by grepping for the old token, not
  by the diff looking right; the corollary this run added is to **write down the words the codemod must
  NOT touch before running it** — `request` was a domain word AND a framework API in the same files.
- **Mantine's `light` badge variant fails WCAG AA for yellow and green** (2026-07-31, same branch). A
  status badge coloured by ticket state (`open`/`pending`/`resolved` → blue/yellow/green,
  `variant="light"`) sailed through review and then failed the axe sweep on nine pages at once, because
  `--mantine-color-yellow-light-color` on `--mantine-color-yellow-light` is around 3:1. The fix was not
  a different shade: the status was already spelled out in the picker beside the row, so the badge was
  redundant decoration carrying a contrast bug. **Check a colour-coded badge against the axe sweep
  before deciding it is worth having** — and prefer text where the same fact is already on screen.
- **A seeded world changes what "the seed baseline" means, and old tests assert the old one**
  (2026-07-31, same branch). Once the seeder sends one email, three specs that asserted `mail-empty`
  after a Backstage reset were asserting the ABSENCE of a feature. They now assert the baseline exactly
  (one message, and not the one the test sent). Generalizable: when you give a demo world an opening
  state, grep the suite for empty-state assertions before running it — they are the tests most likely
  to be quietly measuring "nothing has happened yet" rather than anything you meant.
- **A demo driver that swallows a missing element cannot be a gate** (2026-07-31, `feat/plays`). The
  ghost-cursor engine this repo ported kept a tour alive by ignoring any selector that did not resolve,
  which is right for a viewer (being stranded mid-story is worse than an awkward finish) and useless for
  CI. The port keeps the behaviour and adds a record: every unresolved target becomes a `PlayMiss`,
  shown in the narration bar as it happens and totalled in an end-of-run report the e2e asserts is zero.
  "The play finished" is not evidence; "the play finished having found everything" is.
- **A play is an e2e walkthrough you can also show to people** (2026-07-31, same branch). The showcase's
  play signs in, files an inbound email, assigns the ticket it became, holds the world, watches an
  autonomous actor finish a job, registers a webhook and accepts an escalation — sixteen steps that a
  hand-written spec would have taken as long to write and nobody would ever have watched. Wiring it into
  `pnpm e2e:demo-static` cost one spec that iterates the registry, so a new play needs no test at all.
  It runs in ~11 seconds at rehearsal speed, versus ~5 minutes at presentation speed.
- **Mantine dropdowns close on FOCUS, not on a scripted click** (2026-07-31, same branch). `el.click()`
  dispatches a click and nothing else, so a Mantine combobox left open stayed open when the driver
  clicked another field, and the next step's cursor had to press a button underneath a floating option
  list. The fix was ordering, not machinery: pick the option first, then `type` into the next field —
  the driver's type action calls `focus()`, and the focus change is what closes it. Generalizable to any
  scripted UI driving: **a synthetic click is not a user's click**; if a component reacts to
  mousedown/focus, script the action that really produces one.
- **A pnpm workspace package with no `dependencies` still works — by accident** (2026-07-31, commit-range
  review of `10133fbe..HEAD`). `packages/keel` shipped a 120-subpath `exports` map and a lint rule
  enforcing it, but declared **zero** dependencies while importing 22 external packages. It resolved
  because Node walks up to the workspace root's `node_modules`, which happens to declare them all — so
  the _root_ manifest was silently acting as keel's manifest, pnpm's isolation did not apply to the one
  package that most needed it, and nothing (knip included) could see the gap: a workspace that declares
  nothing has nothing to report as unused. Declaring them fixed it, with one trap below.
- **Declaring a framework package's deps can FORK the singleton it shares with the app** (same review).
  Adding `next-intl` to `packages/keel` as a plain dependency gave keel its own `.pnpm` copy with a
  different peer hash from the apps' — two module instances of a **React-context** library in one bundle,
  which is `NextIntlClientProvider` in one instance and `useTranslations` in the other, i.e. the exact
  failure mode `.claude/future-tasks/resolved/adoption-probe-not-under-tmp.md` documents for `next`. Two things
  fixed it, and both were needed: (1) the host-owned singletons (`react`, `next`, `next-intl`,
  `@mantine/*`) belong in **`peerDependencies`**, not `dependencies`, so the consumer's copy is the one
  that gets linked; (2) keel had to declare `typescript` as a devDependency, because it is an OPTIONAL
  PEER of `next-intl` and its absence from keel's graph alone was enough to change the peer hash. The
  check that actually settles it is not "does it build" — it is comparing `readlink -f` of
  `packages/keel/node_modules/<pkg>` against `apps/<app>/node_modules/<pkg>`; equal realpath, one
  instance. Run it after ANY dependency change to a package the apps also depend on.
- **Recorded paths do not survive the directory rename they describe** (same review). `scripts/init-app.ts`
  collected every file it wrote into a `touched` set, renamed `apps/<old>` → `apps/<new>` as its last act,
  then ran prettier over `touched` — five paths that no longer existed. Prettier reported each one and
  exited 2, so the headline adoption command ended every run with "prettier exited non-zero" while the
  app's own rewritten files went unformatted: the precise outcome the formatting pass was added to
  prevent. Generalizable: **a post-pass over a recorded file list must be re-based whenever anything
  moves under it**, or run before the move.
- **A lint fence is only as wide as its glob, and the framework extraction moved code out from under one**
  (same review). `react/jsx-no-literals` covered `packages/keel/src/components/**`; the extraction then
  gave keel 640 lines of user-visible `demo-static/` UI that no glob matched. Widening it to both sides'
  `demo-static/**` immediately found a hard-coded `'static demo'` badge that had been rendering English
  into the Spanish demo. When a restructure moves code, re-derive which fences still reach it — the
  fences do not follow the code.
- **The real auth adapter returned a membership id where every caller expects a user id, and only
  real Clerk could show it** (2026-07-31, `fix/full-code-review-findings`). `Membership.id` is
  documented as sharing `AuthUser.id`'s namespace — notify exclusion, notification recipients, and
  assignee persistence all compare the two — but `realAuth.listMembers` returned Clerk's membership
  resource id (`orgmem_…`) instead of the member's user id. The fake adapter's persona ids already
  live in one namespace, so every test and demo walk compared equal by accident; the divergence was
  invisible until a real Clerk org was in the loop. Fixed by reading `publicUserData.userId`. **A
  port's doc comment is a claim about every adapter, not just the one you're staring at** — when a
  fake and a real adapter can only diverge on a field the fake happens to make agree with itself,
  the port contract needs a fixture or a contract-test assertion, not just a comment; none exists
  for this one yet (see the `auth-dev` cutover row).
- **A `useState` setter inside a `useCallback` still closes over the render it was created in**
  (2026-07-31, same branch). The plays engine's `end()` read `misses` from the hook's own closure to
  build the run report, but `addMiss` (called from the advance script, not from a render) could add a
  miss on the play's own last step, after `end()`'s closure had already formed — the CI gate that
  asserts the report is empty was reading a report that dropped exactly the miss it existed to catch.
  Mirroring the list in a `useRef` alongside the `useState` (write both, read the ref) fixed it.
  Generalizable: a value a CI gate depends on should be read from something that cannot go stale
  between the write and the read, not from whichever closure happens to be convenient.
- **Pagination is a framework invariant; the table around it is not** (2026-07-31,
  `feat/keyset-pagination`). The capability matrix put a generic list/table kit at the top by demand
  (16/19), and the obvious move was to ship one in keel. It was the wrong move, and working out WHY
  produced a rule the repo was missing: the two shipping tests (universality, new-class) govern vendor
  code, and nothing governed components. The rule that fell out — **does this component encode a
  framework invariant, or is it generic presentation?** — is now a third test in
  `docs/development-approach.md`. It sends the grid to `docs/recipes/list-kit.md` (ADR-0005 already
  named Mantine as the only component library, so a keel `<DataTable>` would be a second source of
  generic components), and it keeps the one part that is genuinely an invariant: a paginated READ of a
  tenant-scoped table, where the cursor is client input and page seven must be scoped exactly like page
  one. Applied retroactively the test validates every screen keel ships without needing an exception,
  which is the reason to trust it rather than merely to like it.
- **The cursor was designed so that "it cannot widen a scope" is structural, not vigilant** (2026-07-31,
  same branch). Two choices do the work. The cursor's grammar carries a POSITION and nothing else —
  `(timestamp, id)`, no tenant, no org, no table — so there is no field with which to name a scope. And
  `keysetPage` opens the `withTenant` transaction itself and re-runs the caller's whole `build` callback
  (org filter included) on every page, so the cursor is only ever an extra AND on an already-scoped
  query, and a conjunct can only remove rows. The classic pagination hole — page one built from the
  session, page two built from the cursor — is not defended against here; it is unrepresentable, because
  there is no second query to write. That is the difference worth copying to the next primitive that
  takes client input.
- **Deliberately breaking a new gate found that one of its four failure modes was invisible on pglite**
  (2026-07-31, same branch). Four sabotage runs against the RLS suites: drop the id tiebreak, mint the
  cursor at millisecond precision, apply the caller's scope only on page one, and let page two escape
  `withTenant`. Three failed immediately. The precision one PASSED on pglite — because pglite's `now()`
  is millisecond-precise while real Postgres's is microsecond-precise, so the fake could not express the
  bug the real engine has. The proof rows were changed to carry an explicit microsecond `created_at`
  instead of relying on `now()`, and the sabotage then failed on both engines. Generalizable: a proof
  that leans on engine DEFAULTS holds the fake and the real thing to different standards, which is the
  one thing the contract suite exists to prevent — and only the deliberate failure run would ever have
  shown it.
- **A `timestamptz` cursor must be rendered by the database, never by a JS `Date`** (2026-07-31, same
  branch). `timestamptz` keeps microseconds; the `Date` every driver hands back keeps milliseconds. Mint
  the cursor from that `Date` and the next page asks for `created_at < …123` while the rows all say
  `…123456`. The rows written inside that millisecond are silently skipped — and since one INSERT is one
  transaction and `now()` is transaction-start time, a bulk-written batch shares ONE timestamp, so page
  two comes back permanently empty. The pager therefore selects `to_char(created_at at time zone 'UTC',
'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` alongside the row and puts THAT string in the cursor. The `at time
zone 'UTC'` is not decoration: pglite's session TimeZone is not UTC, so a bare `to_char` would render
  a different wall clock than the same code does on a server set to UTC.
- **A seed CORPUS change needs the same `.data` wipe a migration change does** (2026-07-31,
  `feat/keyset-pagination`). `appSeedRows` guards the whole corpus with one check — "any ticket at all
  means this world has already been seeded" — which is exactly right for idempotent boots and world
  resets, and means new seed rows are INVISIBLE on an existing `apps/*/.data`. Adding six archive
  tickets and running `pnpm verify` therefore failed one e2e with an assertion about a ticket that the
  code creates and the local world did not have, which reads exactly like a pagination bug and is not
  one. CI never sees it (fresh checkout, fresh world), which is the worst shape for a local-only
  discrepancy. Wipe `apps/*/.data` after touching `packages/seed`, the same reflex the migration rule
  already asks for.
- **A squatting dev server makes your new feature look like it was never written** (2026-07-31,
  `feat/keyset-pagination`). Three `pnpm verify` runs failed on the new pagination specs with symptoms
  that read as real product bugs: page one returned the whole queue, and a malformed cursor returned 200. Both are exactly what the route did BEFORE this branch — because `reuseExistingServer: !CI`
  silently reused a `next dev` on :3000 belonging to ANOTHER worktree's agent session, so the suite was
  driving someone else's build of the app. The tell is in the log and is easy to miss: no `[WebServer]`
  startup lines means Playwright started nothing. The diagnostic that settles it in one step is to
  print the API response body — a field your branch added being ABSENT (not wrong, absent) proves it is
  not your code answering. Escape hatch: a throwaway Playwright config on another port with
  `reuseExistingServer: false`. It works for `tests/e2e` but NOT for two destructive specs
  (`plays.spec.ts`, `access-gates.spec.ts`) which hard-code `http://localhost:3000` instead of reading
  `use.baseURL`, so they must be run separately or the port must genuinely be free.
- **A stale `.next` survives a tree reshape and poisons `pnpm verify` locally** (2026-07-31,
  `feat/keyset-pagination`). `pnpm verify` failed with the starter's dev server refusing to boot —
  `Could not parse module '[project]/src/instrumentation.ts', file not found` — for a file the starter
  has never had. The reference lived in a `.next/dev/server/**` chunk built back when the tree had a
  different shape. `rm -rf apps/*/.next` fixed it. CI cannot hit this (it always checks out clean), which
  is exactly why it is worth writing down: it only bites a developer moving across a branch that changed
  the app layout, and the error names a file that does not exist and never did, so it reads as a missing
  source file rather than a cache. **When a build error names a path that was never in git, clear the
  build cache before believing it.**
- **When e2e failures read like product bugs, check who owns port 3000 first** (2026-07-31, same branch).
  Playwright's `reuseExistingServer` is `!process.env.CI`, so a `next dev` left running by ANOTHER
  worktree's session is silently adopted and the suite drives someone else's build — producing failures
  that look exactly like real defects (a paged endpoint returning the whole queue, a bad cursor returning
  200). **The tell is the absence of `[WebServer]` startup lines in the log**: a run that started its own
  server logs them, a run that adopted one does not. Two follow-ups worth doing: some destructive specs
  hard-code `http://localhost:3000` rather than reading Playwright's `baseURL`, which blocks the
  obvious escape hatch of running on an isolated port.
- **A base64 literal in a test reads to a secret scanner exactly like a committed credential**
  (2026-07-31, `feat/keyset-pagination`). The keyset proofs check that a crafted cursor cannot widen a
  scope, and one case was pasted as `MjAyNi0wMS0wMVQwMDowMDowMFp8JyBPUiAxPTEgLS0` — base64url of
  `2026-01-01T00:00:00Z|' OR 1=1 --`. gitleaks failed the branch on it, correctly: a high-entropy blob
  is a high-entropy blob, and nothing in the file distinguishes an attack fixture from an API key. The
  fix is not an allowlist — it is to **build the envelope from its readable payload**, which also makes
  the test say what it is testing instead of hiding it in an encoding. Note the encoder could not be
  reused: `encodeKeysetCursor` validates and rightly refuses to mint a hostile position, so the proof
  forges the envelope the way an attacker would. General rule: **an opaque literal in a test is a
  smell twice over** — the scanner cannot read it and neither can the next person.
- **`console.log(number)` is not a safe way to print a value another process will parse** (2026-07-31,
  `fix/e2e-port-isolation`). Package scripts now read their port from
  `node scripts/print-port.mjs <service>` via `$(...)`. It worked from a terminal and failed only under
  Playwright, with the maddening `error: option '-p, --port <port>' argument '3240' is invalid. '3240'
is not a non-negative number.` The value really was 3240 — plus `\e[33m` and `\e[39m` around it.
  Playwright injects **`FORCE_COLOR=1`** into every `webServer` process it spawns, and `console.log` of
  a NUMBER routes through `util.inspect`, which colourises numbers. Escape codes are invisible in a
  terminal AND in a log file, so every diagnostic said "3240" while `parseInt` saw `NaN`. **Print
  machine-read values with `process.stdout.write` of a string**; strings are never colourised. The
  general rule: if another process parses it, a human-readable printer is the wrong tool.
- **A config imported by `playwright.config.ts` must parse as CommonJS** (2026-07-31, same branch).
  `scripts/ports.mjs` originally used `import.meta.dirname` to find the checkout root. Playwright
  compiles the config and everything it imports to CJS, where `import.meta` is a **syntax error** — and
  because it fails at config-load time it takes the entire suite with it, before a single test runs.
  `__dirname` is equally unavailable on the ESM side, so shared tooling reached from a Playwright config
  can use neither: locate things from `process.cwd()` instead. The same constraint is why the CLI half
  lives in its own file (`print-port.mjs`) rather than behind an `import.meta`-based entry-point check.
- **The e2e suite's `workers: 1` was blamed on memory for months; it is actually a shared-world
  problem** (2026-07-31, same branch). The config said "the dev VM has 10GB RAM; parallel Chromium
  renderers get OOM-killed". Measured on a 10-core/64GB machine, where memory cannot bind, flakes still
  scaled monotonically with parallelism over the same 56 tests — 0 flaky at 1 worker, 1 at 2, 2 at 3, 2
  at 4 — and at 5 workers the world corrupted outright (`Unexpected non-whitespace character after JSON
at position 751` on an 821-byte `invites.json`: two non-atomic `writeFileSync` calls interleaving).
  Every worker drives ONE dev server holding ONE `.data`. The repeat offenders were the specs that write
  shared state, one of which is `tenancy.spec.ts` — **the same test this file already recorded as a
  recurring CI flake**, because CI runs the default worker count. Two lessons. First, **a plausible
  cause written into a comment outlives the evidence for it**: nobody re-tested the memory theory on a
  bigger machine, and it silently became the reason not to try. Second, **parallelism is only safe where
  the worlds are separate** — hence CI now shards across runners (separate machines, separate `.data`)
  rather than raising `workers` inside one. Full write-up and the fix order in
  `.claude/future-tasks/e2e-shared-world-blocks-parallelism.md`.
- **Next refuses a second `next dev` per project directory, whatever port you give it** (2026-07-31,
  `fix/e2e-world-isolation`). Local e2e sharding — one dev server and one `.data` per shard, which is
  the only safe way to parallelise this suite — was built and died immediately: `⨯ Another next dev
server is already running`, naming the PID of a sibling shard. The lock is per-DIRECTORY, kept under
  `.next/dev/`, so distinct ports and distinct `APP_DATA_DIR`s are not enough; all shards share one
  `.next`. Two ways past it, and the cheap-looking one is worse: a per-shard `distDir` separates the
  lock but makes every shard pay its own cold compile, whereas sharding against the PRODUCTION build
  (`E2E_BUILD=1`, `serve-standalone.mjs` — a plain `node server.js` with no dev lock at all) shares one
  build across every shard. Written up in `.claude/future-tasks/local-parallel-e2e.md`.
- **The standalone server writes its world INSIDE the build output, where `rm -rf .data` cannot see
  it** (2026-07-31, same branch). The fake adapters resolve `.data` from cwd, and
  `scripts/serve-standalone.mjs` runs `node server.js` with cwd set to the nested
  `.next/standalone/…/apps/<app>` directory — so the world landed there, survived every reset, and
  leaked state between runs. It cost two production-build e2e failures that read exactly like product
  bugs (a continuity test seeing a persona it had already switched; a held-job test seeing a previous
  run's job) before anyone looked at where the JSON actually was. The script now pins `APP_DATA_DIR` to
  the app's own `.data` unless the caller sets one. General shape of the lesson: **when a process's cwd
  is not where you think, every cwd-relative path silently moves with it** — and a reset that targets
  the visible copy then reports success while changing nothing.

## keel's test fixture app (2026-07-31, `feat/keel-test-fixture-app`)

- **Two narrow `knip.json` ignores, and why each is the narrowest form.** `packages/keel` now analyses
  `test-fixture/**` as well as `src/**`, which caught real dead code in the fixture (an unnecessary
  `appJobHandlers` export and four unused seed type re-exports — both fixed rather than silenced). Two
  things it cannot see the point of, so they are ignored by path:
  `test-fixture/api/**` (thirteen route files that are READ AS TEXT by
  `authorized-mutations.test.ts` and imported by nothing — declaring them entries would then have knip
  demand a consumer for each exported `POST`, since the workspace runs `includeEntryExports: true`) and
  `test-fixture/app-config/db/migrations/*.ts` (`up`/`down` are reached by Kysely through the composed
  registry object, the same reason the framework's own `src/db/migrations/0*.ts` is ignored). The
  showcase workspace also gained `scripts/**` to its `project`/`entry`, because `llm-record.ts` moved
  into the app; without it that file would be unanalysed and its imports would stop counting as usage.
- **`new URL('…', import.meta.url)` is not portable across vitest environments.** In the `happy-dom`
  environment the global `URL` is happy-dom's, and resolving a relative reference against a `file:`
  base does not produce a `file:` URL — `fileURLToPath` then throws `The URL must be of scheme file`,
  at module load, so the whole suite reports "0 test" rather than a failed assertion.
  `import.meta.url` itself IS a proper `file://` string there. Use
  `path.dirname(fileURLToPath(import.meta.url))` and `path.resolve` from it.
- **`exclude` in a tsconfig does not stop a file being compiled — an import does.** The root program
  excludes `apps`, yet `scripts/llm-record.ts`'s relative import of the showcase's `app-config` pulled
  that app's seam in and typechecked it against whatever `@app-config/*` the ROOT resolved. That was
  invisible while the root alias pointed at the same app; repointing it at the fixture surfaced ten
  errors in a file nobody thought was in the program. If a root-level script imports app code, it is
  app code — move it into the app.
- **Comments are safe in `tsconfig.json` here.** Prettier's JSON parser preserves them and `knip`
  reads JSONC, and `scripts/init-app.ts` edits that file with literal string replacement rather than
  `JSON.parse`/`stringify` (unlike `knip.json` and the `package.json`s, which it round-trips and where
  a comment WOULD be dropped). Verified with `prettier --check` before relying on it.
- **A framework STORY can leak app vocabulary past every fence.** `simulator.stories.tsx` passed
  `actor="bundle-analyzer"` to `ActorShell`, whose prop is typed to the seam's `ActorId`. No lint rule
  covers it, and each app's tsconfig EXCLUDES `packages/keel/src/**/*.stories.tsx`, so the only program
  that ever typechecked it was the root one — which happened to resolve the seam to the app that
  defined that id. It now uses a neutral placeholder with one documented cast, because no literal can
  be valid under a seam that registers no actors at all.

## Pre-publication review (2026-08-02)

_Lessons from the review passes run against the squashed publication artifact, before this repo
was public. They are here rather than thrown away because most of them are about how gates fail
quietly, which is not specific to publishing._

- **`.github/` is a blind spot no gate looked at, and it broke in the house failure mode.** Both issue
  forms shipped with `value:` directly on the `- type: markdown` body item instead of under
  `attributes:`. Valid YAML, invalid schema — so GitHub refuses to render the form and the entire
  structured issue funnel would have been dead on day one. This is the third instance of the same
  class here: the workflow that parsed fine but declared `runner.temp` in a job-level `env:` and ran
  zero jobs, and a valid-but-wrong doc citation. **A file's syntax being valid says nothing about the
  consumer accepting it, and the consumer for `.github/` is not in this repo.**
  `tests/docs/issue-forms.test.ts` now walks each form's `body:` items and fails any content key
  written at item level. It is deliberately a line walk, not a schema validation: adding a YAML parser
  or fetching SchemaStore would cost a dependency or the network, and `pnpm dev` stays hermetic. The
  test says so in its own doc comment — it catches the bug class it was written for and does not
  replace reading the rendered form once on the published repo.
- **A negative control built from a vendor's published example value can be allowlisted by the tool
  you are testing.** Planting AWS's published sample access key (`AKIAIOSFODNN7EX…`) to prove gitleaks works produced "no leaks found"
  — because gitleaks stopword-allowlists `EXAMPLE`. For a minute that read as "the secret scan is
  broken". Build controls from values that look real, not from documentation samples.
- **`tsx` transforms as CommonJS unless a `package.json` says otherwise, and top-level `await` then
  fails at transform time.** `scripts/init-app.ts:798` already carried the note and the `main()`
  wrapper; `apps/showcase/scripts/llm-record.ts` did not, so `pnpm llm:record` — the command the
  `llm-key` cutover row names as its own proof — died in esbuild before reaching its own friendly
  "ANTHROPIC_API_KEY is not set" message. Nothing covers it: `verify` never runs it, `tsc` does not
  care about top-level await, and knip sees a legitimate entry point. If a script is invoked by `tsx`
  from a CJS package, its work goes in `async function main()`.
- **An app-specific fact can hide in the framework catalog as a NUMBER.** keel's
  `simulator.snapshotsResetHint` promised a reset "back to the five seed people". The showcase seeds
  six, the starter two; only keel's own test fixture has five. The dedicated sweep that removed
  app-specific copy from the framework catalog (`resolved/app-kind-copy-in-framework-catalog.md`)
  missed it because a count does not look like a product name, and no gate can: `jsx-no-literals` sees
  a translated key and the en/es parity test only proves both catalogs are wrong identically. It also
  shipped inside `dist-demo/index.html` in both locales.
- **Extension-less coverage globs hand v8 non-source files.** `include: ['apps/*/src/**', …]` made
  every CI run of `test:coverage` print two esbuild parse-error stack traces from
  `src/adapters/README.md` and `src/ports/README.md` while still exiting 0 — noise that looks exactly
  like a real failure and trains people to skim past it. Bind the extension.

- **A raw control character in a source file makes git treat it as binary, and that hides the file
  from every text tool you audit with.** `keyset.test.ts` had a literal NUL where `\x00` was meant —
  one byte, inside a test asserting that a keyset cursor carrying a NUL is rejected. Consequences:
  `git diff` renders it as `Bin 12053 -> 12074 bytes, 0 insertions(+), 0 deletions(-)` so a reviewer
  gets no line diff and GitHub allows no inline comments on it, and — the sharp end — **`git grep`
  skips it entirely**. It was the only such file in the repo, and it silently sat outside four
  consecutive residue/token sweeps that all used `git grep` or `git ls-files | xargs grep`. A sweep
  is only as complete as the file list its tools will actually read. `git grep -I --name-only -e ''`
  against `git ls-files` names any file with this problem in one command; the fix was three
  characters, and the base64 fixture is byte-identical either way (`…YQBi`).
- **When you write a gate for one bug, enumerate how the consumer rejects the file — not just how it
  broke this time.** Round four's new `issue-forms` gate caught the defect that shipped and missed
  two others GitHub also rejects outright: a duplicate body-item `id` (the copy-paste mistake) and a
  missing top-level `name:`/`description:`. Neither needed the YAML parser or network the gate's own
  doc comment cites as its reason for stopping where it did — the stated limit was real but it had
  been drawn in the wrong place. It also hard-coded a 4-space attribute indent, so a perfectly valid
  2-space form would have failed with a misleading message. All four classes are now proved red then
  green, including a 2-space form proved to pass while still failing when broken.
- **A scaffold doc that says a file "needs no change" is a claim, and it can be false silently.**
  `/new-actor` said the page and `actor-host.tsx` are generic. Both hosts in fact select a driver by
  actor id (`actor === 'bundle-analyzer'` in the live app, the same ternary in the static twin), and
  an unregistered id falls through to the other actor's behavior rather than erroring — so a third
  actor added exactly as documented renders someone else's driver while typecheck, lint, knip and the
  whole unit suite stay green.
- **Fork-and-merge distribution has a precondition, and GitHub's "Use this template" button violates
  it.** ADR-0013 makes `git merge upstream/main` the entire update mechanism. A repo created from the
  template button (or a downloaded archive) has an unrelated root commit, so that merge dies with
  `fatal: refusing to merge unrelated histories` **even though the trees are byte-identical**.
  Reproduced both paths side by side: template exit 128, clone exit 0. This is why keel is published
  as an ordinary public repo and deliberately NOT marked as a GitHub template repository, and why the
  recovery (`--allow-unrelated-histories`, once) is written down where an adopter will find it.
- **A `CONTRIBUTING.md` can be locally accurate and still point contributors at rejected work.** Ours
  gave an unconditional four-step how-to for adding a vendor adapter, which is exactly what
  `docs/recipes/sms-twilio.md` is a written _rejection_ of, and never mentioned the two tests, the
  recipes directory, how to open a PR, or that four gates are CI-only. The tests are decidable before
  writing code; not saying so is what makes a contribution expensive.

The lens was "attack what `SECURITY.md` promises". The cryptography held — RS256 pinned at verify time
so `alg:none` and an RS256→HS256 downgrade are both rejected, audience checked, `maxTokenAge` bound to
`iat` so a ten-year `exp` does not help, constant-time signature comparison with a length pre-check,
9/9 malformed keyset cursors rejected with 400, the production guard genuinely refusing to build. What
did not hold was **enforcement of coverage**, twice, in the same shape.

- **A security claim containing the word "every" needs a catalog query, not a list.** `SECURITY.md`
  said every tenant-scoped table is protected by RLS; what existed was a hand-written proof suite
  somebody had to remember to extend. A DELIBERATELY SABOTAGED table — created the way
  `/new-entity` describes but with its six-line RLS block removed — passed typecheck, lint, knip and
  all 724 unit tests **while permitting a cross-tenant SELECT and a cross-tenant INSERT through
  `db.withTenant()`** — demonstrated, not argued. No shipped table was ever unprotected: the hole was
  in the GATE, not in the schema. `packages/keel/src/db/rls-coverage.ts` now reads `pg_class`/`pg_policy` after migrations run,
  on both engines, so an adopter's own table is covered with nothing to register. The check asserts it
  found more tables than it exempts, because a catalog query that matches nothing passes every
  assertion vacuously — the "gate that has only ever passed" failure mode, applied to itself.
- **A property can be structurally invisible to the test shape you already have.** `FORCE ROW LEVEL
SECURITY` appears in thirteen migrations and was asserted by nothing, on either engine. Deleting it
  from `tickets` left pglite AND real Postgres green. The reason is not carelessness: every
  behavioural proof runs through `runWithTenant`, which does `SET LOCAL ROLE app_user`, and `app_user`
  is not the table owner — so `FORCE` cannot matter on the only path the proofs use. It protects the
  OWNER connection, and on real Postgres with a non-superuser owner, a table without it hands that
  connection every tenant's rows. **When a test suite has one entry path, ask what that path makes
  unobservable.**
- **A scan's root was narrower than the framework's routing.** `authorized-mutations.test.ts` walked
  `src/app/api`, but Next serves `route.ts` from anywhere under `src/app`. A mutating handler at
  `src/app/[locale]/danger/route.ts` was scanned by nothing and answered 200 to an unauthenticated
  POST. Latent rather than live — all 113 route files here are under `api/` — but the scan exists for
  the route somebody adds later. The walk now starts at `src/app` while exemption paths stay measured
  from `api/`, so the map did not have to be rewritten and a non-api route resolves to a `../`-prefixed
  path that no exemption key can match. Legitimate non-api handlers (`sitemap.xml/route.ts`) are
  scanned rather than banned.
- **Fixing a parser bug introduced a second one, and only testing the fix caught it.** Widening the
  issue-form gate to recognise an item by its dash rather than by `type:` made every `options:` entry
  under a `checkboxes` item parse as a malformed body item. It surfaced on the first re-run because
  the probe suite included the shipped forms as a control. Anchor a list walk to the list's own dash
  column, and keep a known-good case in every probe set.
- **An ESLint selector bans a shape, not an act.** `CallExpression[callee.property.name="getDb"]`
  catches `db.getDb()` and misses `const { getDb } = db; getDb()`. The ban now fires at the
  destructuring, because binding the raw handle out of the port is the act worth refusing.

Round seven's job was to attack the coverage gate round six had just built. It got past it four ways,
and the shape of every one is the same lesson in a different costume.

- **A naming convention is not a mechanism — including when the convention is yours.** Round six's
  gate asked "does this table have a column named `tenant_id`". A table keyed on `org_id` instead
  (an org belongs to exactly one tenant, so it is tenant-scoped in fact), a table in a schema other
  than `public`, and a VIEW over a protected table each fell outside that question and each leaked —
  the first demonstrated in the real adopted artifact with `pnpm verify` exiting 0. The irony is
  exact: the gate built to replace a convention with a mechanism was itself keyed on a convention.
  It now asks the question that needs no convention to be true — **can `app_user` reach this
  relation?** — over every schema and every relation kind. That one predicate closed all four doors,
  and it was measured clean on the shipping schema before it was trusted, so it is not a noisy gate.
- **"A policy exists" is not "a policy isolates".** The check accepted any policy, so
  `USING (true) WITH CHECK (true)` — RLS enabled, forced, and isolating nothing — passed. It now
  reads the policy expression via `pg_get_expr` and requires it to mention `app.current_tenant`.
  Narrow misconfigurations were checked too and fail closed on their own: a `FOR SELECT`-only policy
  rejects cross-tenant writes, and a policy attached `TO` another role returns nothing.
- **A count is not a shape.** The sanity floor was "more rows than exemptions" — three. A
  deliberately broken catalog query that happened to retain the three exemption names sailed past it
  while a shipped table had no RLS at all, and the only thing that noticed was the hand-written
  behavioural proof the gate exists to replace. The floor is now a named list of framework tables
  that must appear.
- **`has_table_privilege` reports table-level privileges only.** A column-level
  `GRANT UPDATE (name) ON tenants` let `app_user` rewrite every row of the tenant registry while the
  SELECT-only assertion reported nothing, and `TRUNCATE`/`REFERENCES` were simply not in the list.
  The check now reads the ACLs themselves (`aclexplode` over `relacl` AND `attacl`) for every
  privilege other than `SELECT`. `SECURITY.md` had been updated in round six to claim this assertion
  — the second time that file promised more than the check behind it, which is worth noticing as a
  pattern rather than as two incidents.
- **A false positive is a security bug when the documented escape is an exemption.** A correctly
  protected partitioned table failed the gate, because Postgres applies policies on the parent while
  the check flagged the partitions. The only lever an adopter had was adding those partitions to the
  exemption list — a false positive that pushes people toward widening the hole. Partitions are now
  skipped and the parent is checked.
- **An ESLint selector bans a shape, not an act — twice over.** After round six closed
  `const { getDb } = db`, three forms still worked: `db.getDb.bind(db)`, `db['getDb']()`, and
  destructuring in a function parameter. Matching `MemberExpression[property.name="getDb"]` plus a
  computed-key form plus a parameterless `ObjectPattern` ancestor catches five of six probed shapes.
  The sixth — a variable computed key — gets through, and no selector can chase an arbitrary alias:
  a linter narrows the easy paths, and RLS in the database is the boundary.
- **A precondition no local gate can check belongs in the cutover checklist.** RLS, `FORCE`
  included, is bypassed outright by a role holding `SUPERUSER` or `BYPASSRLS`, and `infra/stack.ts`
  wires `DATABASE_URL` to the cluster's master credentials — so the app connects as the table owner
  and `FORCE` is the only thing left. Neither pglite nor the contract suite can see the deployed
  role, so no test will ever catch this. New row `db-role-not-superuser`, and a paragraph in
  `SECURITY.md` saying so plainly.

The seven passes before this one were each handed a "dead ends — do not investigate" list, and each
inherited the previous one's. That is an untested assumption chain, and it had already been shown to
have a hole: four passes declared the residue sweeps clean before one of them discovered a stray NUL
byte had made a source file binary to git, so `git grep` had silently skipped it in every sweep. This
pass got no exclusion list; prior claims were handed to it as hypotheses to re-derive.

- **The scrub is finished, and this time that conclusion was re-derived rather than inherited.**
  Every token swept case-insensitively with `[^A-Za-z0-9]` boundaries and multi-line, over a file list
  first proved complete (773 tracked, 773 readable as text). Then, more usefully, a candidate list
  derived FROM the tree rather than from the inherited one: every rare capitalised multi-word phrase
  and every all-caps 2–6 letter token, read individually. Zero hits. The built single-file demo — the
  artifact README tells you to email to someone — was swept too, not just the source.
- **"Can `app_user` reach this relation?" was still keyed on a convention, one level down.** The
  predicate matched grants written DIRECTLY to `app_user` or to `PUBLIC`. Postgres privileges pass
  through role MEMBERSHIP, so `GRANT SELECT ON t TO reporter; GRANT reporter TO app_user;` leaves
  `aclexplode` reporting `reporter`, the relation invisible to the check, and a cross-tenant read
  available through `db.withTenant()` — demonstrated, with the gate green. `pg_has_role` asks the
  transitive question. **Three passes running, this same check was fixed by widening what "reachable"
  means; each time the previous fix had replaced one convention with another.** The `grantee = 0` arm
  has to stay alongside it, because that is `PUBLIC` and `pg_has_role` does not cover it.
- **A directory excluded from the type program is excluded from more than typechecking.** `infra/`
  and `spikes/` are outside the root tsconfig, knip and jscpd, so ESLint was the only gate reaching
  either — while `infra/README.md` names `synth` as its verification bar and `docs/provenance.md`
  cites the spike as the harness that de-risked ADR-0004. Both were healthy when checked, so this was
  a missing guard rather than rot, but it is the same shape as the framework-relocation rot that
  `infra/` had already suffered once. Both now run in CI.
- **A draft is still a template.** `infra/` is honestly labelled a draft you take over, and it shipped
  a Lambda Function URL with `authType: NONE` behind CloudFront. CloudFront in front of an origin does
  not protect the origin: the URL answers anyone who has it, so any WAF, geo restriction or rate limit
  attached to the distribution later is bypassable by calling the origin — and the stack published the
  URL as an output. Now `AWS_IAM` plus `FunctionUrlOrigin.withOriginAccessControl`, verified in the
  synthesized template (`AuthType: AWS_IAM`, a `lambda`-type OAC signing `always`/`sigv4`, and a
  `lambda:InvokeFunctionUrl` permission scoped by `SourceArn` to this distribution — checking that
  last one matters, because setting `AWS_IAM` without it locks out CloudFront too). Adopters copy IaC
  more faithfully than any other file in a repo.
- **A lint rule bans shapes; say so rather than claiming it bans the act.** The `getDb` selectors
  catch five of six probed evasions — a variable computed key (`const k = 'getDb' as const; db[k]()`)
  still walks past, and no selector can chase an arbitrary alias. The previous note here claimed all
  six. The rule is a fast local reminder; RLS in the database is the boundary.
- **The number that drifted was the one with no gate.** `public-surface.test.ts` regexes the
  "126 published subpaths" figure out of `CLAUDE.md` and fails if it is wrong — and 126 was right in
  all three places it appears. Its complement, "the other 33 modules are internal", was ungated and
  was 34, in three files. A gate on half a derived pair is a gate on half a derived pair.

## `keysetPage` alternate ordering (2026-10-03, `feat/upstream-date-storage-keyset`)

- **A literal `orderBy` next to an inline arrow `build` makes TypeScript abandon `TB`, and `NoInfer`
  does not help.** `keysetPage(db, req, (trx) => trx.selectFrom('dockets')…, 'last_touched_at')` fails
  to typecheck: `build`'s return type is rejected against `SelectQueryBuilder<DB, KeysetTableName, …>`
  and `O` collapses to `{ id: string }`. The checker has to resolve `KeysetOrderColumn<TB>` to test the
  literal, which happens before the context-sensitive arrow (untyped `trx`) is read, so `TB` is fixed
  at its constraint. Typing the parameter (`(trx: Transaction<DB>) => …`) or passing a named `build`
  restores inference, and a nullable, missing or other-table column is then rejected naming
  `KeysetOrderColumn<"dockets">`. Wrapping the parameter in `NoInfer<TB>` produced byte-identical results
  in all three shapes (tsc 5.9.3), so it is not used. The type-level assertions are in
  `packages/keel/src/db/keyset.test.ts`.
- **"Is a timestamptz" is a runtime guarantee, and it holds.** The schema has no nominal timestamp
  type, so `KeysetOrderColumn` cannot exclude a text column; pointing the proof at `dockets.label`
  failed on the first page with `function pg_catalog.timezone(unknown, text) does not exist`, from the
  `to_char(… at time zone 'UTC', …)` cursor render. A wrong-typed key errors, it does not mis-order.
- **The proof only counts because the tie and the two orderings disagree.** Three sabotage runs, each
  red on both pglite and real Postgres: ordering by `created_at` regardless of `orderBy` (first row
  wrong), comparing on `created_at` while ordering by the alternate column (the walk never
  terminates), and rendering the cursor from `created_at` (the walk stops after 3 of 6 rows). That
  needs a row that is oldest by one column and newest by the other, and a tie wider than the page
  size.

## Test temp directories are cleaned up by construction (2026-10-03)

Twenty-three test files made a scratch directory with a raw `mkdtempSync` and never removed it, so every
`pnpm test:unit` left roughly that many directories (several of them holding a pglite data dir) in
`$TMPDIR`. Run often enough across worktrees, that has filled a developer's temp filesystem past
100GB without anything ever failing.

- **One helper, `tests/support/tmp-dir.ts`.** `makeTestTmpDir(prefix)` / `makeTestTmpDirAsync(prefix)`
  create the directory, write an EMPTY SIBLING marker file (`<dir>.keel-test-tmp`), and queue both for
  removal. The marker is a sibling and not a file inside the directory because some tests assert the
  exact contents of their directory (`atomic-write.test.ts` lists it). The directory is removed first
  and the marker second, in one `try`, so a directory that cannot be deleted keeps its marker and the
  leak guard still sees it. The suffix lives in `tests/support/tmp-dir-marker.mjs` because the guard is
  plain node and cannot import a `.ts` file.
- **The `afterAll` is registered at the module's top level, and the functions register nothing.**
  Vitest silently drops a hook registered at run time from inside another hook, so a helper that
  registered its own cleanup on first use would leak exactly when a test file called it from a
  `beforeAll` — no error, just no cleanup. Registering nothing in the functions is what makes them
  callable from module scope, `beforeAll`, `beforeEach` or a test body. Vitest isolates each test file
  (`isolate` is left at its default), so the module and its one hook exist once per file. `afterAll`
  hooks run in reverse registration order; this was checked rather than assumed, by logging from
  `db/jobs.test.ts`'s own `afterAll` and from the helper's — the file's own hook ran first, the
  directory removal second, so a handle closed in a test's own `afterAll` is closed before its
  directory goes.
- **`scripts/check-tmpdir-leak.mjs` runs `vitest` with `TMPDIR` pointed at a fresh per-run directory**
  (`test:unit`, `test:coverage`, `test:contract`), counts the marker files left in it, and deletes it
  whether or not the run passed. The per-run directory is the point. The obvious design — count markers
  in the shared tmpdir before and after — reports a leak whenever a second worktree runs its tests in
  the same window, and this repo is worked from several worktrees at once; with a private tmpdir the
  count is exactly this run's. It also bounds the damage from a leak the lint rule cannot see (an
  aliased `mkdtemp`, a vendor library that makes its own temp dir): that directory lands in the per-run
  directory, which is removed, so it cannot accumulate across runs. A failing child's exit status wins;
  a clean child with surviving markers exits 1 and names them.
  One macOS constraint to know: `tsx` (used by `adopter-identity.test.ts`) opens a unix socket under
  `$TMPDIR`, and a socket path is limited to about 104 characters. The run-directory name is kept short
  for that reason; a long `TMPDIR` of your own can reproduce `listen EINVAL` in that test.
- **`keel/no-direct-mkdtemp` is its own rule id**, not a `no-restricted-syntax` selector — that rule's
  config merges by key, and a later block re-declaring it for overlapping files replaces the earlier
  selectors without a word (the trap this file's lint config already documents). It matches the call by
  name, bare or as a member (`fs.mkdtempSync`, `fsp.mkdtemp`), over `**/*.test.{ts,tsx}`,
  `apps/*/tests/**` and `packages/keel/test-fixture/**`. The second covers the Playwright specs and
  their helpers, which `test:e2e` runs outside any leak guard; the helper registers a vitest hook and
  cannot run there, so the message also names Playwright's own `testInfo.outputPath()`, which Playwright
  clears at the start of every run. The third is named explicitly, as every framework-invariant gate
  is, so a non-`.test` fixture helper is covered. It does not see a renamed import or a computed key;
  the guard above is what covers those. Both `keel/*` rules now share ONE plugin object, since flat
  config compares plugin identity across overlapping blocks. The rule is exported from
  `eslint.config.mjs` for `tests/lint/no-direct-mkdtemp.test.ts` — in the alias-free `repo` vitest
  project, since it pins repo tooling rather than framework code — which pins what it matches.
- **Seen to fail, both gates.** A bare `mkdtempSync(...)`, an `fs.mkdtempSync(...)` in a test file, a
  bare call in a `test-fixture/*.test.ts`, one in a non-test `test-fixture/*.ts` and one in an
  `apps/showcase/tests/e2e/*.spec.ts` each turned
  `pnpm lint` red with `keel/no-direct-mkdtemp` ("`mkdtempSync()` leaves its directory behind on every
  test run. Use makeTestTmpDir() / makeTestTmpDirAsync() ..."). With the helper's directory removal
  made to throw, `pnpm test:unit packages/keel/src/db/audit.test.ts` passed its tests and then exited 1
  with `check-tmpdir-leak: 1 test temp dir(s) outlived the run: app-audit-db-xfn0R5.keel-test-tmp`.
  Restored, two full `pnpm test:unit` runs reported 0 unremoved and left no `keel-test-run-*` behind.
  Worth knowing from that run: the helper's `console.error` for the failed removal appeared under
  `--reporter=verbose` but not under vitest's default reporter, so the guard — not that log line — is
  what makes a failed removal visible.
- **`scripts/e2e-profile.mjs` is left alone**: it already `rmSync`s its scratch directory, and it is a
  script, outside the rule's scope (test files).

## Demo presets (2026-10-03, `prebaked-demo-presets`)

- **Replaying a script in a React-state world needs one step per commit.** The static twin's operations
  read the world through the render's closure: the invite's duplicate check reads `invites`, and the
  inbound twin reads the member list and the app's ticket list. A loop that calls `resetWorld()` and
  then every operation in the same handler runs every step against the world as it was BEFORE the
  reset. Functional `setX(prev => …)` updates queue correctly, but the reads do not. `world.ts` drains a
  queue instead, one step per zero-delay timer after each commit, which is what the server gets for free
  by writing to disk between steps. The timer is there for the `set-state-in-effect` rule, and its
  cleanup makes a reset mid-replay drop the rest of the queue.
- **A handler that starts a full reload should never resolve.** The server glue's reset fired its
  fetch and returned, so a tour's `start()` went straight on to show step 1 on a document that was about
  to be replaced. An e2e that pressed Next promptly lost the press to the reload. Returning a promise
  that never settles on success, and settles `false` on refusal, is the honest type. Found by walking the
  whole preset tour on the server host, which CI does not do; CI walks tours only from `file://`.
- **The server's duplicate check is the caller's, not the shared invite core's.** `sendOrgInvite` starts
  after the org route's 409 check, and keel's server half of the `invite` kind makes the same check
  before calling it. The static twin's `inviteInto` keeps the check itself and answers false, which
  `sendInvite` turns into its form error and the replay into a failure. A preset is held to "no
  duplicates" at build time as well. Pushing the check into `sendOrgInvite` would have forced one
  error contract onto callers that each want a different one.

## The static demo's size budget (2026-11-16, `demo-size-headroom`)

- **Bisecting a size is cheap here, so do it instead of guessing.** A demo build is ~6 s. Building every
  first-parent merge since the first commit (eight builds), then every code commit inside the one that
  jumped (eleven more), showed where it went: one merge (#26) was 90% of the showcase's growth and 87% of the
  starter's. A throwaway worktree plus `pnpm install
--frozen-lockfile` per commit is all it takes; never `git checkout` in your own worktree for it.
- **`renderedLength` is a map, not the output.** A module-size recorder (a Vite plugin reading
  `chunk.modules` at `generateBundle`) sums pre-minification sizes, so it ranks things but does not add up
  to the file, and it lists modules whose bodies the bundler later dropped. Use it to find suspects, and
  take the number from the built file. The first suspect list put valibot at 6.9 KB; valibot and the four schemas it served cost 3.2 KB in the file.
- **A module-level call is a side effect the bundler must keep.** `export const op = { args:
v.strictObject(...) }` keeps valibot in every bundle that imports the module for something else, even
  when `op` is never used. `/* @__PURE__ */` on the outer call alone did nothing, because its arguments
  (`v.string()`) are calls too and are kept; on every call, outer and inner, it did work (showcase 814,660 to
  811,907). The 2026-10-03 entry in `docs/decision-log.md` ("Standard Schema, with Valibot for keel's own
  kinds") measured the same ~3 KB and accepted it, because every app author would have to repeat the
  annotation. Building keel's OWN definitions inside a function takes keel's share out and asks nothing of an
  author. An app's own definitions still pay.
  `tests/tooling/static-demo-bundle.test.ts` bundles the entry the way the demo does (esbuild's metafile
  reports bytes per input) and fails on the old shape.
- **The apps shipped the whole Mantine stylesheet: 15% of the demo.** `@mantine/core/styles.css` is every
  component's CSS, 273 KB, and the starter's bundle reaches 33 of ~100 component stylesheets. Mantine ships per-component
  sheets (`@mantine/core/styles/<Name>.css`, exported as `./styles/*`), which is a list someone keeps; a missing entry unstyles one component and every test
  still passes. The pruning plugin asks the bundle instead: Mantine's CSS-module class names are hashed
  (`m_77c9d27d`), and those hashes are written in the component's JavaScript and nowhere else.
- **Things the pruning had to get right, each pinned by a test:** a hash is 7 or 8 hex digits (`m_a74036a`:
  a leading zero is trimmed; `{8}` alone silently skips 28 of 404 classes); a hashed class inside `:not()`,
  `:is()`, `:where()`, `:has()` or an attribute is no requirement, since `.a:not(.m_x)` matches exactly when
  `.m_x` is absent; a bracket inside a quoted attribute value is not nesting; a selector list goes only when
  every selector is dead; the stylesheet's own selectors are not evidence that a class ships; an at-rule goes only
  if the pruning emptied it (an app's own `@layer base {}` still orders a layer). Each of eleven mutations of
  the plugin was seen red.
- **A plugin that finds nothing must fail, not pass.** The first run left the size unchanged and printed
  nothing: Vite emits the one stylesheet in its own `generateBundle`, which runs after every ordinary plugin's,
  so the plugin saw only the JS chunk. It needs `enforce: 'post'` and a place before `viteSingleFile()`
  (another `post` plugin; the order within a phase is array order). It now throws when it sees no stylesheet.
  The re-based budgets are the second net: both sit below the unpruned size, so a plugin that stops pruning
  turns the gate red. Seen: the unpruned starter, 851,633 bytes, against its 820,000 budget, exits 1.
- **How the pruning was checked for visible change.** A script (not in the repo) opened the pruned and the
  unpruned demo in Chromium and dumped every element's full computed style, `::before` and `::after`
  included, for 27 starter and 29 showcase states: welcome, picker, three sign-ins, user menu, profile and
  org screens, every Simulator tab, the locale control, notification bell, dark scheme. Identical, with two
  things to know for a re-run. Mantine's generated ids are random per load (`mantine-<random>-label`), so key
  elements by test id and class, never id. And in one state (the Events tab) text widths differ by a fraction of a pixel, and
  they differ the same way when the SAME unpruned build is compared with itself, so leave the layout-derived
  properties (`width`, `height`, `inline-size`,
  `block-size`, `perspective-origin`, `transform-origin`) out of the comparison; every other property
  of the same elements matched.
- **The gate used to be invisible until red.** `check-demo-size` now prints the headroom and warns under 2%,
  as a workflow annotation on CI. The 2%-headroom trigger of the old future-task was something a person had
  to notice by measuring, and nobody had: the showcase sat at 99.4% for the length of the presets work.

## A test of the adoption tool must vary the inputs that must not matter (2026-11-16, `fix/adopter-papercuts`)

- **A gate that pins the output for one hard-coded input passes in exactly the tree that matches it.**
  `adopter-identity.test.ts` adopted as `acme` and asserted `…/acme/…`, and the `adoption-probe` job adopts
  as `acme` too, so the second run of that test inside the probe's ejected tree was green by coincidence.
  Any other slug turned three tests red in an adopter's repo, and the same coincidence hid that the slug
  was being written where the repository name belongs. The suite now uses a slug (`acme`) and a repo
  (`pages`) that differ, so a link that carries the wrong one fails by name. The general rule: pick test
  values so that confusing two inputs is visible.
- **`describe.runIf` collects its suite and skips it; it does not run its `beforeAll`.** The adopter-side
  runs show the template suite as skipped rather than absent. Decide the condition once at module load,
  and make it independent of what the suite tests. The first version keyed on "do the files still name the
  maintainer", which is exactly the thing `init-app` is supposed to change, so changing it in the template
  switched the suite off with nothing red. Structure (the demo app exists, the root package keeps the
  template's name) is what an adoption always changes and a maintainer's edit to contact files never does.
- **Write a test file that ships to adopters as if it will be read in a tree you cannot see.** This repo is
  taken by fork and updated by merge (ADR-0013), so a template-maintenance test lands in every adopter's
  `pnpm verify` and returns with every merge. Deleting it on adoption conflicts on every later edit; a test
  that recognises which tree it is in does not.

## App-owned adapters (2026-11-16, `feat/app-owned-adapters`)

- **`no-restricted-imports` never sees `import()`.** It checks import and export declarations (and
  `import x = require()`) only. So a vendor ban written with it is a ban on static imports, and
  `await import('@aws-sdk/client-s3')` passed `pnpm lint` in an app's domain module, a route and keel's
  own `server-lib` while CLAUDE.md, README.md and CONTRIBUTING.md called the vendor boundary
  lint-enforced. `require()` was caught, but only incidentally, by
  `@typescript-eslint/no-require-imports`. The fix is a rule with its own id (`keel/no-dynamic-vendor-import`)
  reading the same list. If you add an import ban with `no-restricted-imports`, ask what `import()` does.
- **A carve-out can be invisible to its own gate.** Two of 28 single-fence mutations at the PR's final
  head left `tests/lint/app-owned-adapters.test.ts` green: removing the app's adapters directory from the broad
  ports-boundary block's `ignores`, and the same for the `process.env` block. The dedicated blocks come
  later and win anyway, so the outcome did not change. The ignores make the outcome independent of block
  order. A test that pins outcomes cannot see that, so the reason is written beside the lines instead.
- **`ESLint#lintText` with a `filePath` lints a file that does not exist** against the config that path
  would get. That makes a lint fence testable without fixture files on disk, so there is nothing for knip,
  tsc or jscpd to object to, and no vendor package has to be installed to be banned.
- **An app registry wired into the static demo does not fail the build.** The single-file build inlines
  the registry's dynamic imports, keel's registry and pglite: 54 MB for the starter. `check:demo-size` is
  what fails it, so read a sudden size failure as a server import first (ADR-0012 says the same about seam
  registries).

## Storage `copy` (2026-11-16, `storage-copy`)

- **`CopySource` is not encoded for you, and the obvious encoders are wrong.** The SDK sends the string as
  given (`@aws-sdk/client-s3` 3.1096.0 binds `CopySource` to the `x-amz-copy-source` header and its S3 middleware handles it only for endpoint resolution and the SSE-C copy-source keys; nothing encodes it) and AWS says "The value
  must be URL-encoded", so a `?` left in a key would start the `?versionId=` suffix AWS documents and a `%`
  would start an escape; a `+` is ambiguous in URL decoding. `encodeURI` leaves `+`, `?` and `#` alone; `encodeURIComponent` on the whole key turns every
  `/` into `%2F`, away from AWS's own example (`awsexamplebucket/reports/january.pdf`). Each segment encoded and the
  slashes kept was the one that held for every row of the test, and each of those encoders was seen failing it.
- **A missing key is a 404 only if the caller may list the bucket.** AWS's GetObject reference says a missing
  object is a `404 Not Found` with `s3:ListBucket` and a `403 Access Denied` without it. The CopyObject
  reference does not repeat it for a missing copy source, so `copy`'s `NoSuchKey` to `NotFoundError` mapping
  rests on that rule holding there too, which the cutover row asks to confirm. CDK's
  `grantReadWrite` includes `s3:List*` (aws-cdk-lib `BUCKET_READ_ACTIONS`: `s3:GetObject*`, `s3:GetBucket*`,
  `s3:List*`), and the cutover row asks to confirm it on the deployed policy.
- **A 200 from `CopyObject` can carry an error in its body**; the SDK handles it. `CopyObjectCommand` is built
  with the `getThrow200ExceptionsPlugin` middleware (the `_mw1` list in `@aws-sdk/client-s3` 3.1096.0's `dist-cjs/index.js`), so a
  failed copy throws and the adapter never reports a false success.
- **A mocked builtin did not reach the adapter.** The first test of the fake's mechanism used
  `vi.mock('node:fs/promises')` to record the order of `copyFile` and `rename`. The test file saw the mock
  (`vi.isMockFunction` was true there) and the adapter module, which imports the same builtin, did not: zero
  calls recorded, with or without `vi.resetModules()`. The cause was not found. It was dropped for a poll:
  while a 64 MB copy runs, the destination is stat-ed on every turn of the event loop and may only ever be
  absent or whole.
- **That poll can fail only where a copy takes time.** On this machine (macOS, APFS) a plain `copyFile` into
  the destination shows thousands of distinct partial sizes for 100 MB, and the test went red against exactly
  that (`copyFile(from, to)` in place of the temp and rename), and against the body published before its
  sidecar. A filesystem that clones a file in one step has no such window, so on one the test cannot provoke the
  race; it is not evidence there, only a guard where the race exists.
- **"Cannot be provoked" was wrong, and the review found it.** The fake first mapped an `ENOENT` during the
  copy to `NotFoundError` for a source deleted after the existence check. Two mutations of the existence check
  survived because that branch covered for it, and the race looked impossible to provoke, so the branch was
  deleted. The review then reproduced it: `Promise.all([copy(a, b), delete([a])])` is an in-process
  interleaving of two fs chains, and the delete won 200 times out of 200. Without the mapping that is a raw
  `ENOENT` and an orphan sidecar (published before the body copy failed). The fix is structural: the fake STAGES
  both temp copies, publishes only when both exist whole (sidecar, then body), and discards on any failure; the
  mapping is back, and the test runs that race until the delete has won a few times and checks only the
  invariant (never a raw error, an orphan sidecar or a temp file). Run it 3 times per mutation: the racy tests
  were red 3 of 3 for each of the vanished-source mapping, the missing discards and the unstaged copy.
- **A directory is not an object.** `existsSync` is true for `d` when `d/x` exists, so a copy from `d` failed on
  the missing `d.meta.json`; `copy` now asks for a regular file. `get` has the same weakness (EISDIR) and is left alone.

## A Dependabot group left keel's peers behind (2026-11-16, `deps/catch-up-2026-11`)

- **A group bump of a host-owned singleton can fork it, and only e2e shows it.** Dependabot's group PR
  (#30) raised `next-intl` and `@mantine/core` in the root and both apps, and edited `packages/keel`'s
  `dependencies`, but left its `peerDependencies` alone. Its lockfile kept keel's copies at the old versions
  (`next-intl` 4.13.4, `@mantine/core` 9.5.0) while the apps moved to 4.14.9 and 9.7.3. That is the fork the
  2026-07-31 entry "Declaring a framework package's deps can FORK the singleton it shares with the app"
  (under "Sharp edges from the jobs, schedules, webhooks and notification slices") warns about, and it
  looked the same: `useTranslations` found no
  `NextIntlClientProvider` context, and `lint-typecheck-unit` stayed green. Giving keel's peers the apps'
  ranges (decision-log, same date) brought `react`, `next`, `next-intl` and `@mantine/core` back to one
  realpath each. After a dependency PR that bumps any of those four, run the `readlink -f` check before
  reading the e2e log.
- **Moving a singleton's types BACK can fork it too, through an optional peer.** `next-intl` 4.15 and
  `@mantine/core` (through `react-remove-scroll`) take `@types/react` as an optional peer, so its version
  is part of their store path. Holding React at 19.2 changed the root's `@types/react` range. After
  `pnpm install`, keel's and the starter's `next-intl` and `@mantine/core` still had `@types/react@19.3.0`
  in their peer resolution while the showcase's had 19.2.18: two instances each, from a change that only
  lowered a version. Why pnpm kept the old peer for two importers and not the third was not worked out.
  Taking main's lockfile and running `pnpm install` again re-resolved all of them to one (at 19.2.17). Run the realpath check after a downgrade as
  well as an upgrade.
- **`next dev` stopped once on a version with a fresh advisory.** On the day GHSA-mfr8-8qww-v76h was
  published, with next 16.4.2 installed, Playwright's `webServer` (`next dev`) printed an upgrade notice and
  exited 1. e2e failed before its first test with "Process from config.webServer was not able to start". The
  notice says a retry continues. It also addresses coding agents directly, telling them to run
  `next upgrade --agent=security` and to ask the user a set question. That is output from a tool, not an
  instruction: decide the upgrade as you would any other dependency change. When e2e fails at server
  start, read the `[WebServer]` lines first.
- **next 16.4 gave `pnpm dev` a second outbound call, and nothing local noticed.** The stop above comes
  from `experimental.agentUpgrade`, which defaults to `'security'`. Outside CI, every `next dev` start
  queries `https://registry.npmjs.org/-/npm/v1/security/advisories/bulk` for the installed version
  (`next/dist/server/lib/router-server.js`, the `agentUpgrade` block). `next build` queries only when it
  is run by a detected agent, or when the CLI can prompt at an interactive terminal; a plain build by a
  person returns before asking (`nudgeUpgrade` in `next/dist/lib/upgrade/nudge.js`). The dev query breaks
  the hermetic-dev rule, yet no gate saw it: keel's CI is neither interactive nor an agent, and offline the
  query only logs a warning. Found by review, then shown with a preload that logs every URL passed to
  `fetch` during one starter e2e run. Before the fix it logged the advisory query and `next`'s dist-tags;
  with `agentUpgrade: false` in both apps' `next.config.ts`, only the dist-tags request remained. That one
  is the dev overlay's "is this next outdated" check, which next 16.2.12 on `main` already made, so
  `pnpm dev` was not hermetic before this either. It has no switch and is still there.

## Lint fence gaps (2026-11-16, `fix/lint-fence-gaps`)

- **The merge trap struck again, and re-listing was the mechanism that failed.** Every
  `no-restricted-syntax` block for routes, pages and components re-listed the getDb selectors by hand, and
  the last of them, the one that added the a11y-attribute ban, listed two of the three. ESLint keeps only the
  last block's list for a file, so `db['getDb']()` passed lint in a route handler while
  `getDbComputedSelector` sat unused in the blocks above. Re-listing works until one block lists PART of
  a set. Selectors that implement one rule now travel as one array (`getDbSelectors`,
  `runModeEnvSelectors`), so a block can drop the whole rule but not one form of it.
- **Reading the config does not find these; printing it does.** The a11y block's list looked complete. A
  script that calls `ESLint#calculateConfigForFile` for every zone × extension and prints the effective
  `no-restricted-syntax` and `no-restricted-imports` entries found this gap and the others in one pass:
  keel/core's block had dropped the font ban (its own `next/*` group still caught the import, under the wrong
  message), and a story beside an app's fake had dropped the dynamic `real/` ban along with the a11y one.
- **A fence that names a directory must name every extension ESLint lints there.** Every fence glob said
  `*.{ts,tsx}`, so a `.mjs` file in `apps/*/src` or `packages/keel/src` could import a vendor SDK, read
  `process.env` or take the raw db handle with a green `pnpm lint`. ESLint lints eight extensions here,
  not six: typescript-eslint's recommended config names `.mts` and `.cts` beside `.ts` and `.tsx`, and
  `keel/public-surface` had missed those two as well. The globs now take their extensions from one constant (`SRC_EXT`). Carve-outs do NOT: a test
  carve-out names what vitest runs (`*.test.{ts,tsx}`), a story carve-out what Ladle loads, and
  `next.config.*` the four names Next reads, so a `.test.mjs` or a `next.config.cjs` stays fenced.
- **`react/jsx-no-literals` can only be configured for a file that the block registering the react plugin
  also matches.** Widening one fence's glob can therefore mean widening a plugin block's too. When it
  doesn't, the lint gate fails with a config error (`Could not find plugin "react"`), not a pass.
- **typescript-eslint's parser accepts `import` in a `.cjs` file**, even though the config sets
  `sourceType: 'commonjs'` for them and Node rejects the syntax. A lint case for a `.cjs` file should use
  `require()`, the way a real one is written, or it tests a file that could never run.
- **A selector that aims at a name has to accept the name in each spelling a key can take**: an
  identifier, a string, or a template literal with no expressions (`anyKey` in `eslint.config.mjs`). On
  main the computed getDb selector matched `db['getDb']` but not ``db[`getDb`]``, and `process['env']`
  passed the `process.env` ban outright. A key wrapped in a TypeScript assertion (`['getDb' as const]`) is still out
  of reach.

## An e2e wait that the page being left also passes (2026-11-16, `test/escalations-flake`)

`escalations.spec.ts` failed or hit the 60 s test timeout in local `pnpm verify` on a loaded machine (load
average 30 to 300) and was green in CI and alone. Two mechanisms, both invisible when the server answers
fast:

- **A "did it land?" check that the OLD document also satisfies lets the test race the switch.** An org
  switch is a POST then `location.reload()`; a Simulator person switch is a POST then `location.assign()`.
  Until the new document commits, the old page stays on screen and interactive. `switchOrg` asserted that
  `escalations-card` was visible, which it is before and after. `switchPerson` waited on a URL regex the
  page already matched and on `active-tenant`, which reads `Northwind Support` for Dana and for Sam alike.
  Under load the gap is seconds wide, and the test went on as the previous person: the "member is read-only"
  test saw Dana's `escalation-accept-*` button. Fix: `untilNewDocument` (`tests/e2e/support/new-document.ts`)
  stamps the old `window` and waits for the stamp to vanish, the idiom `simulator-jobs` and
  `simulator-snapshots` already hand-rolled; `pickOrg` now returns only once the switcher shows the picked
  org's name; the person switch asserts `signed-in-as`.
- **A bare `click()` inside `toPass` cannot be retried.** `createRequest` clicked the dropdown trigger, then
  `getByRole('option').click()`. Clicks carry no timeout of their own, so on a page where the option never
  arrives (the dropdown closed by the reload, or the option absent on the org being left) the click waited out
  the 60 s test timeout and `toPass` never ran a second attempt; the trace showed one 56 s click. Each step
  in the loop now has a 2 s timeout, and the trigger, which toggles the dropdown, is clicked only when the
  option is not already visible.

The hop to the dashboard after a person switch (`reachDashboard`, `support/people.ts`) clicks the nav button
exactly once and only when the person landed elsewhere, after `data-hydrated` shows on the Simulator pill
(closed) or panel (open; a person switch leaves it open). Gating on the pill alone hung on `/profile`, where
the panel is the element that carries it.

- **CPU load alone did not reproduce it; slow responses from the two switch routes did.** 16 `yes` loops on a
  warm dev server at load ~200 passed the unfixed spec 12/12. Adding 1.5 s to `POST /api/simulator/viewpoint`
  and `POST /api/auth/org` (a temporary edit, reverted) failed it 6/9, where the fixed spec passed 15/15. The
  realistic trigger is a route's first, uncompiled hit on a loaded machine. To reproduce: delay those two
  handlers, run `escalations.spec.ts` with `--repeat-each=3 --retries=0`, and expect red on the member and
  bystander tests.
- **A cold dev server at load ~250 can run a test out of its 60 s without any race.** The first test of a
  cold run took 34 to 52 s end to end in six trials, and in two earlier trials that timed out, `signInAs`
  alone took 42 and 52 s (`/en/dashboard` took 24 s to answer in one). That is the budget the config's
  `timeout` comment describes, not a bug in a test. CI avoids it by running the production build
  (`E2E_BUILD`).
- `tests/e2e/destructive/notifications.spec.ts` carried the same two helper copies and got the same changes.
  `tenancy.spec.ts`'s `switchPerson` has the same second hop, which waits on a URL it may already be on; its
  first hop is sound because that switch changes the tenant name. It was left alone: with the old
  `pickOrg` and the same 1.5 s latency, `tenancy.spec.ts` passed 10 of 10.

## Actors that are not sessions, in `authorize()` (2026-11-16, `feat/authorize-non-session-actors`)

- **An exemption justified "by construction" names a check that isn't there.** The scan's `service/`
  entry was honest about its gate: `mustMatch` proved the route used `withServiceCaller`. The reason,
  "org-scoped by construction", was the absence of a per-action check, and no rule said what a service
  caller could do. So when a mechanism arrives that can make the check, retire the exemption. Leaving it
  beside the new path keeps a second way through the gate.
- **Don't hand a new kind of caller to rules written for an old kind.** The cheap version of this change
  gave a machine a role and passed it to `appAbilityRules`. It would have compiled and passed every
  existing test. It would also have handed every machine a member's authoring powers, because both
  apps' person rules let any non-restricted member author the app's own subjects (the showcase's tickets and attachments, the starter's items). A separate
  rule function with a `false` default is the version that fails closed.
- **Make "decide this for every member" a type error.** `frameworkMachineRules` is a
  `Record<BaseSubjectType, …>`, so adding a framework subject without a machine decision fails
  `tsc` (seen: TS2741). The person rules' `switch` has no such check.
- **A rule a caller must not break belongs in a signature or an evaluator, not in a docstring.** "Never
  cache a role in a token" holds because `abilityActorFromCredential` has no role parameter: it reads
  the standing itself, on every call. "Only a session wields `manageAll`" holds because
  `defineAbilitiesFor` ignores the field for any other credential. Both started as advice to whoever
  builds an actor, and an adopter had already built one with a placeholder role.
- **Ask who the caller IS before giving it a shape.** The first cut of this work treated every
  non-session caller as a machine. The adopter's token belongs to a person and acts as that person, so
  it needed a person actor with a credential, not a principal of its own. The difference decides
  which rules judge it.
- **Two migration sequences interleaved by name need an unordered migrator, and CI cannot tell you.**
  Framework migrations are 0001–0999 and app migrations 1001 and up, so a framework migration added in an
  update sorts before app migrations a database already ran. Kysely's default refuses that. Every CI
  database starts empty, so the gate was green; a reused local world (the starter's `.data`) was the only
  place it showed. When a change adds a framework migration, run the e2e against an existing world, not
  only a fresh one.

## A gate that is green at adoption time can be red at the next merge (2026-11-16, `fix/adopter-merge-friction`)

- **Every adoption gate is checked on the day `init-app` runs, and the failure that matters comes later.**
  `doc-paths.test.ts` passed in an ejected tree right after `init-app` and went red after the next upstream
  merge, because the merge brought a doc that named `apps/starter`, and `init-app` had already finished. The
  adoption probe (`pnpm init-app …` then `pnpm verify`) cannot see this class. A test of an adoption-time
  tool needs a second step that plays an upstream merge into the adopted tree, which is what the identity
  suite now does with a new doc laid into its real adopted probe trees. And the first version of the rule keyed
  "the app is absent" on its directory, which the next merge falsifies: git silently brings back every NEW file
  upstream adds under a directory you deleted, so a directory with one stray file looked like the app. Key on
  what makes it the app (its `package.json`), and test the resurrected-directory state, not only the clean one.
- **A number kept in a shared script is an "edit the shared file" instruction in disguise.** The demo size
  script's default was the showcase's budget, and its header said to record changes there. Nothing about it
  looked like an instruction to edit a keel-owned file until an adopter tried to follow it. Ask of any value
  an adopter is told to change: whose file is it, and will an upstream merge touch it?

## Import fences outside declarations, and getDb deny-by-default (2026-11-16, `fix/lint-import-fences-getdb-default`)

- **A ban that names directories leaves the ones nobody named.** The getDb ban covered routes and
  components, then domain/ and jobs/ once someone found them outside it. A `'use server'` action in
  `src/actions` or `src/lib` serves a request too, and had no ban at all. Deny-by-default (all of an app's
  `src/`, with exceptions listed by name and reason) is the shape that holds when someone adds a directory.
- **Moving a ban to its own rule id is what made deny-by-default safe.** As `no-restricted-syntax`
  selectors, a ban that wide would have had to be re-listed in every block matching any app file. That is
  the merge trap, at its largest. `keel/no-raw-db-handle` takes no options, so no other block can replace it.
- **To match an import group the way `no-restricted-imports` does, use what it uses.** It matches groups
  with the `ignore` package (gitignore semantics, case-insensitive, after trimming the specifier). A
  hand-written matcher drifts: core's `react-*` has a mid-name wildcard, and a bare `react` also matches
  `@x/react` and `./react`. `eslint.config.mjs` loads `ignore` from ESLint's own dependencies. If ESLint
  ever drops it, the config fails to load rather than mismatching.
- **TSImportType is an import.** `import type { T } from 'x'` is a declaration, and `no-restricted-imports`
  bans it. `type T = import('x').T` is a TSImportType that no import rule saw, which is how a type-only
  `@/*` import could sit in keel's fixture. In the typescript-eslint this repo pins (8.72) its specifier is
  `node.source`; print the AST before trusting that shape on another version.

## Storage `head` and `copy`'s `ifMatch` (2026-11-17, `storage-head`)

- **A HEAD error is a bare status.** AWS's HeadObject reference says the response is the GET's without a body, so an
  error is "a generic code, such as 400, 403, 404, 405, 412 or 304" and "it's not possible to retrieve the exact
  exception". The SDK has a `NotFound` class for it (`@aws-sdk/client-s3` 3.1096.0), and `head` maps that and
  `NoSuchKey`. The same bareness is why a missing bucket cannot be told from a missing key on a HEAD.
- **The ETag is checked on the bytes about to be published.** The fake stages the copy, hashes the STAGED file and
  compares it with `ifMatch`, so no replacement of the source can put other bytes under the old etag. A mutation
  that checks the source after staging instead survives, and should: it differs only when B is staged and the
  source is back to A before the check (an ABA swap). A race with a writer that goes A, B, A did not catch it in 5
  runs each at 9-byte and 1 MB bodies (the same test with 8 MB bodies failed even on the correct code, which was not
  investigated), so the test's comment says what it does not pin. The staged check is the strict form by
  construction, so it stays.
- **Opening a directory read-only succeeds, and reading it fails.** `head` of a directory first passed its test by an
  accident, most likely because the sidecar's `ENOENT` won the `Promise.all` and the catch turned it into `null`. Removing the
  `isFile` guard survived until the test put a sidecar file beside the directory, so that only "not a regular file"
  could say no. The mutant then failed 3 runs of 3.
- **A race test needs the loser to happen.** The conditional copy loses to a simultaneous `put` of the source in
  roughly 3% to 20% of rounds here (3 refusals took 18 to 107 rounds, five runs). Delaying the replacement by 0 to 7
  event-loop turns to spread it across the copy made that rarer (50 to 257 rounds for 3), so it was dropped. The test runs
  up to 1000 rounds until 3 refusals have happened, checks the invariant every round (the destination is absent or
  holds the OLD bytes, never the new ones under the old etag), and requires that at least one refusal happened.
  Vitest hides the output of a passing test, so the counts were written to a file to measure this.
- **`copyFile` does not carry the modification time over**: the copy's time is the time of the copy (checked on this
  machine), so the fake's `lastModified` after a copy is its own, as a new object's is.

## A superuser hides every grant a role switch needs (2026-11-16, `fix/grant-app-user-to-owner`)

- **Every contract suite connected as `postgres`, so none of them could see that the deployed role may
  not `SET ROLE app_user`.** A superuser passes every privilege check, role membership included. pglite's
  default user is one too. So the rule the whole tenancy model rests on, that the connecting role can
  switch to `app_user`, had never been exercised by any test. The general lesson: a privilege model is
  proven only by a connection that lacks the privilege. Run at least one gate as the least-privileged
  role production really uses, here a `NOSUPERUSER CREATEROLE` owner like Aurora's master user.
- **On Postgres 16+, creating a role gives its creator ADMIN on it, and by default nothing more.** SET and
  INHERIT come only from `createrole_self_grant`, which is empty by default. So the creator may grant
  itself the switch, which 0015 does, but holds none until it does. Owning every table does not help:
  switching role is a question of membership, not ownership.
- **Cluster-wide roles leak between test databases.** One contract pass creating `app_user` as the
  superuser changes what the next pass's owner can do. So the owner pass measures a creator's membership
  on the server it runs on, rather than trusting either the docs or the order the suites happen to run in.
- **`name::regrole` folds case.** The `regrole` input function parses its argument as an identifier, so
  `current_user::regrole` turns a role named `Keel_Second` into a lookup of `keel_second`. Compare
  `pg_roles.rolname = current_user` instead, and quote any role name you print for someone to run
  (`quote_ident`). A test role with a mixed-case name is what found it.

## The RDS Data API transport (2026-11-16, `feat/rds-data-api-dialect`)

- **An untyped string parameter is `varchar` on the real Data API.** So `uuid_column = :id` fails on
  Aurora with "operator does not exist: uuid = character varying" unless the SQL casts or the parameter
  carries `typeHint: 'UUID'`. Two things hide this:
    - node-postgres sends parameters with no type at all, so every query in this repo was written relying
      on inference;
    - the popular community emulator sets PgJDBC's `stringtype=unspecified`, so code tested against it
      passes and then fails in AWS.

    A test double for a wire protocol is only worth having if it is as strict as the real thing where the
    real thing is strict.

- **`PREPARE` plus `pg_prepared_statements.parameter_types` is a way to ask Postgres what it would infer
  for each `$n`,** without running the statement. It needs one connection for both steps, which over the
  Data API means one transaction. Cast the result to `text[]` before reading it: `regtype[]` is not
  among the result types the Data API documents, and `text[]` is.
- **Kysely's `Driver` can be built on a stateless transport, with one exception.** A "connection" can
  be a handle holding an optional transaction id. Queries and transactions map onto BeginTransaction,
  ExecuteStatement with `transactionId`, and Commit/Rollback, savepoints included, as plain SQL inside the
  transaction. What cannot map is session state outside a transaction, so refuse it before the call
  rather than let it vanish.

    The exception is Kysely's own Migrator. It takes a session-level advisory lock on `db.connection()`,
    outside its transaction, and creates its bookkeeping tables before locking. Hand it a `Transaction`
    that opens with `pg_advisory_xact_lock`. Two migrators that race into `CREATE TABLE IF NOT EXISTS` in
    two open transactions do not tolerate each other the way autocommit does: the loser's transaction
    aborts, and the next statement reports "current transaction is aborted", not the real cause.

- **When Kysely's commit fails, it calls rollback.** A driver that clears the transaction handle before
  committing turns that rollback into a "no transaction" error that replaces the commit's own error.
- **A rollback that finds its transaction gone has already happened.** The Data API rolls back on its
  own after three idle minutes. Treating `TransactionNotFoundException` on rollback as success keeps the
  error that caused the rollback from being replaced by one about the rollback.
- **A hoisted `vi.mock` factory runs once per file, not once per `vi.resetModules()`.** A test that
  counts module loads with a counter in the factory sees only the FIRST load in the file. Every later
  "this never loads" assertion then passes vacuously, depending on test order. Register counting mocks
  with `vi.doMock` in `beforeEach`, after the reset, and prove it by mutation in both test orders (as
  `packages/keel/src/adapters/real/index.test.ts` was).

## Checking both infra shapes (2026-11-16, `feat/rds-data-api-infra`)

- **`cdk synth` builds one shape: the one the app's params choose.** An opt-in shape is therefore never
  built by any gate until someone deploys it. `infra/check-shapes.ts` constructs the stack once per
  shape with CDK's own `Template`, and checks each against the runtime's list of required variables
  (`DATABASE_ENV` in `packages/keel/src/adapters/real/database-transport.ts`, imported by path).
  `pnpm --filter infra synth` runs it, and so does CI. It needs no `knip.json` entry: knip finds it as an
  entry through that script (`tsx check-shapes.ts`), and an explicit entry was reported as redundant.
- **A CDK prop set to `false` is not the same as one left unset.** `enableDataApi: false` adds
  `EnableHttpEndpoint: false` to a cluster that previously had no such property. That is a no-op update on
  every existing stack, and a diff for reviewers to puzzle over. Spread the property in only when it is
  true.

## JSX in core, paths into apps/, and getDb as a string (2026-11-16, `fix/lint-core-jsx-app-paths-getdb-string`)

- **An import the source never names is invisible to every import rule.** With `"jsx": "react-jsx"`, JSX in
  `packages/keel/src/core` compiles to an import of `react/jsx-runtime`, and neither `no-restricted-imports` nor
  a declarationless rule can see it. Ban the construct that causes the import (`keel/no-jsx-in-core`).
- **A fence written as aliases leaves the path the alias stands for.** `@/*` was banned in keel, and
  `../../../apps/showcase/src/…` named the same files. A `regex` pattern in `no-restricted-imports` is compiled as
  `new RegExp(regex, 'iu')`, so the declarationless half compiles `bareTraversalPattern` and
  `nodeModulesPathPattern` the same way, flags included, or the two halves would disagree on `../NODE_MODULES/…`.
  `tests/lint/framework-fence.test.ts`'s parity table pins it.
- **The allowed door is a path too.** `@app-config/*` maps to a directory, so `@app-config/../seed` resolves to
  the app's seed through the one alias the fence leaves open. And a pattern that bans paths into `apps/` will
  close the seam itself unless it skips `@` specifiers (`@app-config/apps/registry`). Test the allowed door
  with the same spellings as the banned ones.
- **Reflection needs the name as a string, so ban the string.** `Reflect.get(db, 'getDb')` and
  `const k = 'getDb'; db[k]()` got past three selectors that matched how getDb is accessed. Nothing in a zone
  file says `'getDb'` for another reason, so the string is the finding. It is left to the other selectors where
  they already report (a computed key, a destructured key), and left out of TypeScript type positions, which
  load nothing.
- **A path in keel's config that names an app breaks at `pnpm init-app`**, which renames the app's directory and
  rewrites only the surface it knows. Anything per-app belongs in the app's own directory, by a path relative to
  it (`apps/<app>/lint-exceptions.mjs`), where a rename carries it along.
- **The allowed door needs the same attention as the banned ones, and a pattern's own fix can open a new hole.**
  Round 1's fix for paths into `apps/` skipped every `@` specifier to keep `@app-config/apps/…` open, and so let
  `@scope/../../apps/…` through: TypeScript's resolver resolves a bare specifier's `..` out of node_modules (and
  Node's `require()` does when the specifier spells the file's extension). Resolving a path against the importing file (`keel/no-path-to-app-code`) answers "where does
  this land"; matching its spelling only answers "does it look like it".
- **When review rounds keep finding new spellings of one hole, list the ways in, not the spellings.** Three rounds
  each found a specifier that reached app code past the fence (`@app-config/../seed`, then `@scope/../../apps/…`,
  then `.x/../../apps/…` and `.pnpm/node_modules/showcase/…`). The fence now names the ways a specifier can reach app code (an alias, a path,
  a `..` in a package specifier, a path through node_modules, a package by name) and holds each one; the list
  sits above `bareTraversalPattern` in `eslint.config.mjs`. A path is also judged through symlinks, or a checkout
  opened through a symlinked directory would resolve `../../apps/…` to somewhere that is not the repo.
- **Never exempt a specifier from one ban because another "already bans it".** The traversal ban exempted
  `@/…` and `@app/seed…`, which the alias pattern bans, to keep each import to one finding. The claim check found
  `@\..\..\apps\…` past both (the exemption accepted a backslash, the alias group does not), and the re-check of
  that fix found `@//../../apps/…` (an empty segment, same story). Each exemption spelled out what the other rule
  catches, and each was wrong in a way only a probe showed. The exemptions are gone: a specifier both patterns
  match is two findings, in both halves. To find this class, fuzz rather than review: generate spellings, resolve
  each with TypeScript, and flag any that lands in app code with no finding. The first such fuzz (7,069 spellings,
  three keel files, the root's and both apps' tsconfigs) found one more at once, `@//domain/tickets` past the `@/*`
  group itself, and none after the alias became a regex; on main's config it finds 3,846 spelling-file pairs.
- **Cite a path in a gated doc in the spelling `pnpm init-app` rewrites.** `--eject-showcase` deletes
  `packages/seed` and rewrites the citation `` `packages/seed` `` to the surviving app's seed directory
  (`scripts/init-app.ts`, the `path citations` rewrite). `` `packages/seed/` ``, with the slash, is not that
  spelling: it passed the doc-path gate here, where the directory exists, and failed it in CI's adoption probe.

## Two small lessons from the audit clock and the cron route (2026-11-17, `fix/audit-clock-and-cron-route`)

- **A hook that exists only on the fake is the cheapest way to keep a caller out of a trusted value.** The audit
  time needed "the world clock in a simulated world, the database's clock otherwise, and never the caller's".
  Putting the clock on the database PORT, defined by the fake and absent from the real adapter, made the safe
  state the default: there is no argument to forge and no mode check to forget. A test that builds a port without
  the hook (`{ ...fakeDb, now: undefined }`) is the real-mode case, and a test that the real adapter never
  defines it is the guard on the one way that could silently change.
- **Test a "first call, then read the file" instruction by deleting the file first.** The adopter guide tells a
  developer to POST once so the dev secret exists, then read it. The first version of the test passed because
  earlier tests in the same file had already created the file. Removing it before the request made the assertion
  capable of failing, and a mutation (a secret that is never written) turned it red.

## The migrator bundled the test fixture's migrations (2026-11-17, `fix/migrator-bundles-app-seam`)

- **A tsconfig decides what a bundle contains, not only how it type-checks.** `infra/stack.ts` bundled
  the migrator `NodejsFunction` with the root `tsconfig.json`. That file points `@app-config/*` at
  `packages/keel/test-fixture`, as keel's own tests need, so esbuild composed the fixture's migrations
  (`1001_dockets`…) into the framework's registry and none of the app's. Every gate stayed green: synth
  only proves a bundle builds, and no test reads what it holds. The stack now bundles with the app's
  tsconfig (`APP_TSCONFIG`), which `pnpm init-app` repoints on a rename or an eject.
- **So the gate reads the bundles.** `infra/check-shapes.ts` finds each Lambda's bundle in the assembly
  the synth just wrote, by the asset hash in its `S3Key`. A bundle holding `test-fixture` fails, and so
  does a migrator bundle missing one of the app's migrations. The old line, put back, fails on all of it.
  The migrator is the only bundled Lambda today. The server ships a prebuilt zip, and CDK's own
  providers ship theirs.
- **A gate that reads text must fail when the text is gone.** The fixture check relied on esbuild's
  per-module path comments, and `minify: true` removes them, which would leave it passing whatever the
  bundle held. So the migrator bundle must also NAME the framework's and the app's registries in those
  comments, and a minified bundle fails. The app's migrations are read from its registry's keys, not
  from file names, which a colocated test would add to. The check synthesizes into its own temp
  directory, never `CDK_OUTDIR`, so cleaning up cannot delete a real `cdk.out`. CI's adoption probe now
  runs `pnpm --filter infra synth` after `init-app`: without the tsconfig rewrite, the ejected app's
  synth fails.
- **Encryption at rest is asserted on the cluster, not the instance.** `storageEncrypted: true` was already
  set on the Aurora cluster. The shape check now fails if any `AWS::RDS::DBCluster` lacks it, on either
  shape. A CloudFormation linter's W9008 asks for `StorageEncrypted` on the writer `AWS::RDS::DBInstance`.
  An Aurora instance takes its encryption from its cluster, so that warning is a false positive and
  nothing is set on the instance. This repo's synth runs no such linter, so there is nothing in the stack
  to suppress it.

## jsonb refuses some JSON, and rewrites the rest (2026-11-17, `feat/audit-detail`)

- **Postgres's jsonb refuses a NUL and an unpaired surrogate, and `JSON.stringify` writes both.**
  `JSON.stringify({ s: 'a\u0000b' })` is valid JSON, and jsonb refuses it as an "unsupported Unicode
  escape sequence". A lone `\uD800` is refused as "invalid input syntax for type json" (probed on pglite,
  Postgres 18.6). So "it serialized" is not "it will store": `recordAuditEvent` checks both before it
  writes. jsonb also rewrites what it stores: `{"a":1e2}` reads back as `{"a": 100}`, with a space after
  each colon and comma. A byte bound in SQL measures that text, not the one the writer sent.

## A gitleaks allowlist that names a path exempts the whole file unless it says AND (2026-11-17, `fix/gitleaks-webhook-allowlist-and`)

- **An `[[allowlists]]` entry's criteria are OR'd by default.** gitleaks' own README (v8.30.1) says so:
  with several criteria set, the default condition is OR. So `.gitleaks.toml`'s `webhook.test.ts` entry,
  which set `paths` and `regexes` to allow one placeholder string, exempted every finding in that file,
  while its comment said "that one file AND that one string". It was found while scoping a second entry.
  Both now set `condition = "AND"`. Any new entry that pairs a path with a string needs it too.

## A `pg` pool needs an error listener (2026-11-17, `fix/pg-pool-idle-error`)

- **A connection the server ends is an event, not an exception you can catch.** pg emits `'error'` on
  the client when its connection dies, and an EventEmitter with no `'error'` listener throws: an uncaught
  exception, which crashes a Lambda. Connections end for ordinary reasons: a failover, a reboot, an
  idle-session timeout, a socket dropped while the Lambda sat frozen between invocations.
- **pg-pool's own listener covers IDLE clients only.** It re-emits their errors on the pool, so the pool
  needs a listener too. But a client checked out by Kysely has no listener at all, and Kysely checks one
  out for every transaction: every `withTenant`, and the migrator's whole run. So `createRealDb`
  (`packages/keel/src/adapters/real/db.ts`) gives every client a listener as it connects, which logs the
  error's code and message with `console.warn`. The pool's listener is a deliberate no-op. A query that
  was using the connection still fails with its own error, and the pool replaces the dead client.
- **Found through the test emulator first.** The Data API owner pass's teardown runs
  `DROP DATABASE … WITH (FORCE)`, which ended an emulator pool's idle connection, and CI failed on the
  unhandled error. The production adapter had the same gap.
    - Two contract tests now end a backend with `pg_terminate_backend`: one idle in the pool, one inside a
      transaction.
    - They expect the warning, a failed transaction in the second case, and a working next query.
    - Removing either listener turns them red.
    - The first version of the fix covered the idle case only. The review's probe of the in-transaction
      case still crashed it.
- The Data API transport has no such pool: it speaks HTTPS through the SDK, and an SDK failure rejects
  the call that made it.

## Every app runs its own contract suite, in its own database (2026-11-17, `starter-contract-suite`)

- **A suite that names its app is a suite for one app.** `vitest.contract.config.ts` held a literal,
  `CONTRACT_APP`, and `init-app` rewrote it and copied the showcase's suite into the starter to keep it true.
  The suite is now `defineContractSuite({ database })` in `tests/support/contract-suite.ts`, the config
  builds one project per `apps/*` that has a `tests/contract`, and nothing is copied or rewritten on eject.
- **One database per migration set, on a shared server.** Two apps' migrations both start with 0001-0999 and
  then differ, so the second `migrateToLatest` over the first's database reports corrupted migrations. The
  names are `<slug>_contract`, `keel_contract` and `keel_data_api_contract`. `app_user` is a cluster role, so
  every suite after the first finds it, which is the owner pass's "already exists" branch and the one CI's
  service container takes.
- **A test helper that imports `pg` has to live where the vendor fence is not.** The fence covers `apps/*/**`
  (bar `apps/*/tests/contract/**`) and `packages/*/src/**`, so the shared helper sits at `tests/support`, and
  `pg`, `kysely` and `embedded-postgres` are the ROOT's devDependencies: from that path they resolve from the
  root, and an app that lists them itself is an app an `init-app` has to remember to give them to.
- **Publishing a module moves counts in several places, and the unpinned ones drift.** Adding `./db/owner-pass`
  to `exports` moved the published-subpath count in `CLAUDE.md` and the internal-module count in
  `docs/adopting.md` (46 to 45), which `public-surface.test.ts` pins. Two more counts in `docs/adopting.md`
  (the "lists the N subpaths" sentence and the knip paragraph's "N of keel's") nothing pins, and a doc review
  found them stale after main published a subpath of its own. A run of the whole unit suite on the ejected copy
  showed the pinned internal-module count.
- **The ejected copy found three things the main tree could not.** An assertion that named `starter` (the
  app's name is whatever `init-app` made it), the doc count above, and knip's unused-devDependency finding on
  the package whose tests had stopped importing `embedded-postgres`. A gate or a test in `tests/` or
  `packages/` must not name an app, and the way to know is to run it on a renamed one.
- **`pnpm verify` does not run `test:contract`, and neither does the adoption probe.** What proves an
  adopter's suite is the scaffold gate's "an app with migrations has a `tests/contract` file that calls
  `defineContractSuite(`", and a hand run of `init-app` then `pnpm test:contract` on a scratch copy. If the
  probe should run it, that is a CI change of its own (it needs the service container).

## The authorization scan matched text (2026-11-17, `fix/authz-scan-per-verb`)

- **A text match cannot say whose path a call is on.** The scan asked whether a FILE contained `authorize(`, or an
  exemption's gate. A string, another verb, the `GET`, a dead branch and an uncalled closure all answer yes. The
  finding that started this covered the `webhooks/` exemption. Asking the same question of the main rule found six
  more false greens, and the `service/` and `simulator/` gates had two each. When a finding is about how a gate
  matches, check every rule that matches the same way, not only the one the finding names.
- **See the old gate pass before you trust the new one to fail.** Each shape was dropped into
  `apps/starter/src/app/api` and run through main's scan, then the new one (a throwaway script: write the route,
  run the suite, delete it). 16 of the 17 shapes passed main's scan: the real route rightly, and
  15 as false greens. Only the comment-only mention failed there. All 17 are cases against the real policy in `authorized-mutations.test.ts`.
- **A suite that is green on its first run has not shown it can fail.** `route-scan.test.ts` passed first time, so
  the analyser was mutated, one change at a time, each run against both suites. Every pass left survivors, and none
  was a defect the reviews had missed. Most were missing cases, now added; the two that were not are noted below.
    - the first pass, 55 mutants, left 3;
    - the second, after review round 1's fixes, 87 mutants, left 2;
    - the third and fourth, after round 2's fixes, re-ran the earlier set (retargeted where the code had moved) with 41
      new ones, and left 3, one of them equivalent: it removed a branch the walk already covered, so the branch went;
    - the fifth, after round 3's fixes, 17 mutants, left 1, which was a more accurate scope rather than a defect, and
      the code took it.

    Re-run a mutation pass whenever the analyser changes.

- **Three review rounds found the gate itself spoofable three ways.** Round 1 found a local look-alike passing as the
  gate (`const isSimulated = true`) and a 404 branch that mutated before it returned. Round 2 found an alias passing
  as the gate and a branch whose response argument ran code through `toJSON`. Round 3 found a global constructor that
  does I/O in the thrown error. The fix that converged was one rule for every gate name (`gateName`: a value import,
  under its exported name) and one for every value the 404 builds (`isLiteralValue`: literals only). Instance-by-
  instance patches would not have converged.
- **TypeScript's binder does not see every redeclaration in a JS file.** `function check` and `var check` in one scope
  of a `.js` file get separate symbols, and an exported function gets an export symbol of its own. So
  `symbol.declarations` shows one declaration each time. `isRedeclared` reads the syntax instead.
- **A shorthand destructuring target's symbol is the property, not the variable.** For `({ POST } = …)`,
  `getSymbolAtLocation(name)` returns the object literal's property. The variable written is
  `getShorthandAssignmentValueSymbol`. A test written for the obvious case found this. The code had used the wrong call.
- **`getExportSpecifierLocalTargetSymbol` works without import resolution.** For `export { h as POST }` it returns
  the local symbol, an alias whose first declaration is the `ImportSpecifier` when `h` was imported. That is enough
  to follow it by hand. `noResolve` programs bind each file correctly, and the 81 route files here (both apps and the fixture, 2026-11-17) take 100 to
  165 ms over three runs.
- **Prettier pads a markdown table to its widest cell.** Adding the resolved row to `.claude/future-tasks/index.md`
  re-padded the whole Resolved table, so the diff touches every row of it.

## The package-model spike (2026-11-17, `docs/adr-package-model`)

- **A workspace symlink hides every package-resolution question.** `node_modules/keel` is a link whose real path
  is `packages/keel`, outside `node_modules`, so every tool treats keel as first-party source. Installed from a
  packed tarball, keel really is in `node_modules`. esbuild and tsx then ignore tsconfig `paths` for its files, so
  `@app-config/*` stopped resolving in both, while `tsc`, Turbopack, Vite and Vitest still applied their aliases.
  To learn what a consumer gets, `pnpm pack` the package and install the tarball outside the workspace.
- **Count a fork's divergence by blob, not by diff.** Asking whether each differing file's blob exists in keel's
  object store separates "an older keel version" from "a local edit" without a merge base. Pages'
  `packages/keel` had 45 differing files and 0 local edits.
- **See the singleton check fail against the mistake it guards.** An unmet peer range did not produce two copies:
  pnpm linked keel to the app's `react` and printed a warning. Moving `react` into keel's `dependencies` did
  produce two, and the install was silent.

## The move to `safeinsights/sssb`, and the rename (2026-11-17, `chore/move-and-rename-sssb`)

- **Earlier entries, and their numbers.** Every entry above this one was written in `jpslav/keel`, under the name
  keel. A bare PR number above (`#54`) is a PR in `jpslav/keel` (jpslav/keel#54); this repository's PRs number
  from 1 again. keel above means SSSB, `packages/keel` is `packages/kit`, `keel/…` is `@sssb/kit/…`,
  `@app-config/*` is `@sssb/app-config/*`, and a `keel/…` rule id is `sssb/…`.
- **pnpm installs a workspace project's own optional peers.** `peerDependenciesMeta.optional` keeps a consumer's
  install from fetching the peer, but in the workspace that declares it, pnpm 11 still requested
  `@sssb/app-config` from the registry. Declaring the peer in `peerDependenciesMeta` alone keeps it optional and
  the install offline; a packed copy installed beside a `link:` seam still links it.
- **A probe has to fail for the reason it names.** The first lint probes for this rename ran
  `eslint --format unix`, a formatter ESLint no longer ships, so every lint probe exited non-zero before linting
  anything, the controls that should have stayed green included: a column of reds, none of them evidence. Read which rule fired (`--format json`, then each message's
  `ruleId`), and run a control that must stay green beside each probe that must go red.

## Pack and consume (2026-11-17, ADR-0014 P2)

- **`pnpm <script>` puts this repo's `node_modules/.bin` first on PATH**, and every child inherits it. A consumer
  workspace driven from such a script ran SSSB's own `tsx` where it had not installed one, and passed (probe:
  `tsx` left out of the consumer, PATH strip disabled). `scripts/pack-and-consume.mjs` strips every PATH entry
  under the repo, and pnpm's `npm_*` variables, from the environment it runs the consumer with.
- **A consumer typechecks only what it reaches.** A framework module the app never imports is not in its `tsc`
  program, so a new error there stayed green until each consumer app re-exported every published subpath.
- **`vi.mock('server-only')` in the app's test did not stop the framework's own import of it from throwing.**
  Exercise a registry that imports `@sssb/kit/adapters/index` through `next build`, not a unit test.
- **`next typegen` rewrites the app's `tsconfig.json`** (it adds `incremental: true` when absent). A second
  `tsc` run with other options then shares the build-info file; pass `--incremental false` to each check run.
- **pnpm's hidden hoist lends a dependency's undeclared imports.** `@types/pg`, declared by the consumer app,
  reaches the framework's copy only through `node_modules/.pnpm/node_modules`, which is not an ancestor of the app's
  own `node_modules`. Resolution succeeding proves nothing about what the package declares; read the imports.
- **Timings.** A full local run with a warm pnpm store took 77–88s. On CI, with a cold cache, the script took
  163s inside a 3m12s job: install 22s, the two typechecks 33s, unit tests and conformance 26s, `next build`
  22s, e2e 54s (Playwright's browser and its OS packages included).

## Dependabot does not refresh the pack-and-consume lockfile seed (2026-11-17, `chore/post-p2-cleanup`)

`scripts/pack-and-consume/consumer-lock.yaml` is the lockfile seed the `pack-and-consume` job installs its
adopter-shaped workspace from. A Dependabot PR bumps `pnpm-lock.yaml` and the manifests, never that file, so after
one merges the seed is behind until a later PR runs `pnpm pack-and-consume --update-lockfile` and commits what it
rewrites (`deps/react-19-3` did so by hand). The job stays green meanwhile, by design: pnpm keeps each seeded
resolution whose specifier still matches and resolves afresh only what moved, so the consumer still installs and
the framework is still proved against what the ranges allow. What the drift costs is a standing notice and a
re-resolution on every run: the script compares the seed with what the install resolved and, when they differ,
prints the line "the consumer's resolution moved from its seed" (a `::notice` annotation on CI;
`scripts/pack-and-consume.mjs:1040-1043`). The script's own comment already says that a Dependabot PR cannot refresh
the seed and that this is "a prompt", not a failure (`scripts/pack-and-consume.mjs:1038-1039`). Why a moved range is
re-resolved and nothing else is: `scripts/pack-and-consume.mjs:622-625`.
Nothing makes anyone act on it.

Proposed, not built, since either changes how the check behaves:

- **A cheap gate:** fail the job on a pull request from someone other than Dependabot when the seed has drifted, so
  the first human PR after a Dependabot merge carries the one-line refresh. It reuses the drift count the script
  already computes. The cost is that an unrelated PR goes red for drift it did not cause, which is what the seed
  exists to avoid for third-party releases, so it should stay a notice if that matters more.
- **The Dependabot-side fix:** a workflow on Dependabot's pull requests that runs `pnpm pack-and-consume
--update-lockfile` and pushes the result to the branch. It needs a token able to push to a Dependabot branch, which
  is a repository settings decision for JP: a push made with the workflow's default token does not start the checks
  again, so it takes a personal access token or an app token.

## Union merge for the two append-only records (2026-11-17, `chore/post-p2-cleanup`)

`.gitattributes` gives `docs/decision-log.md` and `docs/build-notes.md` git's built-in `union` merge. Two branches
that each append an entry at the end of one of them used to stop `git merge` on a conflict, which happened on nearly
every PR on 2026-11-17; with `merge=union` git keeps the added lines of both sides and does not stop. Probed in a
scratch repository: two appends to one file conflicted without the attribute and merged with it, and the entries came
out joined without the blank line that separates them, which `pnpm lint:fix` restores.

The one risk: union keeps both sides' lines wherever they overlap, so two edits of the SAME line leave both versions
in the file, with no conflict to say so (the probe left `RIGHT` and `LEFT` one above the other). Both files are meant
to be appended to and never edited, so this should only follow an edit of an existing entry. After a merge that
touched an entry already in the file, read that entry again before committing.

It applies to merges git performs: `git merge origin/main` on a branch, which is how this repository takes main in.
Whether GitHub's own merge, for the mergeability check and the merge button, honours the attribute is not verified
here, so a PR can still show a conflict there that a local merge of `main` resolves.

## Package hygiene (2026-11-17, ADR-0014 P3)

- **`files` takes negations, and order matters.** `["src", "!src/**/*.test.ts", …, "src/i18n/namespaces.test.ts"]`
  under `pnpm pack` drops the tests and keeps the files named after the negation. Check the tarball's list, not
  the manifest: `pnpm pack --dry-run --json` in `packages/kit`.
- **Read a `NEXT_PUBLIC_*` variable with a dot.** Next documents inlining `process.env.NEXT_PUBLIC_*` in that
  form, and `noPropertyAccessFromIndexSignature` refuses it on `process.env`'s index signature.
  `(process.env as { NEXT_PUBLIC_SENTRY_DSN?: string }).NEXT_PUBLIC_SENTRY_DSN` passes the flag, and SWC strips the
  cast back to the dot form. Probe: a showcase `next build` with `NEXT_PUBLIC_SENTRY_DSN` set to a marker put the
  marker in a client chunk. Whether the bracket form, `process.env['NEXT_PUBLIC_SENTRY_DSN']`, is inlined too was not
  probed.
- **`readlink -f apps/<app>/node_modules/<pkg>` misses a package the app finds at the root.** `@types/react`,
  `@types/node` and `typescript` are root devDependencies, so an app has no `node_modules/@types/react` of its
  own and resolves the root's by walking up. Compare the NEAREST `node_modules/<pkg>` instead, walking up from each
  of `packages/kit` and the two apps (part 5's one-copy rule, checked by hand here until `sssb doctor` runs it); at
  this step `react`, `react-dom`, `next`, `next-intl`, `@mantine/core`, `@types/react`, `@types/node`, `kysely`,
  `typescript` and `vitest` resolved to one directory each.
- **TypeScript takes no types from a `.mjs` under `node_modules`, even with `allowJs`**, at its default
  `maxNodeModuleJsDepth` of 0. `src/testing/tmp-dir.ts` imports its marker from `./tmp-dir-marker.mjs` (plain
  `.mjs`, so the leak guard can import it under bare node). In this repo `allowJs` reads it; from the tarball the
  import is `TS7016`. `tmp-dir-marker.d.mts` declares it. knip sees no importer of a declaration file, so
  `knip.json` ignores that one file in `packages/kit`, by name.
- **The compiler contract is wider than the strict set.** The framework's own files also need, from the app's
  tsconfig: `strict`, `moduleResolution: "bundler"`, `jsx` always set (`react-jsx` or `preserve`), `dom` in `lib`
  for the components, and `skipLibCheck`. The counts, and how they were measured, are in
  `packages/kit/tsconfig.strict.json`'s header. Options that gave no error in the same measurement, and none over
  the strict set either: `verbatimModuleSyntax`, `jsx: "preserve"`, `noUncheckedSideEffectImports`,
  `module: "preserve"`, `target: "es2020"`, `strictBuiltinIteratorReturn`, `allowImportingTsExtensions`.

## Transitive advisories (2026-11-17, `deps/advisories`)

- **`pnpm update -r --depth Infinity <names>` does not always move a transitive dependency.** It refreshed
  `brace-expansion`, `js-yaml`, `nanoid`, `source-map-js` and `zod`, but left `fast-uri` 3.1.3 and `browserslist`
  4.28.5 where they were, run twice, with patched versions inside every parent's range. Deleting those packages'
  `packages:` and `snapshots:` entries from `pnpm-lock.yaml` and running `pnpm install` made pnpm re-resolve them
  (it reports the lockfile as broken, then fixes it). Check the result with `pnpm install --frozen-lockfile`.
- **Prove what a bundle holds from the bundler's own module list.** Next's chunks name modules by their
  `node_modules/.pnpm/...` path; the static demo's list comes from Rollup's `this.getModuleIds()` in a scratch
  plugin; the migrator's from an esbuild metafile.

## `@sssb/cdk` (2026-11-18, ADR-0014 P9)

- **Import aws-cdk-lib as a namespace, never by default.** Under tsx, when a CommonJS app (`infra/app.ts`, in a
  package with no `"type"`) loads the construct, tsx compiles the ESM construct to CommonJS, and aws-cdk-lib's
  `module.exports` carries `__esModule`, so a default import is `undefined` (`Cannot destructure property
'aws_budgets'`). `import * as cdk` works there and under plain Node ESM alike.
- **An esbuild alias beats the nearest tsconfig's `paths`.** In this repo the files of `packages/kit/src` have no
  tsconfig of their own, so the one esbuild finds is the root's, whose `@sssb/app-config/*` points at the test
  fixture. With `--alias:@sssb/app-config=<app>/src/app-config` the bundle names the app's migration index and none
  of the fixture's, and without it the synth fails on every one of the app's migrations.
- **A construct validation is where to read what will be deployed.** `node.addValidation` runs inside `app.synth()`
  after every construct has had its say, so the server's environment is final there; rendering the function's
  `CfnFunction` through `_toCloudFormation()` includes escape-hatch overrides, which `addEnvironment` bookkeeping does
  not. The migrator's bundle is already staged then (`<fn>/Code/Stage`'s `absoluteStagedPath`), because asset
  bundling runs in the constructor.
- **CDK caches a staged bundle for the rest of the process.** The test that tampers with one calls
  `AssetStaging.clearAssetHashCache()` afterwards, or a later synth in the same file would be handed the tampered copy.
- **The migrator bundles locally, never in Docker.** CDK's `NodejsFunction` falls back to bundling in a Docker image
  when it finds no esbuild, and there it runs from `/` with the project mounted at `/asset-input`: the seam alias,
  an absolute host path, would name nothing, and the bundle's path comments would no longer be relative to the
  project root the check computes them from. CDK looks for esbuild with its own `require` first and runs that one as
  `pnpm exec -- esbuild` (or `npx --no-install`) from the project root; failing that, it runs an `esbuild` on PATH;
  only then Docker. So the project root's own `node_modules/esbuild` is what matters: a dependency of `@sssb/cdk` is
  found by CDK's `require` through pnpm's hidden hoist, which stops the fallbacks, and then the `exec` fails
  (reproduced by P9's second review round). The construct checks the project root instead, and so refuses a project
  whose only esbuild is a global one, which CDK would accept. Read from aws-cdk-lib 2.277's
  `aws-lambda-nodejs/lib/bundling.js` and `package-installation.js`; no Docker was run.

## `@sssb/tools` (2026-11-18, ADR-0014 P4, `feat/sssb-tools`)

- **pnpm's bin shims (`node_modules/.bin/<bin>`, which `pnpm exec <bin>` and package scripts run) set `NODE_PATH` to the workspace's hoisted `.pnpm/node_modules`**, and Node's resolver
  falls back to it when a package's own `node_modules` chain has no match. So `createRequire(app).resolve('@sssb/kit/…')`
  from an app that installs no framework does not fail: it returns the hoisted copy, another app's. A tool that must
  load THIS app's instance finds it by walking `node_modules` itself (`packages/tools/src/kit.js`). The resolver's test
  runs with `NODE_PATH` pointed at a hoisted copy, and went red against the `require.resolve` version.
- **`require.resolve` picks a package's CommonJS build.** Resolving `@testing-library/jest-dom/vitest` that way and
  handing the path to Vitest's `setupFiles` loaded `dist/vitest.js`, which `require`s Vitest and fails ("Vitest cannot be
  imported in a CommonJS module"). Vitest resolves a bare setup specifier from the project root with the `import`
  condition, so the preset passes the specifier.
- **Plain Node cannot load every package's ES build.** Bundling the `dev:real` preflight as ES with externals: Node
  refused `@clerk/nextjs`'s ES build (`ERR_UNSUPPORTED_DIR_IMPORT`: it imports directories, written for bundlers), and
  then `import { Pool } from` `pg`'s CommonJS ("Named export 'Pool' not found"). tsx had hidden both, since it resolves
  like a bundler. The preflight bundle is CommonJS, and each external is the path of its `require` entry.
- **A tool that loads `next.config.ts` from elsewhere breaks a working-directory default.** With the preset taking the app's directory from `process.cwd()`, `pnpm knip` reported `./packages/kit/src/i18n/request.ts` as an unresolved import of both apps' `next.config.ts`: the next-intl request path had been computed from the repository root, where knip runs. The apps pass `__dirname`.
- **The doc-path gate did not notice the scripts moving.** A file citation resolves when its parent directory exists
  (the recipes cite files you are meant to create), and `scripts/` still exists, so `scripts/ports.mjs` and the rest
  passed. They were found by grepping for the old paths; a move that leaves its directory behind needs that grep.
- **knip entries.** `apps/showcase` and `apps/starter` ignore `@vitejs/plugin-react` and `vite-plugin-singlefile`: the
  Vite and Vitest presets load them from the app's directory at run time, which knip cannot follow, and they must be the
  app's own copies. `packages/tools` ignores its optional peers `next`, `vite` and `vitest`, which knip reports as
  "referenced optional peerDependencies": each is needed only by the entry that imports it (the Next preset's types, the
  Vite preset's types, the scratch-directory helper's `afterAll`), so a package that uses only one helper need not
  install the others.
- **A CommonJS bundle has an empty `import.meta`.** Bundling a workspace package that reads a file beside it with
  `new URL('./data.txt', import.meta.url)` into the CommonJS preflight bundle crashed with `ERR_INVALID_URL`. Rewriting
  `import.meta.url` as text fixed that and broke a file whose string literal mentioned it (`"see import.meta.url"`
  became invalid code), and `replaceAll` read `$&` in a path as a pattern. What works is esbuild's own transform with a
  per-file `define` of `import.meta` as an object: a define replaces expressions only, and covers the destructured form.
- **Vitest 4 runs every `.ts` file through Vite's plugins, even under `node_modules`.** Its module runner externalizes
  only `.js`, `.mjs`, `.cjs`, `.node` and `.wasm` files there, so a plugin's `load` hook sees the framework's
  TypeScript, JSON and CSS from an installed instance, which is what lets the presets' guard check every framework
  file a test loads.
- **A Vitest config with an async default needs its return type named.** `defineConfig(async () => ({ … }))` failed
  `tsc` (no overload matched: the inferred literal is wider than `UserConfig`); `async (): Promise<ViteUserConfig> =>`
  passes. The config is async because the presets are: they `import()` the app's plugins.

## A rest destructure turned the React Compiler off for a whole component (2026-11-18, `feat/simulator-ticker-control`)

- **Symptom:** after a small change to `apps/showcase/src/app/[locale]/simulator-glue.tsx`, ESLint reported six
  "Unused eslint-disable directive" warnings for `react-hooks/set-state-in-effect`, at lines nobody had touched.
- **Cause:** the new code destructured a response with a rest element (`const { error, ...status } = body`). The React
  Compiler bailed out of the whole component, and the `react-hooks` rules that run on its analysis went silent with it,
  so every disable for them became "unused". Nothing else said so: typecheck and the rest of lint were green.
- **Lesson:** a burst of unused `react-hooks/*` disables in a component you changed means the compiler stopped
  compiling it, not that the code got better. Find the construct by bisecting (`git show HEAD:<file>` piped to
  `eslint --stdin --stdin-filename <file>` gives the before count) and write it another way.

## Union merge stranded and duplicated an edited line in the decision log (2026-11-18, `docs/fix-log-merge-damage`)

[Union merge for the two append-only records](#union-merge-for-the-two-append-only-records-2026-11-17-chorepost-p2-cleanup)
named the risk (two edits of one line leave both versions) but not its other forms. What happened: PR #19 edited the
LAST line of an existing decision-log entry (a path, `.claude/future-tasks/simulator-panel-focus-on-toggle.md` to
`.claude/future-tasks/resolved/...`) and appended its own entry; PRs #21, #22 and #23 each appended an entry too. Each
of the last three branches took `integration` in with a plain `git merge`, and `merge=union` resolved it without a
conflict, three ways wrong:

- **The old version of the edited line came back:** the "Label in Name" entry ended with the pre-rename path again.
- **The edited line was stranded.** The merge put the new entry ABOVE the edited last line of the earlier entry, so
  that line ended up under another PR's entry, where it read as that entry's last bullet.
- **It was duplicated:** #21's and #22's merges each left a copy. #23's builder noticed the same thing in its own
  merge and fixed it before pushing.

A review of "what did this PR add to the log" sees only additions, and each wrong merge was already in the branch
being reviewed, so nothing looked wrong. Two builders noticed it by chance, from a deletion in
`git diff origin/integration -- docs/decision-log.md`.

**After any merge that touches either log, read the log diff before committing or pushing:**
`git diff origin/integration -- docs/decision-log.md docs/build-notes.md` must be additions only, as one block at the
end of the file, and nothing in it may be a line another PR wrote. A deletion, a second hunk, or a line you did not
write is the damage. GitHub's "update branch" button runs a merge too; whether it honours `.gitattributes` is not
verified, so treat it the same way. The audit that found this counted, for every first-parent merge on
`integration` that touched either log, the hunks and deletions against its first parent. Everything but the cases
above was one added block. The exceptions were deliberate: #11 added a note inside the demo budget history, and #18
and #19 changed paths in earlier entries after their files moved to `resolved/`.

## `@sssb/eslint-plugin` (2026-11-18, ADR-0014 P6, `feat/eslint-plugin`)

- **`pnpm exec` installs when the workspace changed.** pnpm 11 checks the workspace before running a command and
  installs if a package was added, so a gate-probe loop that runs `pnpm exec vitest` while you create a package
  directory runs an install in the middle of a probe, and every probe after it errors instead of reporting. Finish the
  workspace change (and one `pnpm install`) before probing.
- **Flat config's `basePath` makes a preset work from anywhere.** Every block the app preset returns carries
  `basePath: <the app's absolute directory>` (its parent, for an `apps/*` root) and app-relative globs (`src/**`), so it means the same thing from the
  app's own `eslint.config.mjs`, from a workspace root's, and whether ESLint was started in the app or the root. A
  global-ignores object keeps `basePath` and is still global.
- **To retire a core rule's setting, reproduce what it matches before changing what it is called.** The fences moved
  from `no-restricted-imports` to rules of their own with the same matcher (eslint's own `ignore` options, `iu` for a
  `regex`, the specifier trimmed, `TSImportEqualsDeclaration` visited; that one's specifier is trimmed too, which
  ESLint's rule does not do) and the same messages, so each `tests/lint`
  probe kept its fragment and only its rule id changed: a diff of the expectations is a diff of names alone.
- **A third-party rule can be pinned to SSSB's options by delegation.** `sssb/no-jsx-literals` calls react's
  `jsx-no-literals` `create()` with `Object.create(context, { options: { value: OPTIONS } })`: every other context
  property comes through the prototype, and no later config block can change the options, because the rule has none.
- **What a composed config does to a file is ESLint's answer, not the config's text.** `checkFences` asks
  `calculateConfigForFile` for every source file, through the app's config and through the preset alone, and compares
  the `sssb/*` rules. That one comparison sees a rule turned off or down, a later `ignores`, a global ignore and a
  nested config file that takes over a directory (ESLint 10 looks up the config from each file's directory), none of
  which a probe at a fixed path would see unless it happened to sit there.

## `release.mjs` runs as a lone file in two release jobs, and its output is a file in a commit (2026-11-18, `feat/release-notes`)

release.yml's `push` job copies `scripts/release.mjs` out of the commit to a temp path (so a patch that rewrote it
would not be the code that judges it) and `publish` checks out three files (`.nvmrc`, `.changeset/config.json` and
`scripts/release.mjs`); neither has `node_modules`, and neither has `scripts/release-notes.mjs` beside it. A static `import './release-notes.mjs'` would have failed both with
`ERR_MODULE_NOT_FOUND`, in the one job that holds the release app's key, after the release was already planned. So the
notes module is imported inside `check` and `prepare`, and `tests/tooling/release.test.ts` copies `release.mjs` alone
and runs it. A script run through a symlinked temp directory (macOS's `/var`) also never reaches `main` if it compares
`process.argv[1]` with `import.meta.url` as plain strings; both scripts compare real paths.

Two things review found in the first version of the notes file, both about what a release commit must pass:

- **Anything `prepare` writes into the tree is checked by `pnpm lint`.** The notes were first written with two blank
  lines between sections. Prettier flags that, so `checks` would have gone red on the release commit, after its tag
  was pushed, and `release.mjs wait-for-checks` would then have refused to publish. A test runs the notes through the
  repository's prettier config (`resolveConfig(file, { editorconfig: true })`: the API, unlike the CLI, ignores
  `.editorconfig` unless asked, and the 120-column width lives there).
- **A frontmatter reader that is stricter than the lint breaks a release late.** `verify-release` reads each changeset
  with its own small reader. When the lint was widened to what Changesets reads (a BOM, `#` comments, a quoted bump)
  the reader was not, and a changeset the PR checks accepted would have failed in `push`. The reader is now the same
  grammar and a test feeds both the same forms.

## The contract runner in `@sssb/kit/testing/contract` (2026-11-18, ADR-0014 P5, `feat/conformance-suite`)

- **The Data API pass catches what the `pg` passes cannot.** Probe: the starter's migration 1001 with its two
  `ALTER TABLE … ROW LEVEL SECURITY` statements joined into one `sql` call. `contract-owner-pass` and `contract-rls`
  stayed green (the `pg` driver runs a multi-statement simple query), and both `contract-data-api` tests went red with
  the emulator's "more than one statement in one call". Before P5 no app's tables met the Data API at all.
- **Two more gates seen red**: an opt-out typo in an app's contract test fails at collection naming the check ids,
  and an `it.only` beside `contractSuite` fails the file through the shared skip guard, listing the checks that did
  not run (a valid opt-out is listed as `[sssb:opt-out:<id>]`).
- **A seam-reaching module must not be imported at the top of the testing entry.** The repo's scaffold gate imports
  `contractDatabaseName` from `@sssb/kit/testing/contract` in the alias-free `repo` project, where no seam resolves;
  the runner therefore loads the migrations, the proofs, the Data API passes and `@sssb/app-config/identity` with
  `import()` inside its hooks and tests, as the unit suite's db checks already did.

## Vitest and Playwright behaviour the conformance tooling leans on (2026-11-18, ADR-0014 P5, `feat/conformance-suite`)

Each measured on Vitest 4.1.12 or Playwright 1.65.1; a shipped test helper runs under the ADOPTER's config, so these
bite there first.

- **A throwing `afterAll` abandons the file's remaining `afterAll` hooks.** Anything that must run after cleanup goes
  in an `aroundAll` (teardown after every `afterAll`). Vitest reads `aroundAll`'s second parameter as fixtures and
  refuses anything but a destructuring pattern, so an unused one is `{}` (with a justified `no-empty-pattern`).
- **`vi.stubEnv` is undone before every test under `unstubEnvs: true`**; a value that must hold for a whole check is
  assigned (`setDataRoot`). **`vi.doMock` hands the REAL module to an import made while its factory is still running**,
  so two concurrent tests importing a mocked module race (`describe.sequential` fixes it).
- **Under `isolate: false` a module loads once per worker**: a hook it registers at load belongs to the first file,
  and a client it caches on `globalThis` outlives the file.
- **`vitest list`**: `--json=<file>` writes the list (`--outputFile` is ignored); a file that throws while collected
  makes it exit 1 and write nothing; `--filesOnly` runs no `globalSetup`, a full list does. A bare `vitest` walks up
  to the first `vitest.config.*` or `vite.config.*`, and never reads a `vite.config.*` beside a `vitest.config.*`.
- **`playwright test --list`** starts no `webServer`, runs no global setup and needs no browser, but one spec that fails
  to load makes it list nothing. Its JSON report holds only the first entry of a `globalSetup` array; write it with
  `PLAYWRIGHT_JSON_OUTPUT_FILE`, since a spec's own output shares stdout.
- **`sssb doctor` found two copies of `next` in the ejected adoption probe**, which nothing had seen: the lockfile
  held two `next@16.4.6` variants, one per `@opentelemetry/api` (1.9.1 and 1.10.0, `next`'s optional peer, pulled in
  by different SDKs), and `init-app --eject-showcase` plus `pnpm install --no-frozen-lockfile` gave the app one and
  the kit the other. Two `next` instances mean two `next/headers` request stores. `pnpm dedupe` left one
  `@opentelemetry/api` and so one `next`; `pnpm dedupe --check` shows whether a lockfile has drifted back.
- **`knip.json` names `packages/kit/src/testing/e2e.ts` as an entry of the kit.** Its `exports` target is the compiled
  `dist/testing/e2e.js`, which exists only in a packed tarball, so knip cannot map the export to the source, and once
  the showcase (its one importer) is ejected the file reads as unused. An entry, not an `ignore`, so its own imports
  are still checked.
- **The pack-and-consume job installs the kit's own dependencies** (`pnpm install --frozen-lockfile --ignore-scripts
--filter @sssb/kit`) because the kit's `prepack` builds that entry with esbuild and typescript; the root's
  `prepare` needs the whole repo, hence `--ignore-scripts`.

## The first release candidate (2026-11-18, ADR-0014 P7)

- **Changesets 3's pre mode is not Changesets 2's.** `changeset pre enter rc` writes only `{"mode": "pre", "tag":
"rc"}`; there are no `initialVersions` or `changesets` lists. `changeset version` moves each consumed changeset to
  `.changeset/pre/<name>.md` (`@changesets/read` gives it the id `pre/<name>`, and `assembleReleasePlan` skips those in
  pre mode) and numbers the candidate from the packages' current versions: `semver.inc(version, type)`, then
  `-rc.<one past the highest -rc.N in the fixed group>`. So `0.1.0` with a minor is `0.2.0-rc.0`, a patch after it
  `0.2.0-rc.1`, a minor after that `0.2.0-rc.2` (`inc` of a prerelease returns the release it leads to). Read from
  `@changesets/assemble-release-plan@7.0.0`'s `incrementVersion` and `getPreInfo`, and seen in this repository.
- **Changesets' `ignore` takes globs, not negations.** `["!@sssb/*"]` ignored nothing; `["*", "@app/*"]` ignores every
  unscoped package and the seed, and leaves `@sssb/*` (a `*` does not cross the scope's `/`). A changeset naming an
  ignored package beside an `@sssb/*` one makes `assembleReleasePlan` throw ("mixed changeset"), so `check` reports the
  name first and skips the plan.
- **A test of a workflow's shell runs it from the workflow.** `tests/tooling/release-prerelease-job.test.ts` reads the
  `prerelease` step out of `release.yml` and runs it as GitHub does (`bash --noprofile --norc -eo pipefail`) against a
  fake `gh` holding the release in a file, so the test cannot drift from the step. Seen failing: with the download check
  turned into `true`, the "other bytes" and "stray file" cases go red.

## `@sssb/create` and pack and consume's generated shape (2026-11-18, ADR-0014 P12, `feat/sssb-create`)

- **Packing `@sssb/create` needs a pushed, clean `HEAD`.** Its `prepack` refuses a commit no remote-tracking branch of
  `safeinsights/sssb` holds (as of your last fetch) and an `apps/starter` or `packages/kit/src/guide.md` that differs
  from it, untracked files included. `SSSB_CREATE_UNPUSHED_PIN=1` turns both into warnings, for a tarball nothing will
  run on GitHub; pack and consume sets it except on a push to `safeinsights/sssb`. And the template is the files git
  tracks: **`git add` a new starter file** before a local pack or the create tests will see it (a build prints the
  untracked ones it left out).
- **A signal held across synchronous work needs two event-loop turns to be dispatched.** libuv reads a pending signal
  only in the poll phase. Called from a poll callback (a `readline` answer, an `fs.readFile` callback), the next
  turn's check phase (`setImmediate`) comes before any poll phase, so a one-turn wait released the listener first and
  the run exited 0 with the Ctrl-C dropped. `signalsSettled()` in `packages/create/src/signals.js` waits two;
  `process.nextTick`, microtasks and `setTimeout(0)` do not reach a poll phase in time. Seen in a child that generates
  from `fs.readFile`'s callback: with one turn it exits 0, with two it dies by SIGINT.
- **TypeScript 6 includes no `@types` package by default.** A program of its own (`apps/starter/infra/tsconfig.json`)
  needs `types: ["node"]`; without it `tsc -p apps/starter/infra` fails on `node:path` and `__dirname` (6.0.3).
- **pnpm writes a `file:` specifier into the lockfile as given**, absolute path and all, in the importers and in
  `overrides`. A committed lockfile seed for a workspace generated with `--sssb <dir>` therefore holds tokens for the
  tarball directory and the group's version (`scripts/pack-and-consume/checks.mjs`, `SEED_TARBALLS` and
  `SEED_VERSION`), or it would differ on every machine and every release candidate.
- **An app package named like a dependency is mistaken for it.** pnpm handed an app named `ws` the `ws` package's
  optional peers, so the generator refuses a slug that names a package the workspace installs.
- **npm's packing drops some dotfiles** (`.gitignore`, `.npmrc`), so the template stores a leading `.` in a path
  segment as `_dot_` and the generator turns it back.

## The Claude Code plugin (2026-11-18, ADR-0014 P13, `feat/claude-plugin`)

- **An installed plugin is a copy at a commit, not your working tree.** With Claude Code 2.1.280,
  `claude plugin marketplace add ./ --scope local` then `claude plugin install sssb@sssb --scope local` copies
  `plugins/sssb` into the plugin cache under `HEAD`'s SHA (`installed_plugins.json`: `installPath`
  `…/plugins/cache/sssb/sssb/<sha12>`, `gitCommitSha`). An uncommitted edit never reaches it:
  `claude plugin update sssb@sssb --scope local` says "already at the latest version" until you commit, then moves to
  the new SHA and asks for a restart. To run the tree as it is, start the session with
  `claude --plugin-dir plugins/sssb` (`claude plugin list` then shows `sssb@sssb` and `sssb@inline`; the docs say the
  `--plugin-dir` copy wins). Claude Code's docs ("In-place and copied plugins") describe a local marketplace's
  relative-path plugin loading in place; 2.1.280 did not, so check `installPath` before trusting either. Reproduce
  with a scratch `CLAUDE_CONFIG_DIR` in a scratch clone, never your own config.
- **`pnpm add` in a generated workspace drops the kit's seam link.** `pnpm --filter <app> add <pkg>` (pnpm 11.14.0)
  re-resolves the app's `@sssb/kit` without its optional `@sssb/app-config` peer: the lockfile loses the
  `(@sssb/app-config@apps+<app>+src+app-config)` suffix, `sssb doctor` fails "has no seam linked" and typecheck fails
  inside the kit. `pnpm install` and `--force` do not restore it. Edit the app's `package.json` and run
  `pnpm install` instead; after an add, keep the manifest, `git checkout HEAD -- pnpm-lock.yaml`, and install.
  `.claude/future-tasks/pnpm-add-drops-seam-link.md` has the repro and the candidate fixes.
- **`claude plugin validate --strict` fails a plugin that declares no `version`**, on one warning
  (`version: No version specified. Consider adding a version following semver`), and reports it again from the
  marketplace (`plugins[0] plugin.json → version: …`). SSSB's plugin leaves `version` out on purpose (a pinned string
  freezes users on the cached copy), so its gate filters exactly that line; any other warning still fails.
- **A plugin's commands are instructions, so their facts drift like comments.** A claim check found a command naming
  the showcase's ticket route as the producer of `ticket.assigned` when the route only calls `applyTicketChanges`
  (`apps/showcase/src/domain/ticket-changes.ts`), and a job context missing its `llm` port. The plugin's gate proves
  references exist, not what they do; open the referent.

## `pnpm add` and the seam (2026-11-18, `fix/pnpm-add-seam-link`)

- **Fixed: the P13 note above ("`pnpm add` in a generated workspace drops the kit's seam link") no longer holds** for
  a workspace `@sssb/create` writes now. Its seam is a workspace package (`workspace:<slug>-app-config@*`), which
  pnpm's partial installs keep linked; ADR-0014's addendum "the seam is a workspace package" has the cause. (The
  task that note cites is now `.claude/future-tasks/resolved/pnpm-add-drops-seam-link.md`.)
- **The cheap probe is the lockfile, not doctor.** `grep -c '(@sssb/app-config@apps+<app>+src+app-config)'
pnpm-lock.yaml` counts the kit's peer suffix (2 for one app: its importer entry and its snapshot key); it drops to
  0 the moment pnpm unlinks the seam. Doctor says the same, slower.
- **pnpm self-switches to `packageManager`**, so a scratch workspace generated by `@sssb/create` runs the pinned pnpm
  whatever is on PATH; trying another pnpm means editing `packageManager`, not installing one.
- **To read why pnpm did something, read its bundle.** pnpm 11.14.0 bundles its code into `dist/pnpm.mjs` under its package
  in pnpm's store (`find ~/Library/pnpm/store -path '*pnpm/<version>*' -name dist`), unminified, with the source
  module named in a comment above each section (`// ../installing/deps-resolver/lib/index.js`).
- **A workspace package nested in another (`apps/<app>/src/app-config` inside `apps/<app>`) is a workspace of its own
  to knip**, which moves its files out of the outer workspace's entry patterns: give it its own entry.

## A check that walks a generated directory has to be run over a tree the generator produced (2026-11-18, `fix/changeset-pre-dir`)

`tests/tooling/changesets.test.ts` was written when `.changeset/` held only `config.json`, `README.md` and the changesets,
and it asserted that the directory held no subdirectory. The release flow's pre mode then wrote `.changeset/pre/` into the
tree, and the first release commit failed its own CI on that assertion. The release tooling itself had been taught about
`pre/` and tested against fixtures that include it; this test, which reads the real tree, was not. The lesson is the
fixture's, not the assertion's: when a tool writes into a directory other checks walk, the test that proves the tool
works has to run the walkers over what it left. `tests/tooling/release-pre-mode.test.ts` does, and the first thing to do
with a red release commit is to rebuild its tree in scratch and run the failing test over it (`rm -rf .changeset`, extract `git archive <sha> .changeset` in its place, and afterwards
`git restore --staged --worktree .changeset && git clean -fd .changeset`; extracting over the old directory leaves the
old pending files beside their `pre/` copies, which is not that tree).

## A worktree you were given can be taken over by another session (2026-11-18, `fix/starter-small-fixes`)

A child session started in the manager's worktree switched branches in it, and another session then checked out its own
branch there while the first still had staged work: the first commit landed on the second session's branch, with two of
its files in the commit. Recovery that touched nothing of the other session's: `git reset --soft`, unstage
only the files that were not mine, save the rest with `git diff --cached --binary`, restore exactly those paths, then
`git worktree add` a private worktree on the branch and `git apply --index` the patch. The lesson is the same as the
rule about shared checkouts, one level down: read `git branch --show-current` and `git status` before every commit in a
worktree you did not create, and `git show --stat HEAD` after it.

## A diff you apply to files an adopter owns needs one rule: found exactly once, or refuse (2026-11-19, `feat/remove-starter-items`)

`sssb remove-items` applies diffs of the starter to an adopter's app. Two things were learned writing the applier. First,
the context lines of a hunk are what make it safe, and fewer than three of them at the start or end of a file is not a
reason to pin the hunk there: pinning it refused a file whose only difference was a comment added above the imports.
"The text it names occurs once" is the whole rule, and it refuses both an edited hunk and an ambiguous one. Second, a
deleted file has to be checked as a whole, not as a hunk: a patch that deletes `items-card.tsx` and finds its lines in a file
that also has a line the adopter appended would otherwise remove the matched lines, keep the adopter's, and then delete the
file with it, so the applier requires nothing to remain after the removal. The test that holds this (`tests/tooling/remove-items.test.ts`) runs the real CLI over an app
the generator wrote, which is also what catches a starter change that makes a hunk stop applying.

## An `import()` inside Vitest is not how Node loads a module (2026-11-20)

The Migrator's ESM bundle threw `Dynamic require of "events" is not supported` in Lambda, and the first version of the
test that loads it (`packages/cdk/src/sssb-app.test.js`, "every Node.js Lambda SssbApp builds loads in Node") passed
against that very bundle: Vitest runs an `import()` through its own module runner, which supplies a `require` that
plain Node does not. Loading in a child `node` (`spawnSync(process.execPath, ['--input-type=module', '-e', …])`) went
red at once. A test that claims "it loads in Node" has to load it in Node.

## The first live run of four cutover rows (2026-11-21, SSSB 0.6.1, `docs/live-proofs-0-6-1`)

An adopter ran SSSB 0.6.1 in its own sandbox: a `SssbApp` stack on the Data API transport, no VPC, an Aurora Serverless v2
database, and a Clerk sandbox instance shared with other uses. It reported four rows of `docs/cutover-checklist.md` as
passing. This records what ran live and what is still held by tests alone. It closes no row: each adopter closes its own
(and `data-api` is still open until its runbook has run end to end).

- **`deploy-pipeline`: the first deploy and the Migrator, on the Data API shape.** `cdk deploy` of the stack succeeded, and
  the Migrator, invoked on an empty database, returned `{"ok":true}` with the framework's migrations (through 0017) and the app's 1001-1005 applied. So the Migrator bundle loads in Lambda and migrates over the Data API: until now only
  `packages/cdk/src/sssb-app.test.js:1642` showed that it loads. **Not reported:** the `pg` network shape's first migration, a PR preview
  and its teardown, `Content-Type` of uploaded static files, and a stack outside us-east-1
  ([safeinsights/sssb#133](https://github.com/safeinsights/sssb/issues/133)).
- **`data-api`: the server, the Migrator, the app's own provisioning Lambda and the scheduled tick all ran over the Data
  API.** Provisioning wrote a tenant, its home org and a `job_schedules` row, and ran `SET LOCAL ROLE app_user` (and the
  app's own role) inside a transaction; the tick returned `{ok:true, spawned:1}` and the in-process job ran to completion.
  This is the transport's first run outside its emulator, including the paused-cluster resume, and it is a report, not the
  row's runbook: nothing here says the runbook's step-by-step reads (the refused result types, the wire format, a unique
  violation's error format, `db-role-not-superuser` on the secret's user) were run one by one. The cold-start cost is below.
- **`auth-tenancy`: `AUTH_TENANCY=single` ran against a real Clerk instance.** A real user with no tenant metadata signed
  in and was placed in the tenant, and an app route answered with the role the app's own bootstrap rule gives. **Not run
  live:** a user whose metadata names another tenant (the adopter knew of none), so the refusal view and its
  sign-out are proven by tests only. The `multi` default, `getCurrentUser`'s read count against Clerk's rate limits
  and the decision the row asks for about a Clerk instance shared with another product (its users are placed in the home org) were not reported either.
- **`auth-dev`: `AUTH_ORG_SOURCE=fixed` with `AUTH_DEFAULT_ROLE=none` ran against a real Clerk instance.** The same user,
  with no Clerk organization membership, signed in, landed on the dashboard, and acted through the app's own rules (a
  publish, a user lookup, and an approved sign-in of another kind of client whose token then published and was revoked); the header named the
  tenant slug. The cutover row said `withAuthProxy` had never run against a real instance; this run took signed-in requests through it, a page and an app route. Whether Clerk's handshake redirect fired was not recorded.
  **Not run live:** a second user the app's rules refuse (the adopter had one test user), so a person with the role `none` being
  refused is proven by tests only. Nothing in the report covers `CLERK_JWT_KEY`, the accept-invite round trip,
  `listMembers`' `Membership.id`, `getMember` or the auth port's contract suite against the real provider.

**A cold first request took 26.0 s on Aurora at minimum capacity 0 ACU**, the cluster itself resuming in 12-14 s, which
is 2.3 s short of `SssbApp`'s 30 s server timeout. The dialect retries `DatabaseResumingException` after 1, 2, 4 and 8 s and
each call backs off on its own (`call` in `packages/kit/src/adapters/real/rds-data-dialect.ts`), so a request that makes more than one call in the cold window can run out of time.
It is filed as [safeinsights/sssb#183](https://github.com/safeinsights/sssb/issues/183), which also holds what the
runbook and the `data-api` row should say about it. Until it lands, an app that scales to zero keeps database calls out of
its first paint, as this adopter did (no call before first paint, one after).

## The pg transport's TLS, proven against a local server (2026-11-27, `fix/pg-ssl-mode`)

- **`knip.json` ignores the `openssl` binary in `packages/kit`**, its one `ignoreBinaries` entry. The TLS contract test
  (`packages/kit/src/adapters/real/db-tls.contract.test.ts`) makes a throwaway certificate with the `openssl` CLI, which
  no package provides: Node can parse a certificate and cannot make one, and committing a key for the test would put a
  private key in the tree for gitleaks to flag. CI's Ubuntu runners and macOS both have it.
- **`pg` lets the URL override the `ssl` option.** Its `ConnectionParameters` merges what `pg-connection-string` parses
  out of `connectionString` over the config it was handed, so `?sslmode=disable` on a URL beats `ssl: {...}` in code
  (pinned by `packages/kit/src/adapters/real/db.test.ts`). That is why `createRealDb` refuses a URL with any `ssl*`
  parameter rather than trusting its own option to win.
- **`rejectUnauthorized: false` turns off the host check too**, not only the chain: Node acts on `checkServerIdentity`'s verdict only
  when it rejects unauthorized certificates. Weakening the option in `db.ts` turns both of the contract test's refusal
  cases red, which is how the test was seen to fail.

## A world per Playwright worker, from the config alone (2026-11-27, `fix/e2e-worker-worlds`)

- **Each Playwright worker process loads the config itself, with `TEST_PARALLEL_INDEX` already set** (checked on
  1.65.1 with a three-worker throwaway project: three config loads, one per index, each test answered by its own
  worker's server). So a config can compute `use.baseURL` per worker from the variable, and a module a spec imports can
  resolve that worker's data directory at load time, with no fixture and no edit to a spec's imports. The runner's own
  load sees no index (world 0). An index is kept by a worker that replaces one that failed, so a retry lands in the same
  world.
- **`webServer` entries start one after another, each once the one before it answers** (the same project: a server
  that took 3 s to listen, and the next started 3.9 s after it). That is what lets one entry build and every later one
  only serve the build: each `sssb serve-standalone` has copied its static assets before any test sends a request, so
  the copy into the one shared server directory never races a request.
- **`next dev` cannot do this**: Next 16 allows one dev server per app directory (safeinsights/sssb#113's first attempt
  died on "Another next dev server is already running"), so the worlds are a production-build feature.

## Turbopack traces the whole project for a dynamic `cpSync` (2026-11-27, `feat/simulator-host-snapshots`)

Serving the Snapshots paths from the kit's Simulator host brought `adapters/fake/simulator-admin.ts` into the graph a
generated app's server builds, and pack and consume failed: "the standalone server ships TypeScript source". Next 16's
Turbopack says why in its build output, as a warning that does not fail the build: "Dynamic filesystem access causes
tracing of the whole project", at each `existsSync`, `cpSync` or `path.join` whose path it cannot scope (the snapshot
save and restore copy loops, over `LIVE_DIRS`). It then copies every file it can reach, the kit's `.ts` sources
included, into `.next/standalone`. The fix is its documented opt-out, `/*turbopackIgnore: true*/` on each flagged
argument, since those paths are the world's data at run time and never code. To find the next one: `next build` in the
starter and read the "Turbopack build encountered N warnings" block; each warning carries its import trace. The one
left, `adapters/fake/data-dir.ts`'s `dataDir`, predates this and leaves the packed consumer's standalone clean.

## A test's pglite world is closed with its client, not only its Kysely handle (2026-12-01, `fix/data-requests-restore-export`)

After the personal-data slices met on `int-data-requests`, CI's `lint-typecheck-unit` job was shut down by the runner
partway through the unit run four times in a row, at different tests, each time while
`server-lib/personal-data-replay.test.ts` was still running, though each branch alone had passed. The cause:
`PGliteDialect`'s `destroy` is a deliberate no-op (`packages/kit/src/adapters/fake/pglite-dialect.ts`), so the file's
`afterEach`, which called only `db.destroy()`, left every restored world's whole database in memory until the file
ended. Run alone with coverage, the file's node processes peaked at about 17 GB; with `client.close()` beside
`db.destroy()`, at about 4 GB. Capping CI at two workers did not help, and was reverted. A test that opens a pglite
world per test closes the client itself; the conformance check's copies already did.

## A database read inside `withTenant` waits forever on pglite (2026-12-10, `feat/audit-list-page`)

pglite has one connection, so a call that reads the database (`personLabels`, `loadAuditActors`) made inside a
`withTenant` callback queues behind the transaction it sits in and never returns; node-postgres would hand it a second
connection and hide the bug. The audit list's `AuditHookContext.personLabels` throws when called inside, rather than
hang. A timeout around the caller does not help: it stops waiting, and the transaction keeps the connection. Read what
you need before or after the transaction, never inside it.

## A required second factor, run live against Clerk (2026-12-06, SSSB 0.19.0, `fix/pd-tick-order`)

The maintainer ran cutover row `auth-second-factor` on an app's sandbox: SSSB 0.19.0, `params.auth.secondFactor`
`'all'`, a Clerk development instance with the authenticator-app and backup-code strategies on. The results are on
safeinsights/sssb#421. The row's proof column now says what ran and what did not. It stays open: a phone-only person
(safeinsights/sssb#448) and cancelling the step-up dialog were not run, the run does not report Clerk's new-device
check (`needs_client_trust`), and each deployment walks it against its own instance. Three questions the 2026-12-04 entries of
the decision log left open are settled:

- **A code given mid-session counts, with no new sign-in.** A pending person set up an authenticator on the security
  page, gave a code ("Enter a code to continue", the step-up's `second_factor` check) and reached the dashboard in the
  same session. Clerk counts that verification in the session's factor verification age (`fva`). So the security
  page's continue path is the one a person takes on Clerk, and "Sign in again to finish" is only the fallback. The run
  does not say whether the enrolment's own confirmation counts without that further code; the page asks for the code
  either way. A step-up more than 10 minutes after the last code, before a sensitive action and before approving a
  command-line sign-in, asked for a code and succeeded, and the command-line tool then worked. The run does not say how (`fva[1]` at 0 and `getToken({ skipCache: true })`
  are what `useRealSecondFactorClient`'s `verify` relies on).
- **Clerk accepts backup codes as SSSB sends them.** A code typed as shown signed in. Another typed in upper case
  signed in, which `normalizeBackupCode` (`@sssb/kit/core/second-factor`) turns to lower case with no spaces or hyphens
  before Clerk sees it. A used code was refused.
- **A pending session's `fetch` and its navigation get different 401s.** In the pending session, a browser
  `fetch('/api/me')` answered 401 `unauthorized`, while navigating to the same route answered `second-factor-required`.
  Both refuse. The likely cause is the short-lived session token on a `fetch` that Clerk's handshake never refreshed,
  in which case the auth port reads no session at all rather than a pending one. This is the class of safeinsights/sssb#449: a client that
  sends a person to the security page on `second-factor-required` would not see that body from a `fetch` in real mode.
  The guide now says to read either 401 as a refusal.

The real adapters that ran (`RealSecurityScreen`, `useRealSecondFactorClient`, the sign-in form, `RealPendingSecurityScreen`)
now say so in their `AUTHORED — CUTOVER` headers. Their rows stay open.

## The showcase demo budget after 0.22.0 met the tour stage (2026-12-11, `merge/main-0.22.0-into-int-tours`)

- **What grew.** Merging main at v0.22.0 into `int-tours` built the showcase demo at 1,069,467 bytes, 4,467 over its
  1,065,000 budget. Neither side was over alone: v0.22.0 added the team screen's role, removal, invitation and rename
  controls, the kit's accept-invitation flow and the catalog composition; `int-tours` added the click guard, the cast
  switcher, the Simulator focus and the stage cards. These are features the showcase exists to show, not regressions,
  so the budget moves to 1,092,000 (about 2% headroom over this build, the level `check-demo-size` warns under).
- **Next time, measure before raising.** This raise was not bisected. If the next branch to merge (int-layout's frame
  and sidebar) pushes it past this budget again, bisect the merges as the 2026-11-16 entry describes before raising it
  further.

## White text on the primary color is not enough at shade 8 (2026-12-15, `fix/theme-primary-contrast`)

- The early note above that tenant hues "must be chosen to pass at shade 8" is superseded: `getTenantTheme` now turns on
  Mantine's `autoContrast` with `luminanceThreshold` at 1.05 / 4.5 - 0.05, the luminance above which white text falls
  under 4.5:1, so every color gets AA text on a fill (`docs/decision-log.md`, 2026-12-15). Mantine's default threshold,
  0.3, does not align with 4.5:1, which is what `preview-row.tsx`'s comment saw.
- **A hover is a second fill.** Mantine's filled hover is the next shade darker (shade 8 to 9, but 9 to 8), with the
  same text color as at rest, so a color just above the threshold (cyan, teal) can pass at rest and fail on hover.
  Check both.
- **`autoContrast` does not reach Mantine's stylesheet.** A combobox's highlighted option and a cascader's active
  column option are painted `color: var(--mantine-color-white)` on the primary fill by CSS, whatever the theme says.
  Grep `@mantine/core/styles/*.css` for that pairing after a Mantine upgrade; `theme-contrast.test.tsx` does.

## A color's text in Mantine shares its shade with a fill (2026-12-15, `fix/theme-text-contrast`)

- `--mantine-color-anchor`, `--mantine-color-<c>-text` and `-outline` are the filled shade; `-light-color` is shade 9,
  which is also the filled hover. No palette change can darken the text without moving a fill: replace the variables
  with a `cssVariablesResolver` instead, which only a client component can pass to `MantineProvider`.
- **A light variant's hover is shade 2.** Mantine's shade 9 on it is below 4.5:1 for red, violet, indigo and blue too,
  not only the light hues. Check text on every background it sits on, hovers included.
- **Headless Chromium cannot show forced colors.** `emulateMedia({ forcedColors: 'active' })` matches the media query
  and repaints nothing in system colors. Test forced-colors rules by their selectors.
- Mantine sets a combobox option's `data-combobox-selected` when the keyboard moves (it reads `event.nativeEvent.code`,
  so a synthetic `keydown` needs `code` as well as `key`), not when `defaultDropdownOpened` renders it open.

## pglite as a peer over two majors (2026-12-15, `feat/pglite-peer-range`)

- **`knip.json` ignores the root's `pglite-0.5` devDependency.** It is `npm:@electric-sql/pglite@^0.5.11`, reached
  only through the `kit-pglite-0.5` Vitest project's alias (`vitest.config.ts`), a string knip does not follow.
- **The root declares `@electric-sql/pglite` beside the apps.** SSSB's root takes `@sssb/kit` (the kit's own tests run
  from it), so `sssb doctor` holds it to one copy of every kit peer like an app. A generated workspace's root takes no
  kit and needs none.
- **A cold pglite costs seconds, so nothing asks one for its version on the way to opening a world.** `new PGlite()`
  plus one query took 2-6 s (0.5.17 and 0.6.3 alike, 2026-12-15, a loaded laptop; 3.2-3.4 s at a lighter load): pglite
  runs initdb. The engine
  check probes only after a world fails to open.
- **Under a load average near 60, pglite suites time out at the 20 s default**, `migrate.test.ts` among them (seen on
  0.6; a cold 0.5 costs the same). `--testTimeout=300000` passed them all: when a pglite suite times out locally, look at
  `uptime` first.
- **Some of Mantine's theme helpers are client modules.** `mergeThemeOverrides` and `getPrimaryShade` start with
  `"use client"`; called from a server component they are client references, and the page fails. `createTheme`,
  `mergeMantineTheme`, `darken`, `luminance`, `toRgba` and `isVirtualColor` are not. Unit tests run them as plain code
  and pass either way: only e2e, or `packages/kit/src/theme-server.test.ts`, sees it.

## The replay's scan at size, and its progress across ticks (2026-12-17, `feat/erasure-replay-cursor`)

- **Paging a column by its distinct values is quadratic without an index.** The old scan read each page with
  `SELECT DISTINCT`, after the last value, ordered by the value, which sorts what is left of the column on every page.
  At 100,000 audit rows (a distinct subject each) it took 4.3 s on pglite, against 1.5 s paged by `id`. At a million
  it had not finished when stopped after 12 minutes. Paged by a primary key, each page is an index range and the read
  is linear. The scan now reads every person column of a table in that one pass.
- **Measured at size** with `personal-data-replay-scale.contract.test.ts`, its size and tick cap raised by
  `SSSB_REPLAY_SCALE_ROWS=1000000`, `SSSB_REPLAY_SCALE_ENTRIES=1000` and `SSSB_REPLAY_SCALE_TICKS=400`: local Postgres
  through the `pg` driver, a memory store, one-second windows, the tick's item bound of 100.
    - On an idle laptop (load average 4 to 13): seeding took 14 s, the scan 4 ticks, and the entries then ran at a steady
      34 a tick, so 34 ticks in all, every one going on from the last. That is about 2.8 hours at the five-minute tick.
    - Under load averages of 220 to 420 from parallel sessions, the same run took 221 ticks: 24 for the scan, then about
      5 entries a tick.

    The entries' throughput is the bound now, not the scan: safeinsights/sssb#842. CI runs the same test at 20,000 rows
    and 50 entries.

- **A tick's fixed cost grows with the stale entries.** Before any entry runs, a tick reads every target's row and opens
  it (a MAC check, a decryption). Under load, only 1 to 3 entries ran a tick at first, more as the targets thinned; on
  an idle laptop the rate held at 34 from the first tick, so the fixed cost matters mainly under load (#842).
- **pglite cannot show a race between two statements.** pglite runs on one connection, so two replays never
  interleave there. The review found the unlocked progress read on paper. Only a contract test on real Postgres can show
  one, and none does yet.
- **Under a load average above 200, pglite suites time out in their setup hook at 10 s.** Vitest's `--hookTimeout` on
  the command line does not reach the projects in `vitest.config.ts`. Raising `hookTimeout` in a local, uncommitted copy
  of the config is what ran them.

## A gitleaks allowlist entry with `paths` skips the whole file, AND or not (2026-12-17, `fix/gitleaks-allowlist`)

- **The 2026-11-17 note above ("unless it says AND") was wrong.** Under gitleaks 8.30.1 an `[[allowlists]]` entry that
  sets `paths` and `regexes` skips every finding in its paths with `condition = "AND"` too, and with
  `regexTarget = "line"` (safeinsights/sssb#817). The note was believed because a scan said "no leaks found", which is
  what a hole says as well. An entry now names the value (`^…$`) and the rule (`targetRules`), and
  `scripts/secret-scan-probe.mjs` plants a near-miss of each value to prove the scan still reports it.
- **`gitleaks dir` reproduces an allowlist question in a second**, against a scratch directory holding the file at the
  path the entry names: the full-history `gitleaks git` takes about 40 s here.
- **`knip.json` ignores the `gitleaks` binary at the root.** `tests/tooling/gitleaks-allowlist.test.ts` runs it when the
  version CI pins is on the PATH, and skips those cases otherwise; no package provides it (CI's `secret-scan` job
  downloads the release and checks its digest).

## The replay's reopenings in batches (2026-12-18, `feat/erasure-replay-batch`)

- **Measured** with `personal-data-replay-scale.contract.test.ts` at a million rows and a thousand entries (local
  Postgres, the `pg` driver, one-second windows, the replay's new bound of 1,000), on an idle laptop (load average
  about 10): 5 ticks. The scan took 4, as before. Then every entry ran in one 925 ms tick, which includes the tick's
  listing and the read of the progress. With the old bound of 100, the entries ran at 100 a tick in 23 to 43 ms, so
  the bound, not the window, had become the limit.
- **Under a load average near 60** the scan took 21 ticks and the entries 3 (50, 875 and 75). The scan is now what
  load slows.
- **`ON CONFLICT DO NOTHING` with no target** skips a row any unique index refuses, the partial open index included,
  and a second row of the same `INSERT` that conflicts with an earlier one. `DO UPDATE` would fail on the latter
  ("cannot affect row a second time").

## A dynamic file walk in the kit ships the kit's source with a consumer's server (2026-12-18, `feat/demo-world-budget`)

- **Mark every path a run-time walk builds, not only the `fs` call.** The demo world's size bound
  (`packages/kit/src/adapters/fake/world-budget.ts`) walks `.data` with `statSync` and `readdirSync`. With the marks on
  those calls alone, a consumer's `next build` traced the walk's `path.join(root, dir)` and shipped every file of the
  kit's `src/adapters/fake/` as TypeScript in `.next/standalone`, which pack and consume refuses. Marking each
  `path.join` argument `/*turbopackIgnore: true*/`, as `simulator-admin.ts` does, stopped it.
- **Only a consumer shows it.** In this repository the kit is a workspace link, and a starter `next build` ships the
  same 79 TypeScript files (the app's own) with the walk and without it: run pack and consume, or let CI's
  `pack-and-consume` job judge a new `fs` walk.
