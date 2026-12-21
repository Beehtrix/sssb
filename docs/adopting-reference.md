# Adopting SSSB: the reference

The detail behind [the adoption guide](adopting.md), which walks a new app from `pnpm create @sssb` to its first
release upgrade in order and links here for everything it leaves out. Read a section when you need it.

## What is yours, and what is SSSB's

Three kinds of thing are involved (see [ADR-0012](adr/0012-framework-app-line-and-registration.md) for the line
between framework and app):

- **Your workspace**, every file `@sssb/create` wrote: the app under `apps/<app>/` (its routes, its seam in
  `apps/<app>/src/app-config/`, its screens, domain, seed, catalogs and tests), its deployment in
  `apps/<app>/infra/`, the root config on SSSB's presets, the CI workflow, the owner files, the cutover checklist,
  `README.md` and `CLAUDE.md`. All of it is yours to edit. A release never changes it: where a release changes what the
  generator would write, its notes say what to change by hand ("Upgrading, step by step" below).
- **SSSB's packages**, installed as dependencies at one version, which you never edit:
    - **`@sssb/kit`**, the framework: ports and adapters, RLS tenancy, authz, jobs and schedules, webhooks in and out,
      notifications, agreements and gates, the Simulator dev and demo harness, its screens and its half of the i18n
      catalog, the conformance suite (`@sssb/kit/testing`) and the app guide. You extend it through the seam. (Its route
      wrappers necessarily stay in your `apps/<app>/src/app`: Next.js requires it.)
    - **`@sssb/tools`**, the `sssb` CLI (`sssb doctor`, `sssb guide`, `sssb check-fences` and the rest), the Next,
      Vite and Vitest presets and the tsconfig base your configs extend, and helpers for your tests: a test that needs a
      scratch directory calls `makeTestTmpDir()` / `makeTestTmpDirAsync()` from `@sssb/tools/testing/tmp-dir`, never
      `mkdtemp` (lint bans it), and `test:unit`, `test:coverage` and `test:contract` run through
      `sssb check-tmpdir-leak`, which fails the run if a directory made that way survives it.
    - **`@sssb/eslint-plugin`**, the lint fences, applied by your app's `eslint.config.mjs`.
    - **`@sssb/cdk`**, the `SssbApp` construct your `apps/<app>/infra/` stack holds.

    Beside them, pinned to the release's commit of SSSB's repository: the **reusable CI workflow** your
    `.github/workflows/checks.yml` calls, and the **Claude Code plugin** your `.claude/settings.json` enables.

- **SSSB's repository**, which you read and never copy. `apps/showcase`, a support desk (tickets, escalations,
  attachments, two job kinds, two actors, six people), exists so every framework capability has a living worked
  example; the generator never copies it. `apps/starter` (one entity, one card, two tenants, and a seam whose other
  eleven modules register nothing) is the generator's template, the app you started from. It is also the framework's
  second consumer, which is what makes the framework/app line falsifiable rather than merely asserted: anything SSSB
  reaches for that only exists because the showcase supplies it fails to compile there. SSSB's docs (this one, the
  ADRs, the recipes, the runbooks) live there too.

Apps live under `apps/`, one per product, each with its own `package.json`, configs and tests (ADR-0007). One app is
the usual shape: it sits under `apps/` so that a second app, or a package of your own under `packages/` (a CLI, an edge
function), is a sibling rather than a special case, and so that the root's commands mean the same with one app or
several. The root
commands that act on every app (`pnpm build`, `pnpm typecheck`, `pnpm test:e2e`, the fences, the demo-static trio)
fan out over `apps/*`, so they pick up a second app with no edit; the root's `sssb.apps` names the apps one by one, and
the root's Vitest configs read it, so a second app is one entry there, which `pnpm exec sssb add-app <slug>` writes with
the app ("A second app: `sssb add-app`" below). The commands that must pick ONE app
(`pnpm dev`, `pnpm tick`, `pnpm start`) name the generated app; "The workspace's scripts and gates" below lists every
root script.

## `pnpm create @sssb`

`--help` prints the usage (`packages/create/src/args.js` holds it):

```
usage: pnpm create @sssb <dir> [options]      (npm create @sssb <dir> -- [options])

Creates a new SSSB app workspace in <dir>, which must not exist or be empty: the app under apps/<slug>/ (with its
own infra/), the workspace's config on SSSB's presets, the owner files and a CI workflow calling SSSB's checks.

  --slug <slug>          the app's slug: lowercase letters, digits and dashes, from a letter. It names the app's
                         directory (apps/<slug>), its package, its cookies and its database (default: <dir>'s
                         name, lowercased)
  --name "<Name>"        the app's display name, in its copy and titles (default: the slug, title-cased)
  --repo <owner/name>    the GitHub repository the workspace will live in, for the security, conduct and issue
                         links (default: PLACEHOLDER_GITHUB_OWNER/PLACEHOLDER_GITHUB_REPO, for you to replace)
  --owner <@handle>      a code owner for CODEOWNERS, a user or an @org/team; repeat for several (default: a
                         placeholder, for you to replace)
  --sssb <version|dir>   the @sssb/* packages to depend on, at this generator's version: that version, exact or
                         with ^ or ~ (default: ^<this generator's version>), or a directory of their packed tarballs
                         (sssb-kit-*.tgz and the rest), which are then depended on by file: path
  --workflow-ref <sha>   the commit of SSSB's reusable workflow to pin (default: the commit this generator was
                         packed from)
  --yes                  do not ask before writing
  --help                 print this
```

What it refuses, before it writes anything:

- **A slug** that is not lowercase letters, digits and dashes starting with a letter, whose database name (each dash
  an underscore) is longer than 63 characters, or whose database name is a word Aurora PostgreSQL reserves (`user`,
  `select`, `postgres` and the rest). The list is a copy of `@sssb/cdk`'s (`packages/cdk/src/database-name.js`), so
  a slug the construct would refuse at synth is refused where it is chosen; `tests/tooling/create-args.test.ts`
  holds the two lists equal. When `<dir>`'s name is not a valid slug, pass `--slug`. Also refused: a slug that would
  give the app (`<slug>`), its infra (`<slug>-infra`) or the root (`<slug>-workspace`) the name of a package the
  workspace installs (`ws`, `react`, `next`, `kysely` among them), which pnpm would mistake for that package.
- **A second positional argument** (the display name is `--name`), an unknown option, and any option but
  `--owner` given twice. `--flag=value` works as well as `--flag value`.
- **A `--repo`** that is not `owner/name` in the characters GitHub allows, **an `--owner`** that is not a GitHub
  user or team (the `@` may be left off; a repeated owner is written once), **a `--sssb`** that is neither a
  directory of tarballs nor a version (`0.2.0`, `^0.2.0`, `~0.2.0`, a prerelease suffix allowed: `latest` and `>=`
  ranges are refused), or that names a version other than the generator's own (the workspace's copy of the app guide
  is the generator's version's, and `sssb doctor` fails one that differs from the installed kit's: run that version's
  `@sssb/create` instead), and **a `--workflow-ref`** that is not a full 40-character commit SHA.
- **A display name** (`--name`, or the slug title-cased) that is not one line of at most 60 columns (a wide character
  counts two) in letters, marks, digits, emoji, spaces and `. , ' ’ " & ( ) ! ? : / + % ; = ~ _ # -`, starting with a
  letter or a digit. Whitespace is trimmed and each run of it made one space. The rest are refused rather than escaped,
  because the name lands in markdown, HTML, the app's message catalogs (ICU: `{ }`, `<tag>`, `''`) and TypeScript and
  JSON strings, and must read as itself, Prettier-clean, in all of them; for the same reason `_` only inside a word, at
  most one `~`, no `#` as a word of its own at the end, no `''`, and no `&` that markdown reads as a character
  reference (`&#…`, or `&` then letters or digits then `;`: `R&D` and `Q & A` are fine, `&amp;` is not).
- **A `<dir>`** that exists and is not an empty directory, or is a symbolic link. A directory holding only `.git`,
  `.DS_Store` or `lost+found` counts as empty, so `gh repo clone` of a new repository, then
  `pnpm create @sssb .` inside it, works; those entries are left as they are.

`--yes` skips the one question it asks, "Create the <Name> workspace in <path>? [Y/n]". It asks only when standard
input is a terminal, so a script or CI never waits on it; answering `n` writes nothing.

**It writes everything or nothing.** The workspace is written into a hidden directory inside `<dir>` and moved up
into it at the end; `<dir>` itself is created if it is missing and never removed or replaced if it was there. A
failure part-way, a Ctrl-C, a `kill` or the terminal closing (SIGINT, SIGTERM, SIGHUP), also while a generator run
from a checkout builds its template, removes what that run wrote and the directories it created, and the process
ends as the signal asked.

### What it writes

- **Your app**, `apps/<slug>/`: the starter, renamed, and nothing else changed in its source. The renames are
  `APP_SLUG` and the session cookie (`<slug>_session`) in `apps/<app>/config/app.ts`, the package names (`<slug>`,
  and `<slug>-infra` for `apps/<app>/infra/`), and the display name in both catalogs (`welcome.appName`,
  `welcome.title`), the root layout's title and the static demo's `<title>`. Around it: `@sssb/*` dependencies at
  the `--sssb` you chose, `@sssb/eslint-plugin` and `eslint` added, a `tsconfig.json` on `@sssb/tools`' base that
  keeps only the app's own `@/*` alias, an `eslint.config.mjs` applying the preset, and the seam package
  (`apps/<app>/src/app-config/package.json`, a workspace package named `<slug>-app-config`, which the app declares
  under the name the framework imports, `"@sssb/app-config": "workspace:<slug>-app-config@*"`: a `link:` would be
  unlinked from the app's `@sssb/kit` by the next `pnpm add <pkg>`, `remove` or `update <pkg>` for the app). Its
  `exports` map is one pattern for the flat seam modules (`./*` to `./*.ts`) plus each directory module by name
  (`./db/migrations`), so every specifier the framework imports resolves, and a seam module a later release adds is
  exported once you write it. It declares the app's own module `type`, which for the starter is none. The app's and
  its infra's `package.json` carry no `license` (both are private; the licence is yours to choose). The app keeps
  its conformance test (`apps/<app>/src/sssb.conformance.test.ts`) and its deployment, `apps/<app>/infra/`, which
  the app's `typecheck` covers with `apps/<app>/infra/tsconfig.json`.
- **The root**: `package.json` (named `<slug>-workspace`; its scripts, `verify` included, and `sssb.apps`),
  `pnpm-workspace.yaml` (each app's seam, `apps/*/src/app-config`, among its packages; SSSB's `allowBuilds`
  approvals, `dedupePeerDependents: false`, a `peerDependencyRules` entry that silences the eslint 10 warning
  from `eslint-plugin-react` and `eslint-plugin-jsx-a11y` (delete it when both declare eslint 10), and SSSB's
  `minimumReleaseAge` with `@sssb/*` exempt), the Vitest configs on `@sssb/tools/vitest` (`vitest.config.ts` and
  `vitest.contract.config.ts`, a project for each app `sssb.apps` names), `tsconfig.json`, `eslint.config.mjs` (for the root's own files), knip, jscpd,
  gitleaks, git-ignore and Prettier-ignore configs, and lint-staged's. `.editorconfig`, `.nvmrc`,
  `.prettierrc.json`, the two husky hooks, `commitlint.config.mjs` and `.github/scripts/secret-scan-range.sh` are copied from SSSB's root as they are.
- **CI**: `.github/workflows/checks.yml`, on pushes to `main` and on pull requests, with three jobs. `sssb` calls
  SSSB's reusable workflow (`.github/workflows/app-checks.yml` in SSSB's repository) pinned to a commit, with
  `contents: read`, no secrets and `synth: ./apps/<slug>/infra`, so its checks are named `sssb / <job>` and
  `sssb / all-checks` is the one to require. Its e2e job sets `E2E_BUILD=1`, and your app's `playwright.config.ts` then
  builds and serves a production build (its `build:e2e` and `start:e2e` scripts) where it runs `next dev` locally, so CI
  runs `next build` for each app the generator or `sssb add-app` wrote (an app of yours whose config does not read the
  flag stays on `next dev`). Its `docs-only` input (false unless you set it) is a fast path for a change
  you have judged can affect none of the contract tests, e2e, static demos and synth: those jobs then report success
  without running their work, so compute it from what your own pull request changed, as SSSB's own `checks.yml` does
  (`.github/scripts/docs-only.sh` in SSSB's repository). Its `unit-shards` input (1 unless you set it, up to 8) splits
  the unit tests into that many Vitest shards on runners of their own, merged by a `unit-merge` job, and moves lint,
  typecheck and the checks into a `lint-typecheck` job beside them (`split-lint-typecheck: true` makes that move
  alone): worth it once the unit tests are your pull requests' longest job. Its `coverage` input (true unless you set
  it) set to false runs `test:unit` rather than `test:coverage`. `workspace-checks` runs knip and jscpd, which SSSB's workflow does not;
  `secret-scan` runs gitleaks with your `.gitleaks.toml` over every commit a pull request would bring to your default
  branch (measured from that branch, not the pull request's base, so a pull request opened into another branch and
  retargeted later was already read in full), and over a push to `main`'s whole history, never every branch
  (`.github/scripts/secret-scan-range.sh` picks the range; a pull request's scan fails unless your default branch is
  one the workflow's `on.push.branches` names, which the step's `PUSH_BRANCHES` repeats. If your default branch is not
  `main`, name it in both: named in `PUSH_BRANCHES` alone, pull requests pass while its pushes go unscanned;
  `sssb doctor` reports the two lists differing), then
  `sssb check-gitleaks`
  (fetched from the registry at the version range your root `package.json` gives `@sssb/tools`, so no pnpm command runs
  after the scan), which fails a `.gitleaks.toml` holding anything but `[extend]` and entries scoped to
  one value and one rule, fails a `.gitleaksignore`, and proves each entry with gitleaks: the value is skipped and a
  near-miss of it is reported. Each entry's value and rule needs a case in `.gitleaks-probe.json` (the generated
  `.gitleaks.toml`'s comment shows one); a workspace with no entries needs no file. The scan reads every changed line:
  a file `.gitattributes` marks `-diff` or `binary` (`--text`), a renamed file (`--no-renames`), and each merge against
  its first parent (`--diff-merges=first-parent`). The scan skips the paths gitleaks' default rules skip
  (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `go.sum`, `node_modules/` at any depth, `.pdf`, `.svg`, `.png`,
  font and `.bin` files, and more), so `sssb check-gitleaks --range` reads the same range again with the same rules,
  shipped in `@sssb/tools` without that path list, and your own entries: only your root `.gitleaks.toml` is skipped,
  whose regexes are the values it allows. It also pulls text stored as UTF-16 or UTF-32, which the scan cannot read as
  committed, out of the same diff and reads it. Neither reads a compressed file (gzip; a stored zip or tar is read),
  a value in a file name, a commit message or an author, a Git LFS object (the diff holds only its pointer), a
  submodule's contents, or an encoding gitleaks does not decode (a
  reversed or rot13 string, say; base64 and hex are decoded). The range script and the
  workflow run as the pull request writes them, so review a change under `.github/` as you would the workflow itself:
  `CODEOWNERS` is the place to require it (the generated one owns every path, and a ruleset or branch protection that
  requires review from Code Owners enforces it).
- **The owner files**, from `--repo` and `--owner`: `CODEOWNERS`, `SECURITY.md` (your own short policy, which
  points at SSSB only for a root cause in a shape SSSB gave the app), `CODE_OF_CONDUCT.md`, and under
  `.github/ISSUE_TEMPLATE/` a two-field bug form and a `config.yml` linking the security advisory form.
- **A `README.md`** of your own, **`docs/cutover-checklist.md`** and **`apps/<app>/DEMO-SIZE.md`** (both under
  "What the generator leaves for you" below).
- **`.claude/sssb-guide.md`**, SSSB's app guide as `pnpm exec sssb guide` writes it: a stamped copy of the core
  `@sssb/kit` ships, which `sssb doctor` requires, with its topic files beside it, in its `sssb-guide/` directory (read
  on demand: the core says which before what), and a short **`CLAUDE.md`** that imports the core (below, "Your README
  and agent guide").
- **`.claude/settings.json`**: SSSB's Claude Code plugin marketplace (`sssb`), pinned to the same commit as the
  workflow, and its plugin enabled (`sssb@sssb`; below, "Your README and agent guide").

It writes no `LICENSE`, no `.github/dependabot.yml` and no `.changeset/`: a
workspace that publishes no package has no use for SSSB's release-note machinery, and an adopter who wants a
changelog adds Changesets themselves. The workspace's `packages/*` glob is there for packages of your own; none
is written.

### Identity and the owner files

`APP_SLUG` (in the app's `apps/<app>/config/app.ts`) is the single source of MECHANICAL identity — session and
viewpoint cookies, the fake-auth JWT issuer, the service-token audience, webhook header names, CDK
stack/DB/budget/tags all derive from it. Other identifiers are deliberately NEUTRAL and never need
renaming (`APP_DATA_DIR` and the `app-simulator-*` browser keys). The dev-server port slot is named for the slug by the generator ("Port slots" below). What is left is display copy, package naming, and the owner files.

The owner files route YOUR users — a security report, a code-owner review, a conduct complaint — so they must
name you, never SSSB's maintainer. The generator writes them from its flags: `--repo` fills the advisory links in
`SECURITY.md`, `CODE_OF_CONDUCT.md` and `.github/ISSUE_TEMPLATE/config.yml`, and `--owner` fills `CODEOWNERS` as
`*   <owners>`. Without `--repo` those links name `PLACEHOLDER_GITHUB_OWNER/PLACEHOLDER_GITHUB_REPO`; without
`--owner`, `CODEOWNERS` names `@PLACEHOLDER_GITHUB_OWNER` under a comment saying to replace it. Either way the
generator's closing output ends "Still to fill in: …" naming them, and the generated `README.md` lists the files to
edit. A `CODEOWNERS` naming an account GitHub cannot resolve makes every PR unmergeable once "require review from
Code Owners" is on.

**`--repo` names the repository, which is not the app's slug.** An app called `console` can live in a repo called
`portal`, and a link that says `…/console/security/advisories/new` 404s while looking right.

Filling in the owner and repository is necessary and not sufficient: **every one of those links depends on a
repository setting that is off by default.** `/security/advisories/new` resolves for a non-maintainer only once
**private vulnerability reporting** is on (Settings → Code security). Leave it off and your security policy and
your conduct policy name a private channel that does not exist, so the only route left is the public issue you
just told people not to open. Turn it on when you push.

The framework's catalog holds no product name: `AppHeader` and `DemoShell` take a **required** `appName` prop, and each
app passes its own from its `welcome.appName` key, the one the generator writes. A default would resolve, and look
right, while showing another product's name.

`AppHeader` also takes `homeHref`, which makes the product's name a link home, and `onHome` (optional,
`(href: string) => void`), which takes that link through your router instead of a page load. Your page frame gets both
in its parts (`AppFrameProps`, `@sssb/kit/components/app-frame`) to pass on: the server's glue fills both, and
`DemoShell` fills `homeHref` alone. `AppHeader` calls `onHome` with `homeHref` on an ordinary press (the primary button,
no modifier key, not already handled), with the browser's own navigation prevented; a press with a modifier key, or with
the middle button, keeps the plain link. The server's glue passes its router's push (`(href) => router.push(href as
Route)` under typed routes); `DemoShell` passes none. Without `homeHref`, `onHome` does nothing.

### Port slots

**Your app's port slot is its own.** The keys in `@sssb/tools/ports` name a dev-server SLOT (a port in a main
checkout, a band a linked worktree derives from), and the app declares its slot in its own `package.json`. The
generator gives the app a slot named for its slug, at port 3700:

```json
"sssb": { "port": { "name": "acme", "default": 3700 } }
```

Its override is `ACME_PORT` (`<NAME>_PORT`, with `-` as `_`), and a linked worktree derives its port from 20000-29999,
keyed on the name as well as the checkout. A slug a slot cannot be named for (longer than 32 characters, with a doubled
or trailing `-`, or reading a variable of SSSB's own, as `showcase` would) gives the slot `sssb-app` (`SSSB_APP_PORT`). Nothing
else in the app names the slot: its scripts call `sssb dev-tick` and `sssb tick` with no slot, its `playwright.config.ts`
calls `originForApp(__dirname)` (from `@sssb/tools/ports`; Playwright compiles the config to CommonJS, and the
directory finds the app wherever the config is loaded from, the workspace root included when `pnpm knip` loads it),
and each reads the declaration, as `sssb port` does. So renaming the slot is one edit, in `package.json`. The name is
lowercase words joined by `-`; the default is an integer from 1024 to 49151 outside the ports SSSB's own services use
(3000, 3100, 3200-3599, 5439-5639, 20000-29999, 61000-61199).

A workspace generated before this declares SSSB's built-in slot instead, `"sssb": { "port": "starter" }` (port 3100,
`STARTER_PORT`), and its scripts and Playwright config may still name it (`sssb tick starter`, `sssb dev-tick starter
--`, `originFor('starter')`). That keeps working. To give the app a slot of its own, change the declaration, drop
`starter` from those scripts, and call `originForApp(__dirname)` in place of `originFor('starter')`: an app on a slot of
its own that still names `starter` is refused by `sssb tick`, `sssb port` and `portFor`, since it would tick and test
another app's port.

**A workspace with two apps gives each its own slot.** Two apps on one slot would bind one port: the second dev server
fails to start, or, worse, the second app's e2e run adopts the first app's server. `sssb doctor` fails two apps that
declare one slot, or two slots with one default, and a declaration that is not valid.

### A second app: `sssb add-app`

**`pnpm exec sssb add-app <slug>` writes the second app** (`--name "<Name>"`, `--slot <name>` and `--port <port>` are
optional). It takes the starter from the `@sssb/create` installed at the workspace root, at your SSSB version
(`pnpm add -D -w @sssb/create@<version>`; the command prints the line when it is missing), renames it as the generator
renamed your first app, and writes it under `apps/<slug>/`, taking each `@sssb` package as your first app takes it, on
a slot of its own (named for the slug, its default the first free one from 3700 up: 3800 beside a generated app), and
names it in the root's `sssb.apps`. Then `pnpm install` and `pnpm exec sssb doctor`, which names what the workspace
still needs: a root Vitest config that keeps a list of apps of its own (one written before `@sssb/tools/vitest`'s
`workspaceAppProjects`), and, as a report, a `knip.json` with no workspace for the new app and its seam (copy the first
app's two entries), and a root `@sssb/create` that knip would call unused (remove it once your apps are written, or
ignore it in `knip.json`). The root's `dev`, `tick` and `start` scripts and the CI workflow's `synth` name one app on
purpose; the command says what to add for the second. **`pnpm jscpd` fails while the new app is still the starter**:
`.jscpd.json` measures duplication across every app's source, and two copies of the starter are one; make the apps your
own, or, while you do, add `"apps/<slug>/src/**"` to its `ignore` and take it out again once the app is its own.

Nothing the generator renames is a literal an adopter has to hunt for, and no test hard-codes the product's
name: `apps/*/tests/catalog.ts` reads the app's own catalog and the specs assert against that. A rename
cannot break the gate.

### What the generator leaves for you

These are the parts that take judgement:

- **Deployment parameters** — `apps/<app>/config/params.ts`, which every app carries (the starter's is yours from the start).
  Every `PLACEHOLDER_` value, and `sentry.org`. Each maps to a cutover row.
- **The starter's content** — its seed world, its welcome copy, its one entity and its static-demo
  wiring are all still there and all still on screen. The generator renamed the app around them. The next
  section lists each one and what to do about it.
- **The cutover checklist** — the generator writes `docs/cutover-checklist.md` into your workspace: a task list
  with one `- [ ]` line per framework cutover row (`packages/kit/src/cutover/rows.json`, less the rows scoped to
  SSSB's own repository), each its id and what it is. It is yours: add owners, dates, the proof each row owes, and
  rows of your own. Keep every id in it: `sssb doctor` reports a framework row the file stops mentioning, and the
  app's `apps/<app>/config/params.ts` names the row behind each placeholder. SSSB's own [cutover-checklist.md](cutover-checklist.md)
  shows the level of detail a row deserves.
- **The demo size budget** — `apps/<app>/package.json`'s `check:demo-size` passes the static demo's byte
  budget. It is yours now. The starter ships it roomy on purpose, sized for an app's own screens and not as
  a pacing gate (it still fails on gross bloat); re-set it when you want a tighter gate, to what your app
  measures plus the headroom you want, in its own commit. The generator writes `apps/<app>/DEMO-SIZE.md` beside
  it, fresh rather than copied: it says what the number is for, the budget at generation, and how to change it,
  and its "Changes" list, empty, is where you record each change and why (SSSB's history of the starter's budget
  stays in SSSB's repository).
  `sssb check-demo-size` is SSSB's (`@sssb/tools`) and holds no number: the number lives in the app's
  `package.json`, so re-set it there. When it goes red,
  the command's source (`packages/tools/src/commands/check-demo-size.js`, "WHEN IT GOES RED") says what to look at first.
- **The licence** — SSSB is MIT, which means the product you build on it is yours with no copyleft obligation. The
  generator writes no `LICENSE`, and the `README.md` it writes says to add one: your product's licence is a
  decision you make.
- **Your README and agent guide.** The `README.md` the generator writes is yours to fill in. It starts with the
  first commands, the layout, the repository settings only you can make (the ones above, plus replacing any
  placeholder the generator left and adding a `LICENSE`) and how to upgrade SSSB. The workspace gets
  `.claude/sssb-guide.md`, the app guide (the app-facing half of SSSB's `CLAUDE.md`) that `@sssb/kit` ships, and a
  `CLAUDE.md` that imports it (`@.claude/sssb-guide.md`) above a heading for your own rules: the file is yours from
  then on, so keep the import line. Edit nothing in the guide's
  copy (a rerun overwrites it). Its header stamps the hash of the guide it was copied from, and `sssb doctor` fails
  when that is not the installed kit's guide, so after an upgrade `pnpm exec sssb guide` refreshes it and the change
  reaches your diff. The app-author commands arrive as SSSB's Claude Code plugin, which `.claude/settings.json`
  enables from SSSB's marketplace pinned to the workflow's commit: `/sssb:new-slice`, `/sssb:new-entity` and the
  rest. A commit `ref` needs Claude Code 2.1.324 or later, and enabling it does not install it: each person runs
  `claude plugin install sssb@sssb --scope project` once per clone, after trusting the folder.

### The starter's content is still wired into your UI

A rename changes what the app is called, not what it shows. In the app the generator writes, four pieces
of the starter are still reachable by anyone who opens your app or your static demo:

| What survives                                                | Where it lives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Where it shows                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The seed world: two tenants, three teams, 4 people           | `apps/<app>/src/seed/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | every sign-in picker (the app's, the static demo's, the Simulator's People tab); tenant themes |
| The welcome subtitle                                         | `welcome.subtitle` in `apps/<app>/messages/en.json` + `es.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | the app's root page AND the static demo's first screen — they share one component              |
| The Items slice (`pnpm exec sssb remove-items` takes it out) | `apps/<app>/src/components/items-card.tsx`, `apps/<app>/src/app/api/items/route.ts`, `apps/<app>/src/domain/db/items.ts`, the dashboard route's `page.tsx` and `dashboard-glue.tsx` under `apps/<app>/src/app/`, the `Item` case in `apps/<app>/src/app-config/abilities.ts`, the `item.created` audit verb in `apps/<app>/src/app-config/audit.ts`, the table, migrations and RLS proofs under `apps/<app>/src/app-config/db/`, the `items` and `auditActions` namespaces in both catalogs and in `APP_NAMESPACES` (`apps/<app>/src/app-config/messages.ts`) | every signed-in person's dashboard                                                             |
| The static demo's composition root                           | `apps/<app>/src/demo-static/app.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | the whole `file://` demo: it passes `nav={null}`, the starter's welcome screen and Items card  |

None of it fails a gate, which is why it is listed here: a real adopter shipped a product demo that
opened on the starter's tenants and its Items card, four days after adopting. The team had been
looking at the product signed in as its own people, and nothing they used showed them the rest.

**Replace it; do not build beside it.** The seed world is one world, and the framework's pickers list
all of it — `@sssb/kit/seed/contracts` has no notion of a person who exists but is not offered. A product
world added NEXT TO `northwind` and `westgate` therefore puts both on every sign-in screen. Nothing in
`@sssb/kit` needs the starter's names: SSSB's own tests run against `packages/kit/test-fixture` in SSSB's repository.
What does read them by literal id is yours to change in the same commit:

- `apps/<app>/tests/e2e/items.spec.ts`, `simulator.spec.ts`, `profile.spec.ts` and `security.spec.ts` sign in as
  `person-owner`, `person-other-tenant` and `person-teammate`, and the first three assert the tenant names or the
  person's address (`sssb remove-items` deletes the first); `apps/<app>/tests/demo-static/static-shell.spec.ts` signs in
  as `person-owner` and `person-teammate` and asserts their names, and `apps/<app>/tests/demo-static/security.spec.ts`
  signs in as `person-owner`.
- `staffOrgSlug` in `apps/<app>/src/app-config/abilities.ts` must name a real seed org.

What the seed must keep is its SHAPE, not its content: the exports the framework reads through
`@sssb/app-config/seed` (`tenants`, `organizations`, `people`, `agreements`, `jobSchedules`, `findTenant`,
`findOrg` — `@sssb/kit/seed/contracts` types the data), at least one tenant and one person to sign in as,
and — if your deployment serves more than one tenant — two tenants, so that tenant isolation is something
you can see by using the app and not only in tests. WHERE it lives is yours.

**An app deployed one tenant per deployment may seed one tenant**
([ADR-0004](adr/0004-tenancy-rls.md), addendum of 2026-11-16), as long as the isolation proofs for your own
tables still use two. They always can: `apps/<app>/src/app-config/db/rls-proofs.ts` is handed two tenants and an
organization in each by the framework's proof runner, which creates them on every run and never reads your
seed. Drop the second tenant's sign-in and its cross-tenant assertions from the specs above in the same commit,
and keep the cross-tenant proofs. Nothing gates that last part — the RLS coverage check proves every table
is protected, not that your proofs exercise two tenants — so it is yours to keep honest.

**The Items slice is a worked example, so read what it teaches before you delete it, and delete it before you register your own.**
`apps/<app>/src/app-config/db/migrations/1001_items.ts` is a worked RLS migration — in a generated workspace, the only one there — and its
section of `apps/<app>/src/app-config/db/rls-proofs.ts` is the proof that goes with it; `1002_items_keyset_index.ts`, `apps/<app>/src/domain/db/items.ts` and the route show how a list pages. Read them,
then take Items out in one step: `pnpm exec sssb remove-items --app apps/<app> --drop-migrations` ("To remove the Items slice" below), and build
your first real slice (`/sssb:new-slice`, which cites the removed files at the pinned commit). Run it first: it refuses, naming each file, once your registrations sit
beside Items' in `abilities.ts`, `messages.ts`, the migration list, the catalogs or the dashboard's glue, and then the sweep is by hand. A database that never ran
`1001_items` (a workspace you just generated) takes that flag, and your first table is then `1001_<name>`, after you delete
`apps/<app>/.data`. Once a database has run the migrations, run it without the flag, which leaves them in place, and give your first
table the next number, `1003_<name>`: the migrator refuses a migration it recorded that is gone from the code.

**Wire the static demo last, and look at it.** A shell or a home screen you build in
`apps/<app>/src/components` reaches the real app through its route files and reaches the static demo
ONLY through `apps/<app>/src/demo-static/app.tsx` — the `nav`, `welcome` and `dashboard` props it hands
`DemoShell`. Being router-agnostic makes a component ABLE to run in the twin; it does not put it there.
When the sweep is done, run `pnpm build:demo-static`, open `apps/<app>/dist-demo/index.html`, and sign in as each seeded person.
That one look is the check: the picker, the first screen and the dashboard are exactly the three places
the starter survives.

### The workspace's scripts and gates

Your app carries the two things a workspace without SSSB's showcase still needs: the **RLS contract suite** (`apps/<app>/tests/contract/rls-contract.test.ts`, one call of `contractSuite` from
`@sssb/kit/testing/contract`, which runs SSSB's composed proof suite on real Postgres, in a database of the app's own,
by a non-superuser owner as Aurora's master user is (twice: on a fresh server, and where `app_user` already exists),
by a superuser, and over the RDS Data API transport through its emulator: the anti-drift gate CI depends on; a check is
left out only by a named `optOut`, as in the conformance suite) and **`apps/<app>/config/params.ts`**. Run locally, the
suite starts its own Postgres with `embedded-postgres`, which the starter carries as a devDependency (an optional peer
of `@sssb/kit`); with `CONTRACT_DATABASE_URL` set it uses that server instead. That server's own log stays out of the
output (a server that fails to start, or dies before the suite stops it, reports its last 200 lines), and `SSSB_CONTRACT_PG_LOG=1` prints all of it. So leaving the showcase behind loses no gate:
`pnpm test:contract` runs your app's suite, and `tests/tooling/app-scaffold.test.ts` fails if an app registers
migrations without one, or the apps' params carry different keys (each `apps/<app>/infra/` hands its own to the same
`SssbApp` construct, which reads the same keys from every app).

The generated root's scripts are `dev`, `tick` and `start` (your app, by `pnpm --filter <slug>`); `build`,
`typecheck`, `test:e2e`, `check:e2e`, `check:fences` (`sssb check-fences` in each app, then
`sssb check-fences --packages` over your own packages, as SSSB's reusable workflow runs them) and the demo-static trio, fanned out over `apps/*` with `--fail-if-no-match`; `synth`, over
`apps/*/infra`; `lint`, `lint:fix`, `test:unit`, `test:coverage`, `test:contract`, `knip` and `jscpd`; `prepare`
(husky, then `sssb launch-json`); `sssb:doctor`, which is `sssb doctor`: your root does not install `@sssb/kit`, so with no `--app` doctor starts from
the workspace's first app (`sssb.apps`, else `apps/*`), and one run checks every app; and
`verify`, which runs what the workspace's CI runs but the secret scan: typecheck, lint, the unit tests with
coverage, knip, jscpd, the fences, doctor, check-e2e and synth side by side, then the contract tests on their own
(`VERIFY` in `packages/create/src/files.js` says why), the e2e suites and the static demo.
Five of this repository's root scripts are not there because the starter does not ship the capabilities behind them:
`dev:real`, `llm:record`, `ladle`, `build:demo`, `start:demo`. They come back with the thing they
drive — a Sentry/params-wired `next.config.ts` and a real-mode preflight for `dev:real`, an
`@sssb/app-config/assistant` registration for `llm:record`, `@ladle/react` plus a `.ladle/` config for the
workshop, Panda codegen for the demo build. Copy each from the showcase in SSSB's repository if you want it. The
rest of this repository's are SSSB's own: the second app's (`dev:starter`, `tick:starter`), releasing
(`changeset`, `release:check`, `release:notes`, `release-app`, `release-app:init`), `pack-and-consume` and
`pre:commit`.

One gate is relaxed in the generated workspace. SSSB's knip workspace carries `includeEntryExports: true`, which
means "every symbol SSSB PUBLISHES must have a consumer" — an invariant the showcase made true by using
nearly all of it. A one-entity app does not: `apps/starter` imports only some of SSSB's published subpaths from its
source, so the same setting would start demanding you delete most of the rest — capabilities you merely have not
reached yet, not dead code. The generated `knip.json` therefore leaves it off. knip keeps reporting unused
files, and the declared `exports` surface goes back to being what it is without a rich consumer: a
declaration. The generated `knip.json` carries a few narrow entries beside the app's entry files: at the root,
`vitest.contract.config.ts` as an entry (knip's Vitest plugin reads only `vitest.config.ts`) and `esbuild` as an
ignored dependency (`@sssb/cdk` bundles the migrator with the root's esbuild at synth); in the app,
`@vitejs/plugin-react` and `vite-plugin-singlefile` as ignored dependencies (two tools SSSB's presets load from the
app's directory); and the seam, a workspace of its own
to knip, with every `.ts` file an entry, since what reads most of it is the framework, from `node_modules`, which knip does not follow. Their reasons are in
`packages/create/src/files.js`, since JSON holds no comments.

`pnpm verify` is green on a freshly generated workspace, end to end: on every pull request SSSB's CI generates one with
the packed `@sssb/create` from the packed packages and runs its `pnpm verify`, as the required check `adoption-probe`.
SSSB's own tests run against a seam of the framework's own in SSSB's repository (`packages/kit/test-fixture`), never
against your app's world.

What does run against your app is the conformance suite, `@sssb/kit/testing` — the authorization scan of
your route tree, the i18n partition/parity checks, each notification kind's label and copy, the pglite RLS suite, migration order, the app's named roles, the
demo-presets check, the seam map and the stream-failure check — which your app runs from its own tree: `apps/<app>/src/sssb.conformance.test.ts` calls
`conformanceSuite({ appDir, optOut })` (and `timeoutMs`, for the checks that set their own timeout, on a slow
machine), against your catalog, your tables, your routes and your presets. Leaving a
check out takes a named opt-out with a reason (the check ids are in `@sssb/kit/testing/checks.json`); a typo in one
fails the run, and so does a check that is skipped without one. That is what stops the fixture becoming the only world
the framework is ever proved against.

Two `sssb` commands guard that suite and the install around it, and `pnpm verify` and CI run both (`pnpm sssb:doctor`,
`pnpm check:e2e`; the scripts are `sssb:doctor` and `check:e2e` because `pnpm doctor` is pnpm's own command).
**`sssb doctor`** checks every app of the workspace in one run. It asks `vitest list` what would actually run with the
config a bare `vitest` would load for each app (the root's `vitest.config.*` when it runs the app's unit tests,
else the one Vitest finds walking up from the app, its own or the root's, else Vitest's defaults), and fails naming
every unit conformance test that would not, unless its check is opted out by name in the app's own
`apps/<app>/src/sssb.conformance.test.ts`; some config that runs your `apps/<app>/tests/contract/` files must list
every contract check. So an `.only` beside the suite, a `testNamePattern` in that config, or a config that stops
picking the file up is red before it silently drops a check (a `-t` a CI step adds is not doctor's to see: the suite
fails a run that drops only some of its checks, and a filter that drops all of them leaves the file skipped). Any other
Vitest config (a browser, integration or CI config) that runs some of an app's tests but not the suite is reported, not
failed, and so is a bare `vitest` from the app's own directory (what the app's scripts and `pnpm -r` run) when the main
run is the root's and that one would not run the suite, even if it runs none of the app's tests; so are the narrowing
flags your package.json scripts pass to vitest and which script runs each contract config: doctor cannot see which config or flags your CI uses, so make
sure CI runs the config doctor names. Before any of that it fails a workspace pnpm installed with a `nodeLinker` other
than `isolated`, pnpm's default (`pnp` or `hoisted`, from `pnpm-workspace.yaml`, a `pnpm_config_node_linker` variable
or a `--config.node-linker` flag): every app needs its own `@sssb/kit` linked to its own seam, which `hoisted` cannot
give, and under `pnp` scripts run under Plug'n'Play, where Vitest's listing never finishes; nothing else is checked
until it is. It fails the same way while `.pnp.cjs` is left at the root, since `pnpm run` keeps loading it after the
setting is gone: delete it and reinstall. Each `vitest list` doctor runs is stopped after 120 seconds, with every
process it started (on macOS and Linux; on Windows only Vitest's own process; `SSSB_DOCTOR_VITEST_TIMEOUT`, in
seconds, changes the limit), so a listing that never finishes is a problem doctor names rather than a hang; after one
listing runs out of time, doctor does not wait on the rest. It also fails a second copy of
any peer `@sssb/kit` declares (React, Next,
Kysely...), an importer of the framework anywhere in the workspace that does not run on its own seam or declares it as
a `link:` (which the next `pnpm add <pkg>` for the app unlinks) or by a name that no workspace package, or several,
have, and an
`@sssb/*` package out of step with the framework's version, and it reports framework cutover rows your
`docs/cutover-checklist.md` never mentions. It also reports, never failing and never changing anything, the settings
only you can make: when `gh` is signed in, whether `sssb / all-checks` is a required check on your repository's default
branch (a ruleset or branch protection), whether private vulnerability reporting is on and, for a private repository
in an organization, whether its Actions policy lets it call SSSB's reusable workflow; and whether the Claude Code
plugin your `.claude/settings.json` enables is installed on this machine. These are read-only GitHub API requests
through `gh`; a missing or signed-out `gh`, no network, or a setting your account may not read gives "not checked"
and the reason. None of it runs when `CI` is set (a CI token cannot be relied on to read these settings, and a CI runner does not normally have Claude Code).
Inside SSSB's own repository it says "in-repo mode" and checks each app's
seam aliases instead of links. **`sssb check-e2e`** asks your own Playwright which files your configs load
(`playwright test --list`, which starts no server and needs no browser), bundles each, and fails, naming spec and
framework file, if a spec reaches the framework other than through `@sssb/kit/testing/e2e`, the one entry Node can
load; reaching it through your own domain module or a workspace package counts. A spec that reaches the framework's
TypeScript stops Playwright listing its config at all (Node will not load TypeScript under `node_modules`), so
check-e2e then fails the config with Playwright's error and names the framework file. A config Playwright cannot list,
or that lists no test, fails too; a config kept outside the app's directory is named with `--config <file>`.

## Layout

The workspace the generator writes, as far as you build in it:

```
apps/<app>/config/            APP_SLUG and (optionally) deployment params
apps/<app>/src/app/           Next route files (thin wrappers; framework routes live here too)
apps/<app>/src/app-config/    THE SEAM — your registrations
apps/<app>/src/components/    your screens/cards
apps/<app>/src/domain/        your domain modules (generated with the Items slice's `db/items.ts`, which `sssb remove-items` takes out)
apps/<app>/src/ports/         your own ports, for a vendor SSSB has no port for (docs/recipes/app-owned-adapter.md; not generated)
apps/<app>/src/adapters/      their registry and fakes; adapters/real/ is the app's only vendor-SDK directory (not generated)
apps/<app>/src/demo-static/   your half of the file:// demo twin (the framework half is SSSB's)
apps/<app>/src/seed/          your seed world (fills in @sssb/kit/seed/contracts)
apps/<app>/messages/          your i18n namespaces (the framework ships its own catalog)
apps/<app>/tests/             your e2e, static-demo and contract specs
apps/<app>/infra/             the app's deployment: a CDK app holding SSSB's SssbApp construct (@sssb/cdk)
docs/cutover-checklist.md     what the app defers until it has real accounts
.claude/sssb-guide.md         SSSB's app guide's core, a stamped copy that `sssb guide` refreshes; CLAUDE.md imports it
.claude/sssb-guide/           its topic files, under the same stamp, read on demand
.github/workflows/checks.yml  your CI, calling SSSB's reusable workflow at a pinned commit
```

The framework is not in the tree: it is `@sssb/kit` under `node_modules`, and you never edit it.

### What you may import from SSSB

`@sssb/kit`'s `exports` map (its `package.json`; `packages/kit/package.json` in SSSB's repository) is the contract: it
lists the subpaths your app may
import as `@sssb/kit/<subpath>` (`@sssb/kit/ports/db`, `@sssb/kit/components/app-header`, `@sssb/kit/db/with-tenant`), each
the module it names; `node_modules/@sssb/kit/dist/api-index.md`, generated when the package is packed, lists them and
says how many there are. The
other modules of the package are internals — private sub-components, the fake-db plumbing, the test helpers, the
framework migrations, the real adapters the registry constructs for you, the authorization scan's
analyser — and importing one fails
`pnpm lint` with the rule `sssb/public-surface`, which reads that map directly. Your Playwright specs may import
less: Node loads a spec without your seam and without compiling anything under `node_modules`, so a spec reaches
SSSB only through `@sssb/kit/testing/e2e`, which ships compiled and seam-free (today, the webhook signature
verifier, the TOTP code a second-factor spec types, the tour walk, `walkTour` and its parts, which `/sssb:new-tour`
sets up, and `registerWebhookEndpoint`, which registers an endpoint through the team page's card). A spec that needs one of your app's constants reads it from a module that imports nothing from SSSB
but types, as the showcase's pagination spec reads `apps/showcase/src/domain/ticket-page-size.ts`. If you find yourself
reaching for an internal, that is a signal the capability needs a seam, not a wider fence; if a module
really is part of the contract and merely has no importer yet, that is an SSSB change, which reaches you in a release
("Changing SSSB itself" below).

Nothing of yours reaches SSSB by file path. The two tools that need a file rather than a module specifier get it from
SSSB: your `next.config.ts` wraps its config in `withSssb` from `@sssb/tools/next`, which points next-intl at the
framework's request config, and the `SssbApp` construct (`@sssb/cdk`) resolves the migrator as
`@sssb/kit/adapters/real/migrate-handler` from the app's own directory and passes the app's seam to esbuild
explicitly. The app's `typecheck` covers `apps/<app>/infra/` (`tsc -p infra`), and `pnpm synth` synthesizes it.

### When a lint fence must let one of your modules through

Some fences take named exceptions. Today one does: `sssb/no-raw-db-handle`, which bans `getDb()` in every
module under your app's `src` and `config` (tests are exempt, except a route's or a screen's; tenant-scoped data goes through
`db.withTenant()`, ADR-0004). If a module of yours truly
needs the raw client, say a maintenance job that runs as the system across every tenant, list it in your app's
own `apps/<app>/lint-exceptions.mjs`. The fences themselves are `@sssb/eslint-plugin`, an installed package you never
edit, and switching one off in your `eslint.config.mjs` instead is exactly what `sssb check-fences` reports (below).

```js
// apps/<app>/lint-exceptions.mjs
export default {
    'sssb/no-raw-db-handle': [
        { file: 'src/domain/maintenance.ts', reason: 'purges every tenant’s expired rows as the system' },
    ],
}
```

The app preset of `@sssb/eslint-plugin` (`configs.app({ root })`, which `eslint.config.mjs` applies to every app)
reads the file when the config loads. Each entry names one existing file under
`apps/<app>/src`, by a path relative to the app, and gives a reason. A glob, a directory, a path out of the
app, a missing reason, or a file that no longer exists fails `pnpm lint` itself, naming the entry. So an
exception cannot quietly widen, and cannot outlive the file it names; one that outlives its need (the module
stopped using the raw client) is still yours to delete. Every other module stays banned. ESLint reads the
file when it loads its config, so restart your editor's ESLint server after you edit it.

**A vendor SDK your app owns an adapter for** (`docs/recipes/app-owned-adapter.md`) is added to the vendor ban by
your app, not by editing SSSB's list: name it in your app's `package.json`, `"sssb": { "vendors": ["stripe",
"stripe/*"] }`. Each entry is a package name (`stripe`, `@stripe/stripe-js`) or one subpath of it (`firebase/app`),
either followed by `/*`, or a whole scope (`@stripe/*`): the shapes the ban reads alike for an import declaration and
for `import()`. Anything else, an uppercase name included, fails the lint config. The preset reads the list, and so does
`checkFences`, which compares the vendor rules' options with it exactly. A pattern that starts with `!` is refused:
your list adds to SSSB's and cannot take a vendor off it.

**Every fence is a rule with an id of its own**, so a `no-restricted-imports` or `no-restricted-syntax` block of
your own, after the preset, adds your bans without replacing SSSB's. What can still switch a fence off (turning an
`sssb/*` rule off or down, an `ignores` that drops a directory, a nested config file, an `eslint-disable` comment
that names a fence or no rule at all) is what `checkFences` from `@sssb/eslint-plugin/check-fences` reports: it
compares your app's effective config with the preset's for every source file, and lints probe files through it.

**A package of your own** (`packages/<name>`, which an app imports as `@acme/shared`) is on the app's module graph, so
the generated root `eslint.config.mjs` gives every directory under `packages/` the package preset,
`configs.package({ root: join(import.meta.dirname, 'packages/*') })`: the fences an app's `apps/<app>/src/` keeps, in every file
of the package but its root's `dist/` and `coverage/` (its tests spared the db handle, `process.env` and the origin, as an
app's are). A package built into `dist/`, out of git, from source the preset fences is held through that source; a
`dist/` (or `coverage/`) holding code that git tracks, or that no fenced source of the package could have built, or one
that is a symbolic link, fails `--packages`,
since no fence reads what an app loads from it (by its `main`, its `exports` or a path under its name alike). It differs from an app in three ways. The whole package is fenced, since its
`main` or `exports` may name any of its files, so a path out of it is refused (`sssb/no-unfenced-import`). It owns no
real adapters: the vendor ban holds under its `packages/<name>/src/adapters/real/` too, so a shared package holds a port and its fakes,
and the app's own adapter wraps the SDK. And it takes no `lint-exceptions.mjs`: what needs the raw db handle stays in an
app. A package's own vendors go in its `package.json`'s `sssb.vendors`, as an app's do. `sssb check-fences --packages`,
from the workspace root, holds every workspace package that is not an app or inside one (an app's `apps/<app>/infra/`, its seam)
to the preset, through the config that lints it: a package elsewhere (`libs/*`) needs a `configs.package` entry of
its own in the root config, and `--packages` prints the one to add, with the package's own directory as its `root`, when
no fence holds in it. SSSB's reusable workflow runs it in `lint-typecheck-unit`.

What a package loads is judged where it lands. A path out of it, or into its own `dist/` or `coverage/`, is refused,
and so is a name or an alias that lands anywhere in an app (its `apps/<app>/src/` too, whose carve-outs the package preset does not
know), in the workspace root's own files, or in another package's `coverage/` or tool config. One that lands in another
workspace package passes, since that package is held to the preset in its turn. A tool config at a package's root
(`vitest.config.ts`) may read `process.env`, and no module of a package may load it. In a package, `@/` is what its
tsconfig's `paths` make it, and is refused where they do not name it. An app that takes `@sssb/kit` and has an
`apps/<app>/src/app-config` must be listed in the root's `sssb.apps`, or `--packages` fails, naming it. A workspace member that no fence
should hold, a documentation site or a scripts package that no app imports, is named in the root `package.json` with
its reason, `"sssb": { "unfencedPackages": { "<dir>": "a documentation site no app imports" } }`: `--packages`
leaves it out, and `sssb/no-unfenced-import` refuses to load it from an app or a package.

## Building your product — everything registers through `apps/<app>/src/app-config/`

The framework never imports your code directly; it imports the registration seam (`@sssb/app-config/*`), and
a lint fence enforces the direction. Each module there is the app-side half of one capability. The
"empty" column is what `apps/starter` registers — read it as the off switch for that capability:

| Seam module                                   | You register                                                                                                                                                                                                                  | Empty looks like                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `abilities.ts`                                | subject types + staff org + credential kinds + person and machine (`appMachineAbilityRules`) rules                                                                                                                            | (starter registers one)                             |
| `db/schema.ts`, `db/migrations/`              | your tables (`AppTables`) + migrations named `NNNN_name`, four digits, numbered ≥ 1001                                                                                                                                        | (starter registers one)                             |
| `db/rls-proofs.ts`                            | tenant-isolation proofs for those tables                                                                                                                                                                                      | an empty async body                                 |
| `personal-data.ts`                            | the personal-data policy, and every table classified: what erasure does to the tables that name a person (required)                                                                                                           | `tables: []`, `noPersonalData: [...]`, `covers: []` |
| `jobs.ts`                                     | your background job kinds + handlers                                                                                                                                                                                          | `[] as const`, `{}`                                 |
| `digest.ts`                                   | the rows the framework's scheduled digest summarizes                                                                                                                                                                          | `async () => []`                                    |
| `actors.ts`                                   | your simulated counterparties for dev/demo                                                                                                                                                                                    | `actors = []`, `type ActorId = never`               |
| `simulator.ts`                                | your extra Simulator tabs + feature flags                                                                                                                                                                                     | `flags = []`                                        |
| `presets.ts`                                  | demo presets (`/sssb:new-preset`): starting worlds every host can load, and your own kinds' definitions                                                                                                                       | `presets = []`, `appPresetOperations = []`          |
| `preset-operations.ts`                        | server halves of your own preset operation kinds (`/sssb:new-preset-operation`)                                                                                                                                               | `{}`                                                |
| `tours.ts`                                    | scripted Simulator walkthroughs of your product                                                                                                                                                                               | `tours = []` (no Tours tab)                         |
| `notifications.ts`, `webhooks.ts`, `audit.ts` | your event vocabularies                                                                                                                                                                                                       | `[] as const` / `never`                             |
| `inbound-email.ts`                            | your `<tenant>.<org>+<slug>@domain` email handlers                                                                                                                                                                            | `{}`                                                |
| `server.ts`                                   | what SSSB asks on the server alone, may read your parameters: `peopleDirectoryRecords`, `auditRetentionDays`                                                                                                                  | `export {}`                                         |
| `assistant.ts`                                | your LLM tools + system prompt                                                                                                                                                                                                | omit the module and its route                       |
| `messages.ts`                                 | your i18n namespaces + catalog loader (partitioned)                                                                                                                                                                           | (every app registers some)                          |
| `identity.ts`                                 | `APP_SLUG`, re-exported from the app's app config; `locales` and `defaultLocale`; optionally `themeTokens` ("The deployment's theme"), `ports` and `personalTokens`, each the same object `apps/<app>/config/params.ts` holds | (every app registers it)                            |
| `seed.ts`                                     | your seed data re-export                                                                                                                                                                                                      | (every app registers it)                            |

An app with no extra subject fields writes `export type AppSubjectFields = Record<never, never>` in `abilities.ts`, as
`apps/starter` does: the framework's `AbilitySubject` intersects it, so it may be an interface, a type alias or a mapped type.
`audit.ts` may also export the audit list's `auditVerbGroups` and, under a fixed org source, `auditListSubject`
("Showing the audit trail"). `notifications.ts` may also export `notificationChannels`, the channels the app delivers
on, `in_app` and `email` without it (SMS needs the app's own channel, the server seam's `smsChannel`, and
`docs/recipes/sms-twilio.md`; SSSB's held-erasure notice and stuck-erasure alarm go out in-app as well, whatever it
says), and `notificationEmailHtml`, the app's own HTML for every notification email (SSSB's kinds included), which it is
handed already translated and escaped and which serves the server and the static demo alike (the app guide's
`notifications` topic).

**Tours** (`tours.ts`, `/sssb:new-tour`) drive your real screens with a ghost cursor; the actions are
`@sssb/kit/demo-static/tour/contracts`'s `TourAction`. A `click` in a step's `script` lands early, a beat after its
ring starts (`pressEarlyMs` in the kit's pace table, 120 ms at Normal, not one of `pace`'s overrides), with the ring playing on over the result; one in an `advance` lands late,
after the ring and a pause (about 1.1 s), so the viewer registers it before the page changes; `['click', selector, {
lands: 'early' | 'late' }]` overrides the phase for that click, and the rest after it (`clickRestMs`) counts from the
press either way. While a tour replays for Back, or Next is pressed mid-type, a `type` action sets the whole value at
once. Beyond clicks, typing and waits, a tour can put a card over the
blurred app, its **stage**, showing what the world did: `['switchTo', personId]` (in an `advance`, a person from the
tour's `cast`), `['showEmail', { to, subject? }]` (an email the world sent: `to` a seed person id or an address,
`subject` a piece of the subject), `['showJob', kind]` (a job of that kind, followed live) and
`['showActor', { actor, titleKey, job? }]` (one of your `actors.ts` actors at work: one piece of its work, held until its card is up so the card sees it
from its start, with `job` the job it works, and `data-done="true"` on the card once that work has ended; so no step
before an actor's card may wait on that actor's work). A tour may open on an **intro page** (`intro: { textKey }`: its title, cast, length and a
line on how a tour works, waiting for the bar's Next), and a step may be a **switch scene** (`switchTo: { person, reasonKey }`:
the cast switcher names who the viewer becomes in its heading, "You start as {name}" on the first step and "Next, you
are {name}" after, or your own `titleKey` given `{name}`, says why, and the cursor picks only after Next), which
`/sssb:new-tour` recommends over the quick `['switchTo', personId]` beside other work in an `advance`. A cast member's
tile shows their address only where the tour sets `showEmail: true` on them, and the tiles are rows under 600px. A show action takes only a row its step's own Next made (by its place in the list, never its
time; Back shows the same one again), so show a thing in the step right after the Next that caused it; one that never
arrives, or that the engine cannot tell apart (a Next that reset the world), is a miss. A card stays until the step ends (in an `advance`, until that script ends), and a step with a card has no
`spotlight`. Both of SSSB's hosts give the engine the world it reads (`useTours`' `stage`: `people`, `viewpoint`,
`select`, `mail` and `jobs`, the Simulator's own data and paths), so there is nothing to wire but one prop:
`mailFrom="Your Product <support@your.domain>"` on `DemoShell` and on `SimulatorHost` gives the email card its From
line (with none, it has none). Your own page starts a tour with `startTour(id)` and `useCanStartTour(id)` from
`@sssb/kit/demo-static/tour/start-tour` (show its button only while `useCanStartTour(id)` is true); it reads the running
tour with `useRunningTour()` from `@sssb/kit/demo-static/tour/running-tour`, and `DemoShell`'s `onTourEnd` hears a
tour's end and whether the viewer finished it. `hideSimulator: true`
hides the Simulator's pill while the tour runs (the tour bar's Simulator button opens the panel). While a tour runs, a
shield keeps the viewer's clicks and keys off the app and the panel: a click on what the step's Next would click is
Next, and so is a click in a show-only step's light (a `spotlight`, and no `advance` or `switchTo`), but on a control
inside it, which gets the click as the tour's own presses do (a `click` event, not a pointer press); any other (on a card or its backdrop too, or a field in the light) asks whether to leave, Enter is Next and Esc offers to leave (a show-only step must light no control that changes the
world, such as a Delete, which the viewer's click would press); a test of
your own that clicks the app mid-tour must leave the tour first (`tour-exit`). No stage card has a button (the guard's prompt keeps its two): the tour bar's Next
(`tour-next`) alone moves a tour, holds the focus while a card is up, and says what comes next: Start on the intro page
(or the intro's `nextKey`), a step's own `nextKey`, Finish on the last step, else Next (and Next while the tour is off
its path, where it brings the story back). While the tour moves the page, the bar carries `data-driving="true"`: through
a step's wait for its light, its script, Next's advance, a Back replay and a press that loads another document, and it
is gone once the step's script is done, though a light judged after the script may still be scrolling into view and
fading in. A
spec of yours that clicks the page, or reads `data-step-misses` for a step's own script, waits for it to clear first
(`await expect(page.getByTestId('tour-bar')).not.toHaveAttribute('data-driving', /.*/)`); a step whose light is judged
after its script can still record a miss a moment later, so wait for `tour-spotlight` (or the miss) before reading the
count. A light whose target something of the app's covers waits while the app's own transitions run (a dialog the Next
before closed, still fading out), half a second at most, before it is a miss. Beside each count, `data-miss-list` names
every miss on a line of its own, `step 6: spotlight [data-testid="row"] (covered)`, whether or not the problems are
shown: a check on it (`toHaveAttribute('data-miss-list', '')`) fails with what missed. Back replays the tour at the
page's pace, without the engine's 60 ms polls, so a spec that goes Back runs faster.

One **backdrop** dims and blurs the page behind every card, held from one card to the next while the next thing on stage
is a card too, so the page never comes back up between them, and coloured by the kind of card on top:
`--sssb-tour-scene-backdrop` behind the opening page and a switch scene, `--sssb-tour-card-backdrop` behind the email,
job and actor cards, `--sssb-tour-dialog-backdrop` behind the guard's prompt (raised over a card, it takes that colour
rather than adding a second dim) and the "Going back…" veil. A scene's or a card's left unset takes
`--sssb-tour-dialog-backdrop` where you set it, so an app that set only that one sees it behind every card; with none
set, the kit's own defaults dim a scene more than a card. A change of kind is a fade of the colour, and a card fades in
and out over its backdrop (none at Fast or under reduced motion); the ghost cursor waits for a card to go before it
moves.

Every card is a **frame** round one panel, with a label in its top edge, so a viewer can tell the tour's card from your
app's own dialog however you colour the panel. The opening page, the switch scene, the job card and the guard's prompt
wear the tour's plain frame, labelled "Guided tour" (`simulator.tourFrameLabel`, which your catalog may override). The
email and actor cards show something outside your product, so each wears the striped **outside-the-app frame** instead:
its label is the "Outside the app" badge, and its panel is headed by the place (the email's "Email", the actor's
title) with a line on what plays it in the demo; an actor card's job sits under it in a second, plain frame. The outside
frame is on unless the action says `outside: false`, which gives the card the plain frame; `outside: { placeKey,
playedByKey }` rewords the place or the line from your catalog (an actor card's place is its heading, so with a `placeKey` its
`titleKey` is not shown), and overriding the kit's `simulator.tourOutsideBadge`
in your own catalog names your product in the badge. The frame never scrolls: where the screen leaves too little room,
the panel scrolls inside it. The email card also takes `show: { sent: false, banner: false }` to drop its Sent time and
its "simulated email" banner, and prints To (and From) as `Name <address>`; its body fills its panel, grows to the
whole of a longer email (the panel scrolls), and a layout wider than the panel is scaled down to fit it. A script the card
adds to the email's frame reports the body's size, under a policy that runs none of the email's scripts: a host page
whose Content-Security-Policy refuses inline scripts, which the frame inherits, keeps the plain fill. The frames are
theme tokens, which you set in your own stylesheet on `:root` without `!important`: `--sssb-tour-frame-bg` (the plain
frame) with `--sssb-tour-frame-label-fg` (its label), and `--sssb-tour-outside-frame-bg` (the outside frame, stripes by
default) with `--sssb-tour-outside-badge-bg` and `--sssb-tour-outside-badge-fg` (its badge); the two frame backgrounds
are CSS `background` values. `--sssb-tour-dialog-bg`, `-fg` and `-border` colour the panel inside. The rest of the
tour's tokens (the bar, the dim, the halo) are in `/sssb:new-tour`.

A step's `spotlight` dims the page around its target through a hole in one dim layer, so the target is never restyled
or lifted and shows whatever stacking context it sits in; the light fades between targets, and glides only between two
close ones already in view. Before it touches or lights anything, the ghost brings it into view the least it takes: no
scroll when it is already visible below any fixed or sticky header and above the tour bar, otherwise one move. A
target the tour bar covers (one stuck to the foot of the viewport) is a miss, and the ghost never presses one; so is a
spotlit target something of the app's covers. While a tour runs, the bar's height is the CSS custom property
`--sssb-tour-clearance` on `:root` (removed when it ends), so a footer of your own that sticks to the bottom of the
viewport can sit above the bar: `bottom: var(--sssb-tour-clearance, 0px)`.

**To add a feature slice**: run `/sssb:new-slice` (and the per-capability scaffolds `/sssb:new-entity`,
`/sssb:new-job`, `/sssb:new-actor`, `/sssb:new-notification-kind`, `/sssb:new-webhook-event`, `/sssb:new-tour`,
`/sssb:new-preset`, `/sssb:new-preset-operation`: SSSB's Claude Code plugin). Each walks the house way:
screen in your app's `apps/<app>/src/components`, thin route, seam registrations, an RLS migration copied from the
reference (`apps/<app>/src/app-config/db/migrations/1001_items.ts`, the starter's), colocated tests, e2e, then
`pnpm verify` + `pnpm test:contract`. Each command is a markdown file in SSSB's `plugins/sssb/commands/`
(`new-slice.md`, say), which reads as step-by-step instructions without Claude Code. A screen generic enough for every app on SSSB belongs in the framework, which is
an SSSB change ("Changing SSSB itself" below).

**To remove the Items slice**: `pnpm exec sssb remove-items` from the app's directory (or `--app apps/<app>`), after
`--dry-run` has told you what it will do. It takes out the card, the route, the query, the ability, the `item.created` audit verb, the catalog namespaces, the
dashboard's and the static demo's card and the specs that name Items (the Simulator's e2e spec stays); the
app typechecks, lints and passes its conformance suite afterwards, which `pack-and-consume` proves on every change. The
migrations are the one decision it leaves to you: `--drop-migrations` also removes `1001_items`, `1002_items_keyset_index`, the
table's type and its RLS proofs, which is right only for a database that never ran them (delete `apps/<app>/.data`, and your
first table is `1001_<name>`). Without the flag they stay, registered, because a database records each migration it runs and
the migrator refuses to start when one it recorded is gone. The choice is made once: the command does not take the database half
later. It refuses, naming each file and changing nothing, when a file is not what the starter wrote (you edited the card, or removed
the route by hand): finish by hand from the list below, or restore the file and run it again. An unused framework capability
needs nothing: an empty registration is the off switch (`AppSubjectType = never`, an empty `appMigrations`, an empty proofs body
and `Record<never, never>` for `AppTables`, with `pnpm test:contract` then running only the framework's half).

**To remove any other slice** (one you built, or the showcase's): delete its card + routes +
`apps/<app>/src/domain/` module, if it has one + seam entries (ability case, table, migration, message namespace and its
`APP_NAMESPACES` entry in `apps/<app>/src/app-config/messages.ts`, vocabulary entries) and its e2e specs, then update the static twin (`apps/<app>/src/demo-static/app.tsx`) and run the
full gate. A slice that other seam entries reference (a job, an inbound handler or an assistant tool, as the
showcase's tickets are) has those entries replaced in the same change. An unused framework capability needs nothing:
an empty registration is the off switch.

**Static demo parity**: every slice ships its in-memory twin so the single-file `file://` demo keeps
walking end-to-end. You only write your DOMAIN half — `apps/<app>/src/demo-static/app.tsx` is a
composition root that adds your rows and cards to the framework world `@sssb/kit/demo-static` already
simulates (people, mail, jobs, schedules, webhooks, notifications, agreements, audit, snapshots). For one
table that is under a hundred lines; the showcase's, with three entities plus actors and the assistant, is over six
hundred.
Budget-gated per app (`pnpm check:demo-size`, each app passing its own byte budget). The starter's is
the number you inherit, sized for YOUR growth (about 100 KB of room for your own screens over what the starter's demo
measures, and below what it measures with the Mantine pruning taken out, so the gate fails if the pruning stops), and it is yours to
re-set in `apps/<app>/package.json`, with the reason recorded in `apps/<app>/DEMO-SIZE.md` beside it; the
source of `sssb check-demo-size` (`packages/tools/src/commands/check-demo-size.js`, SSSB's, never yours to edit) says what it guards and what to do when
it goes red. The demo's build also drops every Mantine style rule no shipped component can
match (`packages/tools/src/prune-mantine-css.js`, inside the `@sssb/tools/vite` preset), so a Mantine component you add needs no CSS import. The same file is
the ONLY door for your shell, too: the `nav`, `welcome` and `dashboard` it passes `DemoShell`, and its optional `frame`
(the page frame your server's protected layout renders, `@sssb/kit/components/app-frame`) and `appRoute` (your own
pages, by hash route, read with `matchHashRoute` from `@sssb/kit/demo-static/hash-route`), are what the demo shows, so a
navigation or a page you build for the real app is absent from the twin until you pass it there. `appRoute`'s third
argument hands your page the shell's own account screens, bound to the simulated world: `kit.security(options)` and
`kit.profile(options)`, each taking the layout keys. `kit.security` also takes `homeHref`, where its link back to the
app leads: left out, `#/dashboard`; another address is used as given; `undefined` on purpose leaves the link out (as
the server's page does where your own header is above it). Mount `DemoShell` once, and never key it (or a provider above it) by the signed-in person: switching person
would remount it, and with it every screen's state and the Simulator's tour engine. A tour running through such a
remount resumes its step on the new mount, as after a reload, since only one engine drives the cursor on a page
(safeinsights/sssb#516); the state the step's script had built on screen is gone.

**A demo that has outgrown one file.** Find what grew first. Two cuts help when the weight is something you want:

- **Ship only the icons you use.** SSSB depends on no icon set. One you add and look up by name (`icons[name]`, a JSON
  collection) goes into the single file whole. Have a script write a module of just the icons your app names, commit
  what it writes, and import that.
- **Build a second, "lite" file** that leaves out one heavy part, for where size matters (a mail attachment, say). Put
  the part behind a module of its own, import it everywhere by one `@/…` specifier, and swap that for a stand-in in a
  second config, `apps/<app>/vite.demo-lite.config.ts`:

    ```ts
    import path from 'node:path'
    import { staticDemoConfig } from '@sssb/tools/vite'

    export default staticDemoConfig({ appDir: __dirname }).then((config) => ({
        ...config,
        resolve: {
            ...config.resolve,
            alias: {
                '@/components/report-chart': path.join(__dirname, 'src/demo-static/report-chart-lite.tsx'),
                ...config.resolve?.alias,
            },
        },
        build: { ...config.build, outDir: path.join(__dirname, 'dist-demo-lite') },
    }))
    ```

    The entry has to come **before** the preset's own, since its `@` alias answers for every `@/…` specifier: passed as
    `staticDemoConfig`'s `alias` option, which is added after `@`, it does nothing and says nothing. Keep your demo
    config's other options (`tours: false`, say), run it from a script of its own, and add `dist-demo-lite/` to
    `.gitignore`. `check:demo-size` measures `dist-demo/index.html` alone: the full demo keeps its
    budget, and nothing gates the lite file's size, so look at it when the heavy part changes.

**Why the seam holds for an app SSSB has never seen**: in SSSB's repository, `apps/starter/tsconfig.json` includes
the whole of `packages/kit/src` (minus tests and stories), so `pnpm typecheck` there compiles the ENTIRE framework
against the starter's registrations — a framework module that assumed the showcase's tables or
vocabulary fails there and nowhere else. `apps/starter/src/sssb.conformance.test.ts` then runs SSSB's
conformance suite a second time, under the starter's aliases, and every release is gated on both apps and on a
workspace generated from the packed packages. Each check was watched failing before being trusted.

### Showing the audit trail

For a team's activity page, SSSB ships the list: a query, filters, search, keyset paging and a screen. You write a
route, a page and a glue; the app guide's "Authorization" and "UI" rules say what each owes. The route, abridged from
SSSB's demonstration app (`apps/showcase/src/app/api/audit/route.ts`):

```ts
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))
        const params = new URL(request.url).searchParams
        const cursor = parseDbKeysetCursor(params.get('cursor'))
        if (cursor.kind === 'invalid') return Response.json({ error: 'invalid-cursor' }, { status: 400 })
        const parsed = parseAuditListQuery(params)
        if (parsed.kind === 'invalid') return Response.json({ error: 'invalid-query' }, { status: 400 })
        try {
            const page = await loadAuditPage(
                { db, auth },
                user,
                {
                    query: parsed.query,
                    after: cursor.position ?? null,
                    offerActors: params.get('actors') === '1', // a screen that lands on a later page asks once
                    limit: clampKeysetLimit(params.get('limit'), AUDIT_LIST_PAGE_SIZE),
                    timeZone: params.get('tz') || 'UTC',
                    translator: await getTranslations({ locale: user.locale }),
                    locale: user.locale,
                },
                { details, subjectSearch }, // your parts: details, subjectSearch, appPeople; leave any out
            )
            return Response.json(page)
        } catch (error) {
            if (error instanceof AuditListQueryError) return Response.json({ error: 'invalid-query' }, { status: 400 })
            throw error
        }
    })
}
```

The page and its glue are that app's `apps/showcase/src/app/[locale]/(protected)/org/activity/page.tsx` and
`apps/showcase/src/app/[locale]/(protected)/org/activity/activity-glue.tsx`, and its hooks
`apps/showcase/src/domain/audit-hooks.ts`. The page holds its filters and the page it shows in its URL:
`parseAuditListQuery` reads both (`query` and `position`, a `cursor` and the `back` cursors of the pages before it,
at most 20), and the glue moves between pages with `nextAuditListPosition` and `previousAuditListPosition`, pushing a
history entry, so a reload, Back and a shared link land on the same page. Past the 20 most recent pages, Previous
returns to the first. If you built your own index on `audit_events` to page it, drop it: SSSB's
migration 0029 adds `audit_events_org_at_id_idx`. Each page of a search reads the team's whole trail for the people it
may match, and a search that finds few rows walks most of it, so on a very long trail search is slow.

The trail records sign-ins, which the list groups under "Sign-ins" (`sign-ins`, safeinsights/sssb#959):

- **`sign-in.succeeded`**, a browser session's first request in a team: once per session per team, by the person, at
  the moment the auth port first resolves it (`auth.getCurrentUser()` or `auth.requireUser()`), never for a session
  still owing a required second factor or for a credential. Its detail is `session`, the first 16 hex digits of the
  SHA-256 of the identity provider's session id (`AuthUser.session`), and `startedAt` where the provider says (the
  simulated world does; Clerk's session token does not). It is written for the people the people directory records:
  under the provider's organizations, a person with standing in a team bound to its provider organization; under a
  fixed org source, only a person your `peopleDirectoryRecords` admits, and nobody without one, since a fixed org source
  places everyone the provider signs in in the home org, another product's people included on a shared instance.
  Migration 0041's partial unique index keeps it to one row however many servers see the session at
  once, and a process asks the database once per session per team (again only after a write that failed or came too
  late); the write holds a request at most a second and never fails one.
- **`sign-in.failed`**, a personal API token refused against its own stored token ("People who call with a personal
  API token"). The list leaves these out unless the reader asks: the screen's "Show failed sign-ins", `failed=1` in the
  URL, which `parseAuditListQuery` reads as `query.failed` and `auditListQueryString` writes. That holds in every group,
  the `sign-ins` group included, and in a search: choosing the group alone shows the successful ones.

To show rows some other way, a page reads its org's rows of `audit_events` itself, inside `db.withTenant()`, after
`authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))` (or a narrower subject of your own), never
`Membership` or `Org`, which every member may read. It leaves out `PERSONAL_COPY_AUDIT_ACTIONS`
(`@sssb/kit/core/audit`), as the list does: a person's copy of their own data is theirs alone. It makes each row one
line, who did what to which, with `describeAuditEvent(t, row, actors)` from `@sssb/kit/core/audit`.
`t` is `getTranslations()` or `useTranslations()` with no namespace, over the merged catalog: the helpers throw when
`auditTrail.line` is not in it (a namespaced translator, or a client provider handed only some namespaces). SSSB's own
verbs are labelled in its catalog; label yours in your catalog's `auditActions` namespace
(`"auditActions": { "item": { "archived": "archived an item" } }`, and `auditActions` in `APP_NAMESPACES`). A label is
plain text: one with a brace (an ICU argument) or a tag, and a verb with no label, read as the verb itself, so nothing
a row holds is formatted as a message. SSSB's verbs carry their own "which" in the detail: `schedule.fired` the
`jobKind` and the spawned `jobId`, `schedule.disabled` the `jobKind`, `webhook.delivered` and `webhook.dead` the
`eventKind` and `endpointId` (and `attempts`, but for a death at an endpoint turned off), `membership.invited` the
`role`; your own `job.submitted` and `agreement.accepted` rows say which when you record `{ jobKind }` and
`{ version }`, as SSSB's demonstration app does. Rows written before a verb carried its detail read without it.

The names come from `loadAuditActors({ db, auth }, user)` (`@sssb/kit/server-lib/audit-actors`): the members of the
session's own org, after it authorizes reading that team's member list (`Membership`), so it throws `ForbiddenError`
to anyone the team's own page would not show them to, the role `none` included. A page such a person may open checks
`canInActiveOrg(user, 'read', 'Membership')` first and passes `null` for `actors`, which names nobody. A person is
named only on that org's rows; one who has left is "Someone". An erased person's actor is the pseudonym the erasure
wrote, `erased:<uuid>`: `resolveAuditActor` returns it unchanged and nothing looks it up, and the line says "An erased
person" without it, since one string ties all their rows together for whoever reads the trail. SSSB's own writers
(`system:scheduler`) and machine credentials are labelled, never looked up. To name actors from a member list you
already hold and may show, build the names with `auditActorsOf(orgId, members)`: it trusts you on both.

### Keeping the audit trail for a period: `params.audit.retentionDays`

By default the trail is kept forever. Set `params.audit.retentionDays` in `apps/<app>/config/params.ts` to a whole
number of days from 30 to 36,500, and `SssbApp` sets `AUDIT_RETENTION_DAYS` on the server (a deployment not built by
`SssbApp` sets the variable itself; one outside those bounds purges nothing, and every tick says so as an error line).
The scheduled tick then deletes the rows written before the start of the UTC day that many days ago, last of its work:
in each tenant, in a fresh random order, at most 1,000 of the oldest per tick, through `sssb_purge_audit_events`
(framework migration 0038), a function only the server's own database connection may call and `app_user` never can. A
row is kept for up to a day longer than the period, so a team's rows of one day go together. Each team where it purged
anything but its own earlier markers gets an `audit.purged` row, by "Audit retention", saying how many rows went and the period, and a tick that deleted anything
logs one line, `SSSB audit retention: purged deleted=… tenants=… retentionDays=… more=…`, whose terms
`@sssb/kit/core/log-terms` exports as the record line `auditPurged` for a metric filter (`cloudWatchFilterPattern`);
`SssbApp` builds no alarm from it. The tick's answer says what the purge did (`auditRetention`).

An erasure's rows and a person's copy's go at the same age as the rest, but not while their request is open or has a
run due: SSSB reads a request's own rows as its state (whether its hold was announced, what a replay found). The
erasure log, the request rows and the agreement acceptances are not audit rows, and the purge never touches them. A
deployment under a legal hold leaves the period undefined until the hold ends. Purged rows stay in database backups
until those age out, and a restore brings them back for the next ticks to purge again.

## Where your data lives, and what SSSB guarantees for it

What SSSB promises about tenant isolation depends on where the data is kept. There are three arrangements: the first is
the default and the only one in which SSSB checks your tables at all, the second works today with your data outside its
checks, and the third does not exist yet. ADR-0015's second addendum accepted this account of them; its first
addendum's "Datastores: tiers" gives the reasoning.

### Postgres, the default

SSSB's tables and yours live in one Postgres database, and row-level security keeps each tenant's rows invisible to
every other tenant (ADR-0004). Your queries run inside `db.withTenant()`, which switches to the `app_user` role and sets
the tenant for the transaction; each tenant table's policy compares the row's `tenant_id` with that setting, and
`FORCE ROW LEVEL SECURITY` holds the table's owner to it too.

- **What is checked, and what is proven.** One proof suite runs twice: on pglite in your unit run (the conformance
  suite's `rls-pglite` check) and on real Postgres in `pnpm test:contract` (`contract-rls`), each failing the run unless
  you opt it out by name. It does three things:
    - **Coverage** (`packages/kit/src/db/rls-coverage.ts`): every relation `app_user` can reach must be a table with
      row-level security, `FORCE` and policies whose every permissive expression is the tenant predicate,
      `tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`, alone or ANDed with more; it may
      grant `app_user` SELECT, INSERT, UPDATE and DELETE and nothing else (never `GRANT ALL`: TRUNCATE ignores
      row-level security); and a partition `app_user` is granted directly is held to the same, since a query naming it
      applies its own policies. A table of yours is held to that once a migration grants `app_user` access to it,
      whether or not you wrote proofs for it. A policy that isolates another way is named, with its reason, in
      `rlsPolicyExceptions` beside `appRlsProofs` (`RlsPolicyExceptions` from `@sssb/kit/db/rls-proofs`), and is then
      held only to reading the setting: its proof is yours. Every `SECURITY DEFINER` function or procedure `app_user`
      may execute fails too, since it runs as its owner, past all of that, and so does one Postgres calls without
      asking (under an aggregate, a type or an operator family) and an invoker function whose settings carry
      `SET role`: revoke its EXECUTE from PUBLIC where that closes it, or name it, with its reason, in
      `rlsDefinerExceptions` (`RlsDefinerExceptions`) and prove it. SSSB's own eraser passes, and one
      `createPersonEraser` writes passes once `provePersonEraser` proves it.
    - **SSSB's proofs** show its own tables isolate, by reading and writing across two tenants.
    - **Your proofs** (`apps/<app>/src/app-config/db/rls-proofs.ts`, a section per table) are the only thing that shows
      your tables isolate. A table without one is covered, not proven.

    Three of SSSB's tables are exempt from coverage by design, because they are read before a tenant is known:
    `tenants`, `organizations` and `service_keys` (SSSB's [`SECURITY.md`](../SECURITY.md) says why). Your app gets no
    exemption: every table it reads through `withTenant` is tenant-scoped, so keep data that every tenant shares in code,
    or a copy per tenant.

    A route may create, rename and delete teams inside `withTenant`: `organizations` is readable across tenants, but its
    writes are confined to the request's tenant, and `authorize(...)` decides who may make them. A request sets a new
    team's tenant, slug and name and may change its name; its slug (how the auth provider and its inbound mail address
    name it) and its id are not a request's to change, and a slug another tenant's team holds is refused. A table of yours that
    must keep its org in its own tenant can say so in Postgres with a composite foreign key,
    `FOREIGN KEY (tenant_id, org_id) REFERENCES organizations (tenant_id, id)`; a plain `org_id` reference accepts
    another tenant's team.

- **What it cannot check for you.** A role with `SUPERUSER` or `BYPASSRLS` skips row-level security outright, so the
  role your server connects as must have neither: the `db-role-not-superuser` row of your cutover checklist. `SssbApp`
  connects with the database's master credentials, which own every table, so `FORCE` is what holds that connection to
  the policies.
- **Which Postgres.** PostgreSQL 16 or later ("SSSB needs Postgres 16 or later", under Cutover below). `SssbApp`
  builds Aurora. Another host, reached through `DATABASE_URL`, can keep the guarantee only if it is genuine PostgreSQL
  (not an engine that speaks its wire protocol), lets the migrating role create roles (migration 0001 creates
  `app_user`) and grant itself the switch to it (0015). Those are needed, not enough: off AWS there is no migrate
  command yet, and SSSB's `pg` adapter has not been run against any deployed database. ADR-0015's "libsql and Turso"
  section lists the rest.
- **Its TLS.** On `pg` the server and the Migrator connect over TLS that checks the database's certificate chains to a
  trusted root and names the host in `DATABASE_URL` (libpq's `verify-full`), with nothing for you to set on `SssbApp`,
  which trusts the Amazon CA bundle the Lambda Node.js runtime carries. Two variables change it, both optional:
  `DATABASE_SSL_MODE` (`verify-full` when unset or empty; `disable` turns TLS off, for a server that has none, a local
  one, never a deployed one) and `DATABASE_SSL_ROOT_CERT` (the absolute path of a PEM file whose certificates are then
  the only roots trusted; unset, Node's own). Another host sets the root file to its own bundle unless its certificate
  chains to a root Node trusts. `DATABASE_URL` may not set `sslmode` or any other `ssl*` parameter: the adapter refuses
  it at boot, since `pg` would let it override the mode. The Data API transport has neither variable: the AWS SDK
  speaks HTTPS. The `db-tls` row of your cutover checklist is the proof a deployment owes.

### SSSB on Postgres, your data elsewhere

Your app may keep its own data in another store (DynamoDB, a vendor's API, anything) through a port it owns
([an adapter your app owns](recipes/app-owned-adapter.md)), while SSSB's tables stay in Postgres. Today this needs no
switch and no declaration.

- **What SSSB still checks**: everything above, for its own tables and for any of yours still in Postgres.
- **What it does not**: anything about the other store. `withTenant` scopes Postgres only, and the proof suite reads
  Postgres's catalog, so the store is invisible to both. Keeping tenants apart there is your real adapter's job, by
  whatever mechanism the store has (a tenant key on every call, credentials scoped to one tenant), and so is proving it,
  usually against the real service: a row in your cutover checklist that names the proof.
- **What you give up.** A `withTenant` transaction covers Postgres only: a change that writes to both stores is two
  writes, and if it fails between them, recovering is your code's job. And unlike a table of yours in Postgres, data
  there cannot hold a foreign key to `tenants` or `organizations`, so nothing keeps it consistent with them.
- **The simulated world says more than the real one.** The recipe's fake keeps its state "in your own tables" so that
  a Simulator reset and snapshots cover it. Those are Postgres tables that `app_user` reaches through `withTenant`, so
  coverage holds them to a policy, the proofs you write for them pass, and the suite reports them isolated, on pglite
  and in `pnpm test:contract` alike. Your migrations also create them, empty, in every deployed database. None of it
  says anything about the store your real adapter talks to. So:
    - say in your app's own docs which data lives outside Postgres, and what keeps its tenants apart there;
    - name the fake's tables as the fake's (`fake_edge_kv`, say), and their section of `rls-proofs.ts` likewise, so
      nobody reads them as proofs of the real store.

    A fake that keeps its state in memory makes no such report, at the cost the recipe names: a reset does not clear it.

### Another database for SSSB itself

Not yet. SSSB's own tables need Postgres: its migrations are Postgres DDL, its tenancy is row-level security, and its
proofs read Postgres's catalog. ADR-0015's second addendum accepts the design for more than one database, as families
of adapters with Postgres the first, and builds it only when an adopter needs another. In that design each database
adapter declares how it keeps tenants apart, the conformance suite runs that family's proofs, and a declaration with no
mechanism behind it is not allowed. The declaration is already in the port: `DbPort.isolation`
(`@sssb/kit/ports/db`), whose one value today is `'rls'`, row-level security, which every database adapter SSSB ships
declares. A test double you type as `DbPort` declares it too, with the guarantee of the adapter it stands in for. The
other candidates the design names are a database per tenant, a deployment that serves one tenant, and, chosen by name,
a filter that nothing enforces; each joins the type only with a family that has the mechanism and proofs for it. None
of them is something your app can choose or declare today.

Meanwhile, if what you want from libsql or Turso is cost, scale to zero or a database outside a VPC, another Postgres
host is the route ("Which Postgres" above). If you need another database, ask for it in SSSB's repository ("Changing
SSSB itself" below).

## The scheduled tick

SSSB's recurring work only advances when something ticks it. `job_schedules` (a digest, a reminder) and outbound
webhook retries are drained by one function, `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`), and the route
that calls it lives in the app you keep: `apps/<app>/src/app/api/webhooks/cron/route.ts`,
`export const POST = withWebhookSecret(() => scheduledTickResponse())`. `scheduledTickResponse` (same module) runs the
tick and answers 200 with what it did, or 503 with `Retry-After` for a tick to run again (below). The generator writes
it with the rest of the app and nothing deletes it; the showcase carries the same route over the same function.

Where a schedule comes from: the seed's `jobSchedules` exist only in a simulated world. In a deployment, each tick
gives every team of each tenant it reaches a schedule of each kind the jobs seam's `teamSchedules` names, where the team
has none of that kind (`reconcileTeamSchedules`, `@sssb/kit/db/schedules`); a team's opt-in schedule comes from
`ensureTeamSchedule`, called by the app's own route. The app guide's rule on recurring jobs says how to declare each, and
the conformance suite's `job-schedules` check fails an app kind the seed alone schedules.

- **Who may call it** is a machine, not a person. The route is guarded by the shared webhook secret, sent in
  `x-sssb-webhook-secret` (compared in constant time; anything else is an opaque 401 before the tick runs).
  `Authorization: Bearer …` is accepted too when that header is absent, but never send it through your deployment's
  public host: CloudFront signs every request it passes to the server's Function URL, and its signature replaces the
  `Authorization` header, so the route would answer 401. The same holds for a service token (`verifyServiceCaller`),
  which goes in `x-sssb-service-token`. The
  authorization scan (the conformance suite's `authz-mutations` check) exempts a `webhooks/` route only if its handler
  is the `withWebhookSecret(…)` call, so if you edit the route keep that wrapper, and keep the logic in SSSB's function.
- **In a deployment** `SssbApp` (`@sssb/cdk`) ticks it when you pass `scheduledTick: { webhookSecret }`, the secret
  your server's `WEBHOOK_SECRET` holds, as a plain string: an EventBridge rule every five minutes (`every` changes it)
  runs a small function that reads the secret and invokes your server with a POST of this route. It invokes the server
  directly, not through CloudFront or the Function URL, and the route checks the secret as it does for any caller. The
  construct never puts the secret's value in an environment, so getting it into the server's `WEBHOOK_SECRET` is
  yours, as for your other secrets. Without the option nothing in a deployment ticks the route: the `scheduled-tick`
  row of the [cutover checklist](cutover-checklist.md).
    - **A time of day.** `schedule: Schedule.cron({ hour: '3', minute: '0' })` (UTC) runs it there instead of on a
      rate, and only then takes `retries` (1 or 2): Lambda tries a failed tick again a minute and then two minutes
      later. A daily tick that fails loses a day's work, while on a rate the next tick covers a failed one and a retry
      would overlap it. A cron that fires every few minutes is a rate in effect: give it no retries.
    - **More rules.** `extraSchedules` runs the same tick on schedules of its own: a follow-up a few minutes after a
      long daily job, so the personal-data work that job's tick had no time for runs soon (safeinsights/sssb#475,
      #486). Ticks that overlap both run every drain (safeinsights/sssb#922), so space them further apart than a tick
      runs.
    - **A longer server timeout** is `params.server.timeoutSeconds` in `apps/<app>/config/params.ts` (30 to 180, 30 by
      default; safeinsights/sssb#951): `SssbApp` sets the server function's timeout and `SERVER_TIMEOUT_SECONDS` from
      it, and gives the tick's function two of those invocations and the wait between them. The kit derives the
      tick's windows from it: every one but the sweep's moves later by as much as the limit exceeds 30 seconds, so a
      job a schedule or a retry runs inline under the in-process runner leaves the drains after it their time, while
      each keeps its distance from the end of the server's time. Requests through the distribution still get
      CloudFront's 30 seconds; the longer limit serves the tick, which invokes the server directly. A budget of your
      own written for a longer limit by hand (the deliveries' and retries' windows at the timeout less 14 seconds) can
      go.
- **How much one tick does** is bounded, so a backlog cannot run the route past the server's limit (the numbers below
  are for the default 30 seconds; under a longer `params.server.timeoutSeconds` each but the sweep's is later by as
  much): a tick's
  sweep for lost jobs fails at most 100, starting none after its first 2 seconds (this window, the schedules' and the
  retries' counted from the database's wake, below) (a CodeBuild read already under way
  may run past them: safeinsights/sssb#267); it spawns at most 100 due schedules, in
  its first 6 seconds, starts at most 100 due job retries (a failed attempt of a
  kind whose `jobRetry` lets it retry, once its delay has passed), none after 10 seconds, and attempts at most 100 due
  webhook deliveries, starting none after 16 seconds (a delivery's POST may take 10). Inside each drain's bound it takes one due
  row from each tenant in turn, the tenants in a fresh random order every tick (the sweep's tenants too), so one tenant's backlog or slow endpoint
  cannot keep another's work waiting tick after tick. Each drain lists tenants (a transaction each, about four calls on
  the RDS Data API) for at most half of what is left of its window, runs what it listed, and lists on if time is left: past the
  number of tenants it can list in that time, it serves a fresh random set of them each tick, not none, and the rest
  wait for a later tick. What a tick leaves is not touched and the next tick takes it; the
  route's JSON says how much it left (`deferred`, at least that many, for schedules and inside `retries` and
  `deliveries`; the sweep's is not reported) and why (`stoppedBy`: `'items'`, `'time'` or `null`). A route that wants
  other bounds passes its own: `runScheduledTick({ budget: { maxDeliveries: 50, deliveriesWindowMs: 40_000 } })`, every
  field optional (one left out is the default the server's limit gives it), and one that is not a usable bound (`NaN`,
  `0`) throws.
- **The database is woken first** (safeinsights/sssb#361): the tick's first call is a one-row read, through the RDS Data
  API driver's wait for a paused cluster, and the sweep's, the schedules' and the retries' windows count from when it
  answers, so a 14-second resume costs them none of their time. Two limits keep the tick in the server's 30 seconds
  however long the wake took: no delivery starts after the deliveries' window, counted from the request's start, and
  no sweep, spawn or retry more than 2 seconds after it, 18 seconds with the defaults. The personal-data work, last,
  has windows of its own from the request's start (erasures until 18 seconds, exports until 21), moved up to 4 seconds
  later when what ran before it overran, and starts no copy of a person's data after about 21. The route's JSON says how long the wake took
  (`wakeMs`). It answers **503** with `Retry-After: 5` when the wake failed or did not answer by then
  (`{ ok: false, error: 'database-unavailable', reason }`, nothing ran), and when the tick ran but cannot say it did its
  work (`{ ok: false, error: 'tick-incomplete', starved, sweepFailed, … }`, with the counts): a wake of a second or more
  left a drain no time to start anything, or left the sweep none to read a tenant's jobs (`starved` names it), or the
  jobs port's sweep threw, as SSSB's runners do when they cannot list the tenants. A drain that meets the database
  unavailable on a row (a throttled statement on the RDS Data API) stops the tick there, and it answers the first 503:
  the rows after it would meet it too, so none of them is counted failed or backed off (safeinsights/sssb#394). Running the tick again is
  safe, and `SssbApp`'s tick function does it once, after the `Retry-After`; a scheduler of your own should too.
  `runScheduledTick` itself throws in those cases (`DatabaseUnavailableError`, `ScheduledTickIncompleteError`), so a
  route that still calls it directly answers 500, not 200 (which `SssbApp`'s function tries again too). The Data API
  runbook (`docs/runbooks/data-api.md` in SSSB's repository, "A paused cluster") has the numbers.
- **The command-line logins' leftovers** go on the same tick (safeinsights/sssb#1003), after the personal-data work
  and before the audit purge, starting no tenant after 24 seconds (and, where the audit purge runs after it, none more
  than 2 seconds after the sweep began): a command-line login code nobody traded, or a device login request nobody
  collected, fifteen minutes after it expired, decided or not, and a device login rate window fifteen minutes after it
  began. In each tenant, in a fresh random order, at most 1,000 rows of each table per tick, through
  `sssb_sweep_logins` (framework migration 0045), a function only the server's own database connection may call and
  `app_user` never can. It skips a row another transaction holds, such as an erasure deleting its person's codes, so it
  never waits on one, and a later tick takes what it skipped. The grace is for what is in flight: neither the trade
  nor the poll can use a row past its expiry, but a CLI polling at its slowest still hears `expired_token` rather than
  `invalid_grant`. The route's JSON says what it deleted (`loginSweep`); a tenant whose sweep failed is a warning in
  the log, and none fails the tick.
- **In `pnpm dev`** nothing ticks it unless you ask. The dev server runs no scheduler. Its Simulator panel's Jobs tab
  advances the world clock and runs what is then due, or runs what is due without moving it, once per click. To run
  the route itself, three ways to ask:
    - **`pnpm tick`** calls the running dev server's route once and prints what ran (`pnpm tick:starter` for the starter
      beside the showcase in SSSB's repository; in a workspace the generator writes, `pnpm tick` is your app). It exits 1 if the server is
      down, rejects the secret or answers an error, and 2 for a bad command line. It authenticates as any caller must: it
      reads the per-checkout dev secret from `apps/<app>/.data/auth/webhook-secret` (the first request to a server creates
      the file, so a missing one is made that way) and sends it in `x-sssb-webhook-secret`. It adds nothing to the route and cannot
      reach a server that is not on this machine (`--url` takes only `localhost`, `127.0.0.1` or `[::1]`). A server in
      real mode checks `WEBHOOK_SECRET` and never reads that file, so `pnpm dev:real` is not something it ticks.
    - **`DEV_TICK_SECONDS=30 pnpm dev`** also runs that call every 30 seconds while the server is up (any whole number
      of seconds, 1 to 86400). It says nothing while nothing is due, and speaks when a job was spawned, a delivery moved, or
      the server stopped answering. It is **off unless you set the variable**: the Simulator controls the world clock in a
      demo, the e2e suites expect a scheduler that does nothing until a test asks, and hermetic dev does not do work nobody
      asked for. The e2e servers are started with the variable blanked, and a ticker asked for while `E2E_BUILD` or
      `DEMO_MODE` is set is refused. While a ticker runs it leaves `apps/<app>/.data/dev-ticker.json`, and the playwright
      configs refuse to load while its process is alive, because Playwright adopts a dev server already on the app's port
      and that one would still be ticking: stop it before `pnpm test:e2e`. (A wrapper that was killed outright leaves a
      stale marker; one whose process is gone is ignored.)
    - **The showcase's Simulator** (Jobs tab, "Scheduler ticker") starts and stops the same ticker inside the dev server,
      with the interval in a field: the same call, the same marker under the server's pid, the same off-until-asked rule.
      It exists only on a `pnpm dev` of a simulated world: its route
      (`apps/showcase/src/app/api/simulator/ticker/route.ts`) answers 404 in real mode and in every production build (a
      deployment, the hosted demo, the e2e build), and the panel shows the control only where the route answers. The
      static demo has no server and never wires it. It will not start beside a ticker started outside it (`DEV_TICK_SECONDS`); it says
      that one is running and leaves it to be stopped where it was started. Your app's Simulator has no such control; the
      route is the showcase's app code, and an app that wants one copies it.

    The answer is `{"ok":true,"spawned":0,"failed":0,"deferred":0,"stoppedBy":null,"retries":{…},"deliveries":{…}}`, which
    `pnpm tick` prints as one line. In a
    simulated world "now" is the Simulator's world clock (real time plus whatever offset a demo advanced), so a tick
    honours a clock a demo moved. A schedule whose spawn failed, or a delivery that failed, shows in that line; the tick
    itself succeeded, so the exit code stays 0. The next tick retries a failed delivery, and a schedule whose failure
    was inside its spawn transaction. A schedule that failed after that transaction committed is not retried: its job is
    already queued and the schedule has moved on, so the in-process runner's sweep fails that job after five minutes,
    and with another runner it stays queued.

## Webhooks your app receives

A route under `apps/<app>/src/app/api/webhooks/` is called by a machine, not a person, so the authorization scan exempts
it from `authorize(...)` only when its handler IS a call to one of the signature wrappers the exemption names,
imported under that name: `export const POST = withWebhookSecret(…)`, `withStandardWebhookSignature(…)`, or a
`withMailgunSignature(…)` your app defines (SSSB's showcase has one). Each answers an opaque 401 before your handler
runs, and refuses a signed request it has seen before: inside the five minutes a signature stays fresh, each verified
request is claimed in a table of SSSB's (`webhook_replay_claims`) that every server instance shares, so a captured
request sent to several Lambda environments at once runs your handler once. In `pnpm dev` the claims are kept in the
process; a route passes `replayStore: databaseReplayStore(db)` (`@sssb/kit/service-auth/replay-store`) to use the table
there too. A `withMailgunSignature` of your own calls `verifyAndClaimMailgunWebhook` (`@sssb/kit/service-auth/mailgun`)
and its `release()` when the handler throws or answers 5xx, as SSSB's showcase does; the older synchronous
`verifyMailgunWebhook` keeps its claims in the process, and in real mode says so in the server's log.

- **A shared secret** (`withWebhookSecret`, `@sssb/kit/service-auth/webhook`): the caller sends the secret in
  `x-sssb-webhook-secret`. Real mode reads it from `WEBHOOK_SECRET`, which every deployment sets (the cron route uses
  it). A sender that already holds a secret deployed under another name keeps it:
  `withWebhookSecret(handler, { secretEnv: 'PARTNER_HOOK_SECRET' })`. That name is yours to set on the server and to
  list in your cutover checklist; `sssb check-real-env` and the server's startup check know only `WEBHOOK_SECRET`, so
  an unset name of your own is not reported, and the route refuses every request until it is set.
- **A CodeBuild build reporting its job's end** (`jobs: 'codebuild'`): the build holds no shared secret. The runner
  hands it `JOB_COMPLETION_TOKEN`, a token good for its own job alone, which it sends in `x-sssb-webhook-secret`.
  `withWebhookSecret(handler, { jobCompletion: true })` checks the token, and that the JSON body names its job
  (`jobId`, `tenantId`), and answers anything else with the opaque 401, `WEBHOOK_SECRET` itself included; SSSB's
  showcase route is `apps/showcase/src/app/api/webhooks/jobs/route.ts`. Remove `WEBHOOK_SECRET` from the build
  project's environment: the build needs only its token. Its token is also what tells SSSB's registry that it is a job
  build, which, with `JOBS_RUNNER` unset or `codebuild` (and so `JOBS_CODEBUILD_PROJECT` set) as on the server, boots
  without `WEBHOOK_SECRET` and without the erasure log's key, the server's alone (safeinsights/sssb#405).
- **A signed sender** that follows [Standard Webhooks](https://www.standardwebhooks.com) (Svix and the services that
  send through it sign this way): `withStandardWebhookSignature(handler, { secretEnv: 'PARTNER_WEBHOOK_SECRET' })`
  (`@sssb/kit/service-auth/standard-webhooks`). The variable holds the `whsec_…` secret the sender gives you (a key
  shorter than 16 bytes never verifies). The
  wrapper checks the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers (or Svix's `svix-*` names) over
  the exact body: a timestamp within five minutes either way (`toleranceMs` changes it), a signature that matches in
  constant time, and a message not seen before. Your handler gets `{ request, webhook: { id, timestamp, body } }`.
  To rotate, put the new secret beside the old one, space-separated in the same variable or in a second one
  (`secretEnv: ['PARTNER_WEBHOOK_SECRET', 'PARTNER_WEBHOOK_SECRET_NEXT']`); either verifies until you remove the old.
  A sender retries a delivery with a new timestamp, so a retry reaches your handler: treat `webhook.id` as the
  idempotency key and answer 2xx for one you have already processed. Make the handler idempotent even so: when your
  handler throws or answers 5xx the message is released, so a copy of it can run the handler again. In `pnpm dev` both
  wrappers verify against the per-checkout dev secret instead of the variable.

## People who call with a personal API token

SSSB ships personal API tokens (safeinsights/sssb#108). A person mints one on their profile, through their session
(and a recent second factor where the deployment requires one), names it, picks an expiry, and copies it once: SSSB
keeps only its hash. A command-line tool, a script or an agent sends it in `x-sssb-token` and acts as that person in
the team they were acting in when they minted it. To offer them, mount the kit's three handlers
(`@sssb/kit/server-lib/personal-token-handlers`, the guide's `callers-and-tokens` topic says where) and render
`PersonalTokensSection` (`@sssb/kit/components/personal-tokens/personal-tokens-section`) on the profile. A route that
takes a token passes SSSB's verifier, `personalTokens` from `@sssb/kit/server-lib/personal-tokens`, to
`requirePersonCaller`, below. A person's tokens are erased with them and listed, without their hashes, in their copy of
their data; a token stops when it is revoked, when it expires, and when its person is no longer a member of its team.
SSSB also revokes a token minted before its person's current membership of its team began (`standing`), one minted
without a second factor once the deployment requires one of its person (`second-factor`), and, after a database
restore that undid a revocation, every live token of the tenant (`restore`): it keeps a counter of revocations beside
the erasure log in storage, which a restore does not touch, so with storage `none` a restore brings revoked tokens back
(safeinsights/sssb#991). Only a session lists and revokes a person's tokens.
A person holds at most 25 live tokens in a team; a deployment may lower that in `params.auth.personalTokens`, and choose
whether a mint at the cap is refused or revokes the person's tokens there past it, least recently used first (`cap`),
on every mint path (safeinsights/sssb#1075). A change of your app's that a person's tokens should not outlive revokes
them on its own transaction with `revokePersonalTokensIn` (`app`, safeinsights/sssb#1076). The guide's `callers-and-tokens` topic has both.
A stopped token that is sent again is a 401 like any other, and SSSB's verifier writes `sign-in.failed` on its team's
audit trail, as its owner, with the token as the credential and the reason (`revoked`, `expired` or `standing`), at
most once per token, about 20 rows per person per team and about 500 per team, in 15 minutes (counted without a lock,
so writes at the same instant can pass a cap by about their number; a `standing` row is never capped) ("Showing the
audit trail"). It writes none for a token
that stopped more than 7 days ago, nor for one revoked because its owner left the team (`standing`, `member-removed`),
beyond the one `standing` row of the refusal that found them gone. A token that matches no stored token names no team: it is
a line in the server's log, at most one a minute.
A command-line tool on the person's own machine gets its token through SSSB's loopback login: the CLI opens your
approval page with a PKCE challenge and its `127.0.0.1` redirect, the person approves from their session, and the CLI
trades the one-time code it is sent back for a token. Mount the kit's two handlers
(`@sssb/kit/server-lib/cli-login-handlers`) and the approval screen as the guide's `callers-and-tokens` topic says, and
copy SSSB's reference client into your CLI (SSSB's recipe `docs/recipes/cli-login.md`). A CLI on a machine with no
browser the person can reach (over SSH, in a sandbox) uses SSSB's device login instead: it asks for a short user code,
the person types it on your `/<locale>/device` page from their session and approves, and the CLI, polling, collects
its token; mount its four handlers (`@sssb/kit/server-lib/device-login-handlers`) and its screen the same way. A login
your app approves itself issues its token with `issuePersonalToken` after its own `authorize` and step-up.

A route a person may call from a command-line tool, with a personal API token, as well as from the browser with their
session, resolves its caller with `requirePersonCaller` (`@sssb/kit/server-lib/person-caller`) and authorizes the actor
it returns. One handler serves both:

```ts
import { authorize } from '@sssb/kit/authz/authorize'
import { requirePersonCaller } from '@sssb/kit/server-lib/person-caller'
import { personalTokens } from '@sssb/kit/server-lib/personal-tokens'
import { withPortErrors } from '../respond'

export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const { actor, tenantId, org } = await requirePersonCaller(request, personalTokens)
        authorize(actor, 'create', { type: 'Item', orgId: org.id })
        // … db.withTenant(tenantId, …)
    })
}
```

- **The verifier is SSSB's or yours.** SSSB's is `personalTokens`; one of your own, for a token your app issues, is
  `{ header, verify }` (`PersonCredentialVerifier`), in a module of its own and imported by
  name, or as a member of a namespace import (`import * as tokens from …`, then `tokens.cli`): the authorization check
  refuses one written in the route, which could return anyone, and a property of an imported object, which any module
  can replace. `header` is `x-` and
  lowercase letters, digits and hyphens (`x-acme-token`): a header no browser sends of its own, and one that reaches
  your server through `SssbApp`'s distribution, which signs every origin request in `Authorization` and so replaces
  whatever a caller sent there. `verify(token)` looks the token up (by a hash, compared in constant time) and returns
  `{ userId, tenantId, orgId, credential: { kind, id } }`, or null when it does not verify. `kind` is one of your
  `AppPersonCredentialKind`s, registered in `apps/<app>/src/app-config/abilities.ts`; `id` is the token row's id,
  recorded on the actor and in the audit trail, never the secret.
- **With the header present, the token decides.** One that does not verify, is bound to an org that is gone, or belongs
  to a person no longer a member there is a 401, and the session is not read: a stale tool learns its token is dead
  instead of acting as whoever is signed in. A request with both a token and a session cookie is the token's person.
  Without the header, the session is read, as `auth.requireUser()` would.
- **The person's standing is read on every call**, through `abilityActorFromCredential`: a token caller removed or
  demoted is judged as they are now. Their actor never wields `manageAll`, and reaches a session-only subject only where
  your `nonSessionAdministration` names the token's kind. SSSB's auth port also holds the account to the tenant of the
  token's org: a person whose account names another tenant now has no standing in this one's orgs. A verifier that
  returns `issuedAt`, when its token was issued, has a token issued before the person's current membership of the org
  began refused too (someone removed and added again since); SSSB's does.
- **The cross-site guard still runs first** (`withPortErrors`), for both callers. A command-line tool sends no
  `Sec-Fetch-Site`, and sends a JSON body on a POST, PUT or PATCH; a file goes through a storage upload target, as a
  browser's does.
- **A login trade** (a route that turns a one-time code a signed-in person approved in the browser into a token) acts
  as nobody yet: the approval, made with the session, is where `authorize` runs. A command-line login's trade is
  SSSB's, `cliLoginTokenPOST` mounted at `cli-login/token/route.ts`, which SSSB's own exemption covers: an entry of
  yours for that path, or a prefix over it, overlaps SSSB's and fails the check, and a route of your own there is
  judged by SSSB's entry. A trade for a login of your own (a device login) lives at another path: name it in your
  `authz-exemptions.mjs`, its reason the possession of the approved code, with a `calls` gate on the function that
  redeems it (`{ kind: 'calls', callees: ['redeemLoginCode'] }`), as SSSB exempts its invite acceptance. A handler whose
  exemption's gate holds passes whatever it does or does not authorize.
- **Never resolve a token in a helper of your own.** The check refuses a helper handed the request, and one that reads
  the header through `headers()` inside itself is out of its sight: it would pass unseen, which is exactly the shape
  `requirePersonCaller` replaces.

An app's own verifier records no `sign-in.failed`: that row is SSSB's personal API tokens' alone.

## Machines that call your app: service keys

Another system calls your app as one of your teams. It signs a short token with a private key of its own, and you
register the public half for that team. A route for it lives under `apps/<app>/src/app/api/service/` and is wrapped in
SSSB's `withServiceCaller` (`@sssb/kit/server-lib/service-caller`), which hands the route the caller's team and an actor
to authorize. The authorization scan knows it by the file it resolves to: a wrapper of your own under the same name is
not the gate a `service/` route needs (safeinsights/sssb#942).

- **The token** is a JWT signed with RS256: `iss` the team's slug, `aud` `<your app's slug>-service`, `iat` and `exp`.
  It may be at most 15 minutes old, or less where the route says so: `withServiceCaller(handler, { maxTokenAge: 120 })`
  hands `verifyServiceCaller` a limit in seconds, and the smaller of the two applies (a larger value changes nothing; one
  that is not a finite number above zero throws). The caller sends it in `x-sssb-service-token`. Through your deployment's public host
  `Authorization: Bearer` does not arrive, because CloudFront's signature replaces it; a caller that can send only that
  needs `SssbApp`'s `serviceTokenFromBearer`.
- **An existing caller you cannot change**, with its old address and its old header: the recipe
  [`docs/recipes/legacy-machine-api.md`](recipes/legacy-machine-api.md).
- **Registering a key** is a row in `service_keys`, which an operator inserts as the table's owner; SSSB ships no page
  for it, and no request can write the table:

    ```sql
    INSERT INTO service_keys (tenant_id, org_id, public_key_pem)
    SELECT tenant_id, id, '-----BEGIN PUBLIC KEY-----…' FROM organizations WHERE slug = 'the-team' AND tenant_id = '…';
    ```

    Set `revoked_at` to end a key. To replace one, add the second, move the caller over, then revoke the first.

- **A payload over 1 MB.** The 1 MB cap on a request body ("What `SssbApp`'s distribution decides for you", below) holds
  for a machine as for a browser. The answer is a direct upload to the store: one `service/` route mints a target, the
  caller sends its bytes there, and a second route confirms. `@sssb/kit/server-lib/machine-upload` does both halves, and
  the showcase's `apps/showcase/src/app/api/service/jobs/[id]/artifact/` uses them for a job's result:

    ```ts
    const RESULTS = { name: 'results', contentType: 'application/gzip', maxBytes: 50 * 1024 * 1024 }

    // POST …/results, after authorize(): { sizeBytes } answers { uploadId, upload }
    const minted = await mintMachineUpload(storage, identity, RESULTS, { sizeBytes })
    // Record minted.uploadId in a row of yours HERE, before you answer, or mint with the id of a row you have: see below
    // POST …/results/confirm, after authorize(): { uploadId } answers the key of an object that will not change
    const confirmed = await confirmMachineUpload(storage, identity, RESULTS, uploadId)
    ```

    - Each answers `{ ok: true, … }`, or `{ ok: false, reason }` for your route to turn into a 400.
    - The caller sends its bytes as `upload` says, within fifteen minutes: when `upload.method` is `PUT`, a `PUT` of the
      raw bytes with `upload.headers`; otherwise a `multipart/form-data` POST of every one of `upload.fields`, then the
      bytes as `file`. Which of the two is your store's setting, so a caller handles both.
    - **Know every upload's id before its bytes arrive.** SSSB records nothing, and a confirmed object stays until you
      delete it by that id. Where the payload belongs to a row you already have (a job's result), mint with that row's id,
      `{ sizeBytes, uploadId: job.id }`, and confirm with it too: the caller then sends you no id, and cannot go on storing
      objects, since what it sends once one is confirmed is not kept. The showcase's routes do this with the job's id.
      Otherwise record `uploadId` in a row of your own when you mint, not when you confirm: a confirm whose request is cut
      off, or whose insert fails, leaves an object that only the caller knows of.
    - A caller may confirm again, and is given an object already confirmed. Confirms at the same instant can
      each keep an object of their own (of other bytes, if the caller sent the file again in between), and a later one may
      be given another of them. Every key returned stays good.
      So record the first key your route gets, under a unique constraint on the upload's id, and use that one.
    - Delete an upload with `deleteMachineUpload(storage, identity, RESULTS, uploadId)`, which removes every object it has:
      when you are done with it, and in your `erase` hook if it can hold personal data. To look for one nothing in your
      database names, list what is stored, `storage.list(machineUploadsPrefix(RESULTS, identity))`: the id is the part of
      the key after that prefix, up to the next `/`.
    - Confirm copies the object inside its own request, which a deployment ends at 30 seconds. Nobody has measured how
      large a copy fits, so confirm one at your ceiling before you rely on it (cutover row `machine-upload`). The helper
      refuses a ceiling over 1 GB.
    - Under `pnpm dev` the target is a route of your own app, `/api/storage-upload`, which the generated app does not
      have: copy the showcase's `apps/showcase/src/app/api/storage-upload/route.ts`, with your own ceilings in place of
      the two it imports. The bytes then pass through your
      proxy, where Next takes 10 MB of a body, so a larger ceiling also needs `experimental.proxyClientMaxBodySize` in
      `next.config.ts`.
    - A machine upload's download under `pnpm dev` is a link from `getSignedDownloadUrl`, which is signed and expires as
      S3's does; the route that serves it, which the generated app does not have either, is SSSB's handler re-exported
      (`simulatedDownloadGET`, `@sssb/kit/server-lib/simulated-storage-handlers`), as the showcase's
      `apps/showcase/src/app/api/storage/[...key]/route.ts` is.
    - An upload nobody confirmed is expired after 2 days by a rule `SssbApp` puts on its bucket. A bucket of your own
      needs the same rule on `machine-uploads-staged/`.
    - A caller you cannot change, and that posts more than 1 MB, cannot be served behind the distribution. An API Gateway
      in front of your server would only raise the cap to what a Lambda takes, a few megabytes, at the cost the recipe
      above describes.

- **A caller that cannot send `aud`.** A partner's existing system may sign tokens with no audience and not be yours to
  change. Name its key, and only that key, with the reason:

    ```sql
    UPDATE service_keys SET no_audience_reason = 'Example Partner, existing export job; they move to aud in 2028'
    WHERE id = '…';
    ```

    Write nothing confidential in the reason: the table has no row-level security, so code running for any tenant can
    read it. A token of that key's may then leave `aud` out, and may be at most 5 minutes old. One that names another audience is
    still refused, and so is a token with no audience on any other key.

    Naming the key is half of it: such a token reaches only a route that admits it, by passing `allowNoAudience: true`
    to `verifyServiceCaller` through its wrapper. Every other service route, one you add later included, answers it the
    same 401 as any failure. Pass the option on the routes this partner calls, and no other:

    ```ts
    export const GET = withServiceCaller(
        async ({ actor, identity }) => {
            /* authorize, then answer, as on any service route */
        },
        { allowNoAudience: true },
    )
    ```

    `withServiceCaller` takes `options` as its second argument and hands it to `verifyServiceCaller`. The identity then
    says `noAudience: true`.

    Know what you accept: `aud` is what stops a token the partner signed for another service from being used here. If the
    partner signs with the same key for someone else, and also sends no `aud` there, that someone can call the routes
    that admit it as this team for those 5 minutes (less, with the route's `maxTokenAge`). To end the exception, set the
    column back to NULL or revoke the key, and take the option off its routes.

## Cutover — from hermetic to real

Everything needing credentials, accounts or money is a row in your workspace's `docs/cutover-checklist.md` —
**that file is yours**, written by the generator with SSSB's rows (the ones essentially every instance needs) and
waiting for your owners, dates and proofs. The pattern, from SSSB's own
[cutover-checklist.md](cutover-checklist.md):

> **Row** = item name · what it is · what unlocks it · the exact verification that was deferred.

The last column is the one that matters. Until a row's proof is met, the related real adapter is
_authored but unverified_ — it compiles, it has a fake that everything else runs on, and nobody has ever
watched it talk to the real thing. Keep the discipline when you add rows: **name the proof, not just the
task.** "Set up email" is a task; "a real send through the email port with DKIM/SPF verified on the
domain" is a proof.

SSSB's file opens with a worked row — closed, dated, owned, with a proof column that was thought through
rather than restated. Read it once for the level of detail each row deserves before you fill in your own.

**Running real mode under `next dev`.** Set `NEXT_PUBLIC_CLERK_KEYLESS_DISABLED=1` for the whole of your `dev:real`
script, the preflight included (the showcase's, in SSSB's repository, exports it first). Under `next dev`
(`NODE_ENV=development`) Clerk's keyless fallback would read request data under a key Clerk publishes, so on a path your
proxy's matcher skips a forged `x-clerk-auth-*` header could sign anyone in (safeinsights/sssb#193); SSSB's Clerk adapter
refuses to read a session or call Clerk's Backend API there until the variable is set, and also in any process with no
`CLERK_SECRET_KEY`, and names what is missing when it refuses. A production build (`next build`, then `next start`) needs
nothing, and neither does another process with the secret key set, such as a job program on CodeBuild or an ops script.
`sssb check-real-env` reports it: as a failure if it runs with `NODE_ENV=development`, and otherwise as a `notice:` saying
what `next dev` would do.

### Ports your app does not use

Real mode requires the settings of SSSB's optional ports only for the ones your app uses. Declare them in
`apps/<app>/config/ports.ts`, which `apps/<app>/config/params.ts` holds as `ports` and the identity seam
(`apps/<app>/src/app-config/identity.ts`) exports as `ports`, so the simulated world reads the same declaration without the rest of
the parameters: `llm` (`anthropic` or `none`), `email` (`mailgun` or `none`),
`inboundEmail` (`mailgun` or `none`), `jobs` (`codebuild`, `in-process` or `none`) and `storage` (`s3`, `s3-compatible` or `none`).
`SssbApp` sets each as the server's switch (`LLM_PROVIDER`, `EMAIL_PROVIDER`, `INBOUND_EMAIL_PROVIDER`, `JOBS_RUNNER`,
`STORAGE_PROVIDER`); a deployment of your own, or `pnpm dev:real`, sets the variables itself. An unset switch takes its
first value, which is what real mode required before the switches existed.

- **`none` makes the port absent, deployed and simulated.** Its settings are not required, its SDK is never loaded,
  its cutover rows do not apply, and a call through it throws an error that names the switch. `pnpm dev` and the e2e
  builds leave it out too, so a call through it fails there as it will deployed, and the static demo offers no copy of a
  person's data under storage `none` (the conformance suite's `simulated-ports` check holds the two declarations equal
  and the simulated registry to them). Never fill an unused port's settings with
  placeholder values instead: the placeholder reaches the vendor and fails there, far from the cause. `email: 'none'`
  turns off SSSB's own mail too: an invitation or a notification is still created, and its email, sent after the
  response, fails there (recorded as a `deferred_work_failed` analytics event and a `SSSB deferred work … failed` log line) instead of sending.
- **`storage: 'none'` needs no S3 bucket.** Real mode then requires neither `STORAGE_BUCKET` nor, unless the Data API
  transport or the CodeBuild runner needs it, `AWS_REGION`, and `SssbApp` builds no storage bucket and grants the server
  no S3 access. SSSB itself stores nothing but what personal data needs: with storage `none` there is no copy of a
  person's data for them (export is unavailable) and no erasure log, so a database restore brings erased people back
  for good, and the personal API tokens revoked since the backup with them. Your app's uploads, attachments and job artifacts store the rest, and each call
  through the absent port throws, a job handler's too (on `jobs: 'in-process'` the job is recorded `failed` with that
  message). Switching
  a deployed stack from `s3` to `none` takes the bucket out of the stack: a `production: true` deployment retains it,
  with its objects, outside the stack; any other deletes it and everything in it, as deleting the stack would. Copy
  out what you need first. Switching back builds a new, empty bucket under the same logical id, never the old one.
- **`storage: 's3-compatible'` points the storage port at another store that speaks the S3 API** (Cloudflare R2,
  MinIO, Backblaze B2), through the same adapter and no code of yours. It is a choice of its own, so setting an
  endpoint under `s3` does nothing. `SssbApp` builds no bucket and grants no S3 access for it (the store is not in your
  stack), sets only `STORAGE_PROVIDER`, and you add the rest to the server's environment yourself (`app.server`), the
  key pair kept out of the repository: `STORAGE_BUCKET`, `STORAGE_ENDPOINT` (the store's S3 API URL, such as
  `https://<account id>.r2.cloudflarestorage.com` for R2 (Cloudflare's S3 get-started page) or
  `https://s3.<region>.backblazeb2.com` for B2 (Backblaze's "call the S3-compatible API" page), both checked 2026-11-19),
  `STORAGE_REGION` (what the store signs for; R2 takes `auto`), `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` and
  `STORAGE_UPLOAD_TARGET`. Real mode fails at boot naming each one that is missing. The AWS names are not used:
  `AWS_REGION` and the AWS key pair are the function's own, which Lambda reserves. `STORAGE_FORCE_PATH_STYLE=true`
  addresses the bucket in the path (`https://host/bucket/key`), which MinIO needs; left out, the SDK's own addressing
  applies. Whatever the store, `getSignedDownloadUrl`, `put`, `get`, `head`, `list`, `copy` (with `ifMatch`) and `delete` are
  S3's calls, so what the store implements of them decides what works: run the cutover row `storage-compatible-live`
  against a real bucket before you rely on it.
  **A browser upload on a store without presigned POST.** `createUploadTarget` mints an S3 presigned POST, which
  Cloudflare documents R2 as not supporting (MinIO accepts one), and a presigned PUT, which R2 does. So
  `STORAGE_UPLOAD_TARGET` is required, never guessed from the endpoint: `post` if the store accepts a presigned POST,
  `put` if it takes a presigned PUT instead (R2), `none` if the app takes no browser upload, and with `none`
  `createUploadTarget` fails with an error that names the setting, while every other method works. The target is
  an `UploadTarget` (`@sssb/kit/ports/storage`), a POST of `fields` then the file, or a PUT of the file as the body
  with the `headers` it names, and the browser code switches on `target.method` (the showcase's
  `send-to-upload-target.ts` is the whole of it). **A PUT has no size policy**, so its URL signs the file's exact
  `Content-Length` and `Content-Type` instead: the app passes the client's claimed size as `sizeBytes` beside
  `maxBytes` (refusing one over `maxBytes` first, as the showcase's mint route does), and the store refuses a body of
  another length if it honours a signed length (AWS S3 does; for R2 that is for the cutover row
  `storage-compatible-store` to measure, and is not assumed). So a route that must hold the ceiling whatever the
  store does runs `head` on the object when it confirms the upload and `delete`s one over `maxBytes`, as the showcase's
  confirm route does (the check is a moment: the URL lives 15 minutes, so on a store that ignores the signed length a later PUT can still replace the object; staging under another key and `copy`ing to the final one, with `ifMatch`, closes that). The bucket's CORS rules must allow a browser `PUT` from the app's origin with the `Content-Type`
  header, which a presigned URL does not grant by itself (for R2, the bucket's CORS policy: the app's origin, the `PUT` method and the `Content-Type` header). Switching a deployed stack from `s3` to `s3-compatible` takes the bucket out of the
  stack, as `none` does (above); copy the objects to the new store first.
- **`jobs: 'in-process'` needs no CodeBuild project.** Each job's handler runs in the server, from the request or the
  scheduled tick that started it, and its status is recorded before that call returns. It shares that invocation's
  time limit (30 seconds on `SssbApp`), so work that may outrun it belongs on `codebuild`, which runs each job as a
  build and records its end through a jobs webhook route. Scheduled jobs then need only the scheduled tick (above).

The starter declares `llm: 'none'`, `inboundEmail: 'none'`, `jobs: 'in-process'` and `storage: 'none'`: it makes no
model call, has no inbound email route, no jobs webhook route and stores no files.

**SSSB needs Postgres 16 or later.** Framework migration
`packages/kit/src/db/migrations/0015_app_user_grant.ts` lets the migrating role switch to `app_user`
with `GRANT … WITH SET TRUE`, checked by `pg_has_role(…, 'SET')`. Both arrived in Postgres 16, so on an
older server that migration cannot run. Everything SSSB targets already meets it: the Aurora cluster in
`packages/cdk/src/sssb-app.js` (16.10), CI's contract job (`postgres:16` in `.github/workflows/app-checks.yml`), pglite
(18.6) and the embedded Postgres that a local `pnpm test:contract` starts (18.4).

### How sign-in places people: `params.auth`

`params.auth` in `apps/<app>/config/params.ts` makes two choices about a signed-in person: which tenant
they are in, and which orgs and roles they have. `SssbApp` sets `AUTH_TENANCY`, `AUTH_ORG_SOURCE` and their settings
from it, and validates them at synth; the framework validates them again at boot. A deployment that does not use
`SssbApp` sets them itself. Left out, both are the defaults, as every deployment was before the settings existed. Real
mode seeds nothing: under `tenancy: 'single'` with `orgSource: 'fixed'` the Migrator makes the tenant and home org
rows the two slugs name in an empty tenancy, keeps any that exist, and fails on a slug that names no row where others
exist, a changed or mistyped setting (a migrator of your own infra needs `AUTH_TENANCY`,
`AUTH_TENANT_SLUG`, `AUTH_ORG_SOURCE` and `AUTH_HOME_ORG_SLUG`); otherwise create the rows the slugs below name
(cutover row `auth-tenancy`).

**Where the tenant comes from: `tenancy`.**

- **`'multi'`** (the default): each user's tenant is the claim in their identity provider's public metadata, under
  `tenantMetadataKey` (`tenantSlug` when left out), with one provider instance per tenant (ADR-0003).
- **`'single'`, with `tenantSlug`**: for an app with one tenant per deployment. The tenant is the deployment's, and no
  tenant metadata is needed. **Nothing else changes**: orgs, roles, the members list, invitations and notifications are
  whatever `orgSource` says. A user whose metadata names a different tenant under the key, or holds there something
  that is not a slug, is refused, in session and as a token or email sender, so this mode switched on for a
  multi-tenant instance by mistake does not merge its tenants (the guard reads the key, so keep `tenantMetadataKey` if
  you used one). A refused user stays signed in to the provider and is no user here. Your sign-in page asks the auth
  port why (`auth.refusal?.()`, as the starter's `apps/starter/src/app/[locale]/signin/page.tsx` does) and shows
  `AccountRefused` (`@sssb/kit/components/auth/account-refused`), given that reason: the account belongs to another site, and one
  explicit sign-out button, which says first that it also signs the person out of other sites sharing the sign-in.
  Nothing signs them out on its own. In real mode the page loads `RealAccountRefused`
  (`@sssb/kit/adapters/real/account-refused-form`, with `import()`), which signs out through Clerk's client: the
  server-side sign-out alone leaves the browser's short-lived session token, so the page would come back refused. Your
  sign-out route runs inside `withPortErrors(request, …)`, whose cross-site guard refuses a request that is not JSON or
  that a browser marks as sent from another site, so a page on a sibling subdomain cannot sign anyone out.

**Where orgs and roles come from: `orgSource`.**

- **`'provider'`** (the default): the identity provider's organizations, and the role on each membership (ADR-0003). A
  signed-in user with no membership gets the role `none` and no org (`orgSlug` is `''`, which the ability layer never
  reads as an org), so `sameOrg` is false and `canInActiveOrg` refuses every org-scoped subject through SSSB's rules
  and any rule of yours that uses `sameOrg`, every org-scoped route answers 404
  (`unknown org`) and the org switcher is empty. That is what an app that uses Clerk without its organizations gets on
  this choice: a signed-in shell with nothing org-scoped, and no admins for SSSB's admin-addressed features to reach. A
  membership whose role is missing, or one the app does not know (`Restricted`, `viewer`), is read as `none`, no
  standing, as is the string `'none'`, which SSSB never writes (an invitation cannot grant it).
  **An org gives standing only through the provider organization its row is bound to**, by the provider's id
  (`organizations.provider_org_id`, safeinsights/sssb#438), never by the slug alone: an organization that merely holds
  a team's slug is a different organization. A row with no id (unbound) gives nobody standing, a row bound to one
  organization refuses every other, and both get the answer no membership gets: no team, missing from the switcher, no
  standing for a credential, an empty member list, no invitation; a refused session or credential is recorded as an
  `org.binding-refused` audit event. Nothing at run
  time binds or rebinds a row: bind each one as the database owner (the cutover row `auth-org-binding`, which has the
  SQL); a request cannot write the column, so a team your app creates at request time is unbound until you bind it. The
  simulated world's
  seed binds its own orgs.
- **`'fixed'`, with `homeOrgSlug` and an optional `defaultRole`**: for an app that uses the provider without its
  organizations. It needs `tenancy: 'single'`: it reads nothing from the provider about orgs or roles, so with a multi
  tenancy the tenant claim in the provider's metadata would be all that places a person. Every user the provider signs
  in is placed in that org with that role, and no role is read from the provider, so nothing written in its metadata
  raises anyone. `defaultRole` is `'none'` when left out, or `'restricted'`; no role that writes is offered.
    - `'none'` grants nothing a membership would in SSSB's ability rules: no org-scoped read or write, and never the staff
      org's manage-all. Your own rules see it as active in no org (`sameOrg` is false, and its active org matches none).
    - `'restricted'` reads what a restricted member reads (in SSSB's rules, the org's record, its jobs and its
      members list, which is empty here; a team's webhook endpoints are its managers' alone) and writes nothing org-scoped through SSSB's rules. It has standing, so a home org that is your staff org (`staffOrgSlug`) with `'restricted'`
      is refused at boot: everyone would wield manage-all.

    What a signed-in person may do beyond that is your rules' to grant, for the people your app knows. Both roles are
    restricted (`restricted` is `true` for everyone), so grant your own people (your admins, say) from your own data,
    by `userId` and, for what only the person at the keyboard may do, through a session only, before anything denies
    on `restricted`, or that denial locks them out too; the guide's Authorization section says how. Your rules see `none` in no org, so a grant scoped to the home org needs `'restricted'`. The header names the
    home org by its org row's name (the slug if the row is missing). In this mode:
    - the members list is empty, since listing the provider's users would enumerate everyone on the instance;
    - invitations are refused, since anyone the provider signs in is already placed in the org;
    - the home org is the only org;
    - a token or email sender is judged as a session: the configured role, while the provider still has the account
      (a banned one has none).

    So the org has no admins, and SSSB's notifications addressed to them (`notifyAdmins`) reach no one. Neither role may
    submit a `Job` through SSSB's rules (creating one needs a member who is not restricted), so a job a person starts is
    one your own rules let them start: authorize it on a subject of your app's, and pass `submitJob` their id as
    `requestedBy`. Its end then goes to them, while they still have standing. A job no person submitted, a scheduled
    run, has no one to tell, so set its kind's `jobNotify` to `'never'` (`apps/<app>/src/app-config/jobs.ts`) to skip the
    lookup. The scheduled digest email goes to an org admin, or else the first member, so in a deployment it has no
    recipient. Address your own notifications to the people your app knows (`notifyMember` with a membership you
    build).

**What erasing a person does to their provider account: `accountErasure`** (ADR-0016).

- **`'keep'`** (the default): the account stays. Erasing a person removes them from your tenant's teams and revokes
  their pending invitations to them, and clears the remembered team SSSB wrote to the account when it is one of your
  tenant's, but leaves the account itself, its name, its locale and its other metadata. Use it whenever the instance is
  shared with another product: deleting the account would remove the person from that product too. A kept person who
  signs in again has no data here; under the provider's organizations they have no team either, and under a fixed org
  source they are placed in the home org again, as anyone the provider signs in is.
- **`'delete'`**: an erasure also deletes the account, as its last step, unless the account also belongs to an org
  outside your tenant's (under a fixed org source, to any provider org at all), which deleting it would take from that
  org too: then it is kept, as under `'keep'`. Under a fixed org source your tenant has no provider orgs to place an
  account by, so only an account whose tenant claim names your tenant is deleted; one that claims none (on a shared
  instance it may be another product's user) is kept, so set the claim on your people's accounts if you want them
  deleted. Under the provider's org source the account's orgs decide, claimed or not. Only for an instance your app
  owns.

The auth port's `findAccount`, `memberOrgs`, `removeFromOrgs` and `deleteAccount` are what an erasure calls for the
account, and `revokeInvites` for its addresses; each is confined to the tenant it is given, so an account whose tenant
claim names another tenant is never found, removed or deleted, and only the tenant's own orgs are touched: of those, only
the ones whose row is bound to the identity provider's organization holding the slug, so a team of the same slug in
another tenant is never reached (safeinsights/sssb#839). Only
addresses the provider has verified count. None of them authorizes anything: the route that starts an erasure does.
Under a single tenancy an account that claims no tenant is found too, so on a shared instance your operators, finding a
person by address or id, see the name and verified addresses of any such account, another product's users included,
and may erase one (under a fixed org source its account is kept; under the provider's, `'delete'` deletes it unless it
is in an org outside your tenant's) or ask for its copy, which only that person can download.

**Whether SSSB keeps a directory of the people it has seen: `peopleDirectory`** (safeinsights/sssb#474). `SssbApp`
sets `AUTH_PEOPLE_DIRECTORY` from it.

- **`'sign-in'`** (the default): the auth port records each signed-in person in `people_directory` from their own
  session, per team they act in: their name and, only while the provider says it is verified, their primary address.
  Under the provider's organizations it records a person with standing in a bound team; under a fixed org source,
  only those a `peopleDirectoryRecords` admits, and nobody without one (the same rule decides whose sign-ins the audit
  trail records): export it from
  `apps/<app>/src/app-config/server.ts`, the server-only seam, where it may read your deployment's parameters (admins
  the deployment configures), or from the abilities seam, which the browser bundles too (safeinsights/sssb#558).
  `loadPeopleNames` and
  `loadAuditActors` then name people from it, former members included, on their own team's records (under a fixed org
  source, only for a caller that authorized on a subject of its own and passes `authorizedByApp: true`). Say so in
  your privacy notice.
- **`'off'`**: nothing more is recorded, and nobody is named from it, for an app that names people from a table of its
  own (`appPeople`). Rows already recorded stay, for the person's erasure and their copy of their data.

The guide's "Personal data" section has what a row holds and how long it stays.

**The cap on a person's live personal API tokens: `personalTokens`** (safeinsights/sssb#1075). `{ maxLivePerPerson,
onCap }`: a whole number from 1 to 25 (left out, SSSB's own 25), and `'refuse'` (the default) or
`'revoke-least-recently-used'`. `SssbApp` checks it at synth and sets nothing in the environment from it: the server
and the static demo read the same object from the identity seam's `personalTokens` export, and the conformance suite's
`personal-tokens` check holds the two equal ("People who call with a personal API token").

**Your routes must authorize reads.** A session's org says where a person is placed, not that they may read there: with
a fixed org source, every user the provider signs in is placed in your home org. A route that lists the org's data by
the session's org alone (`orgIdForSlug(db, tenantId, user.orgSlug)` and a query) shows it to all of them. Authorize every
org-scoped read, as the starter's `apps/starter/src/app/api/items/route.ts` GET does (`authorize(user, orgId, 'read', …)`),
and check yours before you switch to a fixed org source.

**The org a route authorizes in is the session's, resolved by the kit on each request.** `authorize` accepts the
session's org slug, or the id `orgIdForSlug` read for it after `tenantIdForSlug` read the session's tenant, both on
the request in hand: an id from a query of your own, or from a lookup cached across requests, is refused once the
process holds no such read, which on a fresh server instance means every person (the guide's "Authorization" section).
A route test that mocks the two lookups says which row they stand for with `noteSessionOrg` from
`@sssb/kit/testing/session-org`.

**An identity-provider instance shared with another product admits all its users.** Everyone who can sign in to the
instance is a signed-in person of your app. With a fixed org source, each of them is placed in your home org with the
configured role, and sees whatever your app shows any signed-in person there; with the provider's organizations, they
are in no org until one of yours has them as a member. Decide that before you share an instance. Two writes reach the
shared account too: the profile screen renames the person (Clerk's first and last name) and stores their locale under
`publicMetadata.locale`, and signing out ends their Clerk session, in the other product as well. And a person with the
role `none` can still write what is theirs: accepting the terms records an audit event in the home org, and
notification preferences are stored there.

**Name the origins whose session tokens your app accepts: `CLERK_AUTHORIZED_PARTIES`.** Every Clerk session token
carries the origin it was minted for (its `azp` claim: the `Origin` of the browser request that obtained it, per Clerk's
session-token reference). Unset, your app would accept any token the instance signed, so a product sharing the instance, which holds its own users' tokens, could present them here; so under `NODE_ENV=production`, which a `next build` inlines into what it builds, it is required
(cutover row `auth-dev`): a real-mode `next build` fails while it collects page data (the layouts load the adapter registry, which runs `assertRealEnv`), and a server built without it starts but answers every page and `/api` request with a 500 that names it in its log. Only `next dev` runs without it, with a notice from `sssb check-real-env`; a job
program or an operations script that builds the real ports under `NODE_ENV=production` needs it too. Set the server's `CLERK_AUTHORIZED_PARTIES` to your app's
own origins, comma-separated (`https://app.example.org,https://staging.example.org`), and Clerk's middleware signs out a
request whose token names any other origin, or none. It does not change who can sign in: a user of the other product who
signs in on your app gets a token for your origin. It is per environment, so it lives in the environment, beside
`CLERK_JWT_KEY`, not in `params.ts`. **A wrong list signs everyone out**, with no error page: Clerk compares exact
strings, so list every origin each deployment is served from (its custom domain, its CloudFront host
`<id>.cloudfront.net` while people use it, each preview host), each as the browser's `Origin` header names it (scheme,
lower-case host and any port, with no path or trailing slash), and `http` only for `localhost`, `127.0.0.1` or `[::1]`.
A malformed list (a path, a trailing slash, upper case, a wildcard, a duplicate, an empty entry or an empty value) fails
every request the server answers, and `sssb check-real-env`, naming the entry; unset it to turn the check off, and
`sssb check-real-env` then says so in a `notice:` line after it passes (as it does for a variable spelled like it and not
it, such as `CLERK_AUTHORISED_PARTIES`), without failing: it reads the environment it runs in, so run it with the
server's. Verify it under cutover row `auth-dev`.

The same settings run in `pnpm dev` when your dev environment sets `AUTH_TENANCY`, `AUTH_ORG_SOURCE` and their slugs:
the simulated world then places its seeded people the same way. With a single tenancy, seed them in that tenant; with a
fixed org source, seed each with a membership (the simulated sign-in needs one; the org source then places them in
the home org whatever it names).

**Whether a session must have passed a second factor: `secondFactor`** (safeinsights/sssb#421). `SssbApp` sets
`AUTH_SECOND_FACTOR` (and, for `some`, `AUTH_SECOND_FACTOR_ORGS`, `_ROLES` and `_PEOPLE`) from it.

- **`'off'`** (the default): no session needs one.
- **`'all'`**: every signed-in session does.
- **`{ some: { orgs?, roles?, people? } }`**: a person is covered, in every team of theirs, once any scope matches any
  of their teams: `orgs` (team slugs; a mistyped one covers nobody, and under a multi tenancy one covers the team of
  that name in every tenant), `roles` (their role in a team, never the restricted flag alone) or `people: true`
  (the app's `secondFactorRequiredFor`, on its abilities seam). Standing in the operator org always covers. Under a
  fixed org source only `people` means anything.

Before go-live, `pnpm exec sssb check-real-env --network`, run from the app with the server's environment, asks the
Clerk instance itself after the environment's checks pass (safeinsights/sssb#1141). Where a second factor is required
(`AUTH_SECOND_FACTOR`, or `params.auth.secondFactor` in `apps/<app>/config/params.ts`) it fails when the instance has no
authenticator-app strategy, since nobody covered could set one up, or when it cannot read the instance; it reports
`reverification: false` either way. Without `--network` the command reaches no network.

Turning it on needs the Clerk instance's authenticator-app and backup-code strategies, and, in an app generated before
this setting, the security page out of `(protected)`, the sign-in redirect, the `respond.ts` mapping and the screens'
step-up wiring (the release notes' scaffold changes). A step-up is what sensitive actions ask for on top of it, a second
factor passed recently: SSSB's personal-data helpers ask for one, and the guide says when an app's own routes should, and how to ask only
where the setting covers the person (`auth.secondFactorCoversPerson`). The guide's Authorization section has what a pending session reaches and what the setting
does not cover, and cutover row `auth-second-factor` what to verify against a real instance. Clerk's own instance-wide
multi-factor requirement complements `all`; it cannot scope, and on a shared instance it would bind every product.

### The deployment's theme: `params.ui.theme`

A deployment sets its look in `apps/<app>/config/theme.ts`, which `apps/<app>/config/params.ts` holds as
`params.ui.theme`: `primaryColor`, one of Mantine's own color names, and `radius`, `xs`, `sm`, `md`, `lg` or `xl`.
These are the tokens `getTenantTheme` reads from a tenant; the shade and the text colors stay SSSB's. The app renders them through the
identity seam's `themeTokens`, an export of that same object (`apps/<app>/src/app-config/identity.ts`), in `pnpm
dev` as in a deployment; `SssbApp` fails synth on a token or choice the app would throw on. They are built into the
app: a change needs a new build. The conformance suite's `theme-tokens` check fails an app where the parameter and
the export differ. The generated app's static demo is themed as no tenant, as a signed-out page is, so it shows the
deployment's tokens. So are SSSB's invitation and notification emails, on the server and in the static demo: their
button takes that theme's primary fill, its text color and its radius (in pixels, which mail clients read), and the
`theme-tokens` check fails an app whose emails do not (safeinsights/sssb#119). The rest of an email (its gray page,
white card and font) is SSSB's; an app that wants its own notification email registers `notificationEmailHtml`.

Each token is taken from the first that has it:

1. the tenant's own seed record (`themePrimaryColor`, `themeRadius` in the seed's `tenants`), both optional;
2. the deployment's;
3. for a signed-out page, or a tenant with no seed record, the first seeded tenant's;
4. SSSB's default (`indigo`, `md`).

So it holds under every org source, for any tenant with no value of its own. A tenant whose seed record sets a token
keeps it whatever the deployment says; the conformance suite's `theme-tokens` check fails a seed token SSSB does not
take, naming the tenant (safeinsights/sssb#466).

**Contrast.** Whatever the color, SSSB's theme keeps text at WCAG AA's 4.5:1 (safeinsights/sssb#458, #787):

- on a filled control, white where white passes and black otherwise (green, lime, yellow and orange), with cyan and
  teal filled one shade darker, at rest and on hover;
- as a link, `c="<color>"`, an input's error message, and an outline, light or subtle control, where Mantine's own
  shade falls short, a darker one (`theme.other.sssbText`), which `ThemeProvider`
  (`@sssb/kit/components/theme-provider`) writes over Mantine's CSS variables in the light scheme. A color written with
  its shade (`c="green.8"`) takes none of it;
- at 7:1 as text where the reader's system asks for more contrast (`prefers-contrast: more`), or the most any text
  reaches on its background where that is less (Mantine's mid-gray hover for a light `dark` control, 5.46:1);
- under forced colors, with an outline or border in a system color where Mantine shows a state by its fill alone (a
  select's highlighted option, a segmented control's chosen segment, a switch).

The layout renders `ThemeProvider` where an app would render Mantine's `MantineProvider`, and the static demo's
`DemoShell` renders it with the signed-in person's tenant's theme; an app's own `cssVariablesResolver` is passed to it
(to the shell as `themeProvider`), which merges it over SSSB's; the `theme-provider` check fails a module
of `src` that names Mantine's provider, and an app that imports SSSB's nowhere. The dark scheme is neither derived nor
checked. An app changes the rest of the theme
through the identity seam's optional `themeOverride` (`apps/<app>/src/app-config/identity.ts`), a Mantine theme override
in plain data that `getTenantTheme` merges over SSSB's, then derives the text colors from the result unless the
override sets its own `other.sssbText`. The parts of a theme that are functions or class maps (a `variantColorResolver`,
a component's `vars` or `styles` function, its `classNames`) cannot cross from the layout to the client provider as
data, nor live in a seam module the server and the proxy load. An app defines them in a `'use client'` module of its
own and hands them to `ThemeProvider` as `themeFunctions`, from a client glue around the layout's children on the
server and through `DemoShell`'s `themeProvider` in the static demo; the provider merges them over the theme it is
handed, a `styles` function over SSSB's styles for that component rather than replacing them. The `theme-contrast`
check computes every pair above for the theme with no tenant and each seed tenant's, through the theme's variant
resolver (the app's, where the `themeFunctions` it passes the conformance suite has one) and the CSS variables
Mantine's provider and SSSB's write, plus every colour of each variant the suite's `themeVariants` names at 4.5:1, and
fails the app naming each control below its minimum; SSSB's own test of its theme runs the same computation.

### The display time zone: `params.ui.timeZone`

SSSB shows a time in a display time zone, followed by the zone's short name ("Dec 5, 2026, 12:30 PM CST"). Storage
stays UTC: this is display only. The zone is the first of these that is set:

1. the person's own: an IANA name, or "use my browser's zone", which the browser resolves once the page is live. It is
   kept where their locale is, on their account with the identity provider (its public metadata; the simulated
   world's profile overrides), and set with `auth.updateProfile({ timeZone })`;
2. their active team's: `organizations.time_zone` (framework migration 0027), which the team's admins set through
   `setOrgTimeZone` (`@sssb/kit/db/org-time-zone`), audited as `org.time-zone-set`;
3. the deployment's: `params.ui.timeZone` in `apps/<app>/config/params.ts`, an IANA name such as `America/Chicago`.

With none set, every time renders exactly as it did before the zone existed: no short name, the personal-data screens'
days in UTC, and everything else in the runtime's own zone. SSSB's notices (a held erasure's, a ready copy's) carry the
instant and name its day in the reader's zone: the bell in the zone its page resolved, an email or SMS in the
recipient's team's zone, else the deployment's, since a person's own zone is read only in their session (the simulated
world reads it too). Schedule summaries keep UTC, and an app kind's copy (`appNotificationCopy`) is handed its payload
alone, so a time it names is formatted as the app chooses.

The deployment's layer is read from the server's environment alone, `DISPLAY_TIME_ZONE`, which `SssbApp` sets from
`params.ui.timeZone` and refuses at synth when it is no zone. **`pnpm dev` ignores `params.ui.timeZone`**: set
`DISPLAY_TIME_ZONE` in your dev environment to see a zone there, and in a deployment not built by `SssbApp`. A
`DISPLAY_TIME_ZONE` that is no zone makes every page fail. The static demo, which has no server, takes one from
`?time-zone=America/Chicago` in its URL and never from `apps/<app>/config/params.ts`, whose every value would otherwise
be in its bundle.

The generated app wires the deployment's layer only: its locale layout renders `DisplayTimeZone`
(`@sssb/kit/server-lib/display-time-zone`) inside `NextIntlClientProvider`, and SSSB's request config gives next-intl
the same zone, so `useFormatter()` in your own components agrees with SSSB's screens. It has neither a profile field
nor a team setting: give `ProfileScreen` `initial.timeZone` and send its values to `auth.updateProfile` as they are
(`''` clears the person's zone), and add a route that authorizes `update` on the `Org` and calls `setOrgTimeZone`,
with `OrgTimeZoneCard` (`@sssb/kit/components/time-zone`) for the team's admins. SSSB's demonstration app has both
(`apps/showcase/src/app/api/profile/route.ts`, `apps/showcase/src/app/api/org/time-zone/route.ts`).

### The security page: a person's own second factor

The generated app carries a security page, `apps/<app>/src/app/[locale]/(account)/security/` (the starter's is
`apps/starter/src/app/[locale]/(account)/security/page.tsx`, with a client glue beside it): a person sets up an
authenticator app (a QR code, its secret as text, a code that proves the app has it), is shown ten backup codes once,
and can replace the codes or remove the app, proving it is them again first. The header's user menu links to it
(`onSecurity` in `frame-glue.tsx`, and `securityHref` on `RealUserMenu`, which `(protected)/frame-glue-props.tsx`
builds). The page reads only the session: everything it changes is the signed-in person's own, and its client names no
account. It lives in the `(account)` group, outside `(protected)`, whose layout turns nobody away: it frames the page
for a person who is signed in, with the frame `frameGlueProps` builds for `(protected)` too, and leaves it bare, with
its own link back to the app (`homeHref`), for a session pending a second factor.

- **Simulated mode** needs nothing: the page runs the screen (`@sssb/kit/components/auth/security-screen`) over the Simulator's routes under `pnpm dev`. The static demo does not use the page or the routes: its shell renders the same screen over the world's in-memory client (`DemoShell`'s `security` route). A person who sets one up is then asked for a code when
  they sign in through the picker, and the Simulator's People tab shows the code their app would give. Each code field
  also carries the demo fill, a stand-in for their authenticator app that fills it (`@sssb/kit/components/demo-fill`).
- **Real mode** loads `RealPendingSecurityScreen` (`@sssb/kit/adapters/real/pending-security-screen`, which wraps
  `RealSecurityScreen`) with `import()`, under `RealAuthProviders`, and needs the Clerk instance's authenticator-app and backup-code multi-factor strategies turned
  on. It has run only with Clerk faked; cutover row `auth-dev` lists the live walk and what to note.
- **To adopt it in an app generated before it existed**, copy the starter's `(account)/` directory, its
  `(protected)/frame-glue-props.tsx` with its test (the `(account)` layout imports it, and the `(protected)` layout uses
  it too), the `[locale]/layout.tsx` entry of its `authz-exemptions.mjs`, and the two link lines described above. In simulated mode, mount the dev sign-in route and the sign-in picker from SSSB first (`devSignInPOST`, `@sssb/kit/server-lib/simulated-session-handlers`, and `SimulatedSignInPicker`, `@sssb/kit/components/auth/simulated-sign-in`, as the starter does): without it, a person who sets up an app on the page is sent on still signed out at every later sign-in.
  An app with a profile page passes `onSecurity` and the person's `secondFactor` to `ProfileScreen`.
- **Requiring one** is the deployment's choice, `params.auth.secondFactor` (below), enforced in the auth port from the
  session itself; `hasSecondFactor(user)` (`@sssb/kit/core/second-factor`) says only that a person has one set up, never
  that their session used it. The page is where a person whose session lacks one goes: it reads
  `auth.pendingSecondFactor()`, gives the screen its `pending` mode (set one up, then give a code from the app to
  continue in the same session, with "Sign in again to finish" as the fallback; a person whose one factor is a phone
  signs in again), and returns them to `returnTo` once the server counts the session. The sign-in page redirects there when
  `auth.refusal()` says `second-factor-required`, and `apps/<app>/src/app/api/respond.ts` answers `SecondFactorRequiredError` with
  401 `{ error: 'second-factor-required' }`.

### The team page: members, roles and invitations

The generated app carries a team page, `apps/<app>/src/app/[locale]/(protected)/org/`. The starter's is
`apps/starter/src/app/[locale]/(protected)/org/page.tsx`, with a client glue beside it. Its routes are under
`apps/<app>/src/app/api/org/`, each one line that mounts a handler of `@sssb/kit/server-lib/team-handlers`
(safeinsights/sssb#123).

- **What the page does.** Every member of a team reads its member list. Its managers (admin, staff) also invite people,
  change roles, remove members, withdraw pending invitations and rename the team.
    - An admin may grant any role, admin included, by invitation too.
    - Staff acts only on members and invitations below admin.
    - Nobody acts on themselves, and the auth port refuses to take a team's last admin away.
    - Inviting, changing a role and removing a member ask for a recent second factor where the deployment requires one
      (the security page, above).
- **Simulated mode** keeps the changes as the fake identity provider's own: under `.data/auth`, kept over a Snapshot's
  restore and wiped by a reset. The static demo's team route offers the same controls over its in-memory world.
- **Real mode** writes the role to the Clerk membership's `publicMetadata.role`, where SSSB reads it. Removing a member
  deletes their Clerk membership, and a rename changes the Clerk organization's name and the team's row. All of it has
  run only with Clerk faked; cutover row `auth-team` lists what to check live.
- **A rename in Clerk's own dashboard is not seen** by anything that reads the team's row (emails, digests, a caller with
  no membership in the team), so rename a team in the app.
- **Under a fixed org source** there are no memberships to manage. The handlers refuse, and only an operator may
  rename the home team: rename it through a route of your own that authorizes your own people.
- **To adopt it in an app generated before it existed:**
    - copy the starter's `(protected)/org/` directory and its routes, `apps/starter/src/app/api/org/`;
    - copy its accept page and accept route too, unless your app already accepts invitations
      (`apps/starter/src/app/[locale]/accept-invite/page.tsx`, `apps/starter/src/app/api/auth/accept-invite/route.ts`):
      without them an invitation's link lands on a 404;
    - link the page from your navigation;
    - delete an invite route of your own, whose path the new one replaces (`/api/org/invites`).

### What `SssbApp`'s distribution decides for you

The CloudFront distribution in front of your server makes four choices you deploy with. The reasons, and what was
rejected, are in SSSB's decision log (its 2026-11-19 entries on `SssbApp`), and for the body hash in ADR-0001's
addendum of that date.

- **Region.** A Lambda@Edge function on each request to the server adds the body hash a `POST` needs to reach the
  Function URL, and Lambda@Edge lives in us-east-1 only.
    - An environment-agnostic stack, as the starter's is, therefore deploys to us-east-1 only.
    - For any other region, give the stack an explicit `env`. The construct then puts that function in a us-east-1
      stack of its own, `edge-<region>-…`, carrying your stack's tags, so bootstrap us-east-1 too.
    - Deploy by naming your stack, which deploys that one first, or with `--all`.
    - A request body is capped at 1 MB, whoever sends it; a larger one answers 413. A browser's file goes straight to the
      store (`createUploadTarget`), and so does a machine's large payload ("Machines that call your app: service keys").
- **The visitor's host and address.** CloudFront sends the server the Function URL's own `Host`. A CloudFront Function
  therefore sets `x-forwarded-host` (and `x-forwarded-port`) from the request the visitor made, and
  `x-sssb-viewer-address` from the address CloudFront took from the connection, overwriting anything the visitor sent
  (with `serviceTokenFromBearer`, it also copies a machine caller's `Authorization: Bearer` into `x-sssb-service-token`,
  before CloudFront's signature replaces it);
  and `SssbApp` sets `SSSB_EDGE=cloudfront` on the server, which tells SSSB to believe them. Clerk, Next's server-action
  origin check and next-intl read `x-forwarded-host`. Next's own `request.url` does not: it names the server's own
  address (`localhost` and its port). And the first `X-Forwarded-For` entry is whatever the visitor wrote there. So read
  both through `@sssb/kit/adapters/edge-headers` (`sssb/no-raw-request-origin` flags a direct read):
    - **`publicOrigin(request)`**, for an absolute URL a visitor follows (a link in an email, a URL you store). It is
      the server's `PUBLIC_ORIGIN` when you set it, then `https://` and `x-forwarded-host` behind `SssbApp`, then
      `request.url`'s origin anywhere else (`pnpm dev`). Set `PUBLIC_ORIGIN` (`https://app.example.org`, a bare origin)
      once the deployment has a custom domain, so links name it rather than whichever host the visitor came in on, and
      wherever you build a link outside a request: a job, or the cron route the scheduled tick calls, which invokes the
      server without crossing the distribution. There it throws without one. A redirect needs neither: Next's
      `redirect('/path')`, a relative URL, and in your proxy a `NextResponse.redirect(new URL(path, request.url))`
      (Next relativizes a redirect the proxy answers, and no other) are right as they are.
    - **`clientAddress(request)`**, for what keys on the visitor's address: a rate limit, a lockout, an audit record's
      "from". It is `undefined` off `SssbApp` (in `pnpm dev`, or on a host of your own) and on a request that did not
      cross the distribution; treat that as unknown, never as a free pass. It never reads `X-Forwarded-For`,
      `X-Real-IP`, `CF-Connecting-IP` or `Forwarded`.

    `SSSB_EDGE` is `SssbApp`'s: the server refuses it off Lambda (with no `AWS_LAMBDA_FUNCTION_NAME`), so a deployment's
    environment copied into a local `dev:real` does not make it believe headers any client writes. On a host of your
    own, leave it unset and set `PUBLIC_ORIGIN`; `clientAddress` is then `undefined`.

- **HTTPS and security headers.** Every behavior redirects HTTP to HTTPS and carries AWS's managed
  SecurityHeadersPolicy:
    - HSTS for a year;
    - `nosniff`, always sent;
    - `Referrer-Policy: strict-origin-when-cross-origin`;
    - `X-Frame-Options: SAMEORIGIN`.

    Each yields to a header your app sends, but nosniff. Before your first deploy, check three things:
    - **Framing.** If another site frames your app, send a CSP `frame-ancestors` naming it from the app.
    - **Content types.** Your pipeline must upload the static files with their real `Content-Type`, or a browser refuses
      a script stored as something else.
    - **Subdomains.** `hstsIncludeSubdomains: true` adds `includeSubDomains` once every subdomain of your domain serves
      HTTPS.

    A policy of your own, as `responseHeadersPolicy`, replaces the whole set.

- **Your domain.** `domain: { names, certificate }` serves the app on your names with your ACM certificate, which
  must be in us-east-1, CloudFront's region for one. Viewers must then speak TLS 1.2 or later (`TLSv1.2_2021`), by
  SNI, which CloudFront's own certificate cannot require. The DNS records that point the names at
  `sssbApp.distribution.distributionDomainName`, `PUBLIC_ORIGIN` and the auth provider's allowed origins are yours: the
  `domains-and-certs` row of the [cutover checklist](cutover-checklist.md).
- **A web ACL.** `webAclArn` puts a WAF web ACL of yours (WAFv2, CloudFront scope) on the distribution. The
  construct makes none.
- **A behavior you add.** A behavior you add to `sssbApp.distribution` gets none of this unless you give it all three:
    - `viewerProtocolPolicy: REDIRECT_TO_HTTPS`;
    - `responseHeadersPolicy: sssbApp.responseHeadersPolicy`;
    - for one that reaches the server, `sssbApp.forwardedHost` on `viewer-request`, or `cdk synth` fails: without it, a
      visitor would write the host and address the server believes. The check covers every distribution in the
      construct's stack, and an origin group with the server among its members.

### What `SssbApp` alarms on, and where its logs go

- **Logs.** The construct makes a log group for each of its functions (the server, the migrator, and the tick when it
  ticks), kept for `logRetention` (one of `aws_logs.RetentionDays`, three months when left out), as
  `sssbApp.logGroups`. A deployment from a release before the construct made them wrote to the groups Lambda made,
  `/aws/lambda/<name>`, which never expire. After the upgrade nothing writes to them, and nothing deletes them: delete
  them yourself once their logs no longer matter.
- **Alarms.**
    - **Kept:** the server's errors and throttles, and, with `scheduledTick`, the tick's errors.
    - **New:** one per warning line of the kit's that a person acts on, counted from the server's log by a metric filter
      in the namespace `SSSB/<stack name>/<slug>`:
        - an erasure that keeps failing;
        - personal-data requests due for a day or more;
        - the tick finding the database unavailable: on a rate, when two ticks in a row meet it (a database waking
          from a pause says it once or twice, on one tick); on a cron, when a run fails every time it tries, two lines
          for each of its invocations (the first and `scheduledTick.retries` more) in an hour;
        - where the app takes inbound email, an inbound email whose outcome was never recorded.
    - **Where the terms come from.** The filters' terms are `@sssb/kit/core/log-terms`, read from your app's own kit at
      synth, so an alarm follows the wording of the release you run. Without `SssbApp`, build the same filters from
      `cloudWatchFilterPattern(name)` in that module.
    - **Adding your own action.** All of them are `sssbApp.alarms`, by id.
- **Where they alert.** `alerts: { emails: [...] }` (at most 10) makes a topic with one subscription per address. Each
  address confirms by email. `alerts: { topic }` uses yours. Every alarm alerts it, and so does the budget: it mails
  the addresses, or publishes to your topic. The construct never changes your topic's policy, and warns at synth. Let
  `budgets.amazonaws.com` publish in it, and, since a topic policy replaces SNS's default, `cloudwatch.amazonaws.com`
  too. Left out, nothing alerts anyone.
- **The budget** is named per region, stack and construct path, as the CloudFront names are, so one slug and
  environment deployed twice into an account no longer collide. The upgrade replaces the budget under its new name.

## Upgrading, step by step

SSSB's packages are released together, at one version, from `main` in SSSB's repository, and nothing is backported: a
fix arrives in the next release (ADR-0014 part 10). While the version is 0.x, a minor (0.2 to 0.3) is where breaking
changes go and a patch is compatible. Each release is published to npm and tagged `v<version>` in
`safeinsights/sssb`, and its notes are in SSSB's repository, under `docs/releases/` (`docs/releases/v0.2.0.md`, say).

An upgrade is one change in your repository, made on a branch like any other. Every release's notes open with the
section "Upgrading to this release", which carries steps 2 to 6 below as commands, with that release's version
in them. The steps say why each is there:

1. **Read the notes of every release after yours, in order.** Every entry sits in one of four sections, which are always there ("Seam changes", "Framework migrations", "Operator
   actions", "Scaffold changes to apply by hand"), or under "Other changes", and says whether its action is required,
   optional or none, what changed, what to do ("To adopt") and the local code it makes deletable ("Now deletable").
   An entry whose action is required may ask for a change made and deployed on the release you are leaving (a rename
   a new framework migration would otherwise collide with): make it before step 2.
2. **Move every `@sssb/*` package to the new version, together.** Each package of the workspace that uses one
   declares it: the root `package.json` (`@sssb/tools`), `apps/<app>/package.json` (`@sssb/kit`, `@sssb/tools`,
   `@sssb/eslint-plugin`) and `apps/<app>/infra/package.json` (`@sssb/cdk`, `@sssb/tools`), plus any package of your
   own that took one, and a root `@sssb/create` if you installed one for `sssb add-app`. **First make any "Scaffold
   changes to apply by hand" entry that touches how the packages install**, or the install keeps the old release. Then
   `pnpm install`, check that the lockfile resolves each package to the new release, and commit the lockfile.
   `sssb doctor` names the `@sssb/kit` version it found in its
   opening lines, and fails when the `@sssb/*` packages the app resolves (`@sssb/kit`, `@sssb/tools`,
   `@sssb/eslint-plugin`) are not all at one version; `@sssb/cdk` and the infra's `@sssb/tools` are checked when
   `SssbApp` synthesizes, which refuses a version other than its own.
3. **Refresh the app guide's copy**: `pnpm exec sssb guide` from the workspace root, then read the diff of
   `.claude/sssb-guide.md`. Those are the rules every agent in your repository follows, and they change only through
   a diff of your own; `sssb doctor` fails until the copy is the installed kit's.
4. **Raise both pins to the release commit**, the commit of SSSB's repository the release was cut from: `pnpm exec sssb pin`
   from the workspace root (after the install in step 2, which brings the kit it reads). Your CI's `sssb` job calls SSSB's
   reusable workflow at one pin (`.github/workflows/checks.yml`, `uses: safeinsights/sssb/.github/workflows/app-checks.yml@<commit>`,
   and the version in the comment after it) and your Claude Code plugin loads from SSSB's marketplace at the other
   (`.claude/settings.json`, the `sssb` marketplace's `ref`), so a pin left behind runs the old release's checks and commands
   against the new packages. The installed kit records the commit as `commit` in its `dist/release.json`, and the command
   writes it to both, printing each pin it changed with the commit it replaced; run again, it changes nothing. It edits the
   two files' text and nothing else in them but the version in a workflow comment (`# @sssb/create 0.2.0`, `# v0.2.0`) after the pin. It refuses, and writes nothing, when there is no commit to read (SSSB's own
   repository, where the kit is source, or a kit packed by hand without a stamp) or when a file is not the shape it
   edits: no workflow calls SSSB's reusable workflow, or `.claude/settings.json` is not JSON or declares no marketplace
   from SSSB's repository. When it refuses, make the two edits by hand, to the release's commit: the one `sssb doctor` names beside a pin that differs, or, for a kit with no stamp,
   which doctor cannot compare, the one the release's tag `v<version>` names; the pin takes the SHA, never the tag. A workspace with no `.claude/settings.json` has no second pin, and the command raises
   the first alone. Then each person updates their installed plugin: `claude plugin marketplace update sssb`, then
   `claude plugin update sssb@sssb --scope project`, and restarts Claude Code (the update applies on restart).
5. **Apply each entry's "To adopt"**, section by section:
    - **Seam changes**: what your app must say or satisfy to build (next section). `pnpm typecheck` and `pnpm lint`
      point at most of them, the conformance suite and `sssb doctor` at the rest.
    - **Framework migrations**: they run with your app's own migrations, in order; an entry says what to order
      around or do before you deploy. When you deploy, run the migrator, and see it succeed, before the new server takes
      traffic: the new code may read what a migration adds, and fails until it is there.
    - **Operator actions**: what whoever deploys does (a parameter, an environment variable, a secret, an IAM
      permission, a resource replaced), with any new cutover row for `docs/cutover-checklist.md`; `sssb doctor`
      reports a framework row the file does not mention.
    - **Scaffold changes to apply by hand**: changes to files `@sssb/create` wrote once, which no release touches
      (the CI caller, the gitleaks rules, the root config). You make them.

    Then delete what each entry's "Now deletable" describes, wherever your tree has it, and run `pnpm knip`: a vendor
    SDK (`@aws-sdk/client-s3`, say) that your app listed only for code you deleted is now flagged as unused, because
    the kit's adapter that replaces it carries its own copy. Remove it from the `package.json` that lists it, unless
    other code still imports it.

6. **Check, then push**: `pnpm exec sssb doctor`, which fails on versions out of step, a second copy of a peer and
   a stale guide copy, and only REPORTS a pin that is not the release commit or a framework cutover row your
   checklist does not mention: read its `report` lines, not just its last one. Then `pnpm verify`. CI then runs
   SSSB's checks at the new pin.

A release that turns your
app red with no entry saying why is a bug in its notes: report it in SSSB's repository.

### When a release changes what your seam must say

"Seam changes" is the section that can stop your app compiling: a new required export in an `app-config` module, an
`exports` removal, a raised peer floor, or a lint rule, conformance check, `sssb doctor` check or tsconfig option that
newly fails app code (ADR-0014 part 10 lists what counts as breaking). Its entries say exactly what to add. `tsc`, `pnpm lint`, the conformance suite or
`sssb doctor` points at each place. A workspace generated at a release
already says what that release's seam asks.

## Changing SSSB itself

Your workspace never carries a change to SSSB's packages. A fix or a capability that belongs in the framework, the
tools, the fences, the construct or the plugin is a pull request (or first, for a capability, a capability request)
in SSSB's repository, where it is built and tested against both of SSSB's apps and a generated workspace
(`CONTRIBUTING.md` there), and it reaches you in the next release. If you cannot wait, `pnpm patch` can carry it in
your workspace meanwhile; remove the patch when you upgrade to the release that has the fix. Something that only your
app needs is not an SSSB change at all: it lives in your app (`docs/recipes/app-owned-adapter.md` for a vendor SSSB
has no port for).

### Trying an unreleased commit of SSSB

To try a commit no release carries yet, run the generator from a checkout of SSSB against SSSB's packages packed into a
directory:

```sh
# in a checkout of SSSB, installed (the kit's prepack builds with its devDependencies)
for p in kit tools eslint-plugin cdk; do pnpm --dir packages/$p pack --pack-destination ~/sssb-tarballs; done
node packages/create/bin/create.js ~/acme --sssb ~/sssb-tarballs --name "Acme Research" \
    --repo acme-org/acme-research --owner @acme-org/devs
```

- **The template is the files git tracks in the checkout's `apps/starter`, as they are in its working tree.** A
  generator with no packed `template/` (one run from a checkout) builds it from that checkout first, so an
  uncommitted edit to a tracked file is in your app, and a file git does not track is left out, with a warning naming
  it (`git add` it to include it). A symlink or submodule there, or a tracked file missing from the working tree, stops
  the build.
- **The workflow pin is the checkout's `HEAD`**, which must hold `.github/workflows/app-checks.yml`. Your CI's
  `uses:` line resolves only if that commit is on GitHub: push it, or pass `--workflow-ref <sha>` naming one that
  is. Run from a checkout, the generator warns when no remote-tracking branch of a remote at `safeinsights/sssb`
  holds the commit (as of your last fetch). A packed generator pins the commit it was packed from, and packing it
  refuses a commit that is not on such a branch, or an `apps/starter` or app guide that differs from that commit
  (`SSSB_CREATE_UNPUSHED_PIN=1` turns both into warnings, for a tarball no workspace will run on GitHub). Packing
  `@sssb/kit` likewise refuses shipped sources (`packages/kit/src`, its `package.json`) that differ from `HEAD`,
  because it stamps that commit into `dist/release.json`; the same variable turns that refusal into a warning.
- **`--sssb <dir>` wants exactly one `sssb-<package>-<version>.tgz` for each of `kit`, `tools`, `eslint-plugin`
  and `cdk`, all of the generator's own version** (`packages/create/package.json`'s). The workspace depends on them
  by absolute `file:` path, in each package that takes one, and needs no `overrides`: no SSSB package depends on
  another (`@sssb/tools` is a peer of `@sssb/cdk`, which `apps/<app>/infra/` installs beside it). Such a workspace is
  for trying the commit on your machine; generate the one you keep from a release.

## Keeping the docs honest

The docs in your workspace are yours: `README.md`, `CLAUDE.md` (your own rules, below the line that imports SSSB's
guide), `docs/cutover-checklist.md` and `apps/<app>/DEMO-SIZE.md`. SSSB's doc set (the adoption guide and this reference, the ADRs, the recipes,
the runbooks, and its dated records) stays in SSSB's repository, mapped in [docs/README.md](README.md); the generator
copies none of it but the app guide (`.claude/sssb-guide.md`), so read it there, at the release you are on.

The habits worth taking with you: record unplanned decisions and hard-won lessons as they happen (SSSB keeps each as
a dated file of its own, under `docs/decisions/` and `docs/build-notes/`, so two branches never edit the same file;
records of your own do the same job); amend a
decision by appending a dated note, never by editing what it said; run the plugin's `sssb:doc-steward` agent on a
branch diff before a PR; and `/sssb:pre-pr` runs the verify gate plus a branch review. `CLAUDE.md` teaches all of this
to agent sessions: keep it current as your product diverges.
