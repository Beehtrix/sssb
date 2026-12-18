import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
    appendFileSync,
    chmodSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appLabels } from '../../packages/tools/src/app.js'
import { TMP_DIR_MARKER_SUFFIX } from '../../packages/tools/src/testing/tmp-dir-marker.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * Pins what the `sssb` CLI (packages/tools/bin/sssb.js, ADR-0014 P4) does, command by command, against tiny
 * workspaces built on disk, run as child processes exactly as a package script or a CI step runs them. The
 * commands that need a real framework or a browser (check-real-env, serve-standalone, e2e-profile) are elsewhere
 * or not here; these are the ones whose contract is a byte on stdout, a file on disk or an exit status.
 */
const SSSB = path.resolve(__dirname, '../../packages/tools/bin/sssb.js')
const ROOT = path.resolve(__dirname, '../..')

type Run = { status: number | null; stdout: string; stderr: string }

function sssb(cwd: string, args: string[], env: Record<string, string> = {}): Run {
    const result = spawnSync(process.execPath, [SSSB, ...args], {
        cwd,
        encoding: 'utf8',
        // GITHUB_OUTPUT and GITHUB_ACTIONS are the CI runner's, never this test's: a warning prints as plain text here.
        env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_ACTIONS: '', ...env },
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function write(file: string, text: string) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
}

/** A workspace root with the given root package.json fields. */
function workspace(prefix: string, rootManifest: Record<string, unknown> = {}) {
    const root = realpathSync(makeTestTmpDir(`sssb-cli-${prefix}-`))
    write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n")
    write(path.join(root, 'package.json'), JSON.stringify({ name: 'ws', private: true, ...rootManifest }))
    return root
}

function app(root: string, dir: string, manifest: Record<string, unknown>) {
    const appDir = path.join(root, dir)
    write(path.join(appDir, 'package.json'), JSON.stringify(manifest))
    return appDir
}

const PORTS = { STARTER_PORT: '3123', SHOWCASE_PORT: '3124', LADLE_PORT: '61234' }

describe('sssb (the dispatcher)', () => {
    const root = workspace('dispatch')

    it('prints usage and exits 1 with no command', () => {
        const result = sssb(root, [])
        expect(result.status).toBe(1)
        expect(result.stdout).toContain('usage: sssb <command>')
        expect(result.stdout).toContain('check-real-env')
    })

    it('prints usage and exits 0 for --help', () => {
        const result = sssb(root, ['--help'])
        expect(result.status).toBe(0)
        expect(result.stdout).toContain('usage: sssb <command>')
    })

    it('names an unknown command and exits 1', () => {
        const result = sssb(root, ['frobnicate'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('unknown command "frobnicate"')
    })

    it('does not treat an Object.prototype name as a command', () => {
        const result = sssb(root, ['constructor'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('unknown command "constructor"')
    })
})

describe('sssb port', () => {
    const root = workspace('port')
    const starter = app(root, 'apps/starter', { name: 'starter', sssb: { port: 'starter' } })
    const bare = app(root, 'apps/bare', { name: 'bare' })

    it('prints the declared service’s port and a newline, and nothing else, even under FORCE_COLOR', () => {
        // Playwright injects FORCE_COLOR=1 into a webServer, and a coloured number breaks `$(sssb port)`.
        const result = sssb(starter, ['port'], { ...PORTS, FORCE_COLOR: '1' })
        expect(result.status).toBe(0)
        expect(result.stdout).toBe('3123\n')
        expect(result.stderr).toBe('')
    })

    it('prints a named service’s port', () => {
        const result = sssb(starter, ['port', 'ladle'], { ...PORTS, FORCE_COLOR: '1' })
        expect(result.stdout).toBe('61234\n')
    })

    it('acts on the app --app names', () => {
        expect(sssb(root, ['port', '--app', 'apps/starter'], PORTS).stdout).toBe('3123\n')
    })

    it('exits 1, showing how to declare one, for an app that declares no service and is given none', () => {
        const result = sssb(bare, ['port'], PORTS)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('"sssb": { "port"')
    })

    it('exits 1 for an unknown service', () => {
        const result = sssb(starter, ['port', 'nonesuch'], PORTS)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('unknown service "nonesuch"')
    })

    it('exits 1 for a declaration that names an unknown service', () => {
        const wrong = app(root, 'apps/wrong', { name: 'wrong', sssb: { port: 'nonesuch' } })
        const result = sssb(wrong, ['port'], PORTS)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('unknown service "nonesuch"')
    })

    it('exits 1 outside a package', () => {
        const result = sssb(path.join(root, 'apps'), ['port', 'ladle'], PORTS)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('is not a package')
    })

    describe('for an app with a port slot of its own', () => {
        const slotRoot = workspace('port-slot')
        const ledger = app(slotRoot, 'apps/ledger', {
            name: 'ledger',
            sssb: { port: { name: 'ledger', default: 3700 } },
        })
        const portal = app(slotRoot, 'apps/portal', {
            name: 'portal',
            sssb: { port: { name: 'portal', default: 3710 } },
        })

        it('prints each app’s own default, and its variable overrides it', () => {
            expect(sssb(ledger, ['port'], PORTS).stdout).toBe('3700\n')
            expect(sssb(portal, ['port'], PORTS).stdout).toBe('3710\n')
            expect(sssb(ledger, ['port'], { ...PORTS, LEDGER_PORT: '3999', FORCE_COLOR: '1' }).stdout).toBe('3999\n')
        })

        it('accepts the app’s own slot by name, and no other app’s', () => {
            expect(sssb(ledger, ['port', 'ledger'], PORTS).stdout).toBe('3700\n')
            expect(sssb(ledger, ['port', 'ladle'], PORTS).stdout).toBe('61234\n')
            const other = sssb(ledger, ['port', 'portal'], PORTS)
            expect(other.status).toBe(1)
            expect(other.stderr).toContain('unknown service "portal" (known: ladle, contractPg, ledger)')
        })

        it('refuses another app’s slot, the one an app copied from the starter would silently use', () => {
            // `sssb port starter` here would print the starter's port while this app's dev server binds its own.
            for (const args of [
                ['port', 'starter'],
                ['port', 'showcase'],
                ['serve-standalone', 'starter'],
            ]) {
                const result = sssb(ledger, args, PORTS)
                expect(result.status, args.join(' ')).toBe(1)
                expect(result.stderr).toContain("another app's port slot")
                expect(result.stdout).toBe('')
            }
            for (const args of [
                ['tick', 'starter'],
                ['dev-tick', 'starter', '--', process.execPath, '-e', '0'],
            ]) {
                const result = sssb(ledger, args, PORTS)
                expect(result.status, args.join(' ')).not.toBe(0)
                expect(result.stderr).toContain("another app's port slot")
            }
        })

        it('exits 1 with the file named for a slot that is not valid', () => {
            const wrong = app(slotRoot, 'apps/wrong', {
                name: 'wrong',
                sssb: { port: { name: 'Wrong', default: 3720 } },
            })
            const result = sssb(wrong, ['port'], PORTS)
            expect(result.status).toBe(1)
            expect(result.stderr).toContain(path.join(wrong, 'package.json'))
            expect(result.stderr).toContain("a port slot's name is lowercase words")
        })

        it('writes the slot’s port to launch.json beside the built-in ones', () => {
            const root = workspace('launch-slot')
            app(root, 'apps/ledger', {
                name: '@x/ledger',
                scripts: { dev: 'next dev' },
                sssb: { port: { name: 'ledger', default: 3700 } },
            })
            app(root, 'apps/web', { name: '@x/web', scripts: { dev: 'next dev' }, sssb: { port: 'starter' } })
            expect(sssb(root, ['launch-json'], PORTS).status).toBe(0)
            expect(JSON.parse(readFileSync(path.join(root, '.claude', 'launch.json'), 'utf8')).configurations).toEqual([
                {
                    name: 'ledger-dev',
                    runtimeExecutable: 'pnpm',
                    runtimeArgs: ['--filter', '@x/ledger', 'dev'],
                    port: 3700,
                },
                { name: 'web-dev', runtimeExecutable: 'pnpm', runtimeArgs: ['--filter', '@x/web', 'dev'], port: 3123 },
            ])
        })
    })
})

describe('sssb launch-json', () => {
    const launchJson = (root: string) => path.join(root, '.claude', 'launch.json')
    const read = (root: string) => JSON.parse(readFileSync(launchJson(root), 'utf8'))

    it('writes one <dir>-dev entry per app with a dev script AND a declared port, and skips the rest', () => {
        const root = workspace('launch')
        app(root, 'apps/web', { name: '@x/web', scripts: { dev: 'next dev' }, sssb: { port: 'showcase' } })
        app(root, 'apps/api', { name: '@x/api', scripts: { dev: 'node .' } }) // no port declaration
        app(root, 'apps/docs', { name: '@x/docs', sssb: { port: 'starter' } }) // no dev script

        const result = sssb(root, ['launch-json'], PORTS)

        expect(result.status).toBe(0)
        expect(read(root)).toEqual({
            version: '0.0.1',
            configurations: [
                { name: 'web-dev', runtimeExecutable: 'pnpm', runtimeArgs: ['--filter', '@x/web', 'dev'], port: 3124 },
            ],
        })
    })

    it('leaves the file untouched on a second run, so `prepare` does not churn mtimes', () => {
        const root = workspace('launch-idem')
        app(root, 'apps/web', { name: 'web', scripts: { dev: 'x' }, sssb: { port: 'showcase' } })
        sssb(root, ['launch-json'], PORTS)
        const past = new Date(Date.now() - 60_000)
        utimesSync(launchJson(root), past, past)
        const before = statSync(launchJson(root)).mtimeMs

        const again = sssb(root, ['launch-json'], PORTS)

        expect(again.status).toBe(0)
        expect(again.stdout).toBe('')
        expect(statSync(launchJson(root)).mtimeMs).toBe(before)
    })

    it('rewrites the file when the port moved', () => {
        const root = workspace('launch-moved')
        app(root, 'apps/web', { name: 'web', scripts: { dev: 'x' }, sssb: { port: 'showcase' } })
        sssb(root, ['launch-json'], PORTS)
        sssb(root, ['launch-json'], { ...PORTS, SHOWCASE_PORT: '3999' })
        expect(read(root).configurations[0].port).toBe(3999)
    })

    it('honours `sssb.apps` in the root package.json', () => {
        const root = workspace('launch-listed', { sssb: { apps: ['services/one'] } })
        app(root, 'services/one', { name: 'one', scripts: { dev: 'x' }, sssb: { port: 'starter' } })
        app(root, 'apps/ignored', { name: 'ignored', scripts: { dev: 'x' }, sssb: { port: 'starter' } })

        sssb(root, ['launch-json'], PORTS)

        expect(read(root).configurations.map((c: { name: string }) => c.name)).toEqual(['one-dev'])
    })

    it('errors when `sssb.apps` names something that is not a package', () => {
        const root = workspace('launch-bad', { sssb: { apps: ['services/missing'] } })
        const result = sssb(root, ['launch-json'], PORTS)
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('names services/missing, which is not a package')
        expect(existsSync(launchJson(root))).toBe(false)
    })
})

describe('sssb guide', () => {
    const STAMP = /^<!-- sssb-guide sha256:[0-9a-f]{64} /

    /** A workspace whose one app installs a fake kit, with or without a guide. */
    function withKit(prefix: string, guide: string | undefined) {
        const root = workspace(prefix)
        const appDir = app(root, 'apps/a', { name: 'a' })
        const kit = path.join(appDir, 'node_modules', '@sssb', 'kit')
        write(
            path.join(kit, 'package.json'),
            JSON.stringify({
                name: '@sssb/kit',
                version: '1.2.3',
                type: 'module',
                exports: {
                    './package.json': './package.json',
                    ...(guide === undefined ? {} : { './guide.md': './guide.md' }),
                },
            }),
        )
        if (guide !== undefined) write(path.join(kit, 'guide.md'), guide)
        return { root, appDir, kit }
    }

    it('writes the guide under a hash stamp, and --check agrees until the kit’s guide changes', () => {
        const { root, appDir, kit } = withKit('guide', '# Rules\n\nKeep to the seam.\n')
        const target = path.join(root, '.claude', 'sssb-guide.md')

        const written = sssb(appDir, ['guide'])
        expect(written.status).toBe(0)
        const text = readFileSync(target, 'utf8')
        expect(text.split('\n')[0]).toMatch(STAMP)
        expect(text.split('\n')[0]).toContain('@sssb/kit 1.2.3')
        expect(text.endsWith('# Rules\n\nKeep to the seam.\n')).toBe(true)
        // A kit that ships no topics stamps the hash of its guide alone, as before topics existed.
        const { createHash } = createRequire(import.meta.url)('node:crypto') as typeof import('node:crypto')
        expect(text.split('\n')[0]).toContain(
            createHash('sha256').update('# Rules\n\nKeep to the seam.\n').digest('hex'),
        )

        expect(sssb(appDir, ['guide', '--check']).status).toBe(0)

        writeFileSync(path.join(kit, 'guide.md'), '# Rules\n\nKeep to the seam, and more.\n')
        const stale = sssb(appDir, ['guide', '--check'])
        expect(stale.status).toBe(1)
        expect(stale.stderr).toContain('different guide')
    })

    // safeinsights/sssb#846: the kit ships topic files beside its guide (`guide/<topic>.md`), copied beside the core.
    it('copies the topics beside the core under one stamp, and --check fails a missing, stale or extra one', () => {
        const { root, appDir, kit } = withKit('guide-topics', '# Core\n')
        write(path.join(kit, 'guide', 'data.md'), '# Data\n')
        write(path.join(kit, 'guide', 'jobs.md'), '# Jobs\n')
        const core = path.join(root, '.claude', 'sssb-guide.md')
        const topic = (name: string) => path.join(root, '.claude', 'sssb-guide', name)

        expect(sssb(appDir, ['guide']).status).toBe(0)
        const stamp = readFileSync(core, 'utf8').split('\n')[0]
        expect(readFileSync(topic('data.md'), 'utf8')).toBe(`${stamp}\n\n# Data\n`)
        expect(readFileSync(topic('jobs.md'), 'utf8').split('\n')[0]).toBe(stamp)
        expect(sssb(appDir, ['guide', '--check']).status).toBe(0)

        // A topic's change makes the whole set stale, the core's stamp included.
        writeFileSync(path.join(kit, 'guide', 'jobs.md'), '# Jobs, more\n')
        expect(sssb(appDir, ['guide', '--check']).status).toBe(1)
        expect(sssb(appDir, ['guide']).status).toBe(0)
        expect(sssb(appDir, ['guide', '--check']).status).toBe(0)

        // A copy whose topic was deleted fails, naming it.
        rmSync(topic('data.md'))
        const missing = sssb(appDir, ['guide', '--check'])
        expect(missing.status).toBe(1)
        expect(missing.stderr).toContain('data.md')

        // A stamped topic the kit does not ship (one a merge brought back, say) fails the check, naming it.
        expect(sssb(appDir, ['guide']).status).toBe(0)
        const current = readFileSync(core, 'utf8').split('\n')[0]
        writeFileSync(topic('old.md'), `${current}\n\n# Old\n`)
        const extra = sssb(appDir, ['guide', '--check'])
        expect(extra.status).toBe(1)
        expect(extra.stderr).toContain('old.md')
        expect(sssb(appDir, ['guide']).status).toBe(0)
        expect(existsSync(topic('old.md'))).toBe(false)

        // A topic the kit stops shipping is taken away on the next copy.
        rmSync(path.join(kit, 'guide', 'data.md'))
        expect(sssb(appDir, ['guide']).status).toBe(0)
        expect(existsSync(topic('data.md'))).toBe(false)
        expect(sssb(appDir, ['guide', '--check']).status).toBe(0)
    })

    it('compares the hash, not the bytes, so a reformatted copy still matches', () => {
        const { root, appDir } = withKit('guide-fmt', '# Rules\n')
        const target = path.join(root, '.claude', 'sssb-guide.md')
        sssb(appDir, ['guide'])
        appendFileSync(target, '\n\n\n')
        expect(sssb(appDir, ['guide', '--check']).status).toBe(0)
    })

    it('fails --check when there is no copy yet', () => {
        const { appDir } = withKit('guide-none', '# Rules\n')
        const result = sssb(appDir, ['guide', '--check'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('missing or carries no stamp')
    })

    it('refuses an --out that is not a .md file, since its topics go in the directory named for it', () => {
        const { root, appDir } = withKit('guide-out-md', '# Rules\n')
        const result = sssb(appDir, ['guide', '--out', path.join(root, 'guide-copy.txt')])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('must name a .md file')
    })

    it('honours --out', () => {
        const { root, appDir } = withKit('guide-out', '# Rules\n')
        const out = path.join(root, 'elsewhere', 'guide-copy.md')
        expect(sssb(appDir, ['guide', '--out', out]).status).toBe(0)
        expect(readFileSync(out, 'utf8')).toMatch(STAMP)
        expect(existsSync(path.join(root, '.claude', 'sssb-guide.md'))).toBe(false)
        expect(sssb(appDir, ['guide', '--check', '--out', out]).status).toBe(0)
    })

    // A generated workspace's root takes no @sssb/kit, and its README and CLAUDE.md run the command there.
    it('from a workspace root that takes no kit, copies the first app’s guide to the root', () => {
        const { root } = withKit('guide-root', '# Rules\n')
        const written = sssb(root, ['guide'])
        expect(written.status).toBe(0)
        expect(written.stdout).toContain("using the guide of apps/a's kit")
        expect(readFileSync(path.join(root, '.claude', 'sssb-guide.md'), 'utf8')).toMatch(STAMP)
        expect(sssb(root, ['guide', '--check']).status).toBe(0)
    })

    it('from a workspace root with no app, refuses and says to pass --app', () => {
        const root = workspace('guide-noapp')
        const result = sssb(root, ['guide'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('has no apps')
        expect(result.stderr).toContain('pass --app')
    })

    // SSSB's own root takes @sssb/kit (the framework is a workspace package there), so it is the app, as before.
    it('from a workspace root that takes a kit of its own, uses the root’s kit, not the first app’s', () => {
        const { root, appDir } = withKit('guide-root-kit', '# The app’s kit\n')
        const rootKit = path.join(root, 'node_modules', '@sssb', 'kit')
        write(
            path.join(rootKit, 'package.json'),
            JSON.stringify({
                name: '@sssb/kit',
                version: '9.9.9',
                type: 'module',
                exports: { './package.json': './package.json', './guide.md': './guide.md' },
            }),
        )
        write(path.join(rootKit, 'guide.md'), '# The root’s kit\n')
        const written = sssb(root, ['guide'])
        expect(written.status).toBe(0)
        expect(written.stdout).not.toContain('using the guide of')
        expect(readFileSync(path.join(root, '.claude', 'sssb-guide.md'), 'utf8')).toContain('# The root’s kit')
        // The app's own kit differs, so a check from the app sees the copy as stale: the root's kit was used.
        expect(sssb(appDir, ['guide', '--check']).status).toBe(1)
    })

    it('exits 1, saying to upgrade the kit, when the installed kit ships no guide', () => {
        const { appDir } = withKit('guide-absent', undefined)
        const result = sssb(appDir, ['guide'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('upgrade @sssb/kit to a release that ships it')
    })

    // The real thing: the starter's installed @sssb/kit publishes `./guide.md` (ADR-0014 P7), so the command finds it
    // through the exports map and copies it byte for byte under the stamp. --out keeps the copy out of the repository.
    it('copies the guide @sssb/kit ships, from the starter, and --check agrees', () => {
        // The tree's own app: `apps/starter` here, or the first app of a fork adopted by the retired `init-app`, which
        // renamed it.
        const apps = readdirSync(path.resolve(__dirname, '../../apps')).filter((app) => app !== 'showcase')
        const starter = path.resolve(__dirname, '../../apps', apps.includes('starter') ? 'starter' : apps[0]!)
        const out = path.join(makeTestTmpDir('sssb-cli-guide-starter-'), 'sssb-guide.md')
        expect(sssb(starter, ['guide', '--out', out]).status).toBe(0)
        const shipped = readFileSync(path.resolve(__dirname, '../../packages/kit/src/guide.md'), 'utf8')
        const copy = readFileSync(out, 'utf8')
        expect(copy.split('\n')[0]).toMatch(STAMP)
        expect(copy.endsWith(`-->\n\n${shipped}`)).toBe(true)
        expect(sssb(starter, ['guide', '--check', '--out', out]).status).toBe(0)
    })
})

describe('sssb ci', () => {
    it('computes the e2e shard matrix, splitting only an app whose Playwright config declares `destructive`', () => {
        const root = workspace('ci')
        app(root, 'apps/alpha', { name: 'alpha' })
        write(
            path.join(root, 'apps/alpha/playwright.config.ts'),
            "export default { projects: [{ name: 'chromium' }, { name: 'destructive' }] }\n",
        )
        app(root, 'apps/beta', { name: 'beta' })
        write(
            path.join(root, 'apps/beta/playwright.config.ts'),
            "export default { projects: [{ name: 'chromium' }] }\n",
        )

        const result = sssb(root, ['ci', 'e2e-shards'])

        expect(result.status).toBe(0)
        const line = result.stdout.split('\n').find((l) => l.startsWith('computed matrix: '))
        expect(line).toBeDefined()
        expect(JSON.parse(line!.slice('computed matrix: '.length))).toEqual([
            {
                name: 'alpha',
                app: 'apps/alpha',
                // every project but the destructive one, resolved when the shard runs (safeinsights/sssb#445)
                project: '!destructive',
                run: "pnpm exec sssb ci e2e --app apps/alpha --project '!destructive'",
            },
            {
                name: 'alpha-destructive',
                app: 'apps/alpha',
                project: 'destructive',
                run: 'pnpm exec sssb ci e2e --app apps/alpha --project destructive',
            },
            { name: 'beta', app: 'apps/beta', run: 'pnpm exec sssb ci e2e --app apps/beta' },
        ])
    })

    // safeinsights/sssb#445: the shard beside a destructive one ran `--project chromium` alone, so any other project
    // the config declared (the starter's `second-factor-required`) ran in no shard once an app split. It now runs every
    // project a bare run runs but the destructive one. `pnpm` here is a stand-in on PATH that plays Playwright's
    // listing through the reporter `sssb ci` hands it (default projects, `--project` flags, dependencies, teardowns; the
    // listing written to SSSB_PLAYWRIGHT_LISTING, with noise on stdout as a config's own logging would leave) and
    // records the run, the reporter's temporary path written as `<reporter>`.
    describe('`ci e2e --project !<name>`: every project but one', () => {
        type Project = { name: string; default?: boolean; dependencies?: string[]; teardown?: string; match?: string[] }
        function fakePnpm(projects: Project[], listExit = 0) {
            const bin = makeTestTmpDir('sssb-cli-fake-pnpm-')
            const log = path.join(bin, 'calls.log')
            const script = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args.map((a) => (a.startsWith('--reporter=') && a.endsWith('.cjs') ? '--reporter=<reporter>' : a))) + '\\n')
if (!args.includes('--list')) process.exit(0)
const projects = ${JSON.stringify(projects)}
const wanted = args.filter((a) => a.startsWith('--project=')).map((a) => a.slice('--project='.length))
// a flag selects every project it matches (\`match\` stands in for Playwright's case-insensitive, globbing match)
let picked = wanted.length === 0
    ? projects.filter((p) => p.default !== false)
    : projects.filter((p) => wanted.some((w) => w === p.name || (p.match ?? []).includes(w)))
const seen = new Set()
const byName = (n) => projects.find((q) => q.name === n)
const add = (p) => { if (!p || seen.has(p.name)) return; seen.add(p.name); for (const d of p.dependencies ?? []) add(byName(d)); if (p.teardown) add(byName(p.teardown)) }
picked.forEach(add)
const listing = {
    projects: projects.map((p) => ({ name: p.name, dependencies: p.dependencies ?? [], teardown: p.teardown ?? null })),
    reached: [...seen],
}
process.stdout.write('[dotenv] injecting env from .env\\n')
if (process.env.SSSB_PLAYWRIGHT_LISTING) fs.writeFileSync(process.env.SSSB_PLAYWRIGHT_LISTING, JSON.stringify(listing))
process.exit(${listExit})
`
            write(path.join(bin, 'pnpm'), script)
            chmodSync(path.join(bin, 'pnpm'), 0o755)
            const calls = () =>
                readFileSync(log, 'utf8')
                    .trim()
                    .split('\n')
                    .map((line) => JSON.parse(line) as string[])
            return { env: { PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` }, calls }
        }
        const appWith = () => {
            const root = workspace('ci-all-but')
            return app(root, 'apps/alpha', { name: 'alpha' })
        }
        const LIST = ['exec', 'playwright', 'test', '--list', '--reporter=<reporter>']
        const run = (dir: string, env: Record<string, string>) =>
            sssb(dir, ['ci', 'e2e', '--app', dir, '--project', '!destructive'], env)

        it('runs a third project beside chromium, and leaves the destructive one to its own shard', () => {
            const dir = appWith()
            const pnpm = fakePnpm([
                { name: 'chromium' },
                { name: 'second-factor-required' },
                { name: 'destructive', dependencies: ['chromium'] },
            ])
            const result = run(dir, pnpm.env)
            expect(result.status, result.stderr).toBe(0)
            const flags = ['--project=chromium', '--project=second-factor-required']
            expect(pnpm.calls()).toEqual([LIST, [...LIST, ...flags], ['exec', 'playwright', 'test', ...flags]])
        })

        it('leaves out a project a bare run leaves out (`default: false`), as an app that does not split does', () => {
            const dir = appWith()
            const pnpm = fakePnpm([{ name: 'chromium' }, { name: 'slow', default: false }, { name: 'destructive' }])
            const result = run(dir, pnpm.env)
            expect(result.status, result.stderr).toBe(0)
            expect(pnpm.calls().at(-1)).toEqual(['exec', 'playwright', 'test', '--project=chromium'])
        })

        it('leaves a teardown to the project that names it, and names one whose owner the run does not reach', () => {
            const dir = appWith()
            const pnpm = fakePnpm([
                { name: 'chromium', teardown: 'clean-up' },
                { name: 'clean-up' },
                { name: 'opt', default: false, teardown: 'opt-td' },
                { name: 'opt-td' },
                { name: 'destructive', dependencies: ['chromium'] },
            ])
            const result = run(dir, pnpm.env)
            expect(result.status, result.stderr).toBe(0)
            expect(pnpm.calls().at(-1)).toEqual([
                'exec',
                'playwright',
                'test',
                '--project=chromium',
                '--project=opt-td',
            ])
        })

        it.each<[string, Project[], RegExp]>([
            ['no destructive project', [{ name: 'chromium' }], /has no Playwright project named destructive/],
            [
                'nothing else a bare run runs',
                [{ name: 'chromium', default: false }, { name: 'destructive' }],
                /has no Playwright project but destructive that a bare `playwright test` runs/,
            ],
            [
                'a teardown the destructive project declares, which its --no-deps shard would drop',
                [
                    { name: 'chromium' },
                    { name: 'wipe' },
                    { name: 'destructive', dependencies: ['chromium'], teardown: 'wipe' },
                ],
                /destructive project declares a teardown \(wipe\), which no shard can run after it/,
            ],
            [
                'a project with no name',
                [{ name: 'chromium' }, { name: '' }, { name: 'destructive' }],
                /a Playwright project with no name/,
            ],
            [
                'a project that depends on the destructive one',
                [{ name: 'chromium' }, { name: 'after', dependencies: ['destructive'] }, { name: 'destructive' }],
                /--project=chromium --project=after would also run destructive's tests/,
            ],
            [
                'a name that also matches it (case, or a `*`)',
                [{ name: 'chromium' }, { name: 'Destructive' }, { name: 'destructive', match: ['Destructive'] }],
                /would also run destructive's tests/,
            ],
        ])('fails rather than run a shard that leaves something out or races: %s', (_case, projects, reason) => {
            const dir = appWith()
            const pnpm = fakePnpm(projects)
            const result = run(dir, pnpm.env)
            expect(result.status).not.toBe(0)
            expect(result.stderr).toMatch(reason)
            // nothing but listings ran
            expect(pnpm.calls().every((call) => call.includes('--list'))).toBe(true)
        })

        it('fails when Playwright cannot list the projects', () => {
            const dir = appWith()
            const pnpm = fakePnpm([{ name: 'chromium' }, { name: 'destructive' }], 1)
            const result = run(dir, pnpm.env)
            expect(result.status).not.toBe(0)
            expect(result.stderr).toMatch(/Playwright could not list .*'s projects \(exit 1\)/)
        })

        // The listing's reporter, run by the workspace's own Playwright rather than the stand-in: `pnpm` here passes a
        // listing to Playwright's CLI and records the run.
        it("reads a real Playwright's projects through its reporter", () => {
            const playwright = path.dirname(
                createRequire(path.join(ROOT, 'apps/starter/package.json')).resolve('@playwright/test/package.json'),
            )
            const dir = appWith()
            mkdirSync(path.join(dir, 'node_modules/@playwright'), { recursive: true })
            symlinkSync(playwright, path.join(dir, 'node_modules/@playwright/test'))
            const spec = (name: string) =>
                write(
                    path.join(dir, 't', `${name}.spec.cjs`),
                    `require('@playwright/test').test('${name}', () => {})\n`,
                )
            for (const name of ['main', 'extra', 'clean', 'opt', 'opt-td', 'wipe', 'destructive']) spec(name)
            const config = (destructive: string) =>
                write(
                    path.join(dir, 'playwright.config.cjs'),
                    [
                        "console.log('noise from the config')",
                        'module.exports = {',
                        "    testDir: './t',",
                        '    projects: [',
                        "        { name: 'chromium', testMatch: /main\\.spec/, teardown: 'clean-up' },",
                        "        { name: 'clean-up', testMatch: /clean\\.spec/ },",
                        "        { name: 'extra', testMatch: /extra\\.spec/ },",
                        "        { name: 'opt', testMatch: /opt\\.spec/, default: false, teardown: 'opt-td' },",
                        "        { name: 'opt-td', testMatch: /opt-td\\.spec/ },",
                        "        { name: 'wipe', testMatch: /wipe\\.spec/ },",
                        `        { name: 'destructive', testMatch: /destructive\\.spec/, ${destructive} },`,
                        '    ],',
                        '}',
                    ].join('\n'),
                )
            const bin = makeTestTmpDir('sssb-cli-real-pnpm-')
            const log = path.join(bin, 'calls.log')
            write(
                path.join(bin, 'pnpm'),
                `#!/usr/bin/env node
const args = process.argv.slice(2)
if (!args.includes('--list')) {
    require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
    process.exit(0)
}
const run = require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(path.join(playwright, 'cli.js'))}, ...args.slice(2)], { stdio: 'inherit' })
process.exit(run.status ?? 1)
`,
            )
            chmodSync(path.join(bin, 'pnpm'), 0o755)
            const env = { PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` }

            config("dependencies: ['chromium']")
            const result = run(dir, env)
            expect(result.status, result.stderr).toBe(0)
            expect(readFileSync(log, 'utf8')).toBe(
                `${JSON.stringify(['exec', 'playwright', 'test', '--project=chromium', '--project=extra', '--project=opt-td', '--project=wipe'])}\n`,
            )

            config("dependencies: ['chromium'], teardown: 'wipe'")
            const refused = run(dir, env)
            expect(refused.status).not.toBe(0)
            expect(refused.stderr).toMatch(/declares a teardown \(wipe\)/)
        }, 120_000)

        it('still runs the destructive shard as one worker with no dependencies', () => {
            const dir = appWith()
            const pnpm = fakePnpm([])
            const result = sssb(dir, ['ci', 'e2e', '--app', dir, '--project', 'destructive'], pnpm.env)
            expect(result.status, result.stderr).toBe(0)
            expect(pnpm.calls()).toEqual([
                ['exec', 'playwright', 'test', '--project=destructive', '--workers=1', '--no-deps'],
            ])
        })
    })

    it('appends `matrix=<json>` to $GITHUB_OUTPUT when it is set', () => {
        const root = workspace('ci-output')
        app(root, 'apps/alpha', { name: 'alpha' })
        write(path.join(root, 'apps/alpha/playwright.config.ts'), 'export default {}\n')
        const output = path.join(root, 'github-output')
        writeFileSync(output, 'earlier=1\n')

        const result = sssb(root, ['ci', 'e2e-shards'], { GITHUB_OUTPUT: output })

        expect(result.status).toBe(0)
        const matrix = JSON.stringify([
            { name: 'alpha', app: 'apps/alpha', run: 'pnpm exec sssb ci e2e --app apps/alpha' },
        ])
        expect(readFileSync(output, 'utf8')).toBe(`earlier=1\nmatrix=${matrix}\n`)
    })

    it('fails, naming the app, when an app has no Playwright config, rather than leaving it out of the matrix', () => {
        const root = workspace('ci-no-config')
        app(root, 'apps/alpha', { name: 'alpha' })
        write(path.join(root, 'apps/alpha/playwright.config.ts'), 'export default {}\n')
        app(root, 'apps/gamma', { name: 'gamma' })
        const result = sssb(root, ['ci', 'e2e-shards'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('apps/gamma has no Playwright config')
    })

    it('fails when the workspace has no apps, rather than writing an empty matrix', () => {
        const result = sssb(workspace('ci-no-apps'), ['ci', 'e2e-shards'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('the workspace has no apps')
    })

    it.each([['../outside'], ['/abs/apps/web']])('refuses %s in `sssb.apps`, as `--apps` does', (dir) => {
        const root = workspace('ci-sssb-apps-out', { sssb: { apps: [dir] } })
        const result = sssb(root, ['ci', 'matrix'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('each app is a directory inside the workspace')
    })

    it('exits 1 for an unknown job', () => {
        const result = sssb(workspace('ci-unknown'), ['ci', 'deploy'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('usage: sssb ci')
    })
})

// The jobs the reusable workflow (.github/workflows/app-checks.yml, ADR-0014 P10) runs. Each must FAIL when it has
// nothing to run: a check that ran nothing would report green with every required check passing.
describe('sssb ci, the reusable workflow’s jobs', () => {
    /** A workspace whose root scripts append their name to `ran`, and exit with the given status. */
    function scripted(prefix: string, scripts: Record<string, number>) {
        const root = workspace(prefix)
        const ran = path.join(root, 'ran')
        const manifest = {
            name: 'ws',
            private: true,
            scripts: Object.fromEntries(
                Object.entries(scripts).map(([name, status]) => [
                    name,
                    // Each run records its script's name and the arguments it was given, as one line.
                    `node record.cjs ${name} ${status}`,
                ]),
            ),
        }
        write(path.join(root, 'package.json'), JSON.stringify(manifest))
        write(
            path.join(root, 'record.cjs'),
            'const [name, status, ...args] = process.argv.slice(2)\n' +
                "require('fs').appendFileSync('ran', [name, ...args].join(' ') + '\\n')\n" +
                'process.exit(Number(status))\n',
        )
        return { root, ran: () => (existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n') : []) }
    }

    it('`matrix` writes the e2e shards and the static-demo apps, and `--apps` narrows both', () => {
        const root = workspace('ci-matrix')
        for (const name of ['alpha', 'beta']) {
            app(root, `apps/${name}`, { name, scripts: { 'build:demo-static': 'vite build' } })
            write(path.join(root, `apps/${name}/playwright.config.ts`), 'export default {}\n')
        }
        const output = path.join(root, 'github-output')
        writeFileSync(output, '')

        expect(sssb(root, ['ci', 'matrix'], { GITHUB_OUTPUT: output }).status).toBe(0)
        const lines = readFileSync(output, 'utf8').trim().split('\n')
        expect(lines.map((line) => line.split('=')[0])).toEqual(['e2e', 'demo-static'])
        expect(JSON.parse(lines[1]!.slice('demo-static='.length))).toEqual([
            { name: 'alpha', app: 'apps/alpha' },
            { name: 'beta', app: 'apps/beta' },
        ])

        writeFileSync(output, '')
        expect(sssb(root, ['ci', 'matrix', '--apps', 'apps/beta'], { GITHUB_OUTPUT: output }).status).toBe(0)
        const narrowed = readFileSync(output, 'utf8').trim().split('\n')
        expect(JSON.parse(narrowed[0]!.slice('e2e='.length)).map((s: { app: string }) => s.app)).toEqual(['apps/beta'])
    })

    it('`matrix` fails when ANY app it covers lacks a Playwright config or a static demo, naming the app', () => {
        const root = workspace('ci-matrix-each')
        app(root, 'apps/alpha', { name: 'alpha', scripts: { 'build:demo-static': 'vite build' } })
        write(path.join(root, 'apps/alpha/playwright.config.ts'), 'export default {}\n')
        app(root, 'apps/beta', { name: 'beta', scripts: { 'build:demo-static': 'vite build' } })
        const noE2e = sssb(root, ['ci', 'matrix'])
        expect(noE2e.status).toBe(1)
        expect(noE2e.stderr).toContain('apps/beta has no Playwright config')

        // Playwright's CommonJS config names count.
        write(path.join(root, 'apps/beta/playwright.config.cjs'), 'module.exports = {}\n')
        expect(sssb(root, ['ci', 'matrix']).status).toBe(0)

        app(root, 'apps/gamma', { name: 'gamma' })
        write(path.join(root, 'apps/gamma/playwright.config.ts'), 'export default {}\n')
        const noDemo = sssb(root, ['ci', 'matrix'])
        expect(noDemo.status).toBe(1)
        expect(noDemo.stderr).toContain('apps/gamma has no build:demo-static script')
    })

    it('`--apps` names each app once, however it is spelled, and warns about a workspace app it leaves out', () => {
        const root = workspace('ci-apps-normal')
        for (const name of ['alpha', 'beta']) {
            app(root, `apps/${name}`, { name, scripts: { 'build:demo-static': 'vite build' } })
            write(path.join(root, `apps/${name}/playwright.config.ts`), 'export default {}\n')
        }
        const result = sssb(root, ['ci', 'matrix', '--apps', './apps/alpha/ apps/alpha apps//alpha'])
        expect(result.status).toBe(0)
        const demos = /^static demos: (.*)$/m.exec(result.stdout)?.[1]
        expect(JSON.parse(demos ?? '[]')).toEqual([{ name: 'alpha', app: 'apps/alpha' }])
        expect(result.stdout).toContain('WARNING: --apps leaves out apps/beta')
    })

    it.each([
        ['an absolute path', '/etc'],
        ['a path out of the workspace', '../elsewhere'],
        ['a directory that is not a package', 'apps/missing'],
    ])('`--apps` refuses %s', (_case, listed) => {
        const root = workspace('ci-apps')
        app(root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(root, ['ci', 'matrix', '--apps', listed])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(`--apps names ${listed}`)
    })

    // The job's status is the first failure's, so lint's 7 shows its failure counted even though check-fences, which
    // this tiny app cannot pass, fails later too.
    it('`lint-typecheck-unit` runs every step even after one fails, and fails with the first failure', () => {
        const { root, ran } = scripted('ci-ltu', { lint: 7, typecheck: 0, 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(root, ['ci', 'lint-typecheck-unit'])
        expect(result.status).toBe(7)
        expect(ran()).toEqual(['lint', 'typecheck', 'test:unit'])
    })

    it('`lint-typecheck-unit` runs the coverage run instead of the unit run when the workspace defines it', () => {
        const { root, ran } = scripted('ci-ltu-coverage', { lint: 0, typecheck: 0, 'test:unit': 0, 'test:coverage': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        sssb(root, ['ci', 'lint-typecheck-unit'])
        expect(ran()).toEqual(['lint', 'typecheck', 'test:coverage'])
    })

    // Every root script green: what is left is check-fences, which this tiny app cannot pass (it installs no plugin),
    // so the job's failure shows check-fences ran in each app.
    it('`lint-typecheck-unit` runs sssb check-fences in each app, the second even when the first cannot be checked', () => {
        const { root } = scripted('ci-ltu-fences', { lint: 0, typecheck: 0, 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        app(root, 'apps/beta', { name: 'beta' })
        const result = sssb(root, ['ci', 'lint-typecheck-unit'])
        expect(result.status).toBe(1)
        for (const name of ['alpha', 'beta']) {
            expect(result.stderr).toMatch(new RegExp(`apps/${name} does not resolve @sssb/eslint-plugin`))
        }
    })

    // This tiny workspace installs no kit, so every check fails; what is pinned is that each one ran, in order:
    // check-fences in each app, ONE doctor run (it checks the whole workspace) for the first app, then check-e2e in
    // each app.
    it('`lint-typecheck-unit` then runs sssb check-fences over the packages, doctor once and check-e2e in each app', () => {
        const { root } = scripted('ci-ltu-doctor', { lint: 0, typecheck: 0, 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        app(root, 'apps/beta', { name: 'beta' })
        const result = sssb(root, ['ci', 'lint-typecheck-unit'])
        expect(result.status).toBe(1)
        const ran = [...result.stdout.matchAll(/^\$ \(.*\) sssb (.*)$/gm)].map((match) => match[1])
        expect(ran).toEqual([
            'check-fences --app apps/alpha',
            'check-fences --app apps/beta',
            'check-fences --packages',
            'doctor --app apps/alpha',
            'check-e2e --app apps/alpha',
            'check-e2e --app apps/beta',
        ])
    })

    it.each([
        ['lint-typecheck-unit', { typecheck: 0, 'test:unit': 0 }, '`lint`'],
        ['lint-typecheck-unit', { lint: 0, typecheck: 0 }, '`test:coverage` or `test:unit`'],
        ['contract', { lint: 0 }, '`test:contract`'],
    ])('`%s` fails when the root has no script for it, rather than passing empty', (job, scripts, missing) => {
        const { root, ran } = scripted(`ci-missing-${job}`, scripts)
        app(root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(root, ['ci', job])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(`has no ${missing} script`)
        expect(ran()).toEqual([])
    })

    it('`contract` runs the root `test:contract` and passes its status on', () => {
        const { root, ran } = scripted('ci-contract', { 'test:contract': 3 })
        expect(sssb(root, ['ci', 'contract']).status).toBe(3)
        expect(ran()).toEqual(['test:contract'])
    })

    it('`sssb.apps` is read as `--apps` is: normalised, each app once, and an apps/<name> it leaves out is named', () => {
        const root = workspace('ci-sssb-apps', { sssb: { apps: ['./apps/alpha/', 'apps/alpha'] } })
        for (const name of ['alpha', 'beta']) {
            app(root, `apps/${name}`, { name, scripts: { 'build:demo-static': 'vite build' } })
            write(path.join(root, `apps/${name}/playwright.config.ts`), 'export default {}\n')
        }
        const result = sssb(root, ['ci', 'matrix'])
        expect(result.status).toBe(0)
        expect(JSON.parse(/^static demos: (.*)$/m.exec(result.stdout)?.[1] ?? '[]')).toEqual([
            { name: 'alpha', app: 'apps/alpha' },
        ])
        expect(result.stdout).toContain('WARNING: `sssb.apps` in the root package.json leaves out apps/beta')
    })

    it('`synth` fails when a package the selector matches has no synth script, naming it', () => {
        const root = workspace('ci-synth-each')
        write(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - 'apps/*/infra'\n")
        app(root, 'apps/alpha/infra', { name: 'alpha-infra', scripts: { synth: 'node -e 0' } })
        app(root, 'apps/beta/infra', { name: 'beta-infra', scripts: { 'cdk-synth': 'node -e 0' } })
        const result = sssb(root, ['ci', 'synth', '--filter', './apps/*/infra'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('apps/beta/infra has no synth script')
    })

    it('`synth` needs a filter', () => {
        const result = sssb(workspace('ci-synth'), ['ci', 'synth'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('usage: sssb ci synth --filter <selector>')
    })

    // The checks a run made, from the lines `inProcess` prints.
    const checksRan = (stdout: string) => [...stdout.matchAll(/^\$ \(.*\) sssb (\S+)/gm)].map((match) => match[1])

    // The lint-typecheck half of a split job: no unit run, so a workspace need not define one, and every check.
    it('`lint-typecheck-unit --only lint-typecheck` runs lint, typecheck and the checks, and no unit tests', () => {
        const { root, ran } = scripted('ci-only-lt', { lint: 0, typecheck: 3 })
        app(root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'lint-typecheck'])
        expect(result.status).toBe(3)
        expect(ran()).toEqual(['lint', 'typecheck'])
        // check-fences in each app, then over the workspace's own packages.
        expect(checksRan(result.stdout)).toEqual(['check-fences', 'check-fences', 'doctor', 'check-e2e'])
    })

    // The unit half: the unit run alone, its status the job's, with no lint or typecheck script needed and no check.
    it('`lint-typecheck-unit --only unit` runs the unit tests alone, and passes their status on', () => {
        const { root, ran } = scripted('ci-only-unit', { 'test:unit': 4, 'test:coverage': 5 })
        app(root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit'])
        expect(result.status).toBe(5)
        expect(ran()).toEqual(['test:coverage'])
        expect(checksRan(result.stdout)).toEqual([])
    })

    // An empty value is the option left out, as a workflow passes an input it left empty: the whole job.
    it('`lint-typecheck-unit --only ""` runs the whole job', () => {
        const { root, ran } = scripted('ci-only-empty', { lint: 0, typecheck: 0, 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        sssb(root, ['ci', 'lint-typecheck-unit', '--only', ''])
        expect(ran()).toEqual(['lint', 'typecheck', 'test:unit'])
    })

    // A shard of more than one adds the shard and the blob report merge-unit reads, beside the reporters a run without
    // `--reporter` has, github-actions only on GitHub Actions; a shard of one is the whole run, with nothing added.
    it('`--only unit --shard <i>/<n>` runs the i-th Vitest shard and writes its blob report', () => {
        const { root, ran } = scripted('ci-shard', { 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        expect(sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--shard', '2/3']).status).toBe(0)
        expect(
            sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--shard', '1/2'], { GITHUB_ACTIONS: 'true' })
                .status,
        ).toBe(0)
        expect(sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--shard', '1/1']).status).toBe(0)
        const blob = (i: number, n: number) =>
            `--outputFile=${path.join(root, '.vitest-reports', `blob-${i}-${n}.json`)} --no-coverage.thresholds`
        expect(ran()).toEqual([
            `test:unit --shard=2/3 --reporter=default --reporter=blob ${blob(2, 3)}`,
            `test:unit --shard=1/2 --reporter=default --reporter=github-actions --reporter=blob ${blob(1, 2)}`,
            'test:unit',
        ])
    })

    // `--no-coverage` runs the unit run where the coverage run would have run, sharded or not, and needs it to exist.
    it('`--no-coverage` runs `test:unit` rather than `test:coverage`, and fails without it', () => {
        const { root, ran } = scripted('ci-no-coverage', { lint: 0, typecheck: 0, 'test:unit': 0, 'test:coverage': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--no-coverage'])
        sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--shard', '1/2', '--no-coverage'])
        sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit'])
        expect(ran()).toEqual([
            'test:unit',
            `test:unit --shard=1/2 --reporter=default --reporter=blob --outputFile=${path.join(root, '.vitest-reports/blob-1-2.json')} --no-coverage.thresholds`,
            'test:coverage',
        ])

        const only = scripted('ci-no-coverage-missing', { 'test:coverage': 0 })
        app(only.root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(only.root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--no-coverage'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('has no `test:unit` script')
        expect(only.ran()).toEqual([])
    })

    it('`--only unit --shard` clears a stale report of its own shard before it runs, and leaves the others', () => {
        const { root } = scripted('ci-shard-stale', { 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        write(path.join(root, '.vitest-reports/blob-1-2.json'), '{}')
        write(path.join(root, '.vitest-reports/blob-2-2.json'), '{}')
        sssb(root, ['ci', 'lint-typecheck-unit', '--only', 'unit', '--shard', '1/2'])
        expect(readdirSync(path.join(root, '.vitest-reports'))).toEqual(['blob-2-2.json'])
    })

    it.each([
        [['--shard', '1/2'], 'needs --only unit'],
        [['--only', 'lint-typecheck', '--shard', '1/2'], 'needs --only unit'],
        [['--only', 'tests'], '--only is lint-typecheck or unit'],
        [['--only', 'unit', '--shard', '0/2'], 'names no shard'],
        [['--only', 'unit', '--shard', '3/2'], 'names no shard'],
        [['--only', 'unit', '--shard', '1/9'], 'from 1 to 8'],
        [['--only', 'unit', '--shard', '1/0'], 'from 1 to 8'],
        [['--only', 'unit', '--shard', '2'], 'takes <i>/<n>'],
        [['--only', 'unit', '--shard', '1.5/2'], 'names no shard'],
    ])('`lint-typecheck-unit %j` is refused before anything runs', (args, message) => {
        const { root, ran } = scripted(`ci-refuse`, { lint: 0, typecheck: 0, 'test:unit': 0 })
        app(root, 'apps/alpha', { name: 'alpha' })
        const result = sssb(root, ['ci', 'lint-typecheck-unit', ...args])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(message)
        expect(ran()).toEqual([])
    })

    // A Vitest of the workspace's own that records how it was called, for merge-unit, which runs `pnpm exec vitest`.
    function withVitest(prefix: string, scripts: Record<string, number>) {
        const { root } = scripted(prefix, scripts)
        const bin = path.join(root, 'node_modules/.bin/vitest')
        write(bin, `#!/bin/sh\necho "$@" >> "${path.join(root, 'vitest-ran')}"\n`)
        chmodSync(bin, 0o755)
        const called = () =>
            existsSync(path.join(root, 'vitest-ran'))
                ? readFileSync(path.join(root, 'vitest-ran'), 'utf8').trim().split('\n')
                : []
        return { root, called }
    }
    const reports = (root: string, ...files: string[]) => {
        for (const file of files) write(path.join(root, '.vitest-reports', file), '{}')
    }

    it('`merge-unit` merges exactly the shards’ reports, with the coverage the coverage run collected', () => {
        const unit = withVitest('ci-merge', { 'test:unit': 0 })
        reports(unit.root, 'blob-1-2.json', 'blob-2-2.json')
        expect(sssb(unit.root, ['ci', 'merge-unit', '--shards', '2']).status).toBe(0)
        expect(unit.called()).toEqual(['--merge-reports .vitest-reports'])

        const coverage = withVitest('ci-merge-coverage', { 'test:unit': 0, 'test:coverage': 0 })
        reports(coverage.root, 'blob-1-3.json', 'blob-2-3.json', 'blob-3-3.json')
        expect(sssb(coverage.root, ['ci', 'merge-unit', '--shards', '3']).status).toBe(0)
        expect(coverage.called()).toEqual(['--merge-reports .vitest-reports --coverage'])

        // Shards that ran without coverage carry none to merge.
        const without = withVitest('ci-merge-no-coverage', { 'test:unit': 0, 'test:coverage': 0 })
        reports(without.root, 'blob-1-2.json', 'blob-2-2.json')
        expect(sssb(without.root, ['ci', 'merge-unit', '--shards', '2', '--no-coverage']).status).toBe(0)
        expect(without.called()).toEqual(['--merge-reports .vitest-reports'])
    })

    it.each([
        [['blob-1-2.json'], 'missing blob-2-2.json'],
        [[], 'missing blob-1-2.json, blob-2-2.json'],
        [['blob-1-2.json', 'blob-2-2.json', 'blob-1-3.json'], 'also holds blob-1-3.json'],
    ])('`merge-unit --shards 2` fails, and merges nothing, when the reports are %j', (files, message) => {
        const { root, called } = withVitest('ci-merge-missing', { 'test:unit': 0 })
        reports(root, ...files)
        const result = sssb(root, ['ci', 'merge-unit', '--shards', '2'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(message)
        expect(called()).toEqual([])
    })

    it.each([[[]], [['--shards', '1']], [['--shards', '9']], [['--shards', 'two']], [['--shards', '2', 'extra']]])(
        '`merge-unit %j` is refused',
        (args) => {
            const { root, called } = withVitest('ci-merge-usage', { 'test:unit': 0 })
            expect(sssb(root, ['ci', 'merge-unit', ...args]).status).toBe(1)
            expect(called()).toEqual([])
        },
    )
})

describe('sssb check-tmpdir-leak', () => {
    const cwd = workspace('leak')
    const node = (script: string) => ['check-tmpdir-leak', process.execPath, '-e', script]
    const PRINT_TMP = "console.log('TMP=' + process.env.TMPDIR)"
    const tmpOf = (run: Run) => /^TMP=(.+)$/m.exec(run.stdout)![1]!

    it('passes a clean run and removes the private run directory', () => {
        const result = sssb(cwd, node(PRINT_TMP))
        expect(result.status).toBe(0)
        expect(result.stdout).toContain('0 unremoved test temp dir(s)')
        expect(existsSync(tmpOf(result))).toBe(false)
    })

    it('fails a run that leaves a marker behind, names it, and still removes the run directory', () => {
        const script = `${PRINT_TMP}; require('fs').writeFileSync(process.env.TMPDIR + '/leaked-dir${TMP_DIR_MARKER_SUFFIX}', '')`
        const result = sssb(cwd, node(script))
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(`leaked-dir${TMP_DIR_MARKER_SUFFIX}`)
        expect(existsSync(tmpOf(result))).toBe(false)
    })

    it('ignores a leftover that carries no marker', () => {
        const script = `require('fs').writeFileSync(process.env.TMPDIR + '/unmarked', '')`
        expect(sssb(cwd, node(script)).status).toBe(0)
    })

    it('passes a failing child’s status through, without a leak verdict, and cleans up', () => {
        const result = sssb(cwd, node(`${PRINT_TMP}; process.exit(7)`))
        expect(result.status).toBe(7)
        expect(existsSync(tmpOf(result))).toBe(false)
    })

    it('exits 1 for a command that cannot be run', () => {
        const result = sssb(cwd, ['check-tmpdir-leak', 'sssb-no-such-command-anywhere'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('could not run')
    })

    it('needs a command', () => {
        const result = sssb(cwd, ['check-tmpdir-leak'])
        expect(result.status).toBe(1)
        expect(result.stderr).toContain('usage: sssb check-tmpdir-leak')
    })
})

describe('appLabels', () => {
    it('names each app by its directory, the path with dashes when two share a name, and `.` by the root', () => {
        const root = path.join('/ws', 'my-repo')
        expect([...appLabels(root, ['apps/showcase', 'apps/starter'])]).toEqual([
            ['apps/showcase', 'showcase'],
            ['apps/starter', 'starter'],
        ])
        expect([...appLabels(root, ['apps/web', 'services/web', 'apps/api'])]).toEqual([
            ['apps/web', 'apps-web'],
            ['services/web', 'services-web'],
            ['apps/api', 'api'],
        ])
        expect([...appLabels(root, ['.'])]).toEqual([['.', 'my-repo']])
    })

    it('keeps every label unique when two spellings of a path meet', () => {
        const root = path.join('/ws', 'my-repo')
        for (const apps of [
            ['services/web', 'other/web', 'services-web'],
            ['a/x/web', 'a-x/web'],
            ['apps/web', './apps/web'],
        ]) {
            const labels = appLabels(root, apps)
            expect(new Set(labels.values()).size).toBe(apps.length)
        }
        expect([...appLabels(root, ['services/web', 'other/web', 'services-web']).values()]).toEqual([
            'services-web',
            'other-web',
            'services-web-2',
        ])
        expect([...appLabels(root, ['a/x/web', 'a-x/web']).values()]).toEqual(['a-x-web', 'a-x-web-2'])
        expect([...appLabels(root, ['apps/web', './apps/web']).values()]).toEqual(['apps-web', 'apps-web-2'])
    })

    it('keeps `ci e2e-shards` names unique when an app labelled `x-destructive` sits beside a splitting app `x`', () => {
        const root = workspace('labels-destructive', { sssb: { apps: ['apps/x', 'apps/x-destructive'] } })
        app(root, 'apps/x', { name: 'x' })
        write(
            path.join(root, 'apps/x/playwright.config.ts'),
            "export default { projects: [{ name: 'chromium' }, { name: 'destructive' }] }\n",
        )
        app(root, 'apps/x-destructive', { name: 'x-destructive' })
        write(path.join(root, 'apps/x-destructive/playwright.config.ts'), 'export default {}\n')
        const result = sssb(root, ['ci', 'e2e-shards'])
        expect(result.status).toBe(0)
        const line = result.stdout.split('\n').find((l) => l.startsWith('computed matrix: '))!
        const names = JSON.parse(line.slice('computed matrix: '.length)).map((shard: { name: string }) => shard.name)
        expect(names).toHaveLength(3)
        expect(new Set(names).size).toBe(3)
        expect(names).toEqual(['x', 'x-destructive', 'x-destructive-2'])
    })

    it('gives `ci e2e-shards` unique names for two apps that share a basename', () => {
        const root = workspace('labels', { sssb: { apps: ['apps/web', 'services/web'] } })
        for (const dir of ['apps/web', 'services/web']) {
            app(root, dir, { name: dir.replace('/', '-') })
            write(path.join(root, dir, 'playwright.config.ts'), 'export default {}\n')
        }
        const result = sssb(root, ['ci', 'e2e-shards'])
        expect(result.status).toBe(0)
        const line = result.stdout.split('\n').find((l) => l.startsWith('computed matrix: '))!
        const names = JSON.parse(line.slice('computed matrix: '.length)).map((shard: { name: string }) => shard.name)
        expect(names).toEqual(['apps-web', 'services-web'])
    })
})

describe('sssb tick and dev-tick with --app', () => {
    it('`tick --app <dir>` takes the slot from the app’s declared port, so it gets as far as reaching for the server', () => {
        const root = workspace('tick-app')
        const dir = app(root, 'apps/web', { name: 'web', sssb: { port: 'starter' } })

        const result = sssb(root, ['tick', '--app', dir, '--url', 'http://127.0.0.1:1', '--timeout', '2'])

        expect(result.stderr).toContain('tick: request to http://127.0.0.1:1')
        expect(result.status).toBe(1)
    })

    it('`tick` and `dev-tick` take a slot the app declares for itself, from its declaration alone', () => {
        const root = workspace('tick-slot')
        const dir = app(root, 'apps/ledger', { name: 'ledger', sssb: { port: { name: 'ledger', default: 3700 } } })
        const env = { LEDGER_PORT: '1' } // nothing listens on 1: a tick that reaches for the server proves the slot resolved

        const defaulted = sssb(dir, ['tick', '--timeout', '2'], env)
        expect(defaulted.stderr).toContain('tick: request to http://localhost:1')
        const named = sssb(dir, ['tick', 'ledger', '--timeout', '2'], env)
        expect(named.stderr).toContain('tick: request to http://localhost:1')
        const elsewhere = sssb(root, ['tick', '--app', dir, '--timeout', '2'], env)
        expect(elsewhere.stderr).toContain('tick: request to http://localhost:1')
        // Another app's slot is not known to this one, and the message lists what is.
        const other = sssb(dir, ['tick', 'portal', '--timeout', '2'], env)
        expect(other.status).toBe(2)
        expect(other.stderr).toContain('unknown app "portal" (known: ledger)')

        const dev = sssb(dir, ['dev-tick', '--', process.execPath, '-e', 'process.exit(4)'], env)
        expect(dev.status).toBe(4)
        const devNamed = sssb(dir, ['dev-tick', 'ledger', '--', process.execPath, '-e', 'process.exit(5)'], env)
        expect(devNamed.status).toBe(5)
    })

    it('`tick <slot> --url …` from a directory with no package.json gets past argument parsing', () => {
        const scratch = realpathSync(makeTestTmpDir('sssb-cli-tick-bare-'))

        const result = sssb(scratch, ['tick', 'showcase', '--url', 'http://127.0.0.1:1', '--timeout', '2'])

        expect(result.stderr).toContain('tick: request to http://127.0.0.1:1')
        expect(result.stderr).not.toContain('is not a package')
        expect(result.status).toBe(1)
    })

    it('`dev-tick --app <dir> -- <cmd>` runs the command in the app’s directory and returns its status', () => {
        const root = workspace('devtick-app')
        const dir = app(root, 'apps/web', { name: 'web', sssb: { port: 'starter' } })

        const result = sssb(root, [
            'dev-tick',
            '--app',
            dir,
            '--',
            process.execPath,
            '-e',
            'console.log(process.cwd()); process.exit(3)',
        ])

        expect(result.status).toBe(3)
        expect(result.stdout.split('\n').map((l) => l.trim())).toContain(realpathSync(dir))
    })
})
