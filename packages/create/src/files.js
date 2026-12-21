// @ts-check
// The workspace-level files the generator WRITES rather than copies: every one whose copy in SSSB's repository names
// that repository (its two apps, its framework package, its fixture, its maintainers), so a copy would carry SSSB's
// identity into the adopter's. Each function returns a file's text, laid out as the workspace's own Prettier would.
import { PLACEHOLDER_OWNER, PLACEHOLDER_REPO } from './args.js'
import { formatJson, packageJson } from './json.js'
import { yamlString } from './yaml.js'

/**
 * `pnpm verify`: everything CI runs that can run on a laptop, so a local green is a CI green. SSSB's reusable
 * workflow's jobs (lint, typecheck and the coverage run, each app's fences, doctor and e2e-import check; the contract
 * tests; the e2e suites; the static demo; the synth) and the workspace's own (knip, jscpd). Only the secret scan
 * (gitleaks, a binary CI downloads) is CI's alone. The contract tests run on their own, after the parallel group:
 * embedded Postgres starting under a loaded machine is the one step here that times out. Every check of the parallel
 * group runs to the end, so a red run lists every check that failed, not only the first (no `--kill-others-on-fail`,
 * which stops the others, so a second failure shows only once the first is fixed); the steps after the group stop at
 * the first red, since they would run against a tree known to be broken.
 */
const VERIFY =
    "concurrently --group 'pnpm:typecheck' 'pnpm:lint' 'pnpm:test:coverage' 'pnpm:knip' " +
    "'pnpm:jscpd' 'pnpm:check:fences' 'pnpm:sssb:doctor' 'pnpm:check:e2e' 'pnpm:synth' && pnpm test:contract && " +
    'pnpm test:e2e && pnpm build:demo-static && pnpm check:demo-size && pnpm e2e:demo-static'

/**
 * @typedef {{
 *   slug: string,
 *   name: string,
 *   repo: string | null,
 *   owners: string[],
 *   meta: import('./template.js').TemplateMeta,
 *   sssbSpec: (pkg: string) => string,
 *   workflowRef: string,
 * }} Context
 */

/** @param {Context} c */
const app = (c) => `apps/${c.slug}`

/** @param {Context} c */
const repoOrPlaceholder = (c) => c.repo ?? `${PLACEHOLDER_OWNER}/${PLACEHOLDER_REPO}`

/** @param {Context} c */
export function rootPackageJson(c) {
    const filter = `--filter ${c.slug}`
    // A selector that matches no app fails, rather than running nothing and passing.
    const apps = "--filter './apps/*' --fail-if-no-match"
    return packageJson({
        // Not the slug: a root package named like the app makes `pnpm --filter <slug>` match both, and the root's
        // scripts fan out to every app.
        name: `${c.slug}-workspace`,
        version: '0.1.0',
        private: true,
        type: 'module',
        description: `${c.name}: a multi-tenant web application built on SSSB.`,
        packageManager: c.meta.packageManager,
        engines: c.meta.engines,
        scripts: {
            dev: `pnpm ${filter} dev`,
            tick: `pnpm ${filter} tick`,
            build: `pnpm ${apps} --workspace-concurrency=1 build`,
            start: `pnpm ${filter} start`,
            prepare: 'husky && sssb launch-json',
            typecheck: `pnpm ${apps} typecheck && tsc --noEmit`,
            lint: 'eslint . && prettier --check --log-level warn .',
            'lint:fix': 'eslint --fix . && prettier --write --log-level warn .',
            'test:unit': 'sssb check-tmpdir-leak vitest run',
            'test:coverage': 'sssb check-tmpdir-leak vitest run --coverage',
            'test:contract': 'sssb check-tmpdir-leak vitest run --config vitest.contract.config.ts',
            'test:e2e': `pnpm ${apps} --workspace-concurrency=1 test:e2e`,
            knip: 'knip',
            jscpd: 'jscpd',
            // One run checks every app of the workspace. The root takes no @sssb/kit, so with no `--app` doctor starts from
            // the workspace's first app (`sssb.apps` below): `pnpm exec sssb doctor` works from here, as the docs say.
            'sssb:doctor': 'sssb doctor',
            // Each app's lint fences as its own config composes them, then the workspace's own packages' as the root's
            // config composes them (SSSB's reusable workflow runs both).
            'check:fences': `pnpm ${apps} exec sssb check-fences && sssb check-fences --packages`,
            'check:e2e': `pnpm ${apps} check:e2e`,
            'build:demo-static': `pnpm ${apps} build:demo-static`,
            'check:demo-size': `pnpm ${apps} check:demo-size`,
            'e2e:demo-static': `pnpm ${apps} e2e:demo-static`,
            synth: "pnpm --filter './apps/*/infra' --fail-if-no-match synth",
            verify: VERIFY,
        },
        devDependencies: Object.fromEntries(
            Object.entries({
                ...c.meta.ranges,
                '@sssb/eslint-plugin': c.sssbSpec('eslint-plugin'),
                '@sssb/tools': c.sssbSpec('tools'),
            }).sort(([a], [b]) => a.localeCompare(b)),
        ),
        sssb: { apps: [app(c)] },
    })
}

/** @param {Context} c */
export function pnpmWorkspace(c) {
    const lines = [
        'packages:',
        '    - apps/*',
        '    - apps/*/infra',
        "    # Each app's seam, src/app-config: a workspace package, so `pnpm add <pkg>`, `remove` and `update <pkg>` for",
        '    # the app keep it linked into its @sssb/kit (a `link:` they drop). `pnpm sssb:doctor` checks it.',
        '    - apps/*/src/app-config',
        '    - packages/*',
        '',
        "# pnpm blocks dependencies' install scripts unless they are approved here: these are the ones the app and SSSB's",
        '# packages bring. Every platform embedded-postgres ships is approved, not only the one you work on: the block is',
        '# silent, and on a platform left out `pnpm test:contract` fails with an error that never mentions it.',
        'allowBuilds:',
        ...Object.entries(c.meta.allowBuilds).map(
            ([pkg, allowed]) => `    ${/^[a-z0-9][a-z0-9._-]*$/.test(pkg) ? pkg : yamlString(pkg)}: ${allowed}`,
        ),
        '',
        '# Each importer of @sssb/kit gets an instance of its own, linked to its own @sssb/app-config, or none. Without',
        "# it a package that takes the framework and links no seam silently shares an app's; after",
        '# changing it, reinstall from a fresh lockfile. `pnpm exec sssb doctor` checks it.',
        'dedupePeerDependents: false',
        '',
        "# @sssb/eslint-plugin's preset needs eslint-plugin-react and eslint-plugin-jsx-a11y, whose latest releases still",
        '# declare eslint 9 as their highest peer. The preset runs them under eslint 10 (it is what SSSB lints with), so',
        '# the warning on every first install is noise. These two entries, and only these, allow it; delete them once',
        '# both plugins list eslint 10 (`pnpm peers check` shows what is left).',
        'peerDependencyRules:',
        '    allowedVersions:',
        "        'eslint-plugin-react>eslint': '10'",
        "        'eslint-plugin-jsx-a11y>eslint': '10'",
    ]
    if (c.meta.minimumReleaseAge !== null) {
        lines.push(
            '',
            "# Supply-chain guard: only install package versions published at least this many minutes ago. SSSB's own",
            "# packages are exempt: SSSB's CI gates their releases, and a fix should not wait out the delay.",
            `minimumReleaseAge: ${c.meta.minimumReleaseAge}`,
            'minimumReleaseAgeExclude:',
            "    - '@sssb/*'",
        )
    }
    return `${lines.join('\n')}\n`
}

export const GITIGNORE = `# dependencies
node_modules/

# builds
.next/
out/
dist/
build/

# Next's generated ambient types, written by \`next typegen\` (each app's typecheck and build run it first) and
# \`next dev\`, which disagree on its contents
next-env.d.ts

# local data written by the fake adapters (pglite, storage, caught emails)
.data/

# test output
coverage/
playwright-report/
test-results/

# env and secrets: secret values never live in the repository
.env
.env.*
!.env.example

# tooling caches
*.tsbuildinfo
.eslintcache

# the static demo's build output
dist-demo/

# cdk synth output
apps/*/infra/cdk.out/

# machine-local Claude Code settings, and the launch configuration \`sssb launch-json\` writes per checkout
.claude/settings.local.json
.claude/launch.json

# OS
.DS_Store
`

export const PRETTIERIGNORE = `node_modules/
.next/
out/
dist/
build/
coverage/
playwright-report/
test-results/
pnpm-lock.yaml
.data/
**/next-env.d.ts
dist-demo/
apps/*/infra/cdk.out/
`

export const LINT_STAGED = `export default {
    // Every extension ESLint lints: a staged \`.mts\` is linted like a \`.ts\`.
    '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}': ['eslint --fix', 'prettier --write'],
    '*.{json,md,yaml,yml,css}': ['prettier --write'],
}
`

/**
 * The workspace root's own lint config, for what no app's config covers: the root's files and packages/*. Each app's
 * eslint.config.mjs (SSSB's preset) lints that app's files wherever ESLint starts, because ESLint 10 takes each file's
 * nearest config.
 */
export const ROOT_ESLINT = `import { join } from 'node:path'
import js from '@eslint/js'
import sssb from '@sssb/eslint-plugin'
import tseslint from 'typescript-eslint'

// The workspace root's lint config: the root's own files and packages/*. Each app's files are linted by the app's own
// eslint.config.mjs (SSSB's fences, @sssb/eslint-plugin's preset), wherever ESLint is started: ESLint takes each
// file's nearest config. The raw typescript-eslint configs and an explicit tsconfigRootDir, because
// typescript-eslint's \`configs\` getter records each config file that reads it and its parser refuses to guess
// between two.
export default [
    { ignores: ['**/node_modules/**', '**/.next/**', '**/dist-demo/**', 'coverage/**'] },
    js.configs.recommended,
    ...tseslint.plugin.configs['flat/recommended'],
    {
        languageOptions: {
            parserOptions: { tsconfigRootDir: import.meta.dirname },
            globals: { process: 'readonly', console: 'readonly' },
        },
    },
    // A package of your own under packages/ is on an app's module graph once the app imports it by its name, so it
    // keeps the fences an app's src/ keeps (no raw db handle, no process.env, no vendor SDK, ...) in every file, its
    // tests spared as an app's are and its root tool configs free to read process.env. Its own vendor SDKs go in its package.json (\`"sssb": { "vendors": [...] }\`).
    // Add your own blocks after it; \`pnpm exec sssb check-fences --packages\` fails when one of them switches a fence
    // off, and when a workspace member that is not an app is linted without the preset (name one no fence should
    // hold, with its reason, in package.json's \`"sssb": { "unfencedPackages": { ... } }\`).
    ...(await sssb.configs.package({ root: join(import.meta.dirname, 'packages/*') })),
]
`

export const APP_ESLINT = `import sssb from '@sssb/eslint-plugin'

// SSSB's lint fences for this app (@sssb/eslint-plugin's preset), with this app's own exceptions read from
// lint-exceptions.mjs when it has one. Add your own blocks after the preset's; \`pnpm exec sssb check-fences\` fails
// when one of them switches a fence off.
export default [...(await sssb.configs.app({ root: import.meta.dirname }))]
`

export const ROOT_TSCONFIG = formatJson({
    extends: '@sssb/tools/tsconfig.base.json',
    compilerOptions: { lib: ['dom', 'dom.iterable', 'esnext'], types: ['node'] },
    include: ['*.ts'],
})

/**
 * The workspace's unit run: a Vitest project per app the root's `sssb.apps` names, from SSSB's preset, so a second app
 * joins it by its entry there (`sssb add-app` writes one).
 */
export const VITEST_CONFIG = `import { fileURLToPath } from 'node:url'
import { workspaceAppProjects } from '@sssb/tools/vitest'
import { defineConfig, type ViteUserConfig } from 'vitest/config'

const at = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

/**
 * ONE PROJECT PER APP, from SSSB's preset (@sssb/tools/vitest), for every app the root package.json's \`sssb.apps\`
 * names: the framework reads the app's registrations through the bare specifier \`@sssb/app-config/*\`, which one
 * project can resolve for one app only, so each app's project passes its own seam. Each app's conformance suite
 * (src/sssb.conformance.test.ts) runs in its project like any other test; \`pnpm exec sssb doctor\` fails if this
 * config stops running it.
 */
export default defineConfig(async (): Promise<ViteUserConfig> => ({
    test: {
        projects: await workspaceAppProjects({ root: at('.') }),
        coverage: {
            provider: 'v8',
            include: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
            exclude: ['apps/*/src/demo-static/**', '**/*.stories.tsx', '**/*.test.{ts,tsx}'],
            // json-summary: SSSB's reusable workflow puts the totals on the run's page.
            reporter: ['text-summary', 'json-summary'],
        },
    },
}))
`

/** The workspace's contract run: the same project per app, narrowed to its tests/contract. */
export const VITEST_CONTRACT_CONFIG = `import { fileURLToPath } from 'node:url'
import { workspaceAppProjects } from '@sssb/tools/vitest'
import { defineConfig, type ViteUserConfig } from 'vitest/config'

const at = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

/**
 * The contract tests: each app's tests/contract (SSSB's contract runner, @sssb/kit/testing/contract) against real
 * Postgres, a database of the app's own. The preset's project for every app the root package.json's \`sssb.apps\`
 * names, narrowed to tests/contract, in Node, one file at a time, because every app's embedded Postgres takes the one
 * port (CONTRACT_DATABASE_URL names a server instead; CI passes its service container's). The unit config never
 * reaches tests/contract.
 */
export default defineConfig(async (): Promise<ViteUserConfig> => ({
    test: {
        fileParallelism: false,
        projects: (await workspaceAppProjects({ root: at('.') })).map((project) => ({
            ...project,
            test: { ...project.test, environment: 'node', include: ['tests/contract/**/*.test.ts'] },
        })),
    },
}))
`

/** @param {Context} c */
export function knipJson(c) {
    return formatJson({
        $schema: 'https://unpkg.com/knip@6/schema.json',
        workspaces: {
            '.': {
                // knip's Vitest plugin reads vitest.config.ts only.
                entry: ['vitest.contract.config.ts'],
                // @sssb/cdk bundles the app's migrator with the workspace root's esbuild at synth.
                ignoreDependencies: ['esbuild'],
            },
            [app(c)]: {
                entry: ['src/demo-static/**/*.{ts,tsx}', 'src/seed/*.ts'],
                project: ['src/**'],
                // The tools SSSB's presets load from the app's directory (@sssb/tools/vite and /vitest), none of which
                // the app imports. The seam needs none: the app's own files import @sssb/app-config (the starter's
                // src/demo-static/theme-functions.test.tsx), so knip counts it used and hints to remove an entry.
                ignoreDependencies: ['@vitejs/plugin-react', 'vite-plugin-singlefile'],
            },
            // The seam, a workspace package of its own: read mostly by SSSB's framework, from node_modules, which knip
            // does not follow.
            [`${app(c)}/src/app-config`]: { entry: ['**/*.ts'] },
        },
    })
}

// `console` names each clone's two places; `consoleFull` also printed both copies' code, every run, passing or not.
export const JSCPD = formatJson({
    pattern: '{apps/*/src,packages/*/src}/**/*.{ts,tsx}',
    ignore: ['**/*.test.{ts,tsx}', '**/*.stories.tsx'],
    minTokens: 70,
    minLines: 8,
    threshold: 2,
    reporters: ['console'],
    gitignore: true,
})

export const GITLEAKS = `# gitleaks' default rules (the secret-scan job in .github/workflows/checks.yml). Add an allowlist entry only with a
# justification, scoped to the one value it allows and the rule that flags it, so any other value is still caught:
#
#   [[allowlists]]
#   description = "why this value is not a credential"
#   targetRules = ["generic-api-key"]
#   regexes = ['''^the-whole-flagged-value$''']
#
# Never \`paths\`: under gitleaks 8.30.1 an entry with \`paths\` skips every finding in those files, whatever its
# \`regexes\` say, with \`condition = "AND"\` or without it.
#
# The secret-scan job then runs \`sssb check-gitleaks\`, which fails this file unless it holds \`[extend]\`
# and entries of exactly that shape, fails a .gitleaksignore, and proves each entry with gitleaks: the value is not
# reported, and a near-miss of it is. Each pair of a rule and a value needs a case in .gitleaks-probe.json: the file
# the value was flagged in, and a line like the one flagged, with {value} where it stands:
#
#   { "cases": [{ "file": "src/x.test.ts", "rule": "generic-api-key", "allowed": "the-whole-flagged-value",
#                 "line": "const token = '{value}'" }] }
#
# A value a rule matches across lines (private-key, from one key header to the next): write its line breaks as \\n in
# the regex, and give the case's "allowed" as a list of strings cut between "-----" and "BEGIN", so the cases file is
# not itself a finding.
[extend]
useDefault = true
`

/** @param {Context} c */
export function codeowners(c) {
    if (c.owners.length === 0) {
        return `# Who reviews what. @${PLACEHOLDER_OWNER} is not a real account: replace it with the GitHub user or team who
# should review changes here before you turn on "require review from Code Owners". With an owner GitHub does not
# know, that setting makes every pull request unmergeable.
*   @${PLACEHOLDER_OWNER}
`
    }
    return `# Who reviews what: every change, by default. Narrow it with path entries below as the workspace grows.
*   ${c.owners.join(' ')}
`
}

/** @param {Context} c */
export function securityMd(c) {
    return `# Security policy

## Reporting a vulnerability

Report privately through **[GitHub Security Advisories](https://github.com/${repoOrPlaceholder(c)}/security/advisories/new)**.
Please do not open a public issue for a vulnerability.

Include what you did, what happened, and what you expected. A failing test or a \`curl\` is worth more than a
paragraph.

## Built on SSSB

This app, ${c.name}, is built on SSSB's packages (\`@sssb/*\`). If the root cause is a shape SSSB gave it (tenant
isolation, authorization, the fail-closed production guard), please report it to SSSB as well, through the security
policy of the repository its packages name in their \`package.json\`: every app built on SSSB has the same shape.
`
}

/** @param {Context} c */
export function codeOfConduct(c) {
    return `# Code of conduct

## The short version

Be decent. Assume good faith. Argue about the code, not the person.

## Our pledge

We pledge to make participation in this project a harassment-free experience for everyone, regardless of age, body
size, visible or invisible disability, ethnicity, sex characteristics, gender identity and expression, level of
experience, education, socio-economic status, nationality, personal appearance, race, religion, or sexual identity
and orientation.

## Enforcement

Report unacceptable behaviour through
**[GitHub Security Advisories](https://github.com/${repoOrPlaceholder(c)}/security/advisories/new)**, a public
repository's private inbound channel. All complaints will be reviewed and investigated promptly and fairly, and the
reporter's privacy will be respected.

## Attribution

Adapted from the [Contributor Covenant](https://www.contributor-covenant.org), version 2.1.
`
}

/** @param {Context} c */
export function issueConfig(c) {
    return `blank_issues_enabled: true
contact_links:
    - name: Security vulnerability
      url: https://github.com/${repoOrPlaceholder(c)}/security/advisories/new
      about: Report privately through GitHub Security Advisories, not a public issue. See SECURITY.md.
`
}

export const BUG_REPORT = `name: Bug report
description: Something behaves differently than it should
labels: [bug]
body:
    - type: textarea
      id: what
      attributes:
          label: What happened
          description: What you did, what happened, what you expected instead.
      validations:
          required: true
    - type: textarea
      id: repro
      attributes:
          label: How to reproduce
          description: Commands or steps. A failing test is worth more than a description.
      validations:
          required: true
`

/** @param {Context} c */
export function workflow(c) {
    return `# This workspace's checks. SSSB's checks for the app are SSSB's REUSABLE WORKFLOW, called here pinned to a commit
# of SSSB's repository (a tag can be moved; a commit cannot). Require the check \`sssb / all-checks\` in your branch
# protection or ruleset: it fails unless every one of SSSB's jobs ran and passed, so a skipped or renamed job cannot
# slip out of the requirement. Raise the pin when you upgrade the @sssb packages: \`pnpm exec sssb pin\` raises it, and
# the plugin marketplace's in .claude/settings.json, to the installed @sssb/kit's release commit.
#
# The reusable workflow takes no secrets: never pass it \`secrets: inherit\`. If this repository is private and in an
# organization, the organization must allow public reusable workflows in its Actions settings.
name: checks

on:
    push:
        branches: [main]
    pull_request:

# Least privilege: nothing by default, and each job states its own.
permissions: {}

concurrency:
    group: checks-\${{ github.event_name == 'push' && github.sha || github.ref }}
    cancel-in-progress: true

jobs:
    # Lint, typecheck and unit tests with SSSB's fence, doctor and e2e-import checks, the contract tests on real
    # Postgres, the e2e shards, the static demo, the CDK synth, and \`all-checks\`. Its checks are named \`sssb / <job>\`.
    sssb:
        uses: ${c.meta.workflow.repository}/.github/workflows/app-checks.yml@${c.workflowRef} # @sssb/create ${c.meta.version}
        permissions:
            contents: read
        with:
            synth: ./${app(c)}/infra

    # What SSSB's workflow does not run: dead code (knip) and duplication (jscpd).
    workspace-checks:
        runs-on: ubuntu-latest
        # A hung step (a cache restore, an install) fails here instead of riding GitHub's six-hour default.
        timeout-minutes: 20
        permissions:
            contents: read
        steps:
            # No later step pushes or calls the API, so the checkout leaves no token in .git/config for one to read.
            - uses: ${c.meta.actions['actions/checkout']}
              with:
                  persist-credentials: false
            - uses: ${c.meta.actions['pnpm/action-setup']}
            - uses: ${c.meta.actions['actions/setup-node']}
              with:
                  node-version-file: .nvmrc
                  cache: pnpm
            - run: pnpm install --frozen-lockfile
            - run: pnpm knip
            - run: pnpm jscpd

    # Secret scanning with this repository's own .gitleaks.toml: a pull request's own commits, and a push to main's whole
    # history, never every branch on the remote (.github/scripts/secret-scan-range.sh picks the range).
    secret-scan:
        runs-on: ubuntu-latest
        # \`--text\` reads a binary file's bytes as lines, which is slow for a large one: a run that hangs fails here.
        timeout-minutes: 30
        permissions:
            contents: read
        env:
            # The pinned binary, stated once: the cache key and the download read both. The digest is the one gitleaks
            # publishes for this asset; the binary runs only if the tarball, cached or downloaded, matches it.
            GITLEAKS_VERSION: ${c.meta.gitleaksVersion}
            GITLEAKS_SHA256: ${c.meta.gitleaksSha256}
        steps:
            - uses: ${c.meta.actions['actions/checkout']}
              with:
                  fetch-depth: 0 # every commit of the range: a secret committed then deleted is still leaked
                  persist-credentials: false # gitleaks reads the local history; nothing here needs the token
            # The tarball is cached so a slow or briefly unreachable github.com costs nothing once a run has fetched it.
            - name: cache the gitleaks download
              uses: ${c.meta.actions['actions/cache']}
              with:
                  path: \${{ runner.temp }}/gitleaks.tar.gz
                  key: gitleaks-\${{ env.GITLEAKS_VERSION }}-\${{ env.GITLEAKS_SHA256 }}
            - name: gitleaks (pinned binary; gitleaks-action requires a license key for organization repositories)
              # The range is captured on its own line, so a failure of the script stops the step: inside the gitleaks
              # command's arguments it would not, and gitleaks would run with no range, which is \`--all\`.
              # The tarball is used only if it matches the digest in the job's \`env\`, whether the cache restored it or
              # curl fetched it. A restored file that does not match is deleted and fetched again; a fetch that does not
              # match fails the step. curl gives up on a connection after 20 seconds, a transfer after 120, and retries
              # every failure five times, ten seconds apart: its default waits five minutes to connect and never retries.
              # \`--ignore-gitleaks-allow\`: a \`gitleaks:allow\` comment on a line would skip its finding whatever
              # .gitleaks.toml says, so a value is allowed only there.
              # The log options ahead of the range: gitleaks reads \`git log -p\`, which shows a file marked \`-diff\` or
              # \`binary\` in .gitattributes as "Binary files differ", a rename as no content, and a merge commit's changes
              # not at all. \`--text\` (with no textconv or external diff driver) shows every file's bytes as lines,
              # though a secret stored as UTF-16 or compressed (gzip, zip) is still not readable text there,
              # \`--no-renames\` shows a rename as a delete and an add, and \`--diff-merges=first-parent\` shows each
              # merge against its first parent.
              env:
                  EVENT_NAME: \${{ github.event_name }}
                  DEFAULT_BRANCH: \${{ github.event.repository.default_branch }}
                  HEAD_SHA: \${{ github.event.pull_request.head.sha }}
                  # The branches \`on.push.branches\` names, above: a pull request's scan fails unless the default
                  # branch is one of them, so a renamed default branch cannot leave its pushes unscanned. Rename the
                  # default branch in both places.
                  PUSH_BRANCHES: main
              run: |
                  tarball="$RUNNER_TEMP/gitleaks.tar.gz"
                  if ! { [ -f "$tarball" ] && echo "$GITLEAKS_SHA256  $tarball" | sha256sum -c -; }; then
                      rm -f "$tarball"
                      curl -sSfL --connect-timeout 20 --max-time 120 --retry 5 --retry-all-errors --retry-delay 10 -o "$tarball" "https://github.com/gitleaks/gitleaks/releases/download/v\${GITLEAKS_VERSION}/gitleaks_\${GITLEAKS_VERSION}_linux_x64.tar.gz"
                      echo "$GITLEAKS_SHA256  $tarball" | sha256sum -c -
                  fi
                  tar -xzf "$tarball" gitleaks
                  range=$(bash .github/scripts/secret-scan-range.sh)
                  echo "SCAN_RANGE=\${range}" >> "$GITHUB_ENV"
                  ./gitleaks git --ignore-gitleaks-allow --redact --config .gitleaks.toml --log-opts="--text --no-textconv --no-ext-diff --no-renames --diff-merges=first-parent \${range:?}"
            # "No leaks found" cannot tell a narrow allowlist from a hole: this fails a .gitleaks.toml entry not shaped to
            # skip exactly one value, a .gitleaksignore, and an entry whose near-miss gitleaks does not report, and reads
            # the text the range adds as UTF-16 or UTF-32, which the scan cannot read as committed. No pnpm
            # command runs in the checkout after the scan (an install, \`pnpm exec\` and setup-node's pnpm cache each run
            # code a pull request can change: a lifecycle script, a .pnpmfile), so nothing outside .github/ can rewrite
            # what the scan read before the check reads it. @sssb/tools is fetched instead, into the runner's temp directory, at the
            # registry version package.json names (read as data: \`require\` would run a package.json.js), and its
            # command run from there: it loads only Node's own modules. No package-manager cache either: setup-node turns
            # one on when package.json's packageManager names npm, and runs npm in the checkout.
            - uses: ${c.meta.actions['actions/setup-node']}
              with:
                  node-version-file: .nvmrc
                  package-manager-cache: false
            - name: gitleaks allowlist check (sssb check-gitleaks)
              run: |
                  spec=$(node -p "JSON.parse(require('node:fs').readFileSync('package.json', 'utf8')).devDependencies?.['@sssb/tools'] ?? ''")
                  if ! [[ "$spec" =~ ^[~^]?[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then
                      echo "package.json's @sssb/tools is not a registry version (^x.y.z, ~x.y.z or x.y.z): $spec" >&2
                      exit 1
                  fi
                  tarball=$(cd "$RUNNER_TEMP" && npm pack "@sssb/tools@$spec" --silent)
                  tar -xzf "$RUNNER_TEMP/$tarball" -C "$RUNNER_TEMP"
                  node "$RUNNER_TEMP/package/bin/sssb.js" check-gitleaks ./gitleaks --root "$GITHUB_WORKSPACE" --range "$SCAN_RANGE"
`
}

/** The Claude Code release that first takes a commit SHA as a GitHub marketplace's `ref`. */
const CLAUDE_CODE_FLOOR = '2.1.324'

/**
 * The project's Claude Code settings (ADR-0014 part 9): SSSB's plugin marketplace, pinned to the same commit of SSSB's
 * repository as the reusable workflow (a plugin runs on developers' machines, with more reach than CI), and SSSB's plugin
 * enabled from it. `pnpm exec sssb doctor` reports when the pin differs from the installed @sssb/kit's release commit.
 * @param {Context} c
 */
export function claudeSettings(c) {
    const { marketplace, name } = c.meta.plugin
    return formatJson({
        extraKnownMarketplaces: {
            [marketplace]: { source: { source: 'github', repo: c.meta.workflow.repository, ref: c.workflowRef } },
        },
        enabledPlugins: { [`${name}@${marketplace}`]: true },
    })
}

/**
 * The workspace's own agent guide, which imports SSSB's app guide (the stamped copy `sssb guide` keeps). Written once:
 * it is the adopter's from then on, and the rules below the import are theirs.
 */
export const CLAUDE_MD = `# Agent guide

SSSB's app guide, the rules every app on SSSB follows, from the copy \`pnpm exec sssb guide\` keeps (after an upgrade,
\`pnpm exec sssb doctor\` fails until it is refreshed, and \`pnpm exec sssb pin\` raises the CI workflow's and the plugin
marketplace's pins to the release's commit):

@.claude/sssb-guide.md

## SSSB's commands

SSSB's Claude Code plugin, which \`.claude/settings.json\` enables, walks the common changes file by file. It needs Claude
Code ${CLAUDE_CODE_FLOOR} or later, and each person installs it once per clone, after trusting the folder (\`pnpm exec sssb doctor\`
says when it is not):

\`\`\`sh
claude plugin install sssb@sssb --scope project
\`\`\`

Then:

- \`/sssb:start\`: the first day: take out the generated Items example, put in your own world, make the gates green.
- \`/sssb:new-entity\` and \`/sssb:new-slice\`: a new record with its table, then its screen; \`/sssb:new-route\`: a route or
  page on a record you have.
- \`/sssb:new-job\`, \`/sssb:new-notification-kind\`, \`/sssb:new-webhook-event\`, \`/sssb:new-port\` and more: the
  rest of the seam (the plugin's commands list all of them).
- \`/sssb:upgrade\`: move to a new release; \`/sssb:verify\` and \`/sssb:pre-pr\`: before you push.

Where the plugin is not installed (a headless or cloud agent, say), each command is a file of plain instructions in
SSSB's repository: \`https://github.com/<repo>/blob/<ref>/plugins/sssb/commands/<name>.md\`, with \`<repo>\` and
\`<ref>\` as \`.claude/settings.json\` declares them for the \`sssb\` marketplace.

## This workspace

Your own rules go here: what the app is for, its domain's vocabulary, and the conventions your team keeps.
`

/** @param {Context} c */
export function cutoverChecklist(c) {
    return `# Cutover checklist

Everything ${c.name} defers because it needs real credentials, accounts or money. The app boots and is fully testable
without any of it: nothing here is a blocker, each is a row. Fill in who unlocks each one and the proof it owes (a
real send through the email port, not "set up email"), and add rows as the app acquires dependencies. A real adapter
is authored but unverified until its row closes.

These are SSSB's rows, the ones every app on SSSB has; \`pnpm exec sssb doctor\` reports one this file stops
mentioning. \`config/params.ts\` in each app names the row that fills each placeholder, and \`config/ports.ts\` the
row each port needs once it is not \`none\`.

${c.meta.cutoverRows.map((row) => `- [ ] \`${row.id}\`: ${row.what}`).join('\n')}
`
}

/** @param {number} budget the app's demo-size budget, in bytes */
export function demoSizeMd(budget) {
    return `# Demo size budget

The static demo (\`pnpm build:demo-static\`) is one HTML file you can hand someone, and \`pnpm check:demo-size\`
fails if it grows past a byte budget. The number is the argument of \`check:demo-size\` in this app's
\`package.json\` (${budget} bytes when it was generated), and it is this app's own: the command, \`sssb check-demo-size\`
(from \`@sssb/tools\`), holds no number, and says what to look at first when the gate goes red.

It starts roomy, sized for an app's own screens and not as a pacing gate. If you want a pacing gate, set it to what
your app measures plus the headroom you want.

## How to change it

Re-set the number in \`package.json\` and add an entry under "Changes" below in the same commit: what grew or shrank,
by how much, and how much headroom you left on purpose. Newest first.

## Changes

None yet.
`
}

/**
 * A link to a file (\`blob\`) or directory (\`tree\`) of SSSB's repository at the commit the workspace pins. Every path a
 * workspace's README links this way is checked to exist in SSSB's repository (tests/tooling/create-generate.test.ts).
 * @param {Context} c
 * @param {'blob' | 'tree'} kind
 * @param {string} file
 */
const sssbDoc = (c, kind, file) => `https://github.com/${c.meta.workflow.repository}/${kind}/${c.workflowRef}/${file}`

/** @param {Context} c */
export function readme(c) {
    return `# ${c.name}

A multi-tenant web application built on SSSB: Next.js, ports and adapters, row-level-security tenancy, and a
hermetic local world. Generated by \`@sssb/create\` ${c.meta.version}.

## Start

\`\`\`sh
git init -b main
pnpm install
pnpm --filter './apps/*' exec playwright install chromium   # once, for the app's e2e suites
pnpm dev                                                    # the app, seeded, offline, no credentials
pnpm verify                                                 # what CI runs, but the secret scan
\`\`\`

\`pnpm verify\` runs what this workspace's CI runs, so a green here is a green there: typecheck, lint, the unit tests
with coverage, knip, jscpd, the lint fences, doctor, the contract tests on real Postgres (an embedded server locally),
the e2e suites, the static demo and the offline CDK synth. Only the secret scan (gitleaks) is CI's alone.

## Building on SSSB

SSSB's guide for an app built on it, at the commit this workspace pins, walks you from here: which generated content
to replace first, a first entity through the app's seam, cutting over to real accounts, and upgrading:
[\`docs/adopting.md\`](${sssbDoc(c, 'blob', 'docs/adopting.md')}).
Its reference says the rest, what is yours and what is SSSB's among it:
[\`docs/adopting-reference.md\`](${sssbDoc(c, 'blob', 'docs/adopting-reference.md')}).
The worked example of every capability is SSSB's own reference app:
[\`apps/showcase\`](${sssbDoc(c, 'tree', 'apps/showcase')}).

The app starts with one worked example, an Items list (a tenant-scoped table with row-level security, a paged route, a
card and its tests). When you have read it, \`pnpm exec sssb remove-items --app ${app(c)} --drop-migrations\` takes it out in one step
(\`--dry-run\` says what it will do; SSSB's reference, under "To remove the Items slice", says when to leave the flag off).

## Layout

- \`${app(c)}/\`: the app. Its \`src/app-config/\` is the seam SSSB's framework (\`@sssb/kit\`) reads the app's
  registrations through, a workspace package of its own (\`${c.slug}-app-config\`) that the app takes as
  \`@sssb/app-config\`; \`config/app.ts\` holds its slug and
  \`config/params.ts\` its deployment parameters. It sits under \`apps/\` so that a second app, or a package of your own
  under \`packages/\`, is a sibling rather than a special case; one app is the usual shape.
- \`${app(c)}/infra/\`: the app's deployment, a CDK app composing SSSB's \`SssbApp\` construct (\`@sssb/cdk\`). Before
  you deploy, replace the \`UPDATE-ME\` tags in its \`lib/tags.ts\` with your organisation's.
- \`docs/cutover-checklist.md\`: what the app defers until it has real accounts.
- \`.claude/sssb-guide.md\`: SSSB's app guide (the rules an app on SSSB follows), a stamped copy of the one
  \`@sssb/kit\` ships, which \`CLAUDE.md\` imports (\`@.claude/sssb-guide.md\`; keep that line when you make the file
  your own). It is a short core, always loaded; its topic files, in \`.claude/sssb-guide/\`, are read on demand, as
  the core's table says. After an upgrade, \`pnpm exec sssb guide\` refreshes it; \`pnpm exec sssb doctor\` fails until you do, so
  the change reaches your diff.
- \`.claude/settings.json\`: SSSB's Claude Code plugin, enabled (below).
- The root: the workspace's config on SSSB's presets (\`@sssb/tools\`, \`@sssb/eslint-plugin\`).

## Claude Code

\`.claude/settings.json\` declares SSSB's plugin marketplace (\`${c.meta.plugin.marketplace}\`), pinned to the same commit
of SSSB's repository as the CI workflow, and enables its plugin, \`${c.meta.plugin.name}@${c.meta.plugin.marketplace}\`:
the commands an app author runs, namespaced as \`/${c.meta.plugin.name}:<command>\` (\`/${c.meta.plugin.name}:new-entity\`,
\`/${c.meta.plugin.name}:verify\` and the rest), and the \`${c.meta.plugin.name}:doc-steward\` agent.

- **Claude Code ${CLAUDE_CODE_FLOOR} or later**: older versions cannot pin a marketplace to a commit
  (\`claude --version\`; \`claude update\`).
- **Install the plugin once per clone**, after trusting the folder (enabling it does not install it):
  \`claude plugin install ${c.meta.plugin.name}@${c.meta.plugin.marketplace} --scope project\`.
- **Raise the marketplace's \`ref\` with the workflow's pin** when you upgrade: \`pnpm exec sssb pin\` raises both
  (below).

## CI, and the settings only you can make

\`.github/workflows/checks.yml\` calls SSSB's reusable workflow, pinned to a commit of SSSB's repository (its \`sssb\`
job's \`uses:\` line), beside this workspace's own knip, jscpd and secret-scan jobs. On GitHub:

- **Require the check \`sssb / all-checks\`** in a ruleset or branch protection on your default branch. It fails unless
  every one of SSSB's jobs ran and passed. Require \`workspace-checks\` and \`secret-scan\` too.
- If the repository is private and in an organization, allow public reusable workflows in the organization's Actions
  settings.
- Turn on private vulnerability reporting, which \`SECURITY.md\` and \`CODE_OF_CONDUCT.md\` point reporters to.
${
    c.repo === null || c.owners.length === 0
        ? `- Replace the placeholders the generator left (\`${PLACEHOLDER_OWNER}\`, \`${PLACEHOLDER_REPO}\`) in
  \`CODEOWNERS\`, \`SECURITY.md\`, \`CODE_OF_CONDUCT.md\` and \`.github/ISSUE_TEMPLATE/config.yml\`.\n`
        : ''
}- Add a \`LICENSE\` of your choice.
- The workflow runs on pushes to \`main\`, and its secret scan fails a pull request unless the default branch is one
  it names: if yours differs, name it in \`on.push.branches\` and in the \`secret-scan\` job's \`PUSH_BRANCHES\`.
  \`sssb doctor\` reports the two differing.

## Upgrading SSSB

The \`@sssb/*\` packages are released together at one version. Each release's notes open with "Upgrading to this
release", the commands that move them together, refresh \`.claude/sssb-guide.md\` (\`pnpm exec sssb guide\`) and raise
the workflow's pin and the plugin marketplace's \`ref\` in \`.claude/settings.json\` to the release's commit
(\`pnpm exec sssb pin\`, which reads it from the installed \`@sssb/kit\`). SSSB's guide lists the steps:
[\`docs/adopting.md\`, "Upgrading by release"](${sssbDoc(c, 'blob', 'docs/adopting.md')}#upgrading-by-release).
Its reference says why each is there:
[\`docs/adopting-reference.md\`, "Upgrading, step by step"](${sssbDoc(c, 'blob', 'docs/adopting-reference.md')}#upgrading-step-by-step).
\`pnpm exec sssb doctor\` fails when the installed packages are out of step, and reports a pin that is not the release
commit the installed \`@sssb/kit\` names.
`
}
