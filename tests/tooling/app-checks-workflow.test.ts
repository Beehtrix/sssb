import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * The reusable workflow (.github/workflows/app-checks.yml, ADR-0014 P10) and this repository's call to it from
 * checks.yml. GitHub reads both files when a run starts, so nothing else would notice a change that drops a check:
 * a skipped job reports as a passing check, a job that never starts reports nothing, and release.yml trusts the
 * `checks` workflow's conclusion alone. These cases hold the shape that keeps every check running.
 */
const ROOT = path.resolve(__dirname, '../..')
type Step = { name?: string; run?: string; uses?: string; if?: string; env?: Record<string, string> }
type Job = {
    name?: string
    if?: string
    uses?: string
    with?: Record<string, string>
    secrets?: unknown
    needs?: string | string[]
    permissions?: Record<string, string>
    strategy?: unknown
    steps?: Step[]
}
type Workflow = {
    name: string
    on: Record<string, { inputs?: Record<string, unknown>; secrets?: unknown }>
    permissions?: Record<string, string>
    jobs: Record<string, Job>
}
const read = (file: string) => parse(readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8')) as Workflow

const reusable = read('app-checks.yml')
const checks = read('checks.yml')
/** The changeset gate, a workflow of its own that only pull requests start. */
const changeset = read('changeset.yml')

/** The reusable workflow's jobs with a docs-only fast path, and the step each runs instead of its work. */
const FAST = ['contract', 'e2e', 'demo-static', 'synth']
const SKIPPED = 'Skipped (docs-only change)'
const isSkipStep = (step: Step) => step.name === SKIPPED

type Inputs = { synth: string; split: boolean; shards: number }
// Every job that runs the unit tests, or merges them, is told the same: `--no-coverage` exactly when `coverage` is false.
const NO_COVERAGE_ENV = "${{ !inputs.coverage && 'true' || '' }}"
/**
 * Every job of the reusable workflow that runs only for some inputs: its `if`, exactly, and the same condition in
 * JavaScript, which the all-checks cases below run the verdict against. A job not listed always runs (all-checks
 * aside). The two are held together by hand, here, and the cases fail when either side moves alone.
 */
const CONDITIONS: Record<string, { if: string; runs: (inputs: Inputs) => boolean }> = {
    'all-checks': { if: 'always()', runs: () => true },
    synth: { if: "inputs.synth != ''", runs: (i) => i.synth !== '' },
    'lint-typecheck-unit': { if: 'inputs.unit-shards == 1', runs: (i) => i.shards === 1 },
    'lint-typecheck': {
        if: 'inputs.split-lint-typecheck || inputs.unit-shards > 1',
        runs: (i) => i.split || i.shards > 1,
    },
    'unit-shard': { if: 'inputs.unit-shards > 1', runs: (i) => i.shards > 1 },
    'unit-merge': { if: 'inputs.unit-shards > 1', runs: (i) => i.shards > 1 },
}

describe('app-checks.yml, the reusable workflow', () => {
    it('is called, never triggered, and takes no secrets', () => {
        expect(Object.keys(reusable.on)).toEqual(['workflow_call'])
        expect(reusable.on.workflow_call?.secrets).toBeUndefined()
        expect(Object.keys(reusable.on.workflow_call?.inputs ?? {}).sort()).toEqual([
            'apps',
            'coverage',
            'docs-only',
            'node-version-file',
            'split-lint-typecheck',
            'synth',
            'unit-shards',
        ])
    })

    // Left out, the new inputs change nothing: one `lint-typecheck-unit` job, unsharded, runs everything it always ran.
    it('runs the unit tests unsharded, beside nothing, for a caller that sets neither split input', () => {
        const inputs = reusable.on.workflow_call?.inputs ?? {}
        expect(inputs['split-lint-typecheck']).toMatchObject({ type: 'boolean', default: false })
        expect(inputs['unit-shards']).toMatchObject({ type: 'number', default: 1 })
        expect(inputs['coverage']).toMatchObject({ type: 'boolean', default: true })
    })

    it('reads the repository and nothing else, in every job', () => {
        expect(reusable.permissions).toEqual({ contents: 'read' })
        for (const [id, job] of Object.entries(reusable.jobs)) {
            if (id !== 'all-checks') expect(job.permissions, id).toEqual({ contents: 'read' })
        }
        expect(reusable.jobs['all-checks']?.permissions).toEqual({})
    })

    // all-checks is the check an adopter requires. It must wait for every other job, run whatever they did, and judge
    // each one, so a job added later is either listed in both places or this goes red.
    it('all-checks waits for every other job, whatever happened to them', () => {
        const allChecks = reusable.jobs['all-checks']!
        const others = Object.keys(reusable.jobs).filter((id) => id !== 'all-checks')
        expect(allChecks.if).toBe('always()')
        expect([allChecks.needs].flat().sort()).toEqual([...others].sort())
        expect(
            Object.fromEntries(Object.entries(reusable.jobs).flatMap(([id, job]) => (job.if ? [[id, job.if]] : []))),
        ).toEqual(Object.fromEntries(Object.entries(CONDITIONS).map(([id, c]) => [id, c.if])))
    })

    // Its script is RUN here, against every result a job can have, rather than read: a script edited to pass anything
    // would still read like one that judges.
    describe("all-checks' verdict", () => {
        const step = reusable.jobs['all-checks']!.steps!.find((s) => s.run)!
        const others = Object.keys(reusable.jobs).filter((id) => id !== 'all-checks')
        const DEFAULTS: Inputs = { synth: 'x', split: false, shards: 1 }
        const verdict = (results: Record<string, string>, inputs: Inputs, shards = String(inputs.shards)) => {
            const needs = Object.fromEntries(
                Object.entries(results).map(([job, result]) => [job, { result, outputs: {} }]),
            )
            return spawnSync('bash', ['-c', step.run!], {
                env: {
                    ...process.env,
                    NEEDS: JSON.stringify(needs),
                    SYNTH: inputs.synth,
                    SPLIT: String(inputs.split),
                    SHARDS: shards,
                },
                encoding: 'utf8',
            }).status
        }
        // What GitHub reports for each job when every job the inputs ask for ran and passed.
        const all = (result: string, inputs: Inputs) =>
            Object.fromEntries(others.map((job) => [job, (CONDITIONS[job]?.runs(inputs) ?? true) ? result : 'skipped']))
        const GRID: Inputs[] = ['', './apps/*/infra'].flatMap((synth) =>
            [false, true].flatMap((split) => [1, 2, 8].map((shards) => ({ synth, split, shards }))),
        )

        it('passes when every job succeeded, those the inputs leave out skipped, for every input', () => {
            for (const inputs of GRID) expect(verdict(all('success', inputs), inputs), JSON.stringify(inputs)).toBe(0)
        })

        it.each(others)(
            'fails when %s did not succeed, or did not skip, as the inputs say, whatever else did',
            (job) => {
                for (const inputs of GRID) {
                    const runs = CONDITIONS[job]?.runs(inputs) ?? true
                    for (const result of runs
                        ? ['failure', 'cancelled', 'skipped']
                        : ['success', 'failure', 'cancelled']) {
                        expect(verdict({ ...all('success', inputs), [job]: result }, inputs), `${job} ${result}`).toBe(
                            1,
                        )
                    }
                    const missing = all('success', inputs)
                    delete missing[job]
                    expect(verdict(missing, inputs), `${job} missing`).toBe(1)
                }
            },
        )

        // A count the matrix has no shards for runs no unit tests at all: neither the unsharded job nor a shard.
        it.each(['0', '9', '-1', '1.5', '', 'two'])('fails for unit-shards %j, whatever ran', (shards) => {
            expect(verdict(all('success', DEFAULTS), DEFAULTS, shards)).toBe(1)
            expect(verdict(all('success', { ...DEFAULTS, shards: 2 }), DEFAULTS, shards)).toBe(1)
        })

        it('fails when synth was skipped although asked for, or ran although not', () => {
            expect(verdict({ ...all('success', DEFAULTS), synth: 'skipped' }, DEFAULTS)).toBe(1)
            const none = { ...DEFAULTS, synth: '' }
            expect(verdict({ ...all('success', none), synth: 'success' }, none)).toBe(1)
        })
    })

    // Orchestration only (ADR-0014 part 7): each job's work is one `sssb ci <job>` command, exactly, so its logic comes
    // from the caller's lockfile; nothing may soften it (`|| true`, a step `if`, `continue-on-error`). No step splices an
    // input or a matrix value into its shell text, where an app directory's name would become code: they arrive as
    // environment variables. Setup steps are the only others, and inline Node only where named.
    it('runs each job’s work as exactly one `pnpm exec sssb ci` command, and nothing softens it', () => {
        const WORK: Record<string, string> = {
            'lint-typecheck-unit':
                'pnpm exec sssb ci lint-typecheck-unit --apps "$APPS" ${ONLY:+--only "$ONLY"} ${NO_COVERAGE:+--no-coverage}',
            'lint-typecheck': 'pnpm exec sssb ci lint-typecheck-unit --apps "$APPS" --only lint-typecheck',
            'unit-shard':
                'pnpm exec sssb ci lint-typecheck-unit --apps "$APPS" --only unit --shard "$SHARD" ${NO_COVERAGE:+--no-coverage}',
            'unit-merge': 'pnpm exec sssb ci merge-unit --shards "$SHARDS" ${NO_COVERAGE:+--no-coverage}',
            contract: 'pnpm exec sssb ci contract',
            discover: 'pnpm exec sssb ci matrix --apps "$APPS"',
            e2e: 'pnpm exec sssb ci e2e --app "$APP" ${PROJECT:+--project "$PROJECT"}',
            'demo-static': 'pnpm exec sssb ci demo-static --app "$APP"',
            synth: 'pnpm exec sssb ci synth --filter "$SYNTH"',
        }
        const SETUP = [
            /^pnpm install --frozen-lockfile( --ignore-scripts)?$/,
            /^pnpm exec playwright install(-deps| --with-deps) chromium$/,
        ]
        const COVERAGE_SUMMARY = /^node -e "const s=require\('\.\/coverage\/coverage-summary\.json'\)/
        const INLINE_NODE: Record<string, RegExp> = {
            'lint-typecheck-unit': COVERAGE_SUMMARY,
            'unit-merge': COVERAGE_SUMMARY,
            'all-checks': /^node -e '/,
        }
        expect(Object.keys(WORK).sort()).toEqual(
            Object.keys(reusable.jobs)
                .filter((id) => id !== 'all-checks')
                .sort(),
        )
        for (const [id, job] of Object.entries(reusable.jobs)) {
            expect((job as Record<string, unknown>)['continue-on-error'], id).toBeUndefined()
            const work: Step[] = []
            for (const step of job.steps ?? []) {
                expect((step as Record<string, unknown>)['continue-on-error'], id).toBeUndefined()
                if (step.run === undefined || isSkipStep(step)) continue
                expect(step.run, `${id}: ${step.run}`).not.toMatch(/\$\{\{/)
                const command = step.run.trim()
                if (SETUP.some((pattern) => pattern.test(command))) continue
                if (INLINE_NODE[id]?.test(command)) continue
                work.push(step)
            }
            if (id === 'all-checks') {
                expect(work, id).toEqual([])
                continue
            }
            expect(
                work.map((step) => step.run!.trim()),
                id,
            ).toEqual([WORK[id]])
            // The fast path's gate, exactly, and nothing else: the docs-only fast path describe below says why.
            expect(work[0]!.if, id).toBe(FAST.includes(id) ? '${{ !inputs.docs-only }}' : undefined)
        }
    })

    // What a work step runs with is part of what it runs: an `APP` left pointing at one app runs every shard against
    // it with every shard name intact. So each work step's keys and environment are pinned, as all-checks' is, and no
    // job carries `defaults` (a `run.shell` there wraps every step) or checks out anything but the commit under test.
    // Every checkout keeps no credentials: nothing after it pushes or fetches, and an adopter's install scripts and
    // tests run in these jobs.
    it('pins each work step’s environment, all-checks’ step, and what every job checks out', () => {
        const ENV: Record<string, Record<string, string>> = {
            'lint-typecheck-unit': {
                APPS: '${{ inputs.apps }}',
                ONLY: "${{ inputs.split-lint-typecheck && 'unit' || '' }}",
                NO_COVERAGE: NO_COVERAGE_ENV,
            },
            'lint-typecheck': { APPS: '${{ inputs.apps }}' },
            'unit-shard': {
                APPS: '${{ inputs.apps }}',
                SHARD: '${{ matrix.shard }}/${{ inputs.unit-shards }}',
                NO_COVERAGE: NO_COVERAGE_ENV,
            },
            'unit-merge': { SHARDS: '${{ inputs.unit-shards }}', NO_COVERAGE: NO_COVERAGE_ENV },
            contract: { CONTRACT_DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/postgres' },
            discover: { APPS: '${{ inputs.apps }}' },
            e2e: {
                APP: '${{ matrix.shard.app }}',
                PROJECT: '${{ matrix.shard.project }}',
                NEXT_TELEMETRY_DISABLED: '1',
                E2E_BUILD: '1',
            },
            'demo-static': { APP: '${{ matrix.demo.app }}' },
            synth: { SYNTH: '${{ inputs.synth }}' },
        }
        expect((reusable as Record<string, unknown>)['env']).toBeUndefined()
        expect((reusable as Record<string, unknown>)['defaults']).toBeUndefined()
        for (const [id, job] of Object.entries(reusable.jobs)) {
            expect((job as Record<string, unknown>)['defaults'], id).toBeUndefined()
            expect((job as Record<string, unknown>)['env'], id).toBeUndefined()
            for (const step of job.steps ?? []) {
                if (step.uses?.startsWith('actions/checkout@')) {
                    expect((step as Record<string, unknown>)['with'], `${id}: checkout`).toEqual({
                        'persist-credentials': false,
                    })
                }
            }
            const work = (job.steps ?? []).filter((step) => step.run?.trim().startsWith('pnpm exec sssb ci '))
            if (id === 'all-checks') continue
            expect(work.length, id).toBe(1)
            const keys = Object.keys(work[0]!).filter((key) => key !== 'id')
            expect(keys.sort(), id).toEqual(FAST.includes(id) ? ['env', 'if', 'run'] : ['env', 'run'])
            expect(work[0]!.env, id).toEqual(ENV[id])
        }
        const judge = reusable.jobs['all-checks']!.steps!
        expect(judge.length).toBe(1)
        expect(Object.keys(judge[0]!).sort()).toEqual(['env', 'name', 'run'])
        expect(judge[0]!.env).toEqual({
            NEEDS: '${{ toJson(needs) }}',
            SYNTH: '${{ inputs.synth }}',
            SPLIT: '${{ inputs.split-lint-typecheck }}',
            SHARDS: '${{ inputs.unit-shards }}',
        })
    })

    // The unit shards: for each count the input allows, 1 to 8, the shards 1 to n; for any other, none.
    it('lists the unit shards for every count from 1 to 8, and none for any other', () => {
        const strategy = reusable.jobs['unit-shard']!.strategy as { 'fail-fast': boolean; matrix: { shard: string } }
        expect(strategy['fail-fast']).toBe(false)
        const listed = /^\$\{\{ fromJson\('(.*)'\)\[inputs\.unit-shards\] \}\}$/.exec(strategy.matrix.shard)?.[1]
        expect(listed).toBeDefined()
        const table = JSON.parse(listed!) as number[][]
        expect(table.length).toBe(9)
        table.forEach((shards, n) => expect(shards).toEqual(Array.from({ length: n }, (_, i) => i + 1)))
        // The merge waits for every shard and runs only when they all passed (an `if` with no status function).
        expect(reusable.jobs['unit-merge']!.needs).toBe('unit-shard')
    })

    // Each shard keeps its blob report under a name of its own; the merge takes exactly this run's.
    it('hands each shard’s blob report to the merge, and only this run’s', () => {
        const upload = reusable.jobs['unit-shard']!.steps!.find((s) =>
            s.uses?.startsWith('actions/upload-artifact@'),
        ) as (Step & { with?: Record<string, unknown> }) | undefined
        expect(upload?.if).toBeUndefined()
        expect(upload?.with).toEqual({
            name: 'unit-blob-${{ matrix.shard }}-of-${{ inputs.unit-shards }}',
            path: '.vitest-reports/blob-${{ matrix.shard }}-${{ inputs.unit-shards }}.json',
            'include-hidden-files': true,
            'if-no-files-found': 'error',
            'retention-days': 7,
        })
        const download = reusable.jobs['unit-merge']!.steps!.find((s) =>
            s.uses?.startsWith('actions/download-artifact@'),
        ) as (Step & { with?: Record<string, unknown> }) | undefined
        expect(download?.with).toEqual({
            pattern: 'unit-blob-*-of-${{ inputs.unit-shards }}',
            path: '.vitest-reports',
            'merge-multiple': true,
        })
    })

    // The matrices come from `discover`, never a hand-written list that an added app would not be in.
    it('takes both matrices from discover', () => {
        expect(reusable.jobs['e2e']!.strategy).toEqual({
            'fail-fast': false,
            matrix: { shard: '${{ fromJson(needs.discover.outputs.e2e) }}' },
        })
        expect(reusable.jobs['demo-static']!.strategy).toEqual({
            'fail-fast': false,
            matrix: { demo: '${{ fromJson(needs.discover.outputs.demo-static) }}' },
        })
    })
})

describe("checks.yml's call to it", () => {
    const sssb = checks.jobs['sssb']!

    // It waits for `changes`, for the docs-only input, but runs whatever `changes` did: skipped, the call would never
    // report `sssb / all-checks`.
    it('calls it by its local path, always, with no secrets and only a read', () => {
        expect(sssb.uses).toBe('./.github/workflows/app-checks.yml')
        expect(sssb.needs).toBe('changes')
        expect(sssb.if).toBe('${{ !cancelled() }}')
        expect(sssb.secrets).toBeUndefined()
        expect(sssb.permissions).toEqual({ contents: 'read' })
    })

    // No `apps`: the workspace's apps are discovered, so adding, renaming or removing an app needs no edit here, and no
    // app can be left out by a list that went stale.
    it('covers every app, and synthesizes every app’s infra', () => {
        expect(Object.keys(sssb.with ?? {}).sort()).toEqual(['coverage', 'docs-only', 'synth', 'unit-shards'])
        expect(sssb.with!['unit-shards']).toBe(2)
        // Coverage on a push to `main` only: a pull request's unit run, and an integration branch's push run, go without.
        // That holds only while nothing gates
        // on coverage: with thresholds in the root config, a pull request would merge green and the push to `main`
        // that runs them would fail, holding the release. Thresholds and this setting change together.
        expect(sssb.with!['coverage']).toBe("${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}")
        expect(readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8')).not.toMatch(/\bthresholds\s*:/)
        const infra = readdirSync(path.join(ROOT, 'apps'))
            .filter((app) => existsSync(path.join(ROOT, 'apps', app, 'infra', 'package.json')))
            .map((app) => `apps/${app}/infra`)
        expect(infra.length).toBeGreaterThan(0)
        const listed = execFileSync('pnpm', ['--filter', sssb.with!['synth']!, 'list', '--depth', '-1', '--json'], {
            cwd: ROOT,
            encoding: 'utf8',
        })
        const matched = (JSON.parse(listed) as { path: string }[]).map((pkg) => path.relative(ROOT, pkg.path)).sort()
        expect(matched).toEqual(infra.sort())
        for (const dir of infra) {
            const scripts = JSON.parse(readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8')).scripts ?? {}
            expect(typeof scripts.synth, `${dir} has a synth script`).toBe('string')
        }
        // Discovery is the root's `sssb.apps` when it has one: it must not leave an app out.
        const sssbApps = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).sssb?.apps as
            string[] | undefined
        const apps = readdirSync(path.join(ROOT, 'apps'))
            .filter((app) => existsSync(path.join(ROOT, 'apps', app, 'package.json')))
            .map((app) => `apps/${app}`)
        if (sssbApps !== undefined) expect([...sssbApps].sort()).toEqual(apps.sort())
    })

    // release.yml's CI gate (scripts/release.mjs, wait-for-checks) reads the runs of `checks.yml` by its file name.
    it('is still the workflow release.yml waits for', () => {
        expect(checks.name).toBe('checks')
        expect(readFileSync(path.join(ROOT, 'scripts/release.mjs'), 'utf8')).toContain(
            'actions/workflows/checks.yml/runs',
        )
    })
})

/** checks.yml's jobs with the integration fast path (.github/scripts/int-pr.sh), its skip step, and the gate of their work. */
const INT_FAST = ['adoption-probe', 'pack-and-consume']
const INT_SKIPPED = 'Skipped (pull request into an integration branch)'
const HEAVY = "steps.docs.outputs.docs-only != 'true' && steps.int.outputs.int-pr != 'true'"

// The docs-only fast path (.github/scripts/docs-only.sh; docs/decision-log.md, "A fast path for docs-only pull
// requests"). Each job with one still RUNS, so every check reports under its own name, and gates every step but the one
// that says it skipped; a job without one never reads the answer. Every way of getting this wrong leaves the checks
// green: a step left ungated runs on the fast path (only slower), but a step gated by the wrong expression, or a job
// that waits on `changes`, can skip real work on a change that is not documentation, or report success unrun.
describe('the docs-only fast path', () => {
    // Exactly the gate, or the gate AND one further condition that cannot run the step on its own: no `||` (which
    // binds looser than `&&`), and no status function but `failure()`.
    const gated = (step: Step, gate: string) => {
        const cond = step.if ?? ''
        if (cond === gate || cond === `\${{ ${gate} }}`) return true
        const tail = new RegExp(`^\\$\\{\\{ ${gate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} && (.+) \\}\\}$`).exec(
            cond,
        )?.[1]
        return tail !== undefined && !tail.includes('||') && !/\b(always|success|cancelled)\(\)/.test(tail)
    }

    it('defaults to the full run for a caller that does not set it', () => {
        expect(reusable.on.workflow_call?.inputs?.['docs-only']).toMatchObject({ type: 'boolean', default: false })
    })

    it.each(FAST)('%s runs one skip step on the fast path, and gates every other step', (id) => {
        const job = reusable.jobs[id]!
        const [skip, ...rest] = job.steps ?? []
        expect(skip?.name).toBe(SKIPPED)
        expect(skip?.if).toBe('inputs.docs-only')
        expect(skip?.run).toMatch(/^echo "/)
        expect(rest.length).toBeGreaterThan(0)
        for (const step of rest) expect(gated(step, '!inputs.docs-only'), `${id}: ${step.run ?? step.uses}`).toBe(true)
    })

    it('starts no database on the fast path, and Postgres 16 otherwise', () => {
        const services = (reusable.jobs['contract'] as Record<string, unknown>)['services'] as Record<
            string,
            { image: string }
        >
        expect(services['postgres']?.image).toBe("${{ !inputs.docs-only && 'postgres:16' || '' }}")
    })

    it('leaves every other job of the reusable workflow as it was', () => {
        for (const [id, job] of Object.entries(reusable.jobs)) {
            if (FAST.includes(id)) continue
            expect(JSON.stringify(job), id).not.toContain('docs-only')
        }
    })

    // checks.yml's own jobs decide with the script themselves, straight after their checkout, and never wait on
    // `changes`: a job that needs a failed job is skipped, and a skipped job reports as a passing check.
    const OWN_FAST = ['adoption-probe', 'licence-scan', 'pack-and-consume', 'repo-checks']
    // The release rehearsal (tests/tooling/release-reach.test.ts) has no fast path: `release-dry-run` waits on `changes`
    // and is skipped whole when that job says not to rehearse (safeinsights/sssb#591), and the others wait for it.
    const REHEARSAL_JOBS = ['release-dry-run-lint-typecheck', 'release-dry-run-unit', 'release-dry-run-pack']
    const ALWAYS_RUN_STEPS = ['bash .github/scripts/check-bidi.sh']

    it("sends the reusable workflow the answer, true only when `changes` said exactly 'true'", () => {
        expect(checks.jobs['sssb']!.with?.['docs-only']).toBe("${{ needs.changes.outputs.docs-only == 'true' }}")
        const changes = checks.jobs['changes'] as Job & { outputs?: Record<string, string> }
        expect(changes.outputs).toEqual({
            'docs-only': '${{ steps.docs.outputs.docs-only }}',
            rehearse: '${{ steps.rehearse.outputs.rehearse }}',
        })
        expect(changes.if).toBeUndefined()
        const decide = changes.steps?.find((step) => step.run?.includes('docs-only.sh'))
        // A script that fails leaves the job green with an empty answer, the full run, rather than failing the job.
        expect(decide).toMatchObject({
            id: 'docs',
            run: 'bash .github/scripts/docs-only.sh',
            env: { EVENT_NAME: '${{ github.event_name }}' },
            'continue-on-error': true,
        })
    })

    it.each(OWN_FAST)('%s decides after its checkout, runs one skip step, and gates the rest', (id) => {
        const job = checks.jobs[id]!
        expect(job.needs, id).toBeUndefined()
        expect(job.if, id).toBeUndefined()
        const all = (job.steps ?? []) as (Step & { id?: string; with?: Record<string, unknown> })[]
        // A job with the integration fast path as well has its decision and skip step there too: the integration
        // fast path's own describe below holds them, and its gate is the docs gate AND its own.
        const int = INT_FAST.includes(id)
        const steps = int ? all.filter((step) => step.id !== 'int' && step.name !== INT_SKIPPED) : all
        const gate = int ? HEAVY : "steps.docs.outputs.docs-only != 'true'"
        const [checkout, decide, skip, ...rest] = steps
        expect(checkout?.uses).toMatch(/^actions\/checkout@/)
        // The merge commit and its first parent: depth 2, or the whole history.
        expect([0, 2]).toContain(checkout?.with?.['fetch-depth'])
        expect(decide).toMatchObject({
            id: 'docs',
            run: 'bash .github/scripts/docs-only.sh',
            env: { EVENT_NAME: '${{ github.event_name }}' },
        })
        expect(skip?.name).toBe(SKIPPED)
        expect(skip?.if).toBe("steps.docs.outputs.docs-only == 'true'")
        expect(
            rest.some((step) => !ALWAYS_RUN_STEPS.includes(step.run ?? '')),
            `${id} has work behind the gate`,
        ).toBe(true)
        for (const step of rest) {
            if (ALWAYS_RUN_STEPS.includes(step.run ?? '')) {
                expect(step.if, step.run).toBeUndefined()
                continue
            }
            expect(gated(step, gate), `${id}: ${step.run ?? step.uses}`).toBe(true)
        }
    })

    it('leaves every other job of checks.yml without a fast path', () => {
        for (const [id, job] of Object.entries(checks.jobs)) {
            if (OWN_FAST.includes(id) || id === 'sssb' || id === 'changes') continue
            // The rehearsal's first job runs on `changes`' answer (release-reach.test.ts holds its `if`).
            if (id === 'release-dry-run') {
                expect(JSON.stringify(job), id).not.toContain('docs-only')
                expect(job.needs, id).toBe('changes')
                continue
            }
            // The rehearsal's other jobs run on the answer its first job gave (`needs`), which already holds the fast path's.
            if (REHEARSAL_JOBS.includes(id)) {
                expect(JSON.stringify(job), id).not.toContain('docs-only')
                expect(
                    [job.needs].flat().every((need) => need === 'release-dry-run' || REHEARSAL_JOBS.includes(need!)),
                    id,
                ).toBe(true)
                continue
            }
            expect(JSON.stringify(job), id).not.toContain('docs-only')
            expect(job.needs, id).toBeUndefined()
        }
    })
})

// The integration fast path (.github/scripts/int-pr.sh; docs/decisions/2026-12-19-int-pr-fast-path.md). A pull request
// into an integration branch skips the two whole-workspace jobs, which still RUN and report under their own names (both
// are required checks), and every push to an integration branch runs them in full, so the merged tree is proved after the
// merge. The ways of getting it wrong: a job that skips more than these two, a gate that skips on a push or into
// `main`, a push to an integration branch that does not trigger the workflow, or one push run cancelling another.
describe('the integration fast path', () => {
    type OwnStep = Step & { id?: string }
    const stepsOf = (id: string) => (checks.jobs[id]!.steps ?? []) as OwnStep[]

    it.each(INT_FAST)('%s decides straight after the docs-only decision, and skips with a step that says so', (id) => {
        const steps = stepsOf(id)
        const docs = steps.findIndex((step) => step.id === 'docs')
        expect(docs).toBe(1)
        expect(steps[2]).toMatchObject({
            id: 'int',
            run: 'bash .github/scripts/int-pr.sh',
            env: { EVENT_NAME: '${{ github.event_name }}', BASE_REF: '${{ github.base_ref }}' },
        })
        // No continue-on-error: a script that fails fails the job, red rather than fast.
        expect(steps[2]).not.toHaveProperty('continue-on-error')
        expect(steps[2]!.if).toBeUndefined()
        const skips = steps.filter((step) => step.name === INT_SKIPPED)
        expect(skips).toHaveLength(1)
        // Only when the docs-only skip step did not already say so.
        expect(skips[0]!.if).toBe("steps.docs.outputs.docs-only != 'true' && steps.int.outputs.int-pr == 'true'")
        expect(skips[0]!.run).toMatch(/^echo "/)
        // Its gate is both answers: a step behind the docs gate alone would run on the integration fast path.
        const work = steps.slice(3).filter((step) => step.name !== SKIPPED && step.name !== INT_SKIPPED)
        expect(work.length).toBeGreaterThan(0)
        for (const step of work) {
            const cond = step.if ?? ''
            expect(cond === HEAVY || cond.startsWith(`\${{ ${HEAVY} && `), `${id}: ${step.run ?? step.uses}`).toBe(true)
        }
    })

    it('is used by no other job: every other required check runs in full into an integration branch', () => {
        for (const [id, job] of Object.entries(checks.jobs)) {
            if (INT_FAST.includes(id)) continue
            expect(JSON.stringify(job), id).not.toMatch(/int-pr/)
        }
        // The reusable workflow's jobs (contract, e2e, the static demos, synth) take only the docs-only input.
        expect(checks.jobs['sssb']!.with?.['docs-only']).toBe("${{ needs.changes.outputs.docs-only == 'true' }}")
        expect(JSON.stringify(reusable)).not.toMatch(/int-pr|base_ref/)
    })

    // The tested tarballs are a release candidate's (release.yml reads them from `main`'s run alone): kept on a push to
    // `main`, never on an integration branch's push or a pull request.
    it("keeps pack-and-consume's tarballs on a push to main only", () => {
        const keep = stepsOf('pack-and-consume').filter(
            (step) =>
                step.name === 'keep the tested tarballs' ||
                (step as { with?: { name?: string } }).with?.name === 'sssb-tarballs',
        )
        expect(keep).toHaveLength(2)
        for (const step of keep) expect(step.if).toBe(`\${{ ${HEAVY} && github.ref == 'refs/heads/main' }}`)
    })

    // The script itself, as the runner runs it. The answer the workflow reads is the one in $GITHUB_OUTPUT, so that is
    // the one judged, each case with a file of its own (never the runner's, when this suite runs in CI); what it prints
    // must say the same.
    const decide = (env: Record<string, string>) => {
        const output = path.join(makeTestTmpDir('sssb-int-pr-'), 'output')
        writeFileSync(output, '')
        const result = spawnSync('bash', [path.join(ROOT, '.github/scripts/int-pr.sh')], {
            // The runner's environment, with the script's inputs only as each case gives them.
            env: { ...process.env, EVENT_NAME: '', BASE_REF: '', GITHUB_OUTPUT: output, ...env },
            encoding: 'utf8',
        })
        expect(result.status, result.stderr).toBe(0)
        const written = readFileSync(output, 'utf8')
        expect(written).toMatch(/^int-pr=(true|false)\n$/)
        const answer = written.slice('int-pr='.length).trim()
        expect(/^int-pr=(\w+)$/m.exec(result.stdout)?.[1], 'what it prints').toBe(answer)
        return answer
    }

    it.each(['int-p2-wave4', 'int-ports', 'integration', 'int-'])('takes it on a pull request into %s', (base) => {
        expect(decide({ EVENT_NAME: 'pull_request', BASE_REF: base })).toBe('true')
    })

    it.each([
        ['main', 'main'],
        ['a branch under int-', 'int-a/b'],
        ['a look-alike', 'integration-2'],
        ['another case', 'Int-x'],
        ['a prefix', 'int'],
        ['no base', ''],
    ])('does not take it on a pull request into %s', (_label, base) => {
        expect(decide({ EVENT_NAME: 'pull_request', BASE_REF: base })).toBe('false')
    })

    it.each(['push', 'workflow_dispatch', ''])('never takes it on a %s event, whatever the base', (event) => {
        expect(decide({ EVENT_NAME: event, BASE_REF: 'int-p2-wave4' })).toBe('false')
    })

    it('runs on every push to main and to an integration branch, as the ruleset names them', () => {
        const on = checks.on as Record<string, { branches?: string[] } | null>
        expect(on['push']).toEqual({ branches: ['main', 'integration', 'int-*'] })
        expect(on['pull_request']).toBeNull()
    })

    // A push run is never cancelled: release.yml waits for `main`'s, and the manager reads an integration branch's. Its
    // group is its branch and commit, so `main`'s run on a release commit and an integration branch cut at that commit
    // each keep their own; a pull request's newer push still cancels its older run.
    it('gives each pushed commit a run of its own, per branch, that nothing cancels', () => {
        const concurrency = (checks as unknown as { concurrency: { group: string; 'cancel-in-progress': string } })
            .concurrency
        expect(concurrency).toEqual({
            group: "checks-${{ github.event_name == 'push' && format('{0}@{1}', github.ref, github.sha) || github.ref }}",
            'cancel-in-progress': "${{ github.event_name != 'push' }}",
        })
    })
})

// Pack and consume's two jobs (ADR-0014 P2, P12): each packs every @sssb package before its shape runs, without
// installing the whole repository, and the pack-and-consume job hands its tarballs to a release candidate (P7).
describe("checks.yml's pack and consume jobs", () => {
    const JOBS = { 'adoption-probe': 'generated', 'pack-and-consume': 'multi-app' } as const
    const stepsOf = (job: string) =>
        (checks.jobs[job]!.steps ?? []) as (Step & { name?: string; with?: Record<string, string> })[]

    // `pnpm pack` needs a package's dependencies installed when its prepack builds with them, and the workspace link
    // when it has a `workspace:` dependency to resolve (ERR_PNPM_CANNOT_RESOLVE_WORKSPACE_PROTOCOL otherwise).
    it('each installs what packing every @sssb package needs, and runs its own shape', () => {
        const needed = readdirSync(path.join(ROOT, 'packages'))
            .filter((dir) => existsSync(path.join(ROOT, 'packages', dir, 'package.json')))
            .map((dir) => JSON.parse(readFileSync(path.join(ROOT, 'packages', dir, 'package.json'), 'utf8')))
            .filter((pkg) => String(pkg.name).startsWith('@sssb/'))
            .filter((pkg) => {
                const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies }
                const buildsOnPack = typeof pkg.scripts?.prepack === 'string' && Object.keys(deps).length > 0
                const linksOnPack = Object.values(deps).some((range) => String(range).startsWith('workspace:'))
                return buildsOnPack || linksOnPack
            })
            .map((pkg) => pkg.name as string)
            .sort()
        expect(needed).toEqual(expect.arrayContaining(['@sssb/cdk', '@sssb/kit']))
        for (const [job, shape] of Object.entries(JOBS)) {
            const install = stepsOf(job).find((s) => s.run?.startsWith('pnpm install'))?.run ?? ''
            expect(install, job).toMatch(/^pnpm install --frozen-lockfile --ignore-scripts( --filter \S+)+$/)
            const filters = [...install.matchAll(/--filter (\S+)/g)].map((m) => m[1]).sort()
            expect(filters, job).toEqual(needed)
            const script = stepsOf(job).find((s) => s.run?.startsWith('node scripts/pack-and-consume.mjs'))?.run
            expect(script, job).toContain(`--shape ${shape}`)
        }
    })

    // The two jobs' stores hold different sets (the generated shape installs a subset of the seed), so one key would
    // let whichever saved first hand the other a store missing what it installs.
    it('each caches under prefixes of its own', () => {
        for (const job of Object.keys(JOBS)) {
            const caches = stepsOf(job).filter((s) => s.uses?.startsWith('actions/cache@'))
            expect(caches.length, job).toBeGreaterThan(0)
            for (const cache of caches) {
                expect(cache.with?.key, job).toMatch(new RegExp(`^${job}-`))
                expect(cache.with?.['restore-keys'], job).toMatch(new RegExp(`^${job}-`))
            }
        }
    })

    // scripts/pack-and-consume.mjs packs every tarball flat into <dir>/tarballs (the directory the generator's `--sssb`
    // takes), and release.mjs `candidate` refuses a set missing any fixed-group package.
    it('keeps every tarball pack-and-consume packed, flat, as the artifact a release candidate attaches', () => {
        const keep = stepsOf('pack-and-consume').find((s) => s.name === 'keep the tested tarballs')
        expect(keep?.run).toContain('cp "$RUNNER_TEMP"/pack-and-consume/tarballs/*.tgz "$RUNNER_TEMP/sssb-tarballs/"')
        expect(
            stepsOf('pack-and-consume').find((s) => s.run?.startsWith('node scripts/pack-and-consume.mjs'))?.run,
        ).toContain('--dir "$RUNNER_TEMP/pack-and-consume"')
        const script = readFileSync(path.join(ROOT, 'scripts/pack-and-consume.mjs'), 'utf8')
        expect(script).toContain("const TARBALLS = path.join(BASE, 'tarballs')")
        expect(script).toContain("run('pnpm', ['pack', '--pack-destination', TARBALLS]")
    })
})

// The rulesets on `main` and `integration` require checks BY NAME, and a name that stops appearing blocks every PR
// (or, if the ruleset is edited to match the wrong name, lets one through). So the names are pinned here: a job
// renamed or added fails this, and the rulesets change in the same step as the merge.
describe('the check names the rulesets require', () => {
    // The names that do not depend on which apps the tree holds: a job renamed or added fails this.
    const FIXED = [
        // Pack and consume's generated shape: the packed @sssb/create's workspace, and its own verify (ADR-0014 P12).
        'adoption-probe',
        'changeset-required',
        'pack-and-consume',
        'release-plan',
        'repo-checks',
        'secret-scan',
        'sssb / all-checks',
        'sssb / contract',
        'sssb / discover',
        // Skipped in SSSB's own run, which shards the unit tests, but still reported, as synth would be.
        'sssb / lint-typecheck-unit',
        'sssb / lint-typecheck',
        'sssb / unit-merge',
        'sssb / synth',
    ]
    // A job that is NOT in the rulesets' required list (making it one is a settings change, and JP's): it is red or
    // green on a PR and holds a release back through `checks`' conclusion, but blocks no merge. `licence-scan`:
    // docs/decision-log.md, "Licence scan". `release-dry-run`: the release rehearsed through release.yml's commands,
    // publishing nothing (ADR-0014 P14). Adding a name to the rulesets moves it into FIXED.
    // `changes`: whether a pull request changes only documentation, for the reusable workflow's input; nothing is
    // judged by it, and a `changes` that fails leaves every job its full run.
    // `release-dry-run` is four jobs since safeinsights/sssb#720 (`checks.yml`): it cuts the release commit, its lint and
    // typecheck and two unit shards run on it, and packing and the publish dry run come last. None is required, so
    // `release-dry-run` alone no longer holds the suite's verdict.
    const rehearsalShards = Number(checks.jobs['sssb']!.with?.['unit-shards'] ?? 1)
    const REHEARSAL_UNIT = Array.from(
        { length: rehearsalShards },
        (_, i) => `release-dry-run-unit (${i + 1}/${rehearsalShards})`,
    )
    const ADVISORY = [
        'changes',
        'licence-scan',
        'release-dry-run',
        'release-dry-run-lint-typecheck',
        'release-dry-run-pack',
        ...REHEARSAL_UNIT,
    ]
    // One per e2e shard and one per static demo, named from the tree's own apps, so this holds whichever apps the tree
    // holds. In SSSB's own tree they are
    // `sssb / e2e (showcase)`, `sssb / e2e (showcase-destructive)`, `sssb / e2e (starter)`,
    // `sssb / demo-static (showcase)` and `sssb / demo-static (starter)`.
    const PER_APP = ['sssb / e2e (<shard>)', 'sssb / demo-static (<app>)']
    // One per unit shard, as many as checks.yml asks for: `sssb / unit (1/2)` and `sssb / unit (2/2)`.
    const unitShards = Number(checks.jobs['sssb']!.with?.['unit-shards'] ?? 1)
    const UNIT_SHARDS = Array.from({ length: unitShards }, (_, i) => `sssb / unit (${i + 1}/${unitShards})`)

    const matrix = execFileSync(process.execPath, [path.join(ROOT, 'packages/tools/bin/sssb.js'), 'ci', 'matrix'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_ACTIONS: '' },
    })
    const listOf = (label: string) =>
        JSON.parse(
            /^.*?: (.*)$/.exec(matrix.split('\n').find((line) => line.startsWith(label)) ?? '')?.[1] ?? '[]',
        ) as {
            name: string
            app: string
        }[]
    const shards = listOf('e2e shards')
    const demos = listOf('static demos')

    it('are what the two workflows produce for this tree', () => {
        expect(shards.length).toBeGreaterThan(0)
        expect(demos.length).toBeGreaterThan(0)
        const names: string[] = []
        const generic: string[] = []
        for (const [id, job] of Object.entries(checks.jobs)) {
            if (id === 'release-dry-run-unit') continue // one check per shard, named in ADVISORY
            if (id !== 'sssb') {
                names.push(job.name ?? id)
                continue
            }
            for (const [inner, called] of Object.entries(reusable.jobs)) {
                if (inner === 'e2e') {
                    generic.push('sssb / e2e (<shard>)')
                    names.push(...shards.map((s) => `sssb / e2e (${s.name})`))
                } else if (inner === 'demo-static') {
                    generic.push('sssb / demo-static (<app>)')
                    names.push(...demos.map((d) => `sssb / demo-static (${d.name})`))
                } else if (inner === 'unit-shard') {
                    names.push(...UNIT_SHARDS)
                } else names.push(`sssb / ${called.name ?? inner}`)
            }
        }
        expect(generic.sort()).toEqual([...PER_APP].sort())
        names.push(...REHEARSAL_UNIT)
        names.push(...Object.entries(changeset.jobs).map(([id, job]) => job.name ?? id))
        const expected = [
            ...FIXED,
            ...ADVISORY,
            ...UNIT_SHARDS,
            ...shards.map((s) => `sssb / e2e (${s.name})`),
            ...demos.map((d) => `sssb / demo-static (${d.name})`),
        ]
        expect(names.sort()).toEqual(expected.sort())
    })

    // GitHub can count a skipped required check as satisfied, and a commit that carries two runs of one name (a
    // pull request's that judged it and a push's that skipped it) can be read from the wrong one. So a check that
    // judges only pull requests is created only on them: no workflow a push starts holds a job of that name
    // (safeinsights/sssb#1094's skipped `changeset-required` on every integration branch's tip).
    it('reports changeset-required only from a workflow no push starts', () => {
        const pushed = readdirSync(path.join(ROOT, '.github/workflows'))
            .filter((file) => /\.ya?ml$/.test(file))
            .map((file) => ({ file, workflow: read(file) }))
            .filter(({ workflow }) => {
                // `on: push`, `on: [push, …]` and `on: { push: … }` alike.
                const on: unknown = workflow.on
                const triggers = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {})
                return triggers.includes('push')
            })
        expect(pushed.length).toBeGreaterThan(0)
        for (const { file, workflow } of pushed) {
            const names = Object.entries(workflow.jobs).map(([id, job]) => job.name ?? id)
            expect(names, file).not.toContain('changeset-required')
        }
        // Where it does live: one job, unconditional, in a workflow that pull requests alone start.
        expect(changeset.on).toEqual({ pull_request: null })
        expect(Object.keys(changeset.jobs)).toEqual(['changeset-required'])
        expect(changeset.jobs['changeset-required']).not.toHaveProperty('if')
        expect(changeset.jobs['changeset-required']?.steps?.at(-1)?.run).toBe(
            'bash .github/scripts/require-changeset.sh',
        )
    })

    // In SSSB's own tree the per-app names are pinned literally too: the rulesets require them by name, and a renamed
    // Playwright project would otherwise change them with this test still green. (A tree without both reference apps
    // skips this case.)
    it("are, in SSSB's own tree, the five the rulesets name", () => {
        const apps = readdirSync(path.join(ROOT, 'apps'))
            .filter((app) => existsSync(path.join(ROOT, 'apps', app, 'package.json')))
            .sort()
        if (!apps.includes('showcase') || !apps.includes('starter')) return
        const ours = (entry: { app?: string }) => entry.app === 'apps/showcase' || entry.app === 'apps/starter'
        expect(
            [
                ...shards.filter(ours).map((s) => `sssb / e2e (${s.name})`),
                ...demos.filter(ours).map((d) => `sssb / demo-static (${d.name})`),
            ].sort(),
        ).toEqual([
            'sssb / demo-static (showcase)',
            'sssb / demo-static (starter)',
            'sssb / e2e (showcase)',
            'sssb / e2e (showcase-destructive)',
            'sssb / e2e (starter)',
        ])
    })

    // The per-app names come from the matrix jobs' `name:` templates, which are pinned here like the fixed names.
    it('name the matrix jobs by shard and by app', () => {
        expect(reusable.jobs['e2e']!.name).toBe('e2e (${{ matrix.shard.name }})')
        expect(reusable.jobs['demo-static']!.name).toBe('demo-static (${{ matrix.demo.name }})')
        expect(reusable.jobs['unit-shard']!.name).toBe('unit (${{ matrix.shard }}/${{ inputs.unit-shards }})')
        // A skipped job shows its `name:` expression unevaluated, and this one is skipped whenever the tests are
        // sharded, so its name is its id, whatever it runs.
        expect(reusable.jobs['lint-typecheck-unit']!.name).toBeUndefined()
    })
})
