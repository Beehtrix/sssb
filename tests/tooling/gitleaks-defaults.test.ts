import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULTS_FILE, defaultsFreeConfig, defaultsFreeProblems } from '../../packages/tools/src/gitleaks-defaults.js'
import { canaryCase } from '../../packages/tools/src/gitleaks-check.js'
import { GITLEAKS_LICENSE, main, render } from '../../scripts/gitleaks-defaults.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * The secret scan's second pass (safeinsights/sssb#902): gitleaks' default rules, shipped in `@sssb/tools` without their
 * global path allowlist (`packages/tools/src/defaults.gitleaks.toml`, written by `scripts/gitleaks-defaults.mjs` from the
 * pinned binary), read the range again with the workspace's own entries, so a secret in a lockfile, under
 * `node_modules/` or in an image fails the job. The cases that run gitleaks need the version CI pins on the PATH.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const checks = readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8')
const PINNED = /gitleaks\/releases\/download\/v(\d+\.\d+\.\d+)\//.exec(checks)?.[1]
const found = spawnSync('gitleaks', ['version'], { encoding: 'utf8' })
const gitleaks = found.status === 0 && found.stdout.trim() === PINNED ? 'gitleaks' : undefined
const shipped = readFileSync(DEFAULTS_FILE, 'utf8')
const workspaceConfig = readFileSync(path.join(ROOT, '.gitleaks.toml'), 'utf8')

const GIT_ENV = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
}
const git = (dir: string, ...args: string[]) =>
    spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV }).stdout.trim()

describe('the shipped gitleaks defaults', () => {
    it('are of the gitleaks version CI pins, under its licence', () => {
        expect(shipped.split('\n')[0]).toContain(`gitleaks ${PINNED}'s default config`)
        expect(shipped).toContain(`(config/gitleaks.toml, v${PINNED})`)
        for (const line of GITLEAKS_LICENSE.split('\n')) expect(shipped).toContain(line === '' ? '#' : `# ${line}`)
    })

    // A path list anywhere but in a rule's own allowlist would skip files for every rule, as the removed one did.
    it('hold no path list outside a rule’s own allowlist', () => {
        let table = ''
        const outside: string[] = []
        for (const [index, line] of shipped.split('\n').entries()) {
            if (/^\[/.test(line)) table = line.trim()
            else if (/^\s*paths\s*=/.test(line) && table !== '[[rules.allowlists]]')
                outside.push(`${index + 1}: ${table}`)
        }
        expect(outside).toEqual([])
    })

    it("is checked against the pinned binary in CI's secret-scan job, which has it", () => {
        expect(checks).toContain('node scripts/gitleaks-defaults.mjs ./gitleaks --check')
    })

    it('hold the default rules, and no global path allowlist', () => {
        const globals = shipped.slice(0, shipped.indexOf('[[rules]]'))
        expect(globals).toContain('[[allowlists]]')
        expect(globals).not.toMatch(/^\[allowlist\]$/m)
        expect(globals).not.toMatch(/^paths\s*=/m)
        expect(shipped.match(/^\[\[rules\]\]$/gm)?.length).toBeGreaterThan(200)
    })

    it.skipIf(!gitleaks)('are what the pinned binary embeds, as the script renders it', () => {
        expect(main([gitleaks!, '--check'])).toBe(0)
    })

    it('the script refuses a config whose global allowlist has no path list to drop', () => {
        expect(() => render('title = "gitleaks config"\n[allowlist]\nregexes = []\n[[rules]]\n', '1.0.0')).toThrow(
            /no paths list/,
        )
    })
})

describe('the second pass’s config', () => {
    const config = defaultsFreeConfig(workspaceConfig)

    it('is the shipped defaults, a skip of the root .gitleaks.toml alone, then the workspace’s own entries', () => {
        expect(config.startsWith(shipped.trimEnd())).toBe(true)
        expect(config).not.toMatch(/^\[extend\]$/m)
        expect(config).not.toMatch(/^useDefault/m)
        // the one path this config adds: the root .gitleaks.toml (the defaults' own rules keep their rule-level lists)
        expect(config.slice(shipped.trimEnd().length).match(/^paths = .*$/gm)).toEqual([
            "paths = ['''^\\.gitleaks\\.toml$''']",
        ])
        expect(config).toContain(workspaceConfig.split('[[allowlists]]')[1]!.trim().split('\n')[0]!)
    })

    it.skipIf(!gitleaks)('loads in gitleaks', () => {
        const dir = makeTestTmpDir('sssb-defaults-')
        writeFileSync(path.join(dir, 'c.toml'), config)
        expect(spawnSync(gitleaks!, ['dir', dir, '--config', path.join(dir, 'c.toml'), '--no-banner']).status).toBe(0)
    })
})

describe.skipIf(!gitleaks)(`the second pass, running gitleaks ${PINNED}`, () => {
    /** A repository whose range adds a secret in each place the default path allowlist skips, and one it does not. */
    function repository(): { root: string; range: string } {
        const root = makeTestTmpDir('sssb-second-pass-')
        git(root, 'init', '-q', '-b', 'main')
        writeFileSync(path.join(root, 'README.md'), 'base\n')
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'base')
        const base = git(root, 'rev-parse', 'HEAD')
        const files = ['pnpm-lock.yaml', 'node_modules/pkg/index.js', 'src/node_modules/cfg.ts', 'logo.png', 'go.sum']
        for (const file of files) {
            spawnSync('mkdir', ['-p', path.dirname(path.join(root, file))])
            writeFileSync(path.join(root, file), `token: '${canaryCase().allowed}'\n`)
        }
        git(root, 'add', '-A', '-f')
        git(root, 'commit', '-q', '-m', 'secrets where the defaults skip')
        return { root, range: `${base}..${git(root, 'rev-parse', 'HEAD')}` }
    }
    const options = (root: string, range: string) => ({
        gitleaks: gitleaks!,
        workspaceConfig: '[extend]\nuseDefault = true\n',
        root,
        range,
        workDir: makeTestTmpDir('sssb-second-work-'),
    })

    it('reports a secret in every path the default path allowlist skips', () => {
        const { root, range } = repository()
        const { problems } = defaultsFreeProblems(options(root, range))
        const files = problems.map((p) => /"([^"]+)"/.exec(p)?.[1]).sort()
        expect(files).toEqual([
            'go.sum',
            'logo.png',
            'node_modules/pkg/index.js',
            'pnpm-lock.yaml',
            'src/node_modules/cfg.ts',
        ])
        expect(problems.join('\n')).not.toMatch(/sk_live_/)
    })

    it('skips the root .gitleaks.toml alone, and keeps the workspace’s own entries', () => {
        const root = makeTestTmpDir('sssb-second-pass-')
        git(root, 'init', '-q', '-b', 'main')
        writeFileSync(path.join(root, 'README.md'), 'base\n')
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'base')
        const base = git(root, 'rev-parse', 'HEAD')
        const allowed = canaryCase().allowed
        const own = `[extend]\nuseDefault = true\n\n[[allowlists]]\ndescription = "x"\ntargetRules = ["stripe-access-token"]\nregexes = ['''^${allowed}$''']\n`
        writeFileSync(path.join(root, '.gitleaks.toml'), `${own}# token: '${canaryCase().allowed}'\n`)
        spawnSync('mkdir', ['-p', path.join(root, 'sub')])
        writeFileSync(path.join(root, 'sub/.gitleaks.toml'), `token: '${canaryCase().allowed}'\n`)
        writeFileSync(path.join(root, 'allowed.ts'), `const v = '${allowed}'\n`)
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'configs')
        const range = `${base}..${git(root, 'rev-parse', 'HEAD')}`
        const { problems } = defaultsFreeProblems({ ...options(root, range), workspaceConfig: own })
        expect(problems.map((p) => /"([^"]+)"/.exec(p)?.[1])).toEqual(['sub/.gitleaks.toml'])
    })

    // The shipped defaults are committed in this repository, where some rules match their own patterns: those findings
    // are dropped as text of the shipped file, which CI holds to the binary; anything else there is still read.
    it('passes the commit that added the shipped defaults to this repository', () => {
        const added = git(
            ROOT,
            'log',
            '--format=%H',
            '--diff-filter=A',
            '-1',
            '--',
            'packages/tools/src/defaults.gitleaks.toml',
        )
        if (!/^[0-9a-f]{40}$/.test(added)) return
        const range = `${git(ROOT, 'rev-parse', `${added}^`)}..${added}`
        expect(defaultsFreeProblems({ ...options(ROOT, range), workspaceConfig }).problems).toEqual([])
    })

    it('passes a range with none, its canary reported', () => {
        const { root, range } = repository()
        expect(defaultsFreeProblems(options(root, range.split('..')[0]!)).problems).toEqual([])
    })

    it('fails when its config still skips the paths, its canary unreported', () => {
        const { root, range } = repository()
        const global = '\n[[allowlists]]\ndescription = "global allow lists"\n'
        expect(shipped).toContain(global)
        const withPaths = shipped.replace(global, () => `${global}paths = ['''pnpm-lock\\.yaml$''']\n`)
        const { problems } = defaultsFreeProblems({ ...options(root, range.split('..')[0]!), defaults: withPaths })
        expect(problems).toEqual([
            expect.stringMatching(/the second pass’s canary .* in pnpm-lock\.yaml is NOT reported/),
        ])
        // and a path list appended at the end, which no static reading of the globals would see, for node_modules
        const appended = `${shipped}\n[[allowlists]]\npaths = ['''node_modules/''']\n`
        const late = defaultsFreeProblems({ ...options(root, range.split('..')[0]!), defaults: appended })
        expect(late.problems).toEqual([
            expect.stringMatching(/canary .* in node_modules\/pkg\/index\.js is NOT reported/),
        ])
    })
})
