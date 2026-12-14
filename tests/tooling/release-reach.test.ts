import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { NPM_PUBLISH, NPM_PUBLISH_FLAGS } from '../../scripts/release.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * WHAT CAN REACH NPM (ADR-0014 P14). From P14 the fixed group is public, so a plain `vX.Y.Z` tag publishes it. This
 * reads every workflow in the repository and holds the one path there is: a push to `main` runs release.yml's `plan`
 * (after `checks` passes on that merge commit) and `push` (in the `release` environment, the only holder of the
 * release app's key), which tags the release commit; that tag's run is `pack` (after `checks` passes on the release
 * commit, and only for a plain tag on `main`) and then `publish`, the only job that holds an id-token in the
 * `npm-publish` environment, which npm's trusted publisher names. Nothing else runs `npm publish` except as a dry run,
 * and nothing that runs on a pull request or on another branch holds an id-token, an environment or a secret.
 *
 * What this cannot read are the settings that carry the same path on GitHub and npm (release.yml's header lists
 * what they must be): `release` admits `main` only, `npm-publish` admits `v*` tags only, a tag ruleset lets only the
 * release app create `v*`, and each package's trusted publisher names this repository, `release.yml` and `npm-publish`.
 */
const WORKFLOWS = fileURLToPath(new URL('../../.github/workflows/', import.meta.url))
// A failure swallowed (`|| true`, `|| :`, `|| exit 0`, `|| echo …`), or errors turned off (`set +e`). `:` is not a word
// character, so it cannot end in `\b` as the others do (that version never saw `|| :` at the end of a line, or before a
// space or a `;`): it is `:` not followed by what would make it part of a longer word.
const SWALLOWED_FAILURE = /\|\|\s*(?:(?:true|exit\s+0|echo)\b|:(?![\w-]))|\bset\s+\+e\b/

type Step = {
    id?: string
    name?: string
    if?: string
    run?: string
    uses?: string
    env?: Record<string, string>
    with?: Record<string, unknown>
    'continue-on-error'?: unknown
}
type Job = {
    name?: string
    if?: string
    needs?: string | string[]
    environment?: string | { name: string }
    permissions?: Record<string, string>
    steps?: Step[]
    uses?: string
    with?: Record<string, unknown>
}
type Workflow = { on: Record<string, unknown>; permissions?: unknown; jobs: Record<string, Job> }

const read = (file: string) => parse(readFileSync(path.join(WORKFLOWS, file), 'utf8')) as Workflow
const files = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))
const release = read('release.yml')
const runs = (job: Job) => (job.steps ?? []).map((s) => s.run ?? '').join('\n')
const environment = (job: Job) => (typeof job.environment === 'string' ? job.environment : job.environment?.name)
/** Every line of a script that runs a publish command, continuation lines joined. */
const publishCommands = (script: string) =>
    script
        .replace(/\\\n\s*/g, ' ')
        .split('\n')
        .map((line) => line.trim())
        .filter(
            (line) =>
                /\b(npm|pnpm|yarn)\b.*\bpublish\b|changeset\s+publish|release\.mjs\S*\s+['"]?publish\b|publishWithRetry/.test(
                    line,
                ) && !/^\s*#/.test(line),
        )

describe('the one way onto npm', () => {
    it('release.yml starts only on a push to main or a release tag: never on a PR, another branch, or by hand', () => {
        expect(Object.keys(release.on)).toEqual(['push'])
        expect(release.on.push).toEqual({
            branches: ['main'],
            tags: ['v[0-9]+.[0-9]+.[0-9]+', 'v[0-9]+.[0-9]+.[0-9]+-rc.[0-9]+'],
        })
        expect(release.permissions).toEqual({})
    })

    it('publishes from one job, which needs the pack of a plain tag on main that waited for checks', () => {
        const { pack, publish } = release.jobs
        expect(publish.needs).toBe('pack')
        expect(publish.if).toBe("needs.pack.outputs.count != '0'")
        expect(environment(publish)).toBe('npm-publish')
        expect(publish.permissions).toEqual({ contents: 'read', 'id-token': 'write' })
        // through release.mjs, which runs the pinned npm with provenance and retries a transient failure (#537)
        expect(publishCommands(runs(publish))).toEqual([
            'node scripts/release.mjs publish "$VERSION" "$GITHUB_SHA" "$file"',
        ])
        expect(runs(publish)).toMatch(/release\.mjs preflight "\$VERSION" "\$GITHUB_SHA"/)

        // a release's tag, never a candidate's, never a branch
        expect(pack.if).toBe("startsWith(github.ref, 'refs/tags/v') && !contains(github.ref_name, '-')")
        const script = runs(pack)
        const order = [
            /\^v\(0\|\[1-9\]\[0-9\]\*\)\\\.\(0\|\[1-9\]\[0-9\]\*\)\\\.\(0\|\[1-9\]\[0-9\]\*\)\$/, // a plain tag
            /git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/, // on main
            /release\.mjs wait-for-checks "\$GITHUB_SHA"/, // checks passed on the release commit
            /release\.mjs publishable "\$VERSION"/, // the public fixed group at the tag's version
            /HEAD\^:\$dir\/package\.json/, // the tag is the commit that set the version
        ].map((re) => script.search(re))
        expect(order.every((at) => at >= 0)).toBe(true)
        expect([...order].sort((a, b) => a - b)).toEqual(order)
    })

    // A gate softened in place would leave the commands above where they are: a step that may fail and go on, a step
    // that may be skipped, or a check whose answer is not required. Every step of the jobs on the way to npm is held
    // to running unconditionally and failing the job, and each gate's answer to being required.
    it('runs every step on the way to npm unconditionally, and requires each gate to say it passed', () => {
        for (const name of ['plan', 'push', 'pack', 'publish']) {
            const job = release.jobs[name] as Job & { 'continue-on-error'?: unknown }
            expect(job['continue-on-error'], name).toBeUndefined()
            for (const step of job.steps ?? []) {
                const s = step as Step & { if?: unknown; 'continue-on-error'?: unknown }
                expect(s['continue-on-error'], `${name}: ${s.name ?? s.uses ?? s.run}`).toBeUndefined()
                // `upload-artifact` steps are the one kind gated on an earlier output, and they publish nothing
                if (s.if !== undefined)
                    expect(s.uses, `${name}: ${s.name ?? s.run}`).toMatch(/^actions\/upload-artifact@/)
                // a failure swallowed (`|| true`, `|| :`, `|| exit 0`, `|| echo …`), or errors turned off (`set +e`).
                // One line is exempt by its exact text: `pack` reads a package's version before the tag's commit, and a
                // package new at that commit has none, which must read as empty rather than fail the release.
                const exempt = `before=$(git show "HEAD^:$dir/package.json" 2>/dev/null | jq -r .version || true)`
                const script = (s.run ?? '').replace(exempt, '')
                expect(script, `${name}: ${s.name}`).not.toMatch(SWALLOWED_FAILURE)
                expect((s as Step & { shell?: unknown }).shell, `${name}: ${s.name}`).toBeUndefined()
            }
        }
        const gate =
            '[ "$out" = "passed $GITHUB_SHA" ] || { echo "::error::the CI gate did not report a pass"; exit 1; }'
        for (const name of ['plan', 'pack']) {
            const script = runs(release.jobs[name])
            expect(script, name).toContain('out=$(node scripts/release.mjs wait-for-checks "$GITHUB_SHA")')
            expect(script, name).toContain(gate)
            for (const step of release.jobs[name].steps ?? []) {
                if (step.run?.includes('wait-for-checks')) expect(step.run, name).toMatch(/^set -euo pipefail\n/)
            }
        }
        expect(runs(release.jobs.push)).toContain(
            '[ "$out" = "verified $VERSION" ] || { echo "::error::verify-release did not report a pass"; exit 1; }',
        )
    })

    it('cuts a release only on main, behind checks on the merge commit, from a checked patch', () => {
        const { plan, push } = release.jobs
        expect(plan.if).toBe("github.ref == 'refs/heads/main'")
        expect(runs(plan).search(/wait-for-checks "\$GITHUB_SHA"/)).toBeLessThan(
            runs(plan).search(/release\.mjs prepare/),
        )
        expect(push.needs).toBe('plan')
        expect(environment(push)).toBe('release')
        expect(runs(push)).toMatch(/verify-release "\$VERSION"/)
        // a 0.x version, plain or a candidate, in both halves: nothing reaches 1.0.0 by this path
        for (const job of [plan, push]) {
            expect(runs(job)).toContain('^0\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-rc\\.(0|[1-9][0-9]*))?$')
        }
    })

    it("holds npm's id-token in publish alone; attest signs with one in no environment, which npm refuses", () => {
        const holders = Object.entries(release.jobs).filter(([, job]) => job.permissions?.['id-token'] === 'write')
        expect(holders.map(([name]) => name).sort()).toEqual(['attest', 'publish'])
        expect(environment(release.jobs.attest)).toBeUndefined()
        expect(release.jobs.attest.if).toBeUndefined()
        expect(release.jobs.attest.needs).toBe('candidate')
        expect(release.jobs.candidate.if).toBe(
            "startsWith(github.ref, 'refs/tags/v') && contains(github.ref_name, '-rc.')",
        )
        expect(publishCommands(runs(release.jobs.attest))).toEqual([])
    })

    // A job added to release.yml is held here before it runs: the list is the whole file, so a new one fails this test
    // until someone has said where it stands relative to the one way onto npm.
    it('has exactly the jobs this test knows, and none that publish waits on but pack', () => {
        expect(Object.keys(release.jobs).sort()).toEqual(
            ['attest', 'candidate', 'demo', 'github-release', 'pack', 'plan', 'prerelease', 'publish', 'push'].sort(),
        )
        const needs = (job: Job) => (job.needs === undefined ? [] : [job.needs].flat())
        // everything `publish` waits on, transitively
        const upstream = new Set<string>()
        for (let todo = needs(release.jobs.publish); todo.length > 0;) {
            const next = todo.pop()!
            if (!upstream.has(next)) todo.push(...needs(release.jobs[next]))
            upstream.add(next)
        }
        expect([...upstream]).toEqual(['pack'])
        // and nothing waits on `publish`: no job's success or failure is tied to npm's
        for (const [name, job] of Object.entries(release.jobs)) expect(needs(job), name).not.toContain('publish')
    })

    // A plain release's GitHub page (adoption follow-up 4) runs beside `publish`, after the same `pack`: it can neither
    // hold up nor start a publish, and holds nothing npm would take.
    it("makes a plain release's GitHub page beside publish, with no id-token, environment or secret", () => {
        const { demo, 'github-release': page } = release.jobs
        expect(demo.needs).toBe('pack')
        expect(page.needs).toEqual(['pack', 'demo'])
        // `pack`'s gates (a plain tag on main, after checks passed on it), and, as `publish`, only a tag that publishes
        expect(demo.if).toBe("needs.pack.outputs.count != '0'")
        expect(page.if).toBeUndefined()
        for (const job of [demo, page]) {
            expect(environment(job)).toBeUndefined()
            expect(JSON.stringify(job)).not.toMatch(/\bsecrets\b|id-token|npm-publish/)
            expect(publishCommands(runs(job))).toEqual([])
            for (const step of job.steps ?? []) expect(step.uses ?? '', step.name).not.toMatch(/publish/i)
        }
        expect(demo.permissions).toEqual({ contents: 'read', actions: 'read' })
        expect(page.permissions).toEqual({ contents: 'write' })
        // what `demo` fetches is what app-checks.yml's demo-static job uploads for the showcase, which checks.yml runs
        expect(runs(demo)).toMatch(/release\.mjs checks-run "\$GITHUB_SHA"/)
        expect(runs(demo)).toContain('--name static-demo-showcase')
        const upload = read('app-checks.yml').jobs['demo-static']?.steps?.find(
            (s) => s.with?.['name'] === 'static-demo-${{ matrix.demo.name }}',
        )
        expect(upload?.with?.['path']).toBe('${{ matrix.demo.app }}/dist-demo/index.html')
    })

    it('runs no publish anywhere else, but as a dry run, and nothing else holds an id-token, environment or secret', () => {
        const others = files.filter((f) => f !== 'release.yml')
        // close-issues-on-integration-merge.yml closes the issues a merged PR names; it holds `issues: write` alone
        expect(others.sort()).toEqual(['app-checks.yml', 'checks.yml', 'close-issues-on-integration-merge.yml'])
        // the reusable workflow starts only when called, from `checks.yml` here or from an adopter's own CI
        expect(Object.keys(read('app-checks.yml').on)).toEqual(['workflow_call'])
        for (const file of others) {
            const workflow = read(file)
            // read as parsed, so a comment that names one is not one; `write-all` would grant an id-token too
            expect(JSON.stringify(workflow.permissions ?? {}), file).not.toMatch(/id-token|write-all/)
            for (const [name, job] of Object.entries(workflow.jobs)) {
                const where = `${file} ${name}`
                expect(JSON.stringify(job.permissions ?? {}), where).not.toMatch(/id-token|write-all/)
                // `secrets.X`, `secrets['X']` and a reusable call's `secrets: inherit` alike
                expect(JSON.stringify(job), where).not.toMatch(/\bsecrets\b/)
                expect(job.environment, where).toBeUndefined()
                for (const command of publishCommands(runs(job))) expect(command, where).toMatch(/--dry-run/)
                // a publish through an action rather than a `run:` line
                for (const step of job.steps ?? []) expect(step.uses ?? '', where).not.toMatch(/publish/i)
            }
        }
        // release.yml: npm's one publish, in `publish`; the candidate's jobs attach to a GitHub release, not npm
        const elsewhere = Object.entries(release.jobs)
            .filter(([name]) => name !== 'publish')
            .flatMap(([, job]) => publishCommands(runs(job)))
        expect(elsewhere).toEqual([])
    })

    // THE REHEARSAL IS FOUR JOBS (safeinsights/sssb#720). `release-dry-run` plans, verifies and cuts the release commit
    // and hands it on as a git bundle; `release-dry-run-lint-typecheck` and two shards of `release-dry-run-unit` run on
    // that commit what `checks` runs on the real one; `release-dry-run-pack` packs it and dry-runs the publish, after
    // them. None of them is a required check (app-checks-workflow.test.ts).
    const REHEARSAL = [
        'release-dry-run',
        'release-dry-run-lint-typecheck',
        'release-dry-run-unit',
        'release-dry-run-pack',
    ] as const
    const jobOf = (name: (typeof REHEARSAL)[number]) => read('checks.yml').jobs[name]!
    const stepsOf = (name: (typeof REHEARSAL)[number]) => (jobOf(name).steps ?? []) as Step[]
    const rehearsalScript = () => REHEARSAL.map((name) => runs(jobOf(name))).join('\n')

    it("rehearses the release on every PR into main with release.yml's commands, holding nothing that writes", () => {
        const checks = read('checks.yml')
        expect(Object.keys(checks.on).sort()).toEqual(['pull_request', 'push'])
        const job = checks.jobs['release-dry-run']!
        for (const name of REHEARSAL) {
            expect(jobOf(name).permissions, name).toEqual({ contents: 'read' })
            for (const step of stepsOf(name)) {
                if (step.uses?.startsWith('actions/checkout@')) {
                    expect(step.with?.['persist-credentials'], name).toBe(false)
                }
            }
        }
        expect(job.steps?.[0]?.with?.['persist-credentials']).toBe(false)
        const script = rehearsalScript()
        for (const command of [
            /node scripts\/release\.mjs prepare/,
            /node "\$RUNNER_TEMP\/release\.mjs" verify-release "\$version"/,
            /node scripts\/release\.mjs publishable "\$version"/,
            /node scripts\/release\.mjs preflight "\$version" "\$sha"/,
        ]) {
            expect(script).toMatch(command)
        }
        expect(publishCommands(script)).toEqual([
            'node scripts/release.mjs publish "$version" "$sha" "$file" --dry-run',
        ])
        // the checker is copied before `prepare` runs anything that could rewrite it, as `push` copies it from a fresh
        // checkout; and what is rehearsed is this commit with `main` in it, as a merge would release it
        const first = runs(job)
        expect(first.indexOf('cp scripts/release.mjs "$RUNNER_TEMP/release.mjs"')).toBeGreaterThanOrEqual(0)
        expect(first.indexOf('cp scripts/release.mjs')).toBeLessThan(first.indexOf('release.mjs prepare'))
        // and so is the notes module it regenerates the notes and changelogs with (safeinsights/sssb#337)
        const copyNotes = 'cp scripts/release-notes.mjs "$RUNNER_TEMP/release-notes.mjs"'
        expect(first.indexOf(copyNotes)).toBeGreaterThanOrEqual(0)
        expect(first.indexOf(copyNotes)).toBeLessThan(first.indexOf('release.mjs prepare'))
        // as `push` copies both out of the commit before it applies the patch
        const push = runs(release.jobs.push)
        for (const copy of ['cp scripts/release.mjs "$RUNNER_TEMP/release.mjs"', copyNotes]) {
            expect(push.indexOf(copy), copy).toBeGreaterThanOrEqual(0)
            expect(push.indexOf(copy), copy).toBeLessThan(push.indexOf('git apply --index'))
        }
        expect(job.steps?.find((s) => s.name === 'take in main, as a merge to main would')?.run).toContain(
            'merge -q --no-edit origin/main',
        )
        // it rehearses through the command `publish` publishes with, and that runs the pinned npm with provenance
        expect(runs(release.jobs.publish)).toContain(
            'node scripts/release.mjs publish "$VERSION" "$GITHUB_SHA" "$file"',
        )
        expect(NPM_PUBLISH).toEqual(['npx', '--yes', 'npm@11.21.2', 'publish'])
        expect(NPM_PUBLISH_FLAGS).toEqual(['--access', 'public', '--provenance'])
        expect(script).not.toMatch(/git push|gh release|gh api/)
    })

    // safeinsights/sssb#720: only a merge to `main` releases anything, so a pull request into another branch (an
    // integration branch) is not rehearsed; the pull request from that branch into `main` is, with every changeset of
    // the branch in it. The step's script is run here as the runner runs it.
    describe('the rehearsal on a pull request whose base is not main', () => {
        const step = () => stepsOf('release-dry-run').find((s) => s.id === 'base')
        const run = (env: Record<string, string>) => {
            const dir = makeTestTmpDir('rehearsal-base-')
            const out = path.join(dir, 'output')
            const summary = path.join(dir, 'summary')
            writeFileSync(out, '')
            writeFileSync(summary, '')
            const result = spawnSync('bash', ['-c', step()?.run ?? 'exit 99'], {
                env: { ...process.env, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary, ...env },
                encoding: 'utf8',
            })
            return {
                status: result.status,
                stderr: result.stderr,
                output: readFileSync(out, 'utf8'),
                summary: readFileSync(summary, 'utf8'),
            }
        }

        it('is decided by a step after the docs-only one, from the event and the base branch alone', () => {
            const steps = stepsOf('release-dry-run')
            const at = (id: string) => steps.findIndex((s) => s.id === id)
            expect(at('base')).toBeGreaterThan(at('docs'))
            expect(at('base')).toBeLessThan(at('main'))
            expect(step()?.if).toBe("steps.docs.outputs.docs-only != 'true'")
            expect(step()?.env).toEqual({
                EVENT_NAME: '${{ github.event_name }}',
                BASE_REF: '${{ github.base_ref }}',
            })
            // everything that rehearses runs behind the step that takes in `main`, so the answer reaches all of it
            expect(steps[at('main')]?.if).toBe(
                "${{ steps.docs.outputs.docs-only != 'true' && steps.base.outputs.rehearse == 'true' }}",
            )
            for (const later of steps.slice(at('main') + 1, at('release') + 1)) {
                expect(later.if, later.name ?? later.run).toContain('steps.main.outputs.rehearse')
            }
        })

        it.each([
            ['a pull request into main', { EVENT_NAME: 'pull_request', BASE_REF: 'main' }],
            ['a push to main', { EVENT_NAME: 'push', BASE_REF: '' }],
        ])('rehearses %s', (_, env) => {
            const result = run(env)
            expect(result.status).toBe(0)
            expect(result.output).toBe('rehearse=true\n')
            expect(result.summary).toBe('')
        })

        it.each(['int-tour-changes', 'integration', 'feature/main', 'main-2'])(
            'skips a pull request into %s, and says so in the step summary',
            (base) => {
                const result = run({ EVENT_NAME: 'pull_request', BASE_REF: base })
                expect(result.status).toBe(0)
                expect(result.output).toBe('rehearse=false\n')
                expect(result.summary).toContain(`Not rehearsed: this pull request's base is ${base}, not main`)
            },
        )
    })

    // safeinsights/sssb#253: v0.9.0's release commit failed `lint-typecheck-unit` after its tag was pushed, because no
    // run before it had the packages at the bumped version. The rehearsal runs that job's commands on its release
    // commit: after the commit (so at the bumped version), before packing, whenever a release was rehearsed.
    // safeinsights/sssb#720: in jobs beside each other, as `checks` runs them, on a commit handed on as a git bundle.
    it("runs the release commit's lint, typecheck and unit shards on the rehearsed release commit, before packing", () => {
        const checks = read('checks.yml')
        type RehearsalJob = Job & {
            'continue-on-error'?: unknown
            outputs?: Record<string, string>
            strategy?: { 'fail-fast'?: boolean; matrix?: { shard?: number[] } }
        }
        const steps = stepsOf('release-dry-run')
        const index = (pattern: RegExp) => steps.findIndex((s) => pattern.test(s.run ?? ''))
        const commit = index(/commit -q --no-verify -m "chore: release v\$version"/)
        const bundle = index(/git bundle create/)
        const upload = steps.findIndex((s) => s.uses?.startsWith('actions/upload-artifact@'))
        expect(commit).toBeGreaterThanOrEqual(0)
        // the commit step hands on the version only once the release commit exists
        const plan = steps[commit]!
        expect(plan.id).toBe('release')
        const run = plan.run ?? ''
        expect(run.indexOf('echo "version=$version" >> "$GITHUB_OUTPUT"')).toBeGreaterThan(run.indexOf('git tag'))
        expect(run.indexOf('echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"')).toBeGreaterThan(
            run.indexOf('git tag'),
        )
        // the rehearsing job does not run the suite or pack: it cuts the commit, and bundles the tag it made
        expect(runs(jobOf('release-dry-run'))).not.toMatch(
            /sssb ci lint-typecheck-unit|release\.mjs publishable|pnpm pack/,
        )
        const gate = "${{ steps.docs.outputs.docs-only != 'true' && steps.release.outputs.version != '' }}"
        expect(bundle).toBeGreaterThan(commit)
        expect(steps[bundle]?.if).toBe(gate)
        expect(steps[bundle]?.env).toEqual({ VERSION: '${{ steps.release.outputs.version }}' })
        // the whole history, so the commit stands alone wherever it is fetched; the tag is the ref it carries
        expect(steps[bundle]?.run).toMatch(
            /^git bundle create "\$RUNNER_TEMP\/rehearsed\/release\.bundle" "refs\/tags\/v\$VERSION"$/m,
        )
        expect(upload).toBeGreaterThan(bundle)
        expect(steps[upload]?.if).toBe(gate)
        expect(steps[upload]?.with).toMatchObject({
            name: 'rehearsed-release',
            path: '${{ runner.temp }}/rehearsed/release.bundle',
            'if-no-files-found': 'error',
            overwrite: true,
        })
        expect((jobOf('release-dry-run') as RehearsalJob).outputs).toEqual({
            version: '${{ steps.release.outputs.version }}',
            sha: '${{ steps.release.outputs.sha }}',
        })

        // the other three wait on it, and run when it cut a release commit (never on a pull request that has nothing to
        // rehearse, the docs-only fast path, or a base that is not main)
        const checkout = [
            "needs.release-dry-run.outputs.version != ''",
            "${{ needs.release-dry-run.outputs.version != '' }}",
        ]
        for (const name of REHEARSAL.slice(1)) {
            const job = jobOf(name) as RehearsalJob
            expect(checkout, name).toContain(job.if)
            const needs = [job.needs].flat().sort()
            expect(needs, name).toEqual(
                name === 'release-dry-run-pack'
                    ? ['release-dry-run', 'release-dry-run-lint-typecheck', 'release-dry-run-unit']
                    : ['release-dry-run'],
            )
            // the commit is the one the rehearsal made, taken from the bundle before anything is installed
            const own = stepsOf(name)
            const take = own.findIndex((s) => s.name === 'check out the rehearsed release commit')
            expect(take, name).toBeGreaterThan(0)
            expect(own[take - 1]?.uses, name).toMatch(/^actions\/download-artifact@/)
            expect(own[take - 1]?.with, name).toMatchObject({ name: 'rehearsed-release' })
            expect(own[0]?.uses, name).toMatch(/^actions\/checkout@/)
            expect(own[take]?.env, name).toEqual({
                VERSION: '${{ needs.release-dry-run.outputs.version }}',
                SHA: '${{ needs.release-dry-run.outputs.sha }}',
            })
            const taken = own[take]?.run ?? ''
            expect(taken, name).toMatch(/^set -euo pipefail$/m)
            expect(taken, name).toContain('git fetch --no-tags "$RUNNER_TEMP/rehearsed/release.bundle"')
            expect(taken, name).toContain('git checkout --detach "$SHA"')
            expect(taken, name).toContain('[ "$(git rev-parse HEAD)" = "$SHA" ]')
            expect(taken.indexOf('git checkout --detach'), name).toBeLessThan(taken.indexOf('git rev-parse HEAD'))
            const setup = own.findIndex((s) => s.uses?.startsWith('pnpm/action-setup@'))
            expect(setup, name).toBeGreaterThan(take)
            // the job's own `if` gates all of it: a step that could skip would run the suite or the pack on a
            // different commit, or not at all, with the check green
            for (const each of own) expect(each.if, `${name}: ${each.name ?? each.uses ?? each.run}`).toBeUndefined()
        }
        // each downstream job is exactly these steps, in this order: one more between the checkout of the rehearsed
        // commit and the suite (a `git checkout`, say) would run it on another commit with the guard already passed
        const shape = (s: Step) => (s.uses ? s.uses.split('@')[0] : (s.name ?? s.run?.trim()))
        const setup = ['pnpm/action-setup', 'actions/setup-node']
        const take = [
            'actions/checkout',
            'actions/download-artifact',
            'check out the rehearsed release commit',
            ...setup,
        ]
        expect(stepsOf('release-dry-run-lint-typecheck').map(shape)).toEqual([
            ...take,
            'pnpm install --frozen-lockfile',
            'pnpm exec sssb ci lint-typecheck-unit --only lint-typecheck',
        ])
        expect(stepsOf('release-dry-run-unit').map(shape)).toEqual([
            ...take,
            'pnpm install --frozen-lockfile',
            'pnpm exec sssb ci lint-typecheck-unit --only unit --shard "$SHARD" --no-coverage',
        ])
        expect(stepsOf('release-dry-run-pack').map(shape)).toEqual([...take, 'rehearse pack and publish'])
        // no job or step of the four can fail and go on, or swallow a failure: the cutting job's too, whose failure
        // would otherwise leave `checks` green for `plan` and skip the rest
        for (const name of REHEARSAL) {
            expect((jobOf(name) as RehearsalJob)['continue-on-error'], name).toBeUndefined()
            for (const each of stepsOf(name)) {
                expect(each['continue-on-error'], `${name}: ${each.name ?? each.uses ?? each.run}`).toBeUndefined()
                expect(each.run ?? '', `${name}: ${each.name}`).not.toMatch(SWALLOWED_FAILURE)
            }
        }

        // the suite's commands are `checks`' own, the reusable workflow's, less what the caller varies: the apps are
        // discovered, and the shards run without coverage, as a pull request's do. A drift in either shows here.
        const reusable = read('app-checks.yml')
        const commandOf = (job: Job, command: RegExp) =>
            runs(job)
                .split('\n')
                .find((line) => command.test(line))
                ?.trim()
        const asRehearsed = (line: string | undefined) =>
            line?.replace(' --apps "$APPS"', '').replace('${NO_COVERAGE:+--no-coverage}', '--no-coverage')
        const lintStep = commandOf(jobOf('release-dry-run-lint-typecheck'), /sssb ci lint-typecheck-unit/)
        expect(lintStep).toBe('pnpm exec sssb ci lint-typecheck-unit --only lint-typecheck')
        expect(lintStep).toBe(asRehearsed(commandOf(reusable.jobs['lint-typecheck']!, /sssb ci lint-typecheck-unit/)))
        const unitStep = commandOf(jobOf('release-dry-run-unit'), /sssb ci lint-typecheck-unit/)
        expect(unitStep).toBe('pnpm exec sssb ci lint-typecheck-unit --only unit --shard "$SHARD" --no-coverage')
        expect(unitStep).toBe(asRehearsed(commandOf(reusable.jobs['unit-shard']!, /sssb ci lint-typecheck-unit/)))
        // the same number of shards as `checks`' own, each named `<i>/<n>`
        const shards = Number(checks.jobs['sssb']?.with?.['unit-shards'])
        const unit = jobOf('release-dry-run-unit') as RehearsalJob
        expect(unit.strategy?.['fail-fast']).toBe(false)
        // the whole strategy: an `exclude` or an `include` would drop or add a shard
        expect(unit.strategy).toEqual({
            'fail-fast': false,
            matrix: { shard: Array.from({ length: shards }, (_, i) => i + 1) },
        })
        expect(unit.name).toBe(`release-dry-run-unit (\${{ matrix.shard }}/${shards})`)
        const unitRun = stepsOf('release-dry-run-unit').find((s) => s.run?.includes('sssb ci lint-typecheck-unit'))
        expect(unitRun?.env).toEqual({ SHARD: `\${{ matrix.shard }}/${shards}` })

        // a fresh install with scripts first, as the suite's own jobs have (the rehearsing job's install skips them, as
        // `plan`'s does, and `pnpm rebuild` over it breaks esbuild's bin)
        for (const name of ['release-dry-run-lint-typecheck', 'release-dry-run-unit'] as const) {
            const suite = stepsOf(name).map((s) => s.run ?? '')
            const install = suite.findIndex((r) => /^pnpm install --frozen-lockfile$/.test(r.trim()))
            expect(install, name).toBeGreaterThanOrEqual(0)
            expect(
                suite.findIndex((r) => r.includes('sssb ci lint-typecheck-unit')),
                name,
            ).toBeGreaterThan(install)
            expect(suite.join('\n'), name).not.toMatch(/pnpm rebuild/)
        }

        // packing waits for the suite, and installs for itself as `pack` does on the tag, then packs the unpushed
        // rehearsed commit
        const packSteps = stepsOf('release-dry-run-pack')
        const packRun = packSteps.find((s) => s.name === 'rehearse pack and publish')
        expect(packRun?.env).toEqual({
            VERSION: '${{ needs.release-dry-run.outputs.version }}',
            SHA: '${{ needs.release-dry-run.outputs.sha }}',
        })
        expect(packRun?.run).toMatch(/^\s*pnpm install --frozen-lockfile --ignore-scripts\s*$/m)
        expect(packRun?.run?.indexOf('pnpm install --frozen-lockfile --ignore-scripts')).toBeLessThan(
            packRun?.run?.indexOf('release.mjs publishable') ?? -1,
        )
        expect(packRun?.run).toContain('SSSB_CREATE_UNPUSHED_PIN=1 pnpm pack --pack-destination')
        // and the reusable workflow's own lint-typecheck-unit runs the same command
        expect(runs(reusable.jobs['lint-typecheck-unit']!)).toMatch(/pnpm exec sssb ci lint-typecheck-unit\b/)
    })
})

describe('the swallowed-failure pattern itself', () => {
    it.each([
        'foo || :',
        'foo || :\nbar',
        'foo ||: # x',
        'foo || :;',
        'foo ||:',
        'foo || true',
        'foo || exit 0',
        'foo || echo skipped',
        'set +e',
    ])('sees %j', (script) => {
        expect(script).toMatch(SWALLOWED_FAILURE)
    })
    it.each([
        'foo || { echo "::error::failed"; exit 1; }',
        'foo || exit 1',
        'foo || :not-a-noop',
        'a=x:y',
        'set -euo pipefail',
    ])('leaves %j alone', (script) => {
        expect(script).not.toMatch(SWALLOWED_FAILURE)
    })
})
