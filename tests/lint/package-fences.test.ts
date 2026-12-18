import { spawnSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sssb from '@sssb/eslint-plugin'
import { checkPackageFences } from '@sssb/eslint-plugin/check-fences'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { ownWorkspacePackages, packageBlock } from '../../packages/tools/src/commands/check-fences.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * A WORKSPACE PACKAGE of the adopter's own (safeinsights/sssb#560): an app imports one by its name, which
 * `sssb/no-unfenced-import` lets through, so the package keeps the fences an app's src/ keeps, from the workspace
 * root's config (`configs.package({ root })`), and `sssb check-fences --packages` holds that config to the preset as
 * it holds an app's.
 */
const repoRoot = process.cwd()
// The plugin by file URL: a scratch workspace outside this repository cannot resolve `@sssb/eslint-plugin` by name.
const PLUGIN = pathToFileURL(path.join(repoRoot, 'packages/eslint-plugin/src/index.js')).href

/** A scratch workspace: `packages/shared` and an app beside it, and a root config that is the preset plus `after`. */
function scratchWorkspace(after = '', extra: Record<string, string> = {}, preset = true): string {
    const root = realpathSync(makeTestTmpDir('package-fences-'))
    const files: Record<string, string> = {
        'package.json': JSON.stringify({ name: 'ws', private: true, type: 'module' }),
        'pnpm-workspace.yaml': 'packages:\n    - apps/*\n    - apps/*/infra\n    - packages/*\n',
        'packages/shared/package.json': JSON.stringify({ name: '@acme/shared', private: true, type: 'module' }),
        'packages/shared/src/index.ts': 'export const shared = 1\n',
        'packages/shared/src/money.ts': 'export const cents = (n: number) => Math.round(n * 100)\n',
        'eslint.config.mjs':
            `import { join } from 'node:path'\nimport sssb from '${PLUGIN}'\n` +
            `export default [${preset ? "...(await sssb.configs.package({ root: join(import.meta.dirname, 'packages/*') })), " : ''}${after}]\n`,
        ...extra,
    }
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
        writeFileSync(path.join(root, file), text)
    }
    return root
}
const problemsOf = async (root: string, pkg = 'packages/shared') =>
    (await checkPackageFences({ packageDir: path.join(root, pkg), ESLint })).problems

/** The sssb/* rules that report `code` at `file` (relative to the workspace), through the root's config. */
async function firedAt(root: string, file: string, code: string) {
    const eslint = new ESLint({ cwd: root })
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) })
    return result!.messages.map((m) => m.ruleId).filter((rule) => rule?.startsWith('sssb/'))
}

const READS_ENV = 'export const region = process.env.AWS_REGION\n'
const TAKES_RAW_DB = 'export const load = (db) => db.getDb()\n'
const IMPORTS_VENDOR = "import { S3Client } from '@aws-sdk/client-s3'\nexport const client = S3Client\n"

describe('configs.package: what the fences hold in a workspace package', () => {
    it('refuses process.env, the raw db handle and a vendor SDK in every file of the package', async () => {
        const root = scratchWorkspace()
        for (const file of ['src/lib/db.ts', 'index.mjs', 'helpers/env.cts']) {
            const fired = await firedAt(root, `packages/shared/${file}`, `${READS_ENV}${TAKES_RAW_DB}${IMPORTS_VENDOR}`)
            expect(fired, file).toEqual(
                expect.arrayContaining(['sssb/no-process-env', 'sssb/no-raw-db-handle', 'sssb/no-vendor-import']),
            )
        }
    })

    // The conservative answer to the issue's open question: a package owns no real adapters.
    it('gives the package no real-adapters directory: a vendor SDK is refused under src/adapters/real/ too', async () => {
        const root = scratchWorkspace()
        expect(await firedAt(root, 'packages/shared/src/adapters/real/s3.ts', IMPORTS_VENDOR)).toContain(
            'sssb/no-vendor-import',
        )
    })

    it('spares its tests what an app spares its tests, and keeps the vendor ban there', async () => {
        const root = scratchWorkspace()
        const fired = await firedAt(
            root,
            'packages/shared/src/money.test.ts',
            `${READS_ENV}${TAKES_RAW_DB}${IMPORTS_VENDOR}`,
        )
        expect(fired).not.toContain('sssb/no-process-env')
        expect(fired).not.toContain('sssb/no-raw-db-handle')
        expect(fired).toContain('sssb/no-vendor-import')
    })

    it("bans the package's own vendors, from its own package.json", async () => {
        const root = scratchWorkspace('', {
            'packages/shared/package.json': JSON.stringify({ name: '@acme/shared', sssb: { vendors: ['stripe'] } }),
            'packages/plain/package.json': JSON.stringify({ name: '@acme/plain' }),
        })
        const STRIPE = "import Stripe from 'stripe'\nexport { Stripe }\n"
        expect(await firedAt(root, 'packages/shared/src/pay.ts', STRIPE)).toContain('sssb/no-vendor-import')
        expect(await firedAt(root, 'packages/plain/src/pay.ts', STRIPE)).not.toContain('sssb/no-vendor-import')
    })

    it('refuses a path beside the package and a module that loads its own test, and passes a sibling by its name', async () => {
        const root = scratchWorkspace('', { 'apps/web/lib/raw.ts': TAKES_RAW_DB })
        expect(
            await firedAt(root, 'packages/shared/src/a.ts', "export { load } from '../../../apps/web/lib/raw'\n"),
        ).toContain('sssb/no-unfenced-import')
        expect(await firedAt(root, 'packages/shared/src/b.ts', "export { x } from './money.test'\n")).toContain(
            'sssb/no-unfenced-import',
        )
        // Inside the package, any directory is fenced, so a path within it is fine.
        expect(await firedAt(root, 'packages/shared/src/c.ts', "export { shared } from '../src/index'\n")).toEqual([])
        expect(await firedAt(root, 'packages/shared/src/d.ts', "export { other } from '@acme/other'\n")).toEqual([])
    })

    it("refuses a path into the package's own dist/ or coverage/, which the preset ignores", async () => {
        const root = scratchWorkspace('', { 'packages/shared/dist/raw.ts': READS_ENV })
        for (const dir of ['dist', 'coverage']) {
            expect(
                await firedAt(root, 'packages/shared/src/a.ts', `export { region } from '../${dir}/raw'\n`),
                dir,
            ).toContain('sssb/no-unfenced-import')
        }
    })

    it('spares a tool config at the package root process.env, and refuses a module that loads one', async () => {
        const root = scratchWorkspace('', { 'packages/shared/vitest.config.ts': 'export default {}\n' })
        expect(await firedAt(root, 'packages/shared/vitest.config.ts', READS_ENV)).toEqual([])
        expect(await firedAt(root, 'packages/shared/src/config/vitest.config.ts', READS_ENV)).toContain(
            'sssb/no-process-env',
        )
        expect(
            await firedAt(root, 'packages/shared/src/a.ts', "export { default } from '../vitest.config'\n"),
        ).toContain('sssb/no-unfenced-import')
    })

    // A name or an alias lands where it lands: in another package the preset fences, or where no fence holds.
    it('refuses an alias into an app, its infra or the workspace root, and passes one into a sibling package', async () => {
        const root = scratchWorkspace('', {
            'package.json': JSON.stringify({
                name: 'ws',
                private: true,
                sssb: { unfencedPackages: { 'apps/docs': 'docs' } },
            }),
            'pnpm-workspace.yaml': 'packages:\n    - apps/*\n    - apps/*/infra\n    - packages/*\n',
            'packages/shared/tsconfig.json': JSON.stringify({
                compilerOptions: {
                    paths: {
                        '~infra/*': ['../../apps/web/infra/*'],
                        '~web/*': ['../../apps/web/src/*'],
                        '~tools/*': ['../../tools/*'],
                        '~docs/*': ['../../apps/docs/*'],
                        '~other/*': ['../other/src/*'],
                    },
                },
            }),
            'apps/web/package.json': JSON.stringify({ name: 'web' }),
            'apps/web/src/app-config/index.ts': 'export {}\n',
            'apps/web/src/domain/x.ts': 'export const x = 1\n',
            'apps/web/infra/package.json': JSON.stringify({ name: 'web-infra' }),
            'apps/web/infra/env.ts': READS_ENV,
            'apps/docs/package.json': JSON.stringify({ name: 'docs' }),
            'apps/docs/env.ts': READS_ENV,
            'tools/raw.ts': READS_ENV,
            'packages/other/package.json': JSON.stringify({ name: '@acme/other' }),
            'packages/other/src/money.ts': 'export const cents = 1\n',
        })
        for (const alias of ['~infra/env', '~web/domain/x', '~tools/raw', '~docs/env']) {
            expect(await firedAt(root, 'packages/shared/src/a.ts', `export * from '${alias}'\n`), alias).toContain(
                'sssb/no-unfenced-import',
            )
        }
        expect(await firedAt(root, 'packages/shared/src/a.ts', "export * from '~other/money'\n")).toEqual([])
    })

    it("reads a package's own src/instrumentation.ts as a module, and a nested type marker as part of the package", async () => {
        const root = scratchWorkspace('', {
            'packages/shared/src/instrumentation.ts': 'export const register = () => undefined\n',
            'packages/shared/src/esm/package.json': JSON.stringify({ type: 'module' }),
        })
        expect(
            await firedAt(root, 'packages/shared/src/a.ts', "export { register } from './instrumentation'\n"),
        ).toEqual([])
        expect(await firedAt(root, 'packages/shared/src/esm/a.ts', "export { shared } from '../index'\n")).toEqual([])
    })

    // Round 2 of review: what a package is, what an app is, and what lands where.
    it('judges a name or alias by where it lands, with one notion of a package and of an app', async () => {
        const root = scratchWorkspace('', {
            'package.json': JSON.stringify({ name: 'ws', private: true, sssb: { apps: ['apps/web'] } }),
            'pnpm-workspace.yaml': 'packages:\n    - apps/*\n    - packages/*\n',
            'packages/shared/tsconfig.json': JSON.stringify({
                compilerOptions: {
                    paths: {
                        '~cov/*': ['../other/coverage/*'],
                        '~cfg/*': ['../cfg/lib/*'],
                        '~web/*': ['../../apps/web/src/*'],
                        '~webcfg/*': ['../other/vitest.config'],
                    },
                },
            }),
            'packages/other/package.json': JSON.stringify({ name: '@acme/other' }),
            'packages/other/coverage/raw.ts': READS_ENV,
            'packages/other/vitest.config.ts': READS_ENV,
            // A src/app-config alone, with no @sssb/kit, is a package, not an app.
            'packages/cfg/package.json': JSON.stringify({ name: '@acme/cfg' }),
            'packages/cfg/src/app-config/x.ts': 'export const x = 1\n',
            'packages/cfg/lib/index.ts': 'export const cfg = 1\n',
            'apps/web/package.json': JSON.stringify({ name: 'web' }),
            'apps/web/src/domain/x.ts': 'export const x = 1\n',
        })
        const fired = (code: string) => firedAt(root, 'packages/shared/src/a.ts', code)
        expect(await fired("export * from '~cov/raw'\n")).toContain('sssb/no-unfenced-import')
        expect(await fired("export * from '~webcfg/x'\n")).toContain('sssb/no-unfenced-import')
        // In a package the preset fences (outside a src/, which only an app would care about): passed. In an app, its
        // src/ included, whose carve-outs the package preset does not know: refused.
        expect(await fired("export * from '~cfg/index'\n")).toEqual([])
        expect(await fired("export * from '~web/domain/x'\n")).toContain('sssb/no-unfenced-import')
        // An `@/` the package's tsconfig does not resolve is not guessed at.
        expect(await fired("export * from '@/../infra/secret'\n")).toContain('sssb/no-unfenced-import')
    })

    it("resolves a package's names through the root tsconfig when the package has none", async () => {
        const root = scratchWorkspace('', {
            'pnpm-workspace.yaml': 'packages:\n    - apps/*\n    - apps/*/infra\n    - packages/*\n',
            'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@infra/*': ['apps/web/infra/*'] } } }),
            'apps/web/package.json': JSON.stringify({ name: 'web' }),
            'apps/web/infra/package.json': JSON.stringify({ name: 'web-infra' }),
            'apps/web/infra/secret.ts': READS_ENV,
        })
        const eslint = new ESLint({ cwd: root })
        const [result] = await eslint.lintText("export * from '@infra/secret'\n", {
            filePath: path.join(root, 'packages/shared/src/a.ts'),
        })
        const message = result!.messages.find((m) => m.ruleId === 'sssb/no-unfenced-import')?.message
        expect(message).toMatch(/it is in an app, whose fences are not the package preset/)
        expect(message).not.toContain('{{')
    })

    it('lets a tool config load what its tool loads, and spares one named `.config.ts`', async () => {
        const root = scratchWorkspace('', { 'packages/shared/vite.config.ts': 'export default {}\n' })
        const config = 'packages/shared/vitest.config.ts'
        expect(await firedAt(root, config, "export { default } from './vite.config'\n")).toEqual([])
        expect(await firedAt(root, config, "export { default } from '../../vitest.shared'\n")).toEqual([])
        expect(await firedAt(root, 'packages/shared/.config.ts', READS_ENV)).toEqual([])
        expect(await firedAt(root, 'packages/shared/src/a.ts', "export * from '../.config'\n")).toContain(
            'sssb/no-unfenced-import',
        )
    })

    it('takes the workspace member as the package, named or not, whatever manifests are nested in it', async () => {
        const root = scratchWorkspace('', {
            'packages/anon/package.json': JSON.stringify({ private: true }),
            'packages/shared/fixtures/demo/package.json': JSON.stringify({ name: 'demo' }),
            'apps/web/infra/secret.ts': READS_ENV,
        })
        expect(
            await firedAt(root, 'packages/anon/src/a.ts', "export * from '../../../apps/web/infra/secret'\n"),
        ).toContain('sssb/no-unfenced-import')
        expect(
            await firedAt(root, 'packages/shared/fixtures/demo/b.ts', "export { shared } from '../../src/index'\n"),
        ).toEqual([])
    })

    it('keeps the output and tool-config edges of a member nested in another', async () => {
        const root = scratchWorkspace('', {
            'pnpm-workspace.yaml': 'packages:\n    - packages/*\n    - packages/*/*\n',
            'packages/a/package.json': JSON.stringify({ name: '@acme/a' }),
            'packages/a/b/package.json': JSON.stringify({ name: '@acme/b' }),
            'packages/a/b/coverage/raw.ts': READS_ENV,
            'packages/a/b/vitest.config.ts': READS_ENV,
            'packages/shared/tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '~b/*': ['../a/b/*'] } } }),
        })
        expect(await firedAt(root, 'packages/a/b/src/x.ts', "export * from '../coverage/raw'\n")).toContain(
            'sssb/no-unfenced-import',
        )
        for (const alias of ['~b/coverage/raw', '~b/vitest.config']) {
            expect(await firedAt(root, 'packages/shared/src/x.ts', `export * from '${alias}'\n`), alias).toContain(
                'sssb/no-unfenced-import',
            )
        }
    })

    it("reads `@/` as the package's tsconfig maps it, data files included", async () => {
        const root = scratchWorkspace('', {
            'packages/shared/tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
            'packages/shared/src/a.css': '.a {}\n',
        })
        expect(await firedAt(root, 'packages/shared/src/x.ts', "import '@/a.css'\nexport * from '@/money'\n")).toEqual(
            [],
        )
        expect(await firedAt(root, 'packages/shared/src/x.ts', "export * from '@/../../../tools/raw'\n")).toContain(
            'sssb/no-unfenced-import',
        )
    })

    it("refuses a package's lint-exceptions.mjs by name rather than ignoring it", async () => {
        const root = scratchWorkspace('', { 'packages/shared/lint-exceptions.mjs': 'export default {}\n' })
        await expect(sssb.configs.package({ root: path.join(root, 'packages/*') })).rejects.toThrow(
            /a workspace package takes no lint exceptions/,
        )
    })

    it('refuses a relative root and an option it does not take', async () => {
        await expect(sssb.configs.package({ root: 'packages/*' })).rejects.toThrow(/ABSOLUTE path/)
        await expect(
            sssb.configs.package({ root: repoRoot, vendors: ['x'] } as unknown as { root: string }),
        ).rejects.toThrow(/takes \{ root \} and nothing else/)
    })
})

describe('checkPackageFences: the config that lints the package, against the preset', () => {
    it('holds when the root composes the preset (the positive control)', async () => {
        expect(await problemsOf(scratchWorkspace())).toEqual([])
    })

    it('fails when the root lints the package without the preset', async () => {
        const problems = await problemsOf(scratchWorkspace('{ rules: {} }', {}, false))
        expect(problems).toContain("src/index.ts: the package's config ignores it, and the preset lints it")
    })

    it('fails when a later block turns a fence off for one directory', async () => {
        const after = "{ files: ['packages/shared/src/**'], rules: { 'sssb/no-process-env': 'off' } }"
        const problems = await problemsOf(scratchWorkspace(after))
        expect(problems).toContain('src/money.ts: sssb/no-process-env is switched off or down')
        expect(problems.join('\n')).toMatch(/sssb\/no-process-env did not report what it fences/)
    })

    it("fails when a later block narrows the edge to the app preset's scope", async () => {
        // A severity alone keeps the preset's options (flat config merges them); options of its own replace them.
        const after = "{ rules: { 'sssb/no-unfenced-import': ['error', { scope: 'app' }] } }"
        const problems = await problemsOf(scratchWorkspace(after))
        expect(problems).toContain('src/money.ts: sssb/no-unfenced-import runs with options the preset does not set')
    })

    it('fails on a finding in the package, and on one an eslint-disable comment hides', async () => {
        const root = scratchWorkspace('', {
            'packages/shared/src/env.ts': READS_ENV,
            'packages/shared/src/db.ts': `// eslint-disable-next-line sssb/no-raw-db-handle\n${TAKES_RAW_DB}`,
        })
        const problems = await problemsOf(root)
        expect(problems).toContain(
            "src/env.ts:1: sssb/no-process-env reports it, and the package's lint must fail on it",
        )
        expect(problems).toContain(
            'src/db.ts:2: an eslint-disable comment hides sssb/no-raw-db-handle; a workspace package takes no exceptions',
        )
    })
})

describe('the packages `sssb check-fences --packages` checks', () => {
    it('are every workspace package but the apps and what is inside them', () => {
        const root = scratchWorkspace('', {
            'package.json': JSON.stringify({ name: 'ws', private: true, sssb: { apps: ['apps/web'] } }),
            'pnpm-workspace.yaml':
                'packages:\n    - apps/*\n    - apps/*/infra\n    - apps/*/src/app-config\n    - packages/*\n    - libs/*\n',
            'apps/web/package.json': JSON.stringify({ name: 'web' }),
            'apps/web/infra/package.json': JSON.stringify({ name: 'web-infra' }),
            'apps/web/src/app-config/package.json': JSON.stringify({ name: 'web-app-config' }),
            // An app the root's list leaves out, known by its seam: an app, never fenced as a package, and named.
            'apps/admin/package.json': JSON.stringify({ name: 'admin', dependencies: { '@sssb/kit': '0.29.1' } }),
            'apps/admin/src/app-config/index.ts': 'export {}\n',
            'apps/admin/infra/package.json': JSON.stringify({ name: 'admin-infra' }),
            'libs/money/package.json': JSON.stringify({ name: '@acme/money' }),
            // A `src/app-config` directory alone does not make a package an app: it takes no @sssb/kit.
            'libs/odd/package.json': JSON.stringify({ name: '@acme/odd' }),
            'libs/odd/src/app-config/.keep': '',
        })
        expect(ownWorkspacePackages(root)).toEqual({
            inRepo: false,
            packages: [path.join(root, 'libs/money'), path.join(root, 'libs/odd'), path.join(root, 'packages/shared')],
            unfenced: [],
            unlisted: [path.join(root, 'apps/admin')],
        })
    })

    it('leave out a member the root names unfenced, with its reason, and refuse an entry without one', () => {
        const files = (unfencedPackages: unknown) => ({
            'package.json': JSON.stringify({ name: 'ws', private: true, sssb: { apps: [], unfencedPackages } }),
            'pnpm-workspace.yaml': 'packages:\n    - apps/*\n    - apps/*/site\n    - packages/*\n',
            'apps/docs/package.json': JSON.stringify({ name: 'docs' }),
            // A member inside an unfenced one is unfenced too, as the rule reads it.
            'apps/docs/site/package.json': JSON.stringify({ name: 'docs-site' }),
        })
        const root = scratchWorkspace('', files({ 'apps/docs': 'a documentation site no app imports' }))
        expect(ownWorkspacePackages(root)).toEqual({
            inRepo: false,
            packages: [path.join(root, 'packages/shared')],
            unfenced: [path.join(root, 'apps/docs')],
            unlisted: [],
        })
        expect(() => ownWorkspacePackages(scratchWorkspace('', files({ 'apps/docs': ' ' })))).toThrow(
            /names apps\/docs with no reason/,
        )
        expect(() => ownWorkspacePackages(scratchWorkspace('', files({ 'apps/nowhere': 'gone' })))).toThrow(
            /names apps\/nowhere, which is not a package of the workspace/,
        )
    })

    it("are none in SSSB's own repository, whose packages are SSSB's and fenced by its own config", () => {
        expect(ownWorkspacePackages(repoRoot)).toEqual({ inRepo: true, packages: [], unfenced: [], unlisted: [] })
        const run = spawnSync(
            process.execPath,
            [path.join(repoRoot, 'packages/tools/bin/sssb.js'), 'check-fences', '--packages'],
            { cwd: repoRoot, encoding: 'utf8' },
        )
        expect(run.status).toBe(0)
        expect(run.stdout).toMatch(/the workspace holds @sssb\/kit, so its packages are SSSB's: none checked/)
    })

    it('fail, naming the remedy, when the workspace does not resolve the plugin', () => {
        const root = scratchWorkspace()
        const run = spawnSync(
            process.execPath,
            [path.join(repoRoot, 'packages/tools/bin/sssb.js'), 'check-fences', '--packages'],
            { cwd: root, encoding: 'utf8' },
        )
        expect(run.status).toBe(1)
        expect(run.stderr).toMatch(/does not resolve @sssb\/eslint-plugin/)
        expect(run.stderr).toMatch(/configs\.package/)
    })
})

describe('a package whose entry is build output, and a member the root does not fence (safeinsights/sssb#837)', () => {
    /** A scratch workspace whose root installs the plugin and ESLint, as a real one does, so the CLI runs in it. */
    function installedWorkspace(extra: Record<string, string>, workspaces = '    - packages/*\n') {
        const root = scratchWorkspace('', {
            'pnpm-workspace.yaml': `packages:\n    - apps/*\n    - apps/*/infra\n${workspaces}`,
            ...extra,
        })
        mkdirSync(path.join(root, 'node_modules/@sssb'), { recursive: true })
        symlinkSync(path.join(repoRoot, 'packages/eslint-plugin'), path.join(root, 'node_modules/@sssb/eslint-plugin'))
        symlinkSync(realpathSync(path.join(repoRoot, 'node_modules/eslint')), path.join(root, 'node_modules/eslint'))
        return root
    }
    const checkFencesIn = (root: string, ...args: string[]) =>
        spawnSync(process.execPath, [path.join(repoRoot, 'packages/tools/bin/sssb.js'), 'check-fences', ...args], {
            cwd: root,
            encoding: 'utf8',
        })
    const UNSOURCED =
        /^its build output holds 1 code file\(s\) \(dist\/index\.js\), and the package has no source of its own the fences read/
    const COMMITTED = /^git tracks 1 code file\(s\) \(dist\/index\.js\): build output the package preset does not lint/
    /** Commits everything in the workspace, as an adopter's repository would hold it. */
    const commitAll = (root: string) => {
        const env = {
            ...process.env,
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_AUTHOR_NAME: 'test',
            GIT_AUTHOR_EMAIL: 'test@example.invalid',
            GIT_COMMITTER_NAME: 'test',
            GIT_COMMITTER_EMAIL: 'test@example.invalid',
        }
        for (const args of [
            ['init', '-q'],
            ['add', '-A'],
            ['commit', '-q', '--no-verify', '-m', 'all'],
        ]) {
            const run = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' })
            if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`)
        }
    }

    it('fails a package that ships only a dist/, whose code reads process.env, however its manifest reaches it', async () => {
        for (const manifest of [{ main: './dist/index.js' }, { main: './dist' }, { main: 'dist/index' }, {}]) {
            const root = scratchWorkspace('', {
                'packages/vendored/package.json': JSON.stringify({ name: '@acme/vendored', ...manifest }),
                'packages/vendored/dist/index.js': READS_ENV,
            })
            const problems = await problemsOf(root, 'packages/vendored')
            expect(problems, JSON.stringify(manifest)).toEqual([expect.stringMatching(UNSOURCED)])
            expect(problems[0]).toMatch(/commit its source and build the output from it/)
        }
    })

    it('passes a package built into dist/, out of git, from source the preset fences', async () => {
        const root = scratchWorkspace('', {
            '.gitignore': 'dist/\nnode_modules/\n',
            'packages/built/package.json': JSON.stringify({ name: '@acme/built', main: './dist/index.js' }),
            'packages/built/src/index.ts': 'export const built = 1\n',
            'packages/built/dist/index.js': 'export const built = 1\n',
        })
        expect(await problemsOf(root, 'packages/built')).toEqual([])
        commitAll(root)
        expect(await problemsOf(root, 'packages/built')).toEqual([])
    })

    it('fails a committed dist/, whatever source and build script sit beside it', async () => {
        const root = scratchWorkspace('', {
            'packages/vendored/package.json': JSON.stringify({ name: '@acme/vendored', main: './dist/index.js' }),
            'packages/vendored/src/index.ts': 'export const vendored = 1\n',
            'packages/vendored/scripts/build.mjs': 'export {}\n',
            'packages/vendored/dist/index.js': READS_ENV,
        })
        // Out of git, the source beside it is taken to have built it.
        expect(await problemsOf(root, 'packages/vendored')).toEqual([])
        commitAll(root)
        const problems = await problemsOf(root, 'packages/vendored')
        expect(problems).toEqual([expect.stringMatching(COMMITTED)])
        expect(problems[0]).toMatch(/build it from the package’s fenced source, and keep it out of git/)
    })

    it('reads coverage/ as it reads dist/, and refuses an output directory that is a symbolic link', async () => {
        const root = scratchWorkspace('', {
            'packages/vendored/package.json': JSON.stringify({ name: '@acme/vendored', main: './coverage/index.js' }),
            'packages/vendored/src/index.ts': 'export const vendored = 1\n',
            'packages/vendored/coverage/index.js': READS_ENV,
        })
        commitAll(root)
        expect(await problemsOf(root, 'packages/vendored')).toEqual([
            expect.stringMatching(/^git tracks 1 code file\(s\) \(coverage\/index\.js\)/),
        ])
        const linked = scratchWorkspace('', {
            'packages/linked/package.json': JSON.stringify({ name: '@acme/linked', main: './dist/index.js' }),
            'packages/linked/src/index.ts': 'export const linked = 1\n',
            'vendor-out/index.js': READS_ENV,
        })
        symlinkSync(path.join(linked, 'vendor-out'), path.join(linked, 'packages/linked/dist'))
        expect(await problemsOf(linked, 'packages/linked')).toEqual([
            expect.stringMatching(/^dist\/: a symbolic link, where the package preset lints nothing/),
        ])
    })

    it('counts neither a test, a tool config nor a type declaration as source, nor a dist/ of types as code', async () => {
        const root = scratchWorkspace('', {
            'packages/vendored/package.json': JSON.stringify({ name: '@acme/vendored', types: './index.d.ts' }),
            'packages/vendored/index.d.ts': 'export declare const region: string\n',
            'packages/vendored/vitest.config.ts': 'export default {}\n',
            'packages/vendored/src/index.test.ts': 'export {}\n',
            'packages/vendored/dist/index.js': READS_ENV,
        })
        expect(await problemsOf(root, 'packages/vendored')).toEqual([expect.stringMatching(UNSOURCED)])
        const types = scratchWorkspace('', {
            'packages/types/package.json': JSON.stringify({ name: '@acme/types', types: './dist/index.d.ts' }),
            'packages/types/dist/index.d.ts': 'export declare const region: string\n',
            'packages/types/dist/index.d.mts': 'export declare const region: string\n',
            'packages/types/dist/index.d.cts': 'export declare const region: string\n',
        })
        expect(await problemsOf(types, 'packages/types')).toEqual([])
        // Nor is a .d.mts beside the build its source.
        const declared = scratchWorkspace('', {
            'packages/declared/package.json': JSON.stringify({ name: '@acme/declared', main: './dist/index.js' }),
            'packages/declared/types/index.d.mts': 'export declare const region: string\n',
            'packages/declared/dist/index.js': READS_ENV,
        })
        expect(await problemsOf(declared, 'packages/declared')).toEqual([expect.stringMatching(UNSOURCED)])
    })

    it('fails the committed dist/ through the CLI too, with the package named', () => {
        const root = installedWorkspace({
            'packages/vendored/package.json': JSON.stringify({ name: '@acme/vendored', main: './dist/index.js' }),
            'packages/vendored/dist/index.js': READS_ENV,
        })
        const run = checkFencesIn(root, '--package', 'packages/vendored')
        expect(run.status).toBe(1)
        expect(run.stderr).toMatch(/its build output holds 1 code file\(s\) \(dist\/index\.js\)/)
    })

    it('says in one line how to fence a member outside packages/, instead of a line per file and rule', () => {
        const root = installedWorkspace(
            {
                'tools/scripts/package.json': JSON.stringify({ name: '@acme/scripts', private: true, type: 'module' }),
                'tools/scripts/src/a.ts': 'export const a = 1\n',
                'tools/scripts/src/b.ts': 'export const b = 2\n',
                'tools/scripts/src/c.ts': 'export const c = 3\n',
            },
            '    - packages/*\n    - tools/*\n',
        )
        const run = checkFencesIn(root, '--packages')
        expect(run.status).toBe(1)
        const lines = run.stderr.trim().split('\n')
        expect(lines).toEqual([
            "sssb check-fences: no fence holds in any of tools/scripts's 3 files: the root's eslint.config.mjs does " +
                'not lint it with configs.package, or a later block switches every fence off there. Add ' +
                "`...(await sssb.configs.package({ root: join(import.meta.dirname, 'tools/scripts') }))` to it (after " +
                'nothing that turns the fences off), or, if no app imports it, name "tools/scripts" with that reason ' +
                "in the root package.json's sssb.unfencedPackages.",
        ])
        // The package the root does fence still passes beside it.
        expect(run.stdout).toMatch(/every fence holds in packages\/shared/)
    })

    it('writes the block as JavaScript whatever the directory is named', () => {
        expect(packageBlock("tools/o'brien")).toBe(
            "...(await sssb.configs.package({ root: join(import.meta.dirname, 'tools/o\\'brien') }))",
        )
        for (const dir of ["o'brien", 'a\\b', 'x\ny', 'q"z']) {
            const block = packageBlock(dir)
            const literal = block.slice(block.indexOf('dirname, ') + 'dirname, '.length, block.lastIndexOf(') }))'))
            expect(new Function(`return ${literal}`)(), JSON.stringify(dir)).toBe(dir)
        }
    })
})
