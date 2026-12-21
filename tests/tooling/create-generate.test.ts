import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { CreateError } from '../../packages/create/src/args.js'
import { FIRST_APP_PORT, firstAppSlot, generate } from '../../packages/create/src/generate.js'
import { buildTemplate, filesUnder, fromStored, ROOT_FILES } from '../../packages/create/src/template.js'
import { run as checkGitleaks } from '../../packages/tools/src/commands/check-gitleaks.js'
import { verifyGateProblems } from '../../scripts/pack-and-consume/checks.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'
import { jobsWithoutTimeout } from '../support/workflow-timeouts'

/**
 * `@sssb/create` (packages/create, ADR-0014 P12), generating from THIS repository's live tree: the template is built
 * with the same function the package's `prepack` runs, so what is tested here is what is packed. The packed generator's
 * own end-to-end proof (pack every @sssb package, generate outside the repository with `--sssb <tarballs>`, install,
 * and run the workspace's `pnpm verify`) takes minutes, so it is not a gate here.
 */
const REPO = path.resolve(__dirname, '../..')
const CLI = path.join(REPO, 'packages/create/bin/create.js')
const HEAD = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim()
/** The generator's version, the fixed group's: the only one its workspaces may install. */
const VERSION: string = JSON.parse(readFileSync(path.join(REPO, 'packages/create/package.json'), 'utf8')).version
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const SEAM_SPECIFIERS: string[] = JSON.parse(
    readFileSync(path.join(REPO, 'packages/kit/src/testing/seam-specifiers.json'), 'utf8'),
).specifiers

/** The browser install, run where `@playwright/test` is a dependency (the app), as the plugin's commands write it. */
const PLAYWRIGHT_INSTALL = "pnpm --filter './apps/*' exec playwright install chromium"
const read = (root: string, file: string) => readFileSync(path.join(root, file), 'utf8')
const readJson = (root: string, file: string) => JSON.parse(read(root, file))

/** What `prettier --check .` says in a generated workspace, under its own config: '' when it is clean. */
function prettierCheck(root: string) {
    const prettier = path.join(REPO, 'node_modules/.bin/prettier')
    const result = spawnSync(prettier, ['--check', '--log-level', 'warn', '.'], { cwd: root, encoding: 'utf8' })
    return `${result.stdout}${result.stderr}${result.status === 0 ? '' : `exit ${result.status}`}`
}

let template = ''
let ws = ''
let bare = ''

beforeAll(() => {
    template = path.join(makeTestTmpDir('create-template-'), 'template')
    buildTemplate({ repoRoot: REPO, outDir: template })
    ws = path.join(makeTestTmpDir('create-ws-'), 'acme')
    generate({
        templateDir: template,
        target: ws,
        slug: 'acme',
        name: "Acme's Research",
        repo: 'acme-org/research',
        owners: ['@acme-org/devs', '@jdoe'],
    })
    bare = path.join(makeTestTmpDir('create-bare-'), 'console')
    generate({ templateDir: template, target: bare, slug: 'console', name: 'Console' })
})

describe('@sssb/create: the template', () => {
    // What it leaves out, and what it refuses, is tests/tooling/create-template.test.ts', on stand-in repositories.
    it("holds the starter's tracked files, the generic workspace files and a stamp of the workflow commit", () => {
        const app = filesUnder(path.join(template, 'app')).map(fromStored)
        const tracked = execFileSync('git', ['ls-files', 'apps/starter'], { cwd: REPO, encoding: 'utf8' })
            .split('\n')
            .filter(Boolean)
            .map((file) => path.relative('apps/starter', file))
        expect(app).toEqual(tracked.sort())
        expect(filesUnder(path.join(template, 'root')).map(fromStored).sort()).toEqual([...ROOT_FILES].sort())
        const meta = readJson(template, 'meta.json')
        expect(meta.workflow).toEqual({ repository: 'safeinsights/sssb', ref: HEAD })
        expect(meta.version).toBe(readJson(REPO, 'packages/create/package.json').version)
        expect(meta.seamSpecifiers).toEqual(SEAM_SPECIFIERS)
        expect(meta.dependencyNames).toEqual(expect.arrayContaining(['ws', 'react', 'next', 'kysely']))
        expect(meta.dependencyNames.some((name: string) => name.startsWith('@'))).toBe(false)
        // In this repository's lockfile for its own tooling, never installed by a generated workspace.
        for (const name of ['events', 'history', 'open', 'cookies']) {
            expect(read(REPO, 'pnpm-lock.yaml')).toMatch(new RegExp(`^ {2}'?${name}@`, 'm'))
            expect(meta.dependencyNames).not.toContain(name)
        }
    })
})

describe('@sssb/create: the generated workspace', () => {
    it('is the app under apps/<slug>, its infra/, and the workspace around it', () => {
        const all = filesUnder(ws)
        const root = all.filter((file) => !file.startsWith('apps/'))
        expect(root.sort()).toEqual(
            [
                '.claude/settings.json',
                '.claude/sssb-guide.md',
                // The guide's topic files, beside its core (safeinsights/sssb#846).
                ...readdirSync(path.join(REPO, 'packages/kit/src/guide')).map((name) => `.claude/sssb-guide/${name}`),
                '.editorconfig',
                '.github/ISSUE_TEMPLATE/bug_report.yml',
                '.github/ISSUE_TEMPLATE/config.yml',
                '.github/scripts/secret-scan-range.sh',
                '.github/workflows/checks.yml',
                '.gitignore',
                '.gitleaks.toml',
                '.husky/commit-msg',
                '.husky/pre-commit',
                '.jscpd.json',
                '.nvmrc',
                '.prettierignore',
                '.prettierrc.json',
                'CODEOWNERS',
                'CLAUDE.md',
                'CODE_OF_CONDUCT.md',
                'README.md',
                'SECURITY.md',
                'commitlint.config.mjs',
                'docs/cutover-checklist.md',
                'eslint.config.mjs',
                'knip.json',
                'lint-staged.config.mjs',
                'package.json',
                'pnpm-workspace.yaml',
                'tsconfig.json',
                'vitest.config.ts',
                'vitest.contract.config.ts',
            ].sort(),
        )
        const app = all.filter((file) => file.startsWith('apps/acme/')).map((file) => file.slice('apps/acme/'.length))
        const fromTemplate = filesUnder(path.join(template, 'app')).map(fromStored)
        // Every template file, plus the app's own lint config and its seam package; nothing else.
        expect(app.sort()).toEqual([...fromTemplate, 'eslint.config.mjs', 'src/app-config/package.json'].sort())
        expect(all.every((file) => file.startsWith('apps/acme/') || !file.startsWith('apps/'))).toBe(true)
        for (const file of [
            'src/sssb.conformance.test.ts',
            'tests/contract/rls-contract.test.ts',
            'infra/app.ts',
            'infra/package.json',
        ])
            expect(app).toContain(file)
    })

    /**
     * NOTHING OF SSSB'S REPOSITORY SURVIVES: its apps' names, its workspace's name, its framework's path, its own
     * repository (but the pinned workflow), its maintainer, the project's old name, and its spikes and dated records
     * (build notes, decision log), which a workspace does not have. One allowance, pinned to its exact
     * forms: the reusable workflow's `uses:` line and the plugin marketplace's `repo` in .claude/settings.json name
     * SSSB's repository. `starter` has none: the generated app takes a port slot of its own (firstAppSlot), so not even
     * the name of SSSB's reference app's slot survives. And every relative path stays inside its own app, or inside the
     * workspace.
     */
    it('carries no survivor of SSSB’s repository', () => {
        const allowed: Record<string, RegExp[]> = {
            'safeinsights/sssb': [
                /^ {8}uses: safeinsights\/sssb\/\.github\/workflows\/app-checks\.yml@[0-9a-f]{40} /,
                /^ {16}"repo": "safeinsights\/sssb",$/,
            ],
        }
        // The README's links to SSSB's guide and its reference app, each a line of its own, at the pinned commit, with
        // exactly the link text the generator writes: any other wording on such a line is a survivor like any other.
        const sssbLink = new RegExp(
            [
                /^\[`docs\/adopting\.md`\]\(https:\/\/github\.com\/safeinsights\/sssb\/blob\/[0-9a-f]{40}\/docs\/adopting\.md\)\.$/,
                /^\[`docs\/adopting\.md`, "Upgrading by release"\]\(https:\/\/github\.com\/safeinsights\/sssb\/blob\/[0-9a-f]{40}\/docs\/adopting\.md#upgrading-by-release\)\.$/,
                /^\[`docs\/adopting-reference\.md`\]\(https:\/\/github\.com\/safeinsights\/sssb\/blob\/[0-9a-f]{40}\/docs\/adopting-reference\.md\)\.$/,
                /^\[`docs\/adopting-reference\.md`, "Upgrading, step by step"\]\(https:\/\/github\.com\/safeinsights\/sssb\/blob\/[0-9a-f]{40}\/docs\/adopting-reference\.md#upgrading-step-by-step\)\.$/,
                /^\[`apps\/showcase`\]\(https:\/\/github\.com\/safeinsights\/sssb\/tree\/[0-9a-f]{40}\/apps\/showcase\)\.$/,
            ]
                .map((pattern) => pattern.source)
                .join('|'),
        )
        const banned = [
            'starter',
            'showcase',
            'sssb-workspace',
            'packages/kit',
            'safeinsights/sssb',
            'jpslav',
            'keel',
            'spikes/',
            'build-notes',
            'decision-log',
            'docs/decisions',
        ]
        const survivors: string[] = []
        for (const file of filesUnder(ws)) {
            const lines = read(ws, file).split('\n')
            lines.forEach((line, index) => {
                for (const token of banned) {
                    if (!line.toLowerCase().includes(token)) continue
                    if (
                        file === 'README.md' &&
                        ['safeinsights/sssb', 'showcase'].includes(token) &&
                        sssbLink.test(line)
                    )
                        continue
                    // `uses:` is allowed only in the workflow file, the marketplace's `repo` only in the settings.
                    const ok = (allowed[token] ?? []).some(
                        (pattern) =>
                            pattern.test(line) &&
                            (token !== 'safeinsights/sssb' ||
                                file ===
                                    (line.includes('uses:')
                                        ? '.github/workflows/checks.yml'
                                        : '.claude/settings.json')),
                    )
                    if (!ok) survivors.push(`${file}:${index + 1}: ${token}: ${line.trim()}`)
                }
                for (const match of line.matchAll(/(?:\.\.\/)+[\w@.[\]()*-]*(?:\/[\w@.[\]()*-]+)*/g)) {
                    const fileDir = path.dirname(path.join(ws, file))
                    const home = file.startsWith('apps/acme/') ? path.join(ws, 'apps/acme') : ws
                    const target = path.resolve(fileDir, match[0])
                    if (target !== home && !target.startsWith(`${home}${path.sep}`))
                        survivors.push(`${file}:${index + 1}: ${match[0]} leaves ${path.relative(ws, home) || '.'}`)
                }
            })
        }
        expect(survivors).toEqual([])
    })

    /**
     * NOTHING CITES WHAT A WORKSPACE DOES NOT HAVE (safeinsights/sssb#861): an ADR or a spike is SSSB's, and an agent in
     * the workspace can follow neither. A rule the starter's prose leans on is cited as SSSB's guide, which the
     * workspace carries (`.claude/sssb-guide.md` and its topics).
     */
    it('cites no ADR or spike', () => {
        const cites: string[] = []
        for (const file of filesUnder(ws)) {
            read(ws, file)
                .split('\n')
                .forEach((line, index) => {
                    if (/\bADR-?\d{4}\b|\bADRs?\b|\bspikes?\b/i.test(line))
                        cites.push(`${file}:${index + 1}: ${line.trim()}`)
                })
        }
        expect(cites).toEqual([])
    })

    it("is the app's identity throughout: slug, package names, display name", () => {
        expect(read(ws, 'apps/acme/config/app.ts')).toMatch(/export const APP_SLUG = 'acme'\n/)
        expect(read(ws, 'apps/acme/config/app.ts')).toContain('`acme_session`')
        expect(readJson(ws, 'apps/acme/package.json').name).toBe('acme')
        // A port slot of the app's own, named for it, at the first port `sssb add-app` offers; the scripts and the
        // Playwright config read the declaration, and name no slot.
        expect(readJson(ws, 'apps/acme/package.json').sssb).toEqual({ port: { name: 'acme', default: 3700 } })
        expect(readJson(bare, 'apps/console/package.json').sssb).toEqual({ port: { name: 'console', default: 3700 } })
        expect(readJson(ws, 'apps/acme/package.json').scripts).toMatchObject({
            dev: expect.stringContaining('sssb dev-tick -- next dev'),
            tick: 'sssb tick',
        })
        expect(read(ws, 'apps/acme/playwright.config.ts')).toContain('const BASE_URL = originForApp(__dirname)')
        expect(readJson(ws, 'apps/acme/infra/package.json').name).toBe('acme-infra')
        expect(readJson(ws, 'package.json').name).toBe('acme-workspace')
        for (const locale of ['en', 'es']) {
            const welcome = readJson(ws, `apps/acme/messages/${locale}.json`).welcome
            expect([welcome.appName, welcome.title]).toEqual(["Acme's Research", "Acme's Research"])
        }
        expect(read(ws, 'apps/acme/src/app/[locale]/layout.tsx')).toContain(`title: "Acme's Research"`)
        expect(read(ws, 'apps/acme/src/demo-static/index.html')).toContain(
            "<title>Acme's Research — static demo</title>",
        )
        expect(readJson(ws, 'package.json').sssb).toEqual({ apps: ['apps/acme'] })
        // The Vitest configs read the one list of apps, sssb.apps, rather than keeping a copy (`sssb add-app` adds to it).
        for (const config of ['vitest.config.ts', 'vitest.contract.config.ts']) {
            expect(read(ws, config)).toContain("workspaceAppProjects({ root: at('.') })")
            expect(read(ws, config)).not.toContain('acme')
        }
        expect(readJson(ws, 'knip.json').workspaces).toHaveProperty(['apps/acme'])
    })

    it("names the app's port slot for its slug where @sssb/tools takes the name, and `sssb-app` where it does not", async () => {
        const { parsePortDeclaration } = await import('../../packages/tools/src/ports.js')
        const { SERVICE_NAMES } = await import('../../packages/tools/src/ports.js')
        const slugs = [
            'acme',
            'acme-research',
            'a1',
            'x'.repeat(32),
            'x'.repeat(33),
            'a--b',
            'ledger-',
            'app',
            'sssb-app',
        ]
        // Every built-in service of @sssb/tools, as the slug that would read its variable (`contractPg` reads
        // CONTRACT_PG_PORT, as `contract-pg` would), so a service added there fails here until the copy has it.
        const builtIns = SERVICE_NAMES.flatMap((service) => [
            service.toLowerCase(),
            service.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
        ])
        for (const slug of [...slugs, ...builtIns]) {
            const slot = firstAppSlot(slug)
            // Whatever it chooses, @sssb/tools takes it (the copy of its rules agrees with the original)...
            expect(parsePortDeclaration(slot)).toEqual(slot)
            // ...and it falls back only where @sssb/tools would refuse the slug itself.
            let takesSlug = true
            try {
                parsePortDeclaration({ name: slug, default: FIRST_APP_PORT })
            } catch {
                takesSlug = false
            }
            expect(slot).toEqual({ name: takesSlug ? slug : 'sssb-app', default: FIRST_APP_PORT })
        }
        expect(FIRST_APP_PORT).toBe(3700)
    })

    it('refuses a template whose scripts or Playwright config still name the starter’s slot, in any spelling', () => {
        const cases: [string, (text: string) => string, RegExp][] = [
            [
                'app/package.json',
                (t) => t.replace('"tick": "sssb tick"', '"tick": "STARTER_PORT=1 sssb tick"'),
                /tick script/,
            ],
            ['app/package.json', (t) => t.replace('"tick": "sssb tick"', '"tick": "sssb tick starter"'), /tick script/],
            [
                'app/playwright.config.ts',
                (t) => t.replace('originForApp(__dirname)', 'originForApp(__dirname) // "starter"'),
                /playwright\.config\.ts names/,
            ],
        ]
        for (const [file, change, message] of cases) {
            const copy = path.join(makeTestTmpDir('create-starter-slot-'), 'template')
            cpSync(template, copy, { recursive: true })
            const text = readFileSync(path.join(copy, file), 'utf8')
            expect(change(text)).not.toBe(text)
            writeFileSync(path.join(copy, file), change(text))
            const target = path.join(makeTestTmpDir('create-starter-slot-ws-'), 'acme')
            expect(() => generate({ templateDir: copy, target, slug: 'acme', name: 'Acme' })).toThrow(message)
            expect(existsSync(target)).toBe(false)
        }
    })

    it('puts the flags in the owner files, and placeholders without them', () => {
        expect(read(ws, 'CODEOWNERS')).toMatch(/^\* +@acme-org\/devs @jdoe$/m)
        for (const file of ['SECURITY.md', 'CODE_OF_CONDUCT.md', '.github/ISSUE_TEMPLATE/config.yml'])
            expect(read(ws, file)).toContain('https://github.com/acme-org/research/security/advisories/new')
        for (const file of filesUnder(ws)) expect(read(ws, file)).not.toContain('PLACEHOLDER_GITHUB')

        expect(read(bare, 'CODEOWNERS')).toMatch(/^\* +@PLACEHOLDER_GITHUB_OWNER$/m)
        for (const file of ['SECURITY.md', 'CODE_OF_CONDUCT.md', '.github/ISSUE_TEMPLATE/config.yml'])
            expect(read(bare, file)).toContain('github.com/PLACEHOLDER_GITHUB_OWNER/PLACEHOLDER_GITHUB_REPO/security')
    })

    it("calls SSSB's reusable workflow pinned to a full commit SHA, and says which check to require", () => {
        const workflow = read(ws, '.github/workflows/checks.yml')
        const uses = [...workflow.matchAll(/^\s+uses: (\S+)$|^\s+uses: (\S+) #/gm)].map((m) => m[1] ?? m[2])
        const sssb = uses.filter((value) => value?.includes('/.github/workflows/'))
        expect(sssb).toEqual([`safeinsights/sssb/.github/workflows/app-checks.yml@${HEAD}`])
        expect(HEAD).toMatch(/^[0-9a-f]{40}$/)
        // Every other action is pinned by commit SHA too.
        for (const value of uses) expect(value).toMatch(/@[0-9a-f]{40}$/)
        expect(workflow).toContain('synth: ./apps/acme/infra')
        expect(workflow).toMatch(/^permissions: \{\}$/m)
        expect(workflow).not.toMatch(/^\s+secrets:/m)
        expect(workflow).toContain('`sssb / all-checks`')
        expect(read(ws, 'README.md')).toContain('**Require the check `sssb / all-checks`**')
        // The pin can be overridden.
        const other = path.join(makeTestTmpDir('create-ref-'), 'ws')
        generate({ templateDir: template, target: other, slug: 'acme', name: 'Acme', workflowRef: 'a'.repeat(40) })
        expect(read(other, '.github/workflows/checks.yml')).toContain(`app-checks.yml@${'a'.repeat(40)} `)
    })

    // No job of the generated workflow pushes or calls the API after its checkout, so none leaves the token in
    // .git/config, where any later step (a dependency's install script, say) could read it. The jobs the reusable
    // workflow runs are SSSB's, and pinned the same way in its own test.
    it('checks out with persist-credentials: false in every job it writes', () => {
        const workflow = parseYaml(read(ws, '.github/workflows/checks.yml')) as {
            jobs: Record<string, { steps?: { uses?: string; with?: Record<string, unknown> }[] }>
        }
        const checkouts = Object.entries(workflow.jobs).flatMap(([job, { steps = [] }]) =>
            steps.filter((step) => step.uses?.startsWith('actions/checkout@')).map((step) => [job, step] as const),
        )
        expect(checkouts.map(([job]) => job).sort()).toEqual(['secret-scan', 'workspace-checks'])
        for (const [job, step] of checkouts) expect(step.with?.['persist-credentials'], job).toBe(false)
    })

    // A hung step fails at its job's timeout, not GitHub's six-hour default (safeinsights/sssb#981); the `sssb` job
    // calls the reusable workflow, whose own jobs carry theirs.
    it('sets timeout-minutes on every job it writes that runs steps', () => {
        expect(jobsWithoutTimeout(read(ws, '.github/workflows/checks.yml'))).toEqual([])
    })

    // A release asset is as replaceable as a tag, and this one is executed: the step checks it against the digest SSSB's
    // own workflow carries for the same version before it runs it, a cached copy and a downloaded one alike.
    it('verifies the gitleaks download against the digest SSSB pins, before running it', () => {
        const ours = readFileSync(path.join(REPO, '.github/workflows/checks.yml'), 'utf8')
        const digest = /^\s*GITLEAKS_SHA256: ([0-9a-f]{64})\s*$/m.exec(ours)?.[1]
        const version = /^\s*GITLEAKS_VERSION: (\d+\.\d+\.\d+)\s*$/m.exec(ours)?.[1]
        expect(digest).toMatch(/^[0-9a-f]{64}$/)
        const text = read(ws, '.github/workflows/checks.yml')
        expect(text).toMatch(new RegExp(`^\\s*GITLEAKS_SHA256: ${digest}\\s*$`, 'm'))
        expect(text).toMatch(new RegExp(`^\\s*GITLEAKS_VERSION: ${version?.replaceAll('.', '\\.')}\\s*$`, 'm'))
        const step = /- name: gitleaks[\s\S]*?\.\/gitleaks git[^\n]*/.exec(text)?.[0] ?? ''
        const lines = step.split('\n').map((line) => line.trim())
        const at = (fragment: string) => lines.findIndex((line) => line.includes(fragment))
        const check = 'echo "$GITLEAKS_SHA256  $tarball" | sha256sum -c -'
        // a cached tarball is checked, else downloaded (with retries and short timeouts) and checked, then unpacked, then run
        expect(lines.filter((line) => line.includes('sha256sum -c -'))).toHaveLength(2)
        expect(lines.filter((line) => line.includes(check)).length).toBe(2)
        expect(
            at('curl -sSfL --connect-timeout 20 --max-time 120 --retry 5 --retry-all-errors --retry-delay 10'),
        ).toBeGreaterThan(at('sha256sum -c -'))
        expect(lines.lastIndexOf(check)).toBeGreaterThan(at('curl'))
        expect(lines.lastIndexOf(check)).toBeLessThan(at('tar -xzf'))
        expect(at('tar -xzf')).toBeLessThan(at('./gitleaks git'))
        expect(step).not.toMatch(/\| *tar/)
        // the cache is its own step, ahead of the scan, keyed on the version and the digest
        const workflow = parseYaml(text) as {
            jobs: Record<string, { steps: { name?: string; uses?: string; with?: Record<string, string> }[] }>
        }
        const steps = workflow.jobs['secret-scan']?.steps ?? []
        const cache = steps.findIndex((s) => s.uses?.startsWith('actions/cache@'))
        expect(cache).toBeGreaterThanOrEqual(0)
        expect(steps[cache]?.uses).toMatch(/^actions\/cache@[0-9a-f]{40}$/)
        expect(steps[cache]?.with?.key).toBe('gitleaks-${{ env.GITLEAKS_VERSION }}-${{ env.GITLEAKS_SHA256 }}')
        expect(cache).toBeLessThan(steps.findIndex((s) => s.name?.startsWith('gitleaks')))
    })

    // The scan reads a pull request's own commits, not every branch on the remote (safeinsights/sssb#106). The script
    // that picks the range is SSSB's own file, copied as it is, and the step must call it as SSSB's does: captured on a
    // line of its own, so a failed script stops the step instead of running gitleaks with no range (`--all`).
    it("scopes the secret scan to the range SSSB's script picks, as SSSB's own workflow does", () => {
        const stepOf = (text: string) => {
            const workflow = parseYaml(text) as {
                jobs: Record<string, { steps: { name?: string; env?: unknown; run?: string }[] }>
            }
            return workflow.jobs['secret-scan']?.steps.find((s) => s.name?.startsWith('gitleaks'))
        }
        const ours = stepOf(readFileSync(path.join(REPO, '.github/workflows/checks.yml'), 'utf8'))
        const generated = stepOf(read(ws, '.github/workflows/checks.yml'))
        // the same inputs but PUSH_BRANCHES, which is each workflow's own push trigger (SSSB's names its integration
        // branches too): the script fails a pull request's scan unless the default branch is among them
        const { PUSH_BRANCHES: ourPushBranches, ...ourEnv } = (ours?.env ?? {}) as Record<string, string>
        const { PUSH_BRANCHES: pushBranches, ...generatedEnv } = (generated?.env ?? {}) as Record<string, string>
        expect(generatedEnv).toEqual(ourEnv)
        expect(ourPushBranches).toBeDefined()
        const trigger = parseYaml(read(ws, '.github/workflows/checks.yml')) as { on: { push: { branches: string[] } } }
        expect(trigger.on.push.branches).toEqual(['main'])
        expect(pushBranches).toBe(trigger.on.push.branches.join(' '))
        const tail = (run: string | undefined) =>
            (run ?? '')
                .trim()
                .split('\n')
                .slice(-3)
                .map((line) => line.trim())
        expect(tail(generated?.run)).toEqual(tail(ours?.run))
        expect(tail(generated?.run)[0]).toBe('range=$(bash .github/scripts/secret-scan-range.sh)')
        expect(read(ws, '.github/scripts/secret-scan-range.sh')).toBe(
            readFileSync(path.join(REPO, '.github/scripts/secret-scan-range.sh'), 'utf8'),
        )
        // setup-node between the scan and the check runs nothing in the checkout: no package-manager cache in either
        const setupNode = (text: string) =>
            (
                parseYaml(text) as {
                    jobs: Record<string, { steps: { uses?: string; with?: Record<string, unknown> }[] }>
                }
            ).jobs['secret-scan']?.steps.find((s) => s.uses?.startsWith('actions/setup-node@'))?.with
        const ourSetup = setupNode(readFileSync(path.join(REPO, '.github/workflows/checks.yml'), 'utf8'))
        expect(ourSetup?.['package-manager-cache']).toBe(false)
        expect(setupNode(read(ws, '.github/workflows/checks.yml'))).toEqual(ourSetup)
    })

    // "No leaks found" cannot tell a narrow allowlist from a hole (safeinsights/sssb#827): the job runs SSSB's allowlist
    // check after the scan, with the binary it checked, as SSSB's own job does; the generated config passes it, and
    // the shapes that widen what gitleaks skips fail it.
    it('runs sssb check-gitleaks after the scan, and the generated config passes it while a widened one fails', async () => {
        const workflow = parseYaml(read(ws, '.github/workflows/checks.yml')) as {
            jobs: Record<string, { steps: { name?: string; run?: string; uses?: string; with?: object }[] }>
        }
        const steps = workflow.jobs['secret-scan'].steps
        const scan = steps.findIndex((s) => s.run?.includes('./gitleaks git'))
        const check = steps.findIndex((s) => s.run?.includes('check-gitleaks ./gitleaks'))
        expect(scan).toBeGreaterThanOrEqual(0)
        expect(check).toBe(steps.length - 1)
        // Nothing after the scan runs code a pull request can change before the check reads what the scan read: no
        // pnpm command at all (an install runs lifecycle scripts, `pnpm exec` installs first, and every pnpm command,
        // setup-node's pnpm cache included, loads a .pnpmfile), only Node's setup and the check itself.
        const after = steps.slice(scan + 1)
        expect(after.map((s) => s.uses?.replace(/@.*/, '') ?? 'run')).toEqual(['actions/setup-node', 'run'])
        expect(after[0]?.with).toEqual({ 'node-version-file': '.nvmrc', 'package-manager-cache': false })
        expect(JSON.stringify(after)).not.toMatch(/\bpnpm\b/)

        // The step's own script, run as Actions runs it, against a stand-in npm that packs this repository's
        // @sssb/tools and a stand-in gitleaks that reports the canary unless the control skips every file.
        const bin = makeTestTmpDir('create-gitleaks-bin-')
        const stage = makeTestTmpDir('create-gitleaks-stage-')
        for (const part of ['bin', 'src', 'package.json']) {
            cpSync(path.join(REPO, 'packages/tools', part), path.join(stage, 'package', part), { recursive: true })
        }
        const npmLog = path.join(bin, 'npm.log')
        writeFileSync(
            path.join(bin, 'npm'),
            `#!/bin/sh\necho "$@" >> '${npmLog}'\ntar -czf sssb-tools-test.tgz -C '${stage}' package\necho sssb-tools-test.tgz\n`,
        )
        chmodSync(path.join(bin, 'npm'), 0o755)
        const finding = JSON.stringify([{ RuleID: 'stripe-access-token', Secret: 'x' }])
        const canaryFiles = ['pnpm-lock.yaml', 'node_modules/pkg/index.js', 'logo.png', 'go.sum', 'data.bin']
        const canaryFindings = JSON.stringify(
            canaryFiles.map((File) => ({ RuleID: 'stripe-access-token', Secret: 'x', File })),
        )
        const gitleaksStub = [
            '#!/bin/sh',
            'config=; report=; sub=$1',
            'while [ $# -gt 0 ]; do [ "$1" = --config ] && config=$2; [ "$1" = --report-path ] && report=$2; shift; done',
            // the wide-text pass runs in a directory named wide, where the canary is the one finding to report
            `case "$PWD" in */wide) echo '[{"RuleID":"stripe-access-token","Secret":"x","File":"canary-0/sssb-check-gitleaks/canary.ts"}]' > "$report"; exit 1;; esac`,
            // the second pass: its canary in pnpm-lock.yaml reported, and the range (a git scan) clean
            `case "$PWD" in */defaults-free-canary) echo '${canaryFindings}' > "$report"; exit 0;; esac`,
            `if [ "$sub" = git ]; then echo '[]' > "$report"; exit 0; fi`,
            `if grep -q 'control: every file' "$config"; then echo '[]' > "$report"; else echo '${finding}' > "$report"; fi`,
            '',
        ].join('\n')
        const runStep = (files: Record<string, string>) => {
            const root = makeTestTmpDir('create-gitleaks-ws-')
            for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text)
            // a checkout, whose history the step's UTF-16 pass reads over the scan's range (here HEAD, as on a push)
            const gitEnv = {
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
                ['commit', '-q', '-m', 'checkout'],
            ]) {
                execFileSync('git', args, { cwd: root, env: gitEnv })
            }
            writeFileSync(path.join(root, 'gitleaks'), gitleaksStub)
            chmodSync(path.join(root, 'gitleaks'), 0o755)
            const temp = makeTestTmpDir('create-gitleaks-runner-')
            writeFileSync(npmLog, '')
            const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', steps[check]!.run!], {
                cwd: root,
                encoding: 'utf8',
                env: {
                    ...process.env,
                    PATH: `${bin}:${process.env.PATH}`,
                    RUNNER_TEMP: temp,
                    GITHUB_WORKSPACE: root,
                    SCAN_RANGE: 'HEAD',
                },
            })
            return {
                root,
                status: result.status,
                out: result.stdout + result.stderr,
                npm: readFileSync(npmLog, 'utf8'),
            }
        }
        const pkg = read(ws, 'package.json')
        const spec = JSON.parse(pkg).devDependencies['@sssb/tools'] as string
        expect(spec).toMatch(/^\^\d+\.\d+\.\d+$/)
        const config = read(ws, '.gitleaks.toml')
        const passed = runStep({ 'package.json': pkg, '.gitleaks.toml': config })
        expect(passed.out).toMatch(/the canary is reported/)
        expect(passed.status).toBe(0)
        expect(passed.npm.trim()).toBe(`pack @sssb/tools@${spec} --silent`)
        const widened = {
            paths: [`${config}\n[[allowlists]]\ndescription = "x"\npaths = ['''src/.*''']\n`, /`paths` is not allowed/],
            rules: [`${config}\n[[rules]]\nid = "stripe-access-token"\nregex = '''x'''\n`, /not `\[\[rules\]\]`/],
        } as const
        for (const [name, [text, problem]] of Object.entries(widened)) {
            const failed = runStep({ 'package.json': pkg, '.gitleaks.toml': text })
            expect(failed.status, name).toBe(1)
            expect(failed.out).toMatch(problem)
        }
        const ignored = runStep({ 'package.json': pkg, '.gitleaks.toml': config, '.gitleaksignore': 'a:b:c:1\n' })
        expect(ignored.status).toBe(1)
        expect(ignored.out).toMatch(/\.gitleaksignore: not allowed/)
        // A spec that is not a registry version (a git URL, a tarball) would let the pull request pick the check's code.
        const elsewhere = pkg.replace(`"@sssb/tools": "${spec}"`, '"@sssb/tools": "github:someone/tools"')
        const refused = runStep({ 'package.json': elsewhere, '.gitleaks.toml': config })
        expect(refused.status).toBe(1)
        expect(refused.out).toMatch(/is not a registry version/)
        expect(refused.npm).toBe('')

        // package.json is read as data: `require` would run a package.json.js, or a package.json directory's index.js.
        const planted = `require('node:fs').writeFileSync('ran', 'x'); module.exports = ${JSON.stringify(JSON.parse(pkg))}`
        const js = runStep({ 'package.json.js': planted, '.gitleaks.toml': config })
        expect(js.status).not.toBe(0)
        expect(js.out).not.toMatch(/the canary is reported/)
        expect(js.npm).toBe('')
        expect(existsSync(path.join(js.root, 'ran'))).toBe(false)

        // And without gitleaks, as pack and consume runs it.
        const lines: string[] = []
        expect(await checkGitleaks(['--no-scan', '--root', ws], { log: (line) => lines.push(line) })).toBe(0)
    })

    it("enables SSSB's Claude Code plugin from its marketplace, pinned to the workflow's commit", () => {
        const marketplace = readJson(REPO, '.claude-plugin/marketplace.json')
        const plugin = readJson(REPO, 'plugins/sssb/.claude-plugin/plugin.json')
        expect(marketplace.plugins.map((entry: { name: string }) => entry.name)).toContain(plugin.name)
        const enabled = `${plugin.name}@${marketplace.name}`
        expect(enabled).toBe('sssb@sssb')
        expect(readJson(ws, '.claude/settings.json')).toEqual({
            extraKnownMarketplaces: {
                [marketplace.name]: { source: { source: 'github', repo: 'safeinsights/sssb', ref: HEAD } },
            },
            enabledPlugins: { [enabled]: true },
        })
        // The same commit as the workflow's pin, which follows an override.
        const other = path.join(makeTestTmpDir('create-ref-plugin-'), 'ws')
        generate({ templateDir: template, target: other, slug: 'acme', name: 'Acme', workflowRef: 'a'.repeat(40) })
        expect(readJson(other, '.claude/settings.json').extraKnownMarketplaces.sssb.source.ref).toBe('a'.repeat(40))
        // And so do the README's links into SSSB's repository.
        const overridden = [
            ...read(other, 'README.md').matchAll(/github\.com\/safeinsights\/sssb\/(?:blob|tree)\/(\w+)\//g),
        ]
        expect(overridden.map(([, ref]) => ref)).toEqual(Array(5).fill('a'.repeat(40)))

        // The workspace's own CLAUDE.md imports the app guide's copy, on a line of its own (an import, not a mention).
        expect(read(ws, 'CLAUDE.md').split('\n')).toContain('@.claude/sssb-guide.md')
        const readme = read(ws, 'README.md')
        expect(readme).toContain(`\`claude plugin install ${enabled} --scope project\``)
        expect(readme).toContain('**Claude Code 2.1.324 or later**')
        expect(readme).toContain('`/sssb:new-entity`')
        expect(readme).toContain("the plugin marketplace's `ref` in `.claude/settings.json`")
        // Each place that says to raise SSSB's pins names the command that raises them (@sssb/tools' `sssb pin`).
        expect(readme).toContain('(`pnpm exec sssb pin`, which reads it from the installed `@sssb/kit`)')
        expect(readme).toContain('`pnpm exec sssb pin` raises both')
        expect(read(ws, 'CLAUDE.md')).toContain('`pnpm exec sssb pin` raises the CI workflow')
        expect(read(ws, '.github/workflows/checks.yml')).toContain('`pnpm exec sssb pin` raises it')
        // Playwright is the app's dependency, not the root's: the root form works only where pnpm hoists its bin.
        expect(readme).toContain(`\n${PLAYWRIGHT_INSTALL}   # once`)
        expect(readme).not.toMatch(/^pnpm exec playwright/m)
        // Its links into SSSB's repository (the adoption guide, the showcase) are at the pinned commit, and name a path
        // SSSB's repository has AT that commit: a moved doc fails here, not in an adopter's README.
        const atHead = (file: string) =>
            spawnSync('git', ['cat-file', '-e', `${HEAD}:${file}`], { cwd: REPO }).status === 0
        const links = [
            ...readme.matchAll(/https:\/\/github\.com\/safeinsights\/sssb\/(?:blob|tree)\/(\w+)\/([^)#\s]+)/g),
        ]
        expect(links.map(([, , file]) => file).sort()).toEqual([
            'apps/showcase',
            'docs/adopting-reference.md',
            'docs/adopting-reference.md',
            'docs/adopting.md',
            'docs/adopting.md',
        ])
        for (const [, ref, file] of links) {
            expect(ref).toBe(HEAD)
            expect(atHead(file), file).toBe(true)
        }
        expect(execFileSync('git', ['show', `${HEAD}:docs/adopting.md`], { cwd: REPO, encoding: 'utf8' })).toMatch(
            /^## Upgrading by release$/m,
        )
        expect(
            execFileSync('git', ['show', `${HEAD}:docs/adopting-reference.md`], { cwd: REPO, encoding: 'utf8' }),
        ).toMatch(/^## Upgrading, step by step$/m)
        expect(read(REPO, 'plugins/sssb/commands/verify.md')).toContain(`\`${PLAYWRIGHT_INSTALL}\``)
    })

    it('names each of the plugin’s commands as the workspace’s Claude Code runs it, `/sssb:<command>`', () => {
        const commands = readdirSync(path.join(REPO, 'plugins/sssb/commands'))
            .filter((file) => file.endsWith('.md'))
            .map((file) => file.slice(0, -'.md'.length))
        expect(commands).toContain('new-preset')
        // A bare `/<command>` (not a path's last segment, nor already `/sssb:<command>`) is one no session has.
        const bare = new RegExp(`(?<![\\w.:/-])/(?:${commands.join('|')})(?![\\w-])`)
        const unprefixed: string[] = []
        for (const file of filesUnder(ws))
            read(ws, file)
                .split('\n')
                .forEach((line, index) => {
                    if (bare.test(line)) unprefixed.push(`${file}:${index + 1}: ${line.trim()}`)
                })
        expect(unprefixed).toEqual([])
        expect(read(ws, 'apps/acme/src/app-config/presets.ts')).toContain('`/sssb:new-preset-operation`')
    })

    it('makes the seam a workspace package whose exports map covers every specifier the framework imports', () => {
        const seam = readJson(ws, 'apps/acme/src/app-config/package.json')
        // A name of its own, taken under the framework's name: a `link:` is unlinked by pnpm's add, remove and update.
        expect(seam.name).toBe('acme-app-config')
        expect(read(ws, 'pnpm-workspace.yaml')).toMatch(/^ {4}- apps\/\*\/src\/app-config$/m)
        const exportsMap: Record<string, string> = seam.exports
        const resolve = (subpath: string) => {
            if (exportsMap[subpath]) return exportsMap[subpath]
            for (const [key, value] of Object.entries(exportsMap)) {
                if (!key.includes('*')) continue
                const [before, after] = key.split('*') as [string, string]
                if (subpath.startsWith(before) && subpath.endsWith(after))
                    // Every `*` in the target takes the matched text, as Node resolves a pattern export.
                    return value.replaceAll('*', subpath.slice(before.length, subpath.length - after.length))
            }
            return undefined
        }
        expect(SEAM_SPECIFIERS.length).toBeGreaterThan(10)
        for (const specifier of SEAM_SPECIFIERS) {
            const target = resolve(`./${specifier.slice('@sssb/app-config/'.length)}`)
            expect(target, specifier).toBeDefined()
            expect(existsSync(path.join(ws, 'apps/acme/src/app-config', target ?? '')), specifier).toBe(true)
        }
        const app = readJson(ws, 'apps/acme/package.json')
        expect(app.dependencies['@sssb/app-config']).toBe('workspace:acme-app-config@*')
        // The app's module type, which a nested package.json would otherwise reset below it.
        expect(seam.type).toBe(app.type)
    })

    it('depends on @sssb packages at the generator’s version, and takes nothing from SSSB’s workspace', () => {
        const version = readJson(REPO, 'packages/create/package.json').version
        const app = readJson(ws, 'apps/acme/package.json')
        expect(app.dependencies['@sssb/kit']).toBe(`^${version}`)
        expect(app.devDependencies['@sssb/tools']).toBe(`^${version}`)
        expect(app.devDependencies['@sssb/eslint-plugin']).toBe(`^${version}`)
        expect(readJson(ws, 'apps/acme/infra/package.json').dependencies['@sssb/cdk']).toBe(`^${version}`)
        expect(readJson(ws, 'package.json').devDependencies['@sssb/tools']).toBe(`^${version}`)
        const tsconfig = readJson(ws, 'apps/acme/tsconfig.json')
        expect(tsconfig.compilerOptions.paths).toEqual({ '@/*': ['./src/*'] })
        const workspace = read(ws, 'pnpm-workspace.yaml')
        expect(workspace).toMatch(/^dedupePeerDependents: false$/m)
        expect(workspace).toMatch(/^allowBuilds:$/m)
        expect(workspace).toMatch(
            /^peerDependencyRules:\n {4}allowedVersions:\n {8}'eslint-plugin-react>eslint': '10'\n {8}'eslint-plugin-jsx-a11y>eslint': '10'$/m,
        )
        expect(workspace).toMatch(/^minimumReleaseAgeExclude:\n {4}- '@sssb\/\*'$/m)
        expect(workspace).not.toMatch(/^overrides:/m)
    })

    it('with --sssb <dir>, depends on each @sssb package by its tarball', () => {
        const tarballs = makeTestTmpDir('create-tarballs-')
        for (const pkg of ['kit', 'tools', 'eslint-plugin', 'cdk', 'create'])
            writeFileSync(path.join(tarballs, `sssb-${pkg}-${VERSION}.tgz`), '')
        const out = path.join(makeTestTmpDir('create-file-'), 'ws')
        generate({ templateDir: template, target: out, slug: 'acme', name: 'Acme', sssb: tarballs })
        const file = (pkg: string) => `file:${path.join(tarballs, `sssb-${pkg}-${VERSION}.tgz`)}`
        const app = readJson(out, 'apps/acme/package.json')
        expect(app.dependencies['@sssb/kit']).toBe(file('kit'))
        expect(app.devDependencies['@sssb/tools']).toBe(file('tools'))
        expect(app.devDependencies['@sssb/eslint-plugin']).toBe(file('eslint-plugin'))
        expect(readJson(out, 'apps/acme/infra/package.json').dependencies['@sssb/cdk']).toBe(file('cdk'))
        // @sssb/cdk's peer, which the infra installs itself: no override sends one package's dependency anywhere.
        expect(readJson(out, 'apps/acme/infra/package.json').dependencies['@sssb/tools']).toBe(file('tools'))
        expect(readJson(out, 'package.json').devDependencies['@sssb/tools']).toBe(file('tools'))
        expect(read(out, 'pnpm-workspace.yaml')).not.toMatch(/^overrides:/m)

        // A directory missing one is refused; so is a value that is neither a directory nor a version.
        const partial = makeTestTmpDir('create-partial-')
        writeFileSync(path.join(partial, `sssb-kit-${VERSION}.tgz`), '')
        const again = path.join(makeTestTmpDir('create-file-'), 'ws')
        const run = (sssb: string) => () =>
            generate({ templateDir: template, target: again, slug: 'a', name: 'A', sssb })
        expect(run(partial)).toThrow(/expected one sssb-tools-<version>\.tgz/)
        expect(run('latest')).toThrow(/neither a directory of tarballs nor a version/)
        // Tarballs of two releases: the @sssb packages are one fixed group.
        const mixed = makeTestTmpDir('create-mixed-')
        for (const pkg of ['kit', 'tools', 'eslint-plugin', 'cdk'])
            writeFileSync(path.join(mixed, `sssb-${pkg}-${pkg === 'tools' ? '0.9.1' : '0.9.0'}.tgz`), '')
        expect(run(mixed)).toThrow(CreateError)
        expect(run(mixed)).toThrow(
            /different versions \(@sssb\/kit, @sssb\/eslint-plugin, @sssb\/cdk 0\.9\.0; @sssb\/tools 0\.9\.1\)/,
        )
        expect(existsSync(again)).toBe(false)
        generate({ templateDir: template, target: again, slug: 'a', name: 'A', sssb: VERSION })
        expect(readJson(again, 'apps/a/package.json').dependencies['@sssb/kit']).toBe(VERSION)
    })

    // The workspace's guide copy is stamped with the hash of the guide packed into the generator: another version's
    // @sssb/kit ships another guide, and `sssb doctor` would fail the first `pnpm verify`.
    it("refuses --sssb of any version but the generator's own", () => {
        // A version that is never the generator's own: the next minor. A fixed literal here broke the release commit
        // the day the packages reached it (v0.9.0).
        const [major, minor] = VERSION.split('.').map(Number)
        const OTHER = `${major}.${minor + 1}.0`
        const other = makeTestTmpDir('create-other-')
        for (const pkg of ['kit', 'tools', 'eslint-plugin', 'cdk'])
            writeFileSync(path.join(other, `sssb-${pkg}-${OTHER}.tgz`), '')
        const run = (sssb: string) => () =>
            generate({
                templateDir: template,
                target: path.join(makeTestTmpDir('create-version-'), 'ws'),
                slug: 'a',
                name: 'A',
                sssb,
            })
        expect(run(other)).toThrow(CreateError)
        expect(run(other)).toThrow(
            new RegExp(
                `is @sssb ${escapeRegExp(OTHER)}, and this generator writes workspaces of @sssb ${escapeRegExp(VERSION)}`,
            ),
        )
        for (const version of [OTHER, `^${OTHER}`, `${VERSION}-rc.1`])
            expect(run(version), version).toThrow(/run @sssb\/create@/)
        for (const version of [VERSION, `^${VERSION}`, `~${VERSION}`]) expect(run(version), version).not.toThrow()
    })

    it('refuses a target that is not an empty directory', () => {
        const parent = makeTestTmpDir('create-occupied-')
        writeFileSync(path.join(parent, 'README.md'), 'mine')
        expect(() => generate({ templateDir: template, target: parent, slug: 'a', name: 'A' })).toThrow(CreateError)
        expect(() => generate({ templateDir: template, target: parent, slug: 'a', name: 'A' })).toThrow(/not an empty/)
        expect(read(parent, 'README.md')).toBe('mine')
        const file = path.join(parent, 'README.md')
        expect(() => generate({ templateDir: template, target: file, slug: 'a', name: 'A' })).toThrow(/not an empty/)
        // An empty directory is fine.
        const empty = path.join(parent, 'empty')
        mkdirSync(empty)
        generate({ templateDir: template, target: empty, slug: 'a', name: 'A' })
        expect(existsSync(path.join(empty, 'apps/a/package.json'))).toBe(true)
    })

    // Its first `pnpm lint` runs `prettier --check .`, under the workspace's own .prettierrc.json and .editorconfig.
    it("is formatted as the workspace's own Prettier would format it", () => {
        expect(prettierCheck(ws)).toBe('')
    })

    /**
     * A LOCAL GREEN IS A CI GREEN: `pnpm verify` runs every script SSSB's reusable workflow's jobs run (read from
     * `sssb ci`'s source: the root scripts its jobs look up, the checks it runs in each app) and every script the
     * workspace's own workflow job runs. Only the secret scan is CI's alone.
     */
    it("verifies what CI runs: every job of SSSB's reusable workflow, and the workspace's own", () => {
        const scripts: Record<string, string> = readJson(ws, 'package.json').scripts
        const ran = new Set([...scripts['verify']!.matchAll(/'pnpm:([^']+)'|pnpm ([\w:-]+)/g)].map((m) => m[1] ?? m[2]))
        for (const name of ran) expect(scripts, `verify runs ${name}`).toHaveProperty([name!])

        const ci = read(REPO, 'packages/tools/src/commands/ci.js')
        const rootScripts = [...ci.matchAll(/rootScript\(root, job, \[([^\]]+)\]\)/g)].map((m) =>
            [...m[1]!.matchAll(/'([^']+)'/g)].map((n) => n[1]!).find((name) => name in scripts),
        )
        expect(rootScripts).toEqual(['lint', 'typecheck', 'test:coverage', 'test:contract'])
        const inApps = [...ci.matchAll(/checks\.push\(\['([\w-]+)'/g)].map((m) => m[1])
        // check-fences in each app, then over the workspace's own packages (`--packages`).
        expect(inApps).toEqual(['check-fences', 'check-fences', 'doctor', 'check-e2e'])
        const demoSteps = /for \(const step of (\[[^\]]+\])\)/.exec(ci)?.[1]
        expect(demoSteps).toBe("['build:demo-static', 'check:demo-size', 'e2e:demo-static']")
        const workspaceJob = [
            ...read(ws, '.github/workflows/checks.yml').matchAll(/^ +- run: pnpm (?!install)(\S+)$/gm),
        ]
        expect(workspaceJob.map((m) => m[1])).toEqual(['knip', 'jscpd'])
        for (const name of [
            ...rootScripts,
            'check:fences', // check-fences, in each app and over the workspace's own packages
            'sssb:doctor',
            'check:e2e',
            'test:e2e', // the e2e job
            'build:demo-static', // the demo-static job
            'check:demo-size',
            'e2e:demo-static',
            'synth', // the synth job
            ...workspaceJob.map((m) => m[1]),
        ])
            expect([...ran], `verify runs ${name}`).toContain(name)
        expect(scripts['check:fences']).toBe(
            "pnpm --filter './apps/*' --fail-if-no-match exec sssb check-fences && sssb check-fences --packages",
        )
        // Pack and consume's composition check, which also refuses a script that can pass with a gate not run.
        expect(verifyGateProblems(scripts).problems).toEqual([])
    })

    it("typechecks each app's infra/, as the starter's own typecheck does in SSSB's repository", () => {
        for (const app of [path.join(REPO, 'apps/starter'), path.join(ws, 'apps/acme')])
            expect(readJson(app, 'package.json').scripts.typecheck).toMatch(/ && tsc --noEmit -p infra$/)
        expect(readJson(ws, 'package.json').scripts.typecheck).toMatch(
            /^pnpm --filter '\.\/apps\/\*' --fail-if-no-match typecheck /,
        )
        expect(read(ws, 'apps/acme/infra/tsconfig.json')).toBe(read(REPO, 'apps/starter/infra/tsconfig.json'))
        const program = execFileSync(
            path.join(REPO, 'node_modules/.bin/tsc'),
            ['-p', 'apps/starter/infra', '--listFilesOnly'],
            { cwd: REPO, encoding: 'utf8' },
        ).split('\n')
        for (const file of ['infra/app.ts', 'infra/lib/tags.ts', 'config/params.ts'])
            expect(program).toContain(path.join(REPO, 'apps/starter', file))
        // Not the app's own program: `next build` typechecks that one, and the CDK's declarations have no place there.
        expect(program.filter((file) => file.startsWith(path.join(REPO, 'apps/starter/src/')))).toEqual([])
    })

    it('writes YAML that reads back as what it holds, quoted as Prettier quotes it', () => {
        const tarballs = path.join(makeTestTmpDir('create-yaml-'), `it's "odd" #1: here`)
        mkdirSync(tarballs)
        for (const pkg of ['kit', 'tools', 'eslint-plugin', 'cdk'])
            writeFileSync(path.join(tarballs, `sssb-${pkg}-${VERSION}.tgz`), '')
        const out = path.join(makeTestTmpDir('create-yaml-out-'), 'ws')
        generate({ templateDir: template, target: out, slug: 'acme', name: 'Acme', sssb: tarballs })
        const workspace = parseYaml(read(out, 'pnpm-workspace.yaml'))
        // No overrides: no SSSB package depends on another (@sssb/tools is @sssb/cdk's peer), so each package's own
        // `file:` tarball is all an install needs, with pnpm's default blockExoticSubdeps on.
        expect(workspace.overrides).toBeUndefined()
        const infra = readJson(out, 'apps/acme/infra/package.json')
        for (const pkg of ['cdk', 'tools'])
            expect(infra.dependencies[`@sssb/${pkg}`]).toBe(`file:${path.join(tarballs, `sssb-${pkg}-${VERSION}.tgz`)}`)
        expect(workspace.allowBuilds).toEqual(parseYaml(read(REPO, 'pnpm-workspace.yaml')).allowBuilds)
        expect(prettierCheck(out)).toBe('')
        for (const file of filesUnder(out).filter((f) => /\.ya?ml$/.test(f)))
            expect(() => parseYaml(read(out, file))).not.toThrow()
        // The approvals' comments were SSSB's, about SSSB's repository; the generated block speaks for itself.
        expect(read(ws, 'pnpm-workspace.yaml')).not.toMatch(/this repo|adopter/)
    })

    // One case per name: a generation and a Prettier pass over the whole workspace each, 0.7 s alone under coverage. The
    // eight shared one case once, 5.5 s alone under coverage, 17 s on CI's coverage run and 28 s in a loaded full run, so
    // its cost grew with every name added and the case's limit had to be sized for the sum (safeinsights/sssb#1107).
    it.each([
        'O\'Brien "Labs"',
        'Ünïcødé 研究 🚀',
        '1. Numbered',
        'R&D: Portal (Beta)!',
        'W'.repeat(60),
        '50% Study; Q&A = Help',
        'Acme ~ Lab_1 snake_case',
        'C# Lab #1 of C#',
    ])(
        'carries the display name %j into every file it lands in, Prettier-stable and parseable',
        (name) => {
            const out = path.join(makeTestTmpDir('create-name-'), 'ws')
            generate({ templateDir: template, target: out, slug: 'acme', name })
            expect(prettierCheck(out), name).toBe('')
            const layout = path.join(out, 'apps/acme/src/app/[locale]/layout.tsx')
            const source = ts.createSourceFile(
                layout,
                read(out, 'apps/acme/src/app/[locale]/layout.tsx'),
                ts.ScriptTarget.Latest,
                true,
                ts.ScriptKind.TSX,
            )
            expect((source as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics, name).toEqual([])
            expect(readJson(out, 'apps/acme/messages/es.json').welcome.appName).toBe(name)
            expect(read(out, 'README.md')).toMatch(new RegExp(`^# ${escapeRegExp(name)}\n`))
        },
        60_000,
    )

    it('refuses a display name that a command line or a Markdown heading would misread', () => {
        const run = (name: string) => () =>
            generate({
                templateDir: template,
                target: path.join(makeTestTmpDir('create-name-'), 'ws'),
                slug: 'a',
                name,
            })
        expect(run('Line\nBreak')).toThrow(CreateError)
        expect(run('*Emph*')).toThrow(/uses "\*"/)
    })

    it('refuses a slug that would name a package like a dependency the workspace installs', () => {
        const run = (slug: string) => () =>
            generate({
                templateDir: template,
                target: path.join(makeTestTmpDir('create-slug-'), 'ws'),
                slug,
                name: 'A',
            })
        expect(run('ws')).toThrow(CreateError)
        expect(run('ws')).toThrow(/the slug "ws" would name a package "ws", which is also a dependency/)
        expect(run('react')).toThrow(/would name a package "react"/)
        // Only what a generated workspace installs (pack and consume's seed), not this repository's own tooling.
        for (const slug of ['events', 'history', 'open', 'cookies']) expect(run(slug), slug).not.toThrow()
    })

    // `sssb doctor` fails a workspace without the app guide's stamped copy, so it is written as `sssb guide` writes it.
    it("carries the app guide's copy, byte for byte what `sssb guide` writes", () => {
        const out = path.join(makeTestTmpDir('create-guide-'), 'sssb-guide.md')
        const sssb = spawnSync(
            process.execPath,
            [path.join(REPO, 'packages/tools/bin/sssb.js'), 'guide', '--app', 'apps/starter', '--out', out],
            { cwd: REPO, encoding: 'utf8' },
        )
        expect(sssb.status, sssb.stderr).toBe(0)
        expect(read(ws, '.claude/sssb-guide.md')).toBe(readFileSync(out, 'utf8'))
        // And its topic files, beside it under the same stamp (safeinsights/sssb#846).
        const topics = readdirSync(path.join(REPO, 'packages/kit/src/guide'))
        expect(topics.length).toBeGreaterThan(0)
        for (const name of topics)
            expect(read(ws, `.claude/sssb-guide/${name}`), name).toBe(
                readFileSync(path.join(path.dirname(out), 'sssb-guide', name), 'utf8'),
            )
    })

    it('refuses a workspace: dependency on a package the workspace lacks, the seam alias aside', () => {
        const broken = path.join(makeTestTmpDir('create-workspace-dep-'), 'template')
        cpSync(template, broken, { recursive: true })
        const manifest = path.join(broken, 'app/package.json')
        const json = JSON.parse(readFileSync(manifest, 'utf8'))
        const run = (spec: string) => () => {
            writeFileSync(manifest, JSON.stringify({ ...json, dependencies: { ...json.dependencies, gone: spec } }))
            generate({
                templateDir: broken,
                target: path.join(makeTestTmpDir('create-ws-dep-'), 'ws'),
                slug: 'acme',
                name: 'A',
            })
        }
        expect(run('workspace:*')).toThrow(/apps\/acme\/package\.json still depends on gone by workspace: protocol/)
        expect(run('workspace:@other/gone@^1')).toThrow(/still depends on @other\/gone by workspace: protocol/)
        // The seam's own package, under an alias of its own.
        expect(run('workspace:acme-app-config@*')).not.toThrow()
        // A package whose manifest is there but that no pnpm-workspace.yaml glob covers is not the workspace's.
        mkdirSync(path.join(broken, 'app/vendor/stray'), { recursive: true })
        writeFileSync(path.join(broken, 'app/vendor/stray/package.json'), JSON.stringify({ name: 'stray' }))
        expect(run('workspace:stray@*')).toThrow(/still depends on stray by workspace: protocol/)
    })

    it('claims no licence for the workspace’s packages', () => {
        for (const file of filesUnder(ws).filter((f) => path.basename(f) === 'package.json'))
            expect(readJson(ws, file), file).not.toHaveProperty('license')
    })

    it('leaves nothing behind when it fails part-way, and turns filesystem surprises into a message', () => {
        // A template whose identity moved: generation fails after the app is copied.
        const broken = path.join(makeTestTmpDir('create-broken-'), 'template')
        cpSync(template, broken, { recursive: true })
        writeFileSync(path.join(broken, 'app/config/app.ts'), 'export {}\n')
        const parent = makeTestTmpDir('create-partway-')
        const into = (templateDir: string, target: string) => () =>
            generate({ templateDir, target: path.join(parent, target), slug: 'acme', name: 'Acme' })
        expect(into(broken, 'ws')).toThrow(/declares no APP_SLUG/)
        expect(readdirSync(parent)).toEqual([])
        expect(into(broken, 'made/for/it/ws')).toThrow(/declares no APP_SLUG/)
        expect(readdirSync(parent)).toEqual([])
        mkdirSync(path.join(parent, 'empty'))
        expect(into(broken, 'empty')).toThrow(/declares no APP_SLUG/)
        expect(readdirSync(parent)).toEqual(['empty'])
        expect(readdirSync(path.join(parent, 'empty'))).toEqual([])

        symlinkSync(path.join(parent, 'nowhere'), path.join(parent, 'dangling'))
        expect(into(template, 'dangling')).toThrow(CreateError)
        expect(into(template, 'dangling')).toThrow(/is a symbolic link/)

        const locked = path.join(parent, 'locked')
        mkdirSync(locked, { mode: 0o555 })
        try {
            expect(into(template, 'locked/ws')).toThrow(CreateError)
            expect(into(template, 'locked/ws')).toThrow(/could not write the workspace: EACCES/)
        } finally {
            chmodSync(locked, 0o755)
        }
    })

    // `pnpm create @sssb .` from inside it, a mount point, a directory with its own mode or ACLs, in a parent the user
    // cannot write: the target is the user's, so the workspace is moved into it, never put in its place.
    it('never removes or replaces an existing target: the same directory, its mode kept, in a parent it cannot write', () => {
        const parent = makeTestTmpDir('create-keep-')
        const target = path.join(parent, 'ws')
        mkdirSync(target)
        chmodSync(target, 0o2770)
        const before = statSync(target)
        chmodSync(parent, 0o555)
        try {
            generate({ templateDir: template, target, slug: 'acme', name: 'Acme' })
        } finally {
            chmodSync(parent, 0o755)
        }
        const after = statSync(target)
        expect([after.ino, after.mode]).toEqual([before.ino, before.mode])
        expect(readdirSync(parent)).toEqual(['ws'])
        expect(readdirSync(target).filter((entry) => entry.includes('sssb-create'))).toEqual([])
        expect(existsSync(path.join(target, 'apps/acme/package.json'))).toBe(true)
    })

    // `git init` or `gh repo clone` of a new repository, the Finder, a filesystem root: still an empty directory.
    it('counts a directory holding only .git, .DS_Store or lost+found as empty, and leaves them as they were', () => {
        const parent = makeTestTmpDir('create-left-alone-')
        const target = path.join(parent, 'ws')
        mkdirSync(path.join(target, '.git'), { recursive: true })
        writeFileSync(path.join(target, '.git/HEAD'), 'ref: refs/heads/main\n')
        writeFileSync(path.join(target, '.DS_Store'), 'finder')
        mkdirSync(path.join(target, 'lost+found'))
        const leftAlone = ['.DS_Store', '.git', 'lost+found']
        // A failure part-way removes what it wrote, and none of them.
        const broken = path.join(makeTestTmpDir('create-broken-'), 'template')
        cpSync(template, broken, { recursive: true })
        writeFileSync(path.join(broken, 'app/config/app.ts'), 'export {}\n')
        expect(() => generate({ templateDir: broken, target, slug: 'acme', name: 'Acme' })).toThrow(/no APP_SLUG/)
        expect(readdirSync(target).sort()).toEqual(leftAlone)
        generate({ templateDir: template, target, slug: 'acme', name: 'Acme' })
        expect(existsSync(path.join(target, 'apps/acme/package.json'))).toBe(true)
        expect(read(target, '.git/HEAD')).toBe('ref: refs/heads/main\n')
        expect(read(target, '.DS_Store')).toBe('finder')
        expect(readdirSync(path.join(target, 'lost+found'))).toEqual([])
        // A workspace that would write one of them never replaces (or, failing, removes) the one already there.
        const finder = path.join(makeTestTmpDir('create-finder-'), 'template')
        cpSync(template, finder, { recursive: true })
        writeFileSync(path.join(finder, 'root/_dot_DS_Store'), 'template')
        const kept = path.join(makeTestTmpDir('create-finder-out-'), 'ws')
        mkdirSync(kept)
        writeFileSync(path.join(kept, '.DS_Store'), 'finder')
        expect(() => generate({ templateDir: finder, target: kept, slug: 'a', name: 'A' })).toThrow(
            /already holds \.DS_Store, which the workspace would replace/,
        )
        expect(readdirSync(kept)).toEqual(['.DS_Store'])
        expect(read(kept, '.DS_Store')).toBe('finder')
        // Anything else is not empty.
        for (const entry of ['.gitignore', '.github', 'notes.txt']) {
            const other = path.join(makeTestTmpDir('create-not-empty-'), 'ws')
            mkdirSync(path.join(other, '.git'), { recursive: true })
            writeFileSync(path.join(other, entry), '')
            expect(() => generate({ templateDir: template, target: other, slug: 'a', name: 'A' }), entry).toThrow(
                /already exists and is not an empty directory/,
            )
            expect(readdirSync(other).sort(), entry).toEqual(['.git', entry].sort())
        }
    })

    /** Runs `generate` in a child that writes `arrival` into the target as the workspace's first file is copied. */
    function generateWhileArriving(target: string, arrival: string) {
        const script = path.join(makeTestTmpDir('create-arrival-'), 'run.mjs')
        const generator = pathToFileURL(path.join(REPO, 'packages/create/src/generate.js')).href
        writeFileSync(
            script,
            [
                "import fs from 'node:fs'",
                "import { syncBuiltinESMExports } from 'node:module'",
                `import { generate } from '${generator}'`,
                'const [options, arrival] = [JSON.parse(process.argv[2]), process.argv[3]]',
                'const cpSync = fs.cpSync',
                'fs.cpSync = (...args) => {',
                '    fs.cpSync = cpSync',
                '    syncBuiltinESMExports()',
                '    fs.writeFileSync(`${options.target}/${arrival}`, "")',
                '    return cpSync(...args)',
                '}',
                'syncBuiltinESMExports()',
                'generate(options)',
                '',
            ].join('\n'),
        )
        const options = { templateDir: template, target, slug: 'acme', name: 'Acme' }
        return spawnSync(process.execPath, [script, JSON.stringify(options), arrival], { encoding: 'utf8' })
    }

    it('lets a .DS_Store arrive while it writes, and refuses anything else that does', () => {
        const target = path.join(makeTestTmpDir('create-arrival-out-'), 'ws')
        mkdirSync(target)
        const finder = generateWhileArriving(target, '.DS_Store')
        expect(finder.stderr).toBe('')
        expect(finder.status).toBe(0)
        expect(existsSync(path.join(target, 'apps/acme/package.json'))).toBe(true)
        expect(existsSync(path.join(target, '.DS_Store'))).toBe(true)

        const other = path.join(makeTestTmpDir('create-arrival-out-'), 'ws')
        mkdirSync(other)
        const notes = generateWhileArriving(other, 'notes.txt')
        expect(notes.status).toBe(1)
        expect(notes.stderr).toContain('gained notes.txt while the workspace was written')
        expect(readdirSync(other)).toEqual(['notes.txt'])
    })

    /**
     * A signal part-way leaves nothing (what was there before stays). `poll` runs `generate` inside an I/O callback, as
     * the command does after its confirmation prompt (`main()` resumes from stdin's read callback): there the event
     * loop's next check phase comes before its next poll phase, the only one where libuv reads a pending signal. The
     * child then waits as the command does (signalsSettled) and exits 0, so a signal not dispatched by then is dropped.
     */
    it('leaves nothing behind when SIGINT, SIGTERM or SIGHUP comes part-way, from an I/O callback too', async () => {
        // A template with thousands of files more, so the write lasts long enough to be interrupted.
        const big = path.join(makeTestTmpDir('create-big-'), 'template')
        cpSync(template, big, { recursive: true })
        mkdirSync(path.join(big, 'app/bulk'))
        for (let index = 0; index < 4000; index += 1) writeFileSync(path.join(big, `app/bulk/f${index}.txt`), '')
        const script = path.join(makeTestTmpDir('create-signal-'), 'run.mjs')
        const src = (file: string) => pathToFileURL(path.join(REPO, 'packages/create/src', file)).href
        writeFileSync(
            script,
            [
                "import { readFile } from 'node:fs'",
                `import { generate } from '${src('generate.js')}'`,
                `import { signalsSettled } from '${src('signals.js')}'`,
                'const [options, mode] = [JSON.parse(process.argv[2]), process.argv[3]]',
                'const run = async () => {',
                '    generate(options)',
                '    await signalsSettled()',
                "    console.log('Created')",
                '    process.exit(0)',
                '}',
                "if (mode === 'poll') readFile(process.argv[1], () => void run())",
                'else void run()',
                '',
            ].join('\n'),
        )
        for (const [signal, existing, mode] of [
            ['SIGINT', false, 'poll'],
            ['SIGINT', true, 'top'],
            ['SIGTERM', true, 'poll'],
            ['SIGHUP', false, 'poll'],
        ] as const) {
            const what = `${signal} ${mode}${existing ? ' existing' : ''}`
            const parent = makeTestTmpDir('create-signal-parent-')
            const target = path.join(parent, 'ws')
            if (existing) {
                mkdirSync(path.join(target, '.git'), { recursive: true })
                writeFileSync(path.join(target, '.DS_Store'), '')
            }
            const options = { templateDir: big, target, slug: 'acme', name: 'Acme' }
            const child = spawn(process.execPath, [script, JSON.stringify(options), mode], { stdio: 'ignore' })
            const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, signal: sig })))
            const staged = () =>
                [parent, target].some(
                    (dir) => existsSync(dir) && readdirSync(dir).some((e) => e.includes('sssb-create-')),
                )
            const until = Date.now() + 20_000
            while (!staged() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 1))
            expect(staged(), `${what}: the stage appeared`).toBe(true)
            child.kill(signal)
            expect(await exited, what).toEqual({ code: null, signal })
            expect(readdirSync(parent), what).toEqual(existing ? ['ws'] : [])
            if (existing) expect(readdirSync(target).sort(), what).toEqual(['.DS_Store', '.git'])
        }
    }, 60_000)
})

describe('@sssb/create: the command', () => {
    const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })

    it('generates from a checkout of SSSB, building the template on the way', () => {
        const target = path.join(makeTestTmpDir('create-cli-'), 'research hub')
        const result = cli([target, '--slug', 'research-hub', '--repo', 'acme/hub', '--yes'])
        // Only warnings (an unpushed pin, a file the template leaves out), never an error.
        expect(
            result.stderr
                .split('\n')
                .filter(
                    (line) =>
                        line.startsWith('@sssb/create:') &&
                        !/^@sssb\/create: (WARNING: |left out of the template)/.test(line),
                ),
        ).toEqual([])
        expect(result.stderr).not.toMatch(/\n\s+at /)
        expect(result.status).toBe(0)
        expect(result.stdout).toContain('Created Research Hub in')
        expect(result.stdout).toMatch(
            /Its port slot is "[a-z0-9-]+": port 3700 in a main checkout, [A-Z0-9_]+_PORT overrides it\./,
        )
        expect(result.stdout).toContain(`  cd '${target}'\n`)
        expect(result.stdout).toContain('`sssb / all-checks`')
        expect(result.stdout).toContain('Still to fill in: the code owner in CODEOWNERS (--owner)')
        expect(result.stdout).toContain(`\n  ${PLAYWRIGHT_INSTALL}\n`)
        expect(result.stdout).not.toMatch(/^ {2}pnpm exec playwright/m)
        expect(result.stdout).toContain('`pnpm dev` then runs the app')
        expect(readJson(target, 'apps/research-hub/package.json').name).toBe('research-hub')
    })

    it('prints its usage, and fails with it on a bad argument', () => {
        expect(cli(['--help'])).toMatchObject({ status: 0, stdout: expect.stringContaining('--workflow-ref <sha>') })
        const bad = cli(['ws', '--slug', 'Bad'])
        expect(bad.status).toBe(1)
        expect(bad.stderr).toContain('@sssb/create: "Bad" is not a valid slug')
    })
})
