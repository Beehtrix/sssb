import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { workspaceAppProjects } from '@sssb/tools/vitest'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig, type ViteUserConfig } from 'vitest/config'

const at = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

/**
 * THE APP LIST is the root package.json's `sssb.apps`, the one `sssb doctor`, `sssb ci` and `sssb launch-json` read:
 * `workspaceAppProjects` (@sssb/tools/vitest) makes a project for each app it names, as an adopter's generated config
 * does, so this file keeps no copy of it.
 *
 * There used to be a second constant here, FRAMEWORK_SUITE_APP, naming the app SSSB's own suite ran
 * under. There is no such app any more: the framework's tests run against the framework's OWN seam
 * (packages/kit/test-fixture — see the `kit` project below), so deleting the demo cannot take
 * SSSB's suite down with it.
 */

/**
 * ONE PROJECT PER APP, from the preset every SSSB app uses (@sssb/tools/vitest), the reason this file has projects
 * at all. `@sssb/app-config/*` is the seam the framework resolves app vocabulary through (ADR-0012), and it is a
 * BARE SPECIFIER: a single global alias can only ever point at one app. With two apps a shared alias would silently
 * bind the framework's tests to whichever app happened to be listed first, and the other app's registrations would
 * never execute. So each app gets its own project, rooted at the app, with its own seam passed explicitly, and each
 * app's conformance suite (below) runs against that app's seam.
 *
 * What this repo adds to the preset: `@sssb/kit` aliased to the framework's source, so Vitest loads the SAME source
 * files the app's tsconfig `paths` resolve to (ADR-0014 part 1: inside this repo resolution goes through aliases, an
 * adopter's through the seam link).
 */
/**
 * The framework checks that must hold for EVERY app (the authorization scan of its route tree, i18n
 * partition and parity over its MERGED catalog, the pglite RLS suite over its own tables, migration
 * order, its demo presets, the seam map) are the CONFORMANCE SUITE, `@sssb/kit/testing` (ADR-0014 P5).
 * This file does not list them: each app runs the suite from its own tree, `apps/<app>/src/sssb.conformance.test.ts`,
 * which the app project's own `src/**` include picks up like any other app test, as an adopter's does. Running
 * them per app is the point: they are what proves the seam is honest against real apps rather than only
 * against the fixture. The `kit` project below runs the same suite against the framework's own fixture seam
 * (packages/kit/src/testing/conformance.test.ts), and the REST of SSSB's suite once, against that seam.
 */

// The first test to touch the fake DB cold-migrates + seeds pglite in-process; under full-suite
// parallel load that can exceed vitest's 5s default and flake the unit job (which, unlike e2e, has no
// CI retry). 20s gives generous headroom without masking a genuinely hung test.
const TEST_TIMEOUT_MS = 20_000

// On CI, a passing test's console output is left out, and a passing test is listed under its file only over 5 s: in December
// 2026 a CI log held about 1,300 lines of the first, benign stack traces among them that read like failures, and 600 of
// the second, so a failure had to be found in 3,000 lines. A failing test still prints its console output and everything else.
// Locally neither changes (`--silent=false` brings the output back on CI).
const ON_CI = Boolean(process.env['CI']) && process.env['CI'] !== 'false'

/**
 * THE PGLITE TEMPLATE (safeinsights/sssb#1111): one `initdb` per run and project (none for `vitest list`), in the global
 * setup, dumped to a file the setup file hands to `openPglite`, so every pglite a test opens on nothing loads it rather than running `initdb`
 * itself. Every project that opens pglite takes both: the apps' (their conformance suites open many) and the kit's two.
 * It is this repository's, not the app preset's (@sssb/tools/vitest).
 */
const PGLITE_TEMPLATE = {
    globalSetup: at('./tests/pglite-template.global.ts'),
    setupFile: at('./tests/pglite-template.setup.ts'),
}

const appOptions = (appDir: string) => ({
    alias: { '@sssb/kit': at('./packages/kit/src') },
    setupFiles: [PGLITE_TEMPLATE.setupFile],
    // The fake LLM adapter resolves fixtures from the working directory, which for `next dev` is the app, but
    // this suite runs from the REPO ROOT, so every project points the adapter at its OWN fixtures (same
    // override shape as APP_DATA_DIR). An app with no fixtures dir simply never asks for one.
    env: { APP_FIXTURES_DIR: path.join(appDir, 'fixtures') },
    testTimeout: TEST_TIMEOUT_MS,
})

/**
 * THE FRAMEWORK'S OWN PROJECT — SSSB's suite (and any other package's), run against SSSB's own
 * conforming seam in `packages/kit/test-fixture` rather than against a host app's.
 *
 * That fixture is why this project exists and why it names no app: the framework's tests need a seed
 * world, an app table, an app job/webhook/notification kind and a route tree to assert against, and
 * borrowing a host app's meant deleting the showcase left the suite red. The fixture's
 * vocabulary is deliberately none of the apps' (`harbor`/`dockets`/`fixture-*`), so a regression back
 * to app coupling fails loudly instead of passing by coincidence.
 *
 * It no longer carries a cross-app scan: each app's route tree is scanned by that app's own conformance
 * suite (`authz-mutations`), and authorized-mutations.test.ts here scans the fixture's reference tree.
 */
const kitProject = {
    plugins: [react()],
    resolve: {
        alias: {
            '@sssb/app-config': at('./packages/kit/test-fixture/app-config'),
            '@sssb/kit': at('./packages/kit/src'),
        },
    },
    test: {
        name: 'kit',
        environment: 'happy-dom',
        include: ['packages/*/src/**/*.test.{ts,tsx}'],
        // Real-Postgres proofs belong to `pnpm test:contract` (vitest.contract.config.ts), not the unit run.
        exclude: [...configDefaults.exclude, '**/*.contract.test.ts'],
        setupFiles: [at('./tests/vitest.setup.ts'), PGLITE_TEMPLATE.setupFile],
        globalSetup: [PGLITE_TEMPLATE.globalSetup],
        // The fake LLM adapter resolves fixtures from the working directory, which for `next dev` is
        // the app — but this suite runs from the REPO ROOT, so it points the adapter at the fixture's
        // own fixtures (same override shape as APP_DATA_DIR).
        // The PostgreSQL major the installed pglite runs, which pglite-engine.test.ts holds the engine to: 19 is pglite 0.6.
        env: { APP_FIXTURES_DIR: at('./packages/kit/test-fixture/fixtures'), PGLITE_POSTGRES_MAJOR: '19' },
        testTimeout: TEST_TIMEOUT_MS,
    },
}

/**
 * PGLITE 0.5, THE FLOOR OF THE PEER RANGE. `@sssb/kit` takes `@electric-sql/pglite` `^0.5.11 || ^0.6.0` as a peer
 * (safeinsights/sssb#328), and this repository runs 0.6. This project runs the suites that drive pglite itself again
 * with the package resolved to 0.5, the root's `pglite-0.5` alias: the dialect and its engine check, the fake db, every
 * framework migration, RLS coverage and transactions. Only the exact specifier is aliased; the kit imports no subpath
 * of pglite. A pglite major leaves the range when this project goes; one joins it with a project of its own.
 */
const kitPglite05Project = {
    ...kitProject,
    resolve: {
        alias: [
            { find: /^@electric-sql\/pglite$/, replacement: 'pglite-0.5' },
            ...Object.entries(kitProject.resolve.alias).map(([find, replacement]) => ({ find, replacement })),
        ],
    },
    test: {
        ...kitProject.test,
        name: 'kit-pglite-0.5',
        // pglite 0.5 runs PostgreSQL 18: held by pglite-engine.test.ts, so an alias that stopped applying fails it.
        env: { ...kitProject.test.env, PGLITE_POSTGRES_MAJOR: '18' },
        include: [
            'packages/kit/src/adapters/fake/pglite-engine.test.ts',
            'packages/kit/src/adapters/fake/pglite-template.test.ts',
            'packages/kit/src/adapters/fake/fake-adapters.test.ts',
            'packages/kit/src/db/migrate.test.ts',
            'packages/kit/src/db/rls-coverage.test.ts',
            'packages/kit/src/db/audit-in-transaction.test.ts',
        ],
    },
}

export default defineConfig(async (): Promise<ViteUserConfig> => ({
    test: {
        silent: ON_CI ? 'passed-only' : false,
        slowTestThreshold: ON_CI ? 5_000 : 300,
        projects: [
            ...(await workspaceAppProjects({ root: at('.'), options: appOptions })).map((project) => ({
                ...project,
                test: {
                    ...project.test,
                    globalSetup: [...[project.test?.globalSetup ?? []].flat(), PGLITE_TEMPLATE.globalSetup],
                },
            })),
            kitProject,
            kitPglite05Project,
            {
                // @sssb/cdk's own suite: plain JavaScript, alias-free (the construct resolves @sssb/kit from
                // each app's directory, never through an alias of this file's), and slow, because it
                // synthesizes both network shapes for every app with an `infra/` and bundles the migrator.
                test: {
                    name: 'cdk',
                    environment: 'node',
                    include: ['packages/cdk/src/**/*.test.js'],
                    testTimeout: 120_000,
                },
            },
            {
                // Repo hygiene, not app scope — and deliberately alias-free, so nothing here can
                // quietly come to depend on one app being "the" app. Everything under `tests/` is
                // repo-scoped by construction (app tests are colocated in `apps/*/src`), so this
                // matches the whole directory rather than enumerating each subject: docs path
                // integrity, and the tooling that shapes local/CI runs (ports, worker counts).
                test: {
                    name: 'repo',
                    environment: 'node',
                    include: ['tests/**/*.test.ts'],
                    testTimeout: TEST_TIMEOUT_MS,
                },
            },
        ],
        coverage: {
            provider: 'v8',
            // Extension-bound: an extension-less glob hands v8 the two `src/**/README.md` files
            // (adapters, ports), which esbuild then fails to parse — two stack traces in every CI
            // run of `test:coverage`, looking exactly like real failures while the job exits 0.
            include: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
            exclude: [
                'apps/*/src/demo-static/**',
                'apps/*/src/styles/generated/**',
                '**/*.stories.tsx',
                '**/*.test.{ts,tsx}',
            ],
            reporter: ['text-summary', 'json-summary'],
            // thresholds intentionally absent — a ratchet (thresholds + autoUpdate) lands after CI baselines
        },
    },
}))
