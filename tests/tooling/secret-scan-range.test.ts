import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `.github/scripts/secret-scan-range.sh`, which says which commits checks.yml's `secret-scan` job hands gitleaks, driven
 * against a real repository. The failure it exists to end: with no range, gitleaks reads `git log --all`, every branch
 * on the remote, so one branch's secret-like string failed every other pull request. Each case asks the script for a
 * range and reads the commits git then walks for it (`git log <range>`: gitleaks 8.30.1 runs `git log -p -U0 <range>`, the same walk with the diffs added), because a range
 * that parses is not a range that excludes the right branch.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = path.join(ROOT, '.github/scripts/secret-scan-range.sh')
/** git with none of this machine's configuration. */
const GIT_ENV = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
}

function git(dir: string, ...args: string[]): string {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
    return result.stdout.trim()
}

/** Commit `file` with `text` (or delete it, for null) under the subject `subject`; returns the new commit's id. */
function commit(dir: string, subject: string, file: string, text: string | null): string {
    if (text === null) git(dir, 'rm', '-q', file)
    else {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
        writeFileSync(path.join(dir, file), text)
        git(dir, 'add', file)
    }
    git(dir, 'commit', '-q', '-m', subject)
    return git(dir, 'rev-parse', 'HEAD')
}

/** The script's answer for `env`, run in `dir`; PUSH_BRANCHES is `main` unless `env` says otherwise. */
function range(dir: string, env: Record<string, string>) {
    const result = spawnSync('bash', [SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...GIT_ENV, PUSH_BRANCHES: 'main', ...env },
    })
    return { status: result.status, out: result.stdout, err: result.stderr }
}

/** The subjects of the commits `git log` walks for a range, which are the commits gitleaks scans. */
function walk(dir: string, logOpts: string): string[] {
    return git(dir, 'log', '--format=%s', ...logOpts.split(' '))
        .split('\n')
        .filter(Boolean)
        .sort()
}

/**
 * main with two commits; the pull request's branch off its tip, which adds a secret-shaped file and deletes it
 * again, then adds an innocent one; and an unrelated branch that carries a commit of its own.
 */
function repository() {
    const dir = makeTestTmpDir('sssb-secret-scan-range-')
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'commit.gpgsign', 'false')
    commit(dir, 'main one', 'a.txt', 'one\n')
    const base = commit(dir, 'main two', 'a.txt', 'two\n')
    git(dir, 'switch', '-q', '-c', 'other')
    commit(dir, 'other leaks', 'other.txt', 'a secret on an unrelated branch\n')
    git(dir, 'switch', '-q', '-c', 'pr', 'main')
    commit(dir, 'pr adds', 'pr.txt', 'a secret on the pull request\n')
    commit(dir, 'pr deletes', 'pr.txt', null)
    const head = commit(dir, 'pr innocent', 'b.txt', 'fine\n')
    // what a full-depth checkout holds for each branch on the remote; the script reads the default branch's tip there
    git(dir, 'update-ref', 'refs/remotes/origin/main', base)
    return { dir, base, head }
}

describe('secret-scan-range.sh', () => {
    it("pull_request: the pull request's own commits, a commit it added and deleted again included", () => {
        const { dir, base, head } = repository()
        const { status, out } = range(dir, { EVENT_NAME: 'pull_request', DEFAULT_BRANCH: 'main', HEAD_SHA: head })
        expect(status).toBe(0)
        // one line, no space: gitleaks splits --log-opts on spaces
        expect(out).toBe(`${base}..${head}\n`)
        expect(walk(dir, out.trim())).toEqual(['pr adds', 'pr deletes', 'pr innocent'])
    })

    it("pull_request: another branch's commits are not in the range, though every branch is in the clone", () => {
        const { dir, head } = repository()
        expect(git(dir, 'branch', '--format=%(refname:short)').split('\n').sort()).toEqual(['main', 'other', 'pr'])
        const { out } = range(dir, { EVENT_NAME: 'pull_request', DEFAULT_BRANCH: 'main', HEAD_SHA: head })
        expect(walk(dir, out.trim())).not.toContain('other leaks')
        // what gitleaks walked before this script, with no --log-opts, for the same clone
        expect(git(dir, 'log', '--format=%s', '--full-history', '--all')).toContain('other leaks')
    })

    it("pull_request: a branch brought up to date with its base does not scan the base's commits again", () => {
        const { dir, head } = repository()
        git(dir, 'switch', '-q', 'main')
        git(dir, 'update-ref', 'refs/remotes/origin/main', commit(dir, 'main three', 'a.txt', 'three\n'))
        git(dir, 'switch', '-q', 'pr')
        git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'main')
        const merged = git(dir, 'rev-parse', 'HEAD')
        expect(merged).not.toBe(head)
        const { out } = range(dir, { EVENT_NAME: 'pull_request', DEFAULT_BRANCH: 'main', HEAD_SHA: merged })
        expect(walk(dir, out.trim())).toEqual(["Merge branch 'main' into pr", 'pr adds', 'pr deletes', 'pr innocent'])
    })

    it("push: HEAD, the pushed branch's whole history, never every branch", () => {
        const { dir } = repository()
        git(dir, 'switch', '-q', 'main')
        const { status, out } = range(dir, { EVENT_NAME: 'push', DEFAULT_BRANCH: '', HEAD_SHA: '' })
        expect(status).toBe(0)
        expect(out).toBe('HEAD\n')
        expect(walk(dir, out.trim())).toEqual(['main one', 'main two'])
    })

    it('fails, printing no range, for an event it has no range for', () => {
        const { dir, head } = repository()
        for (const event of ['workflow_dispatch', 'merge_group', 'schedule', '']) {
            const { status, out, err } = range(dir, { EVENT_NAME: event, DEFAULT_BRANCH: 'main', HEAD_SHA: head })
            expect(status, event).toBe(1)
            expect(out, event).toBe('')
            expect(err, event).toContain('no range for the event')
        }
    })

    // A pull request into another branch is read against the default branch, not its base: retargeted at the default
    // branch later, it runs no new scan, so the base's own commits (a secret on that branch) must already be read.
    it('pull_request: a pull request into another branch is read from the default branch, its base’s commits included', () => {
        const { dir, base } = repository()
        git(dir, 'switch', '-q', '-c', 'stacked', base)
        commit(dir, 'stacked base leaks', 's.txt', 'a secret on the branch the pull request targets\n')
        git(dir, 'switch', '-q', '-c', 'on-top')
        const head = commit(dir, 'on top innocent', 't.txt', 'fine\n')
        const { status, out } = range(dir, { EVENT_NAME: 'pull_request', DEFAULT_BRANCH: 'main', HEAD_SHA: head })
        expect(status).toBe(0)
        expect(walk(dir, out.trim())).toEqual(['on top innocent', 'stacked base leaks'])
    })

    // A default branch the push trigger does not name is never scanned on a push (safeinsights/sssb#902): a workspace
    // whose default branch was renamed, with `on.push.branches` left at `main`, would see every pull request's scan green
    // and its default branch's own pushes never scanned at all.
    it('pull_request: fails, printing no range, unless the default branch is one whose pushes run the scan', () => {
        const { dir, base, head } = repository()
        git(dir, 'update-ref', 'refs/remotes/origin/trunk', base)
        const cases: [string, string, string, string | undefined][] = [
            ['the default branch named', 'main', 'main', undefined],
            ['the default branch among others', 'main', 'integration int-* main', undefined],
            ['extra spaces', 'main', '  main  ', undefined],
            ['a renamed default branch', 'trunk', 'main', 'the default branch (trunk) is not one whose pushes'],
            ['a pattern, never matched against it', 'trunk', 'tru* t*', 'the default branch (trunk) is not one'],
            ['a name it only begins', 'main', 'main-x mai', 'the default branch (main) is not one'],
            ['unset', 'main', '', 'PUSH_BRANCHES is unset'],
            ['spaces only', 'main', '   ', 'PUSH_BRANCHES is unset'],
        ]
        for (const [label, defaultBranch, pushBranches, message] of cases) {
            const { status, out, err } = range(dir, {
                EVENT_NAME: 'pull_request',
                DEFAULT_BRANCH: defaultBranch,
                HEAD_SHA: head,
                PUSH_BRANCHES: pushBranches,
            })
            if (message === undefined) {
                expect(status, label).toBe(0)
                expect(out, label).toBe(`${base}..${head}\n`)
            } else {
                expect(status, label).toBe(1)
                expect(out, label).toBe('')
                expect(err, label).toContain(message)
            }
        }
        // a pattern is read as it is written, never globbed against the checkout's files: here `t*` would become `trunk`
        writeFileSync(path.join(dir, 'trunk'), '')
        const globbed = range(dir, {
            EVENT_NAME: 'pull_request',
            DEFAULT_BRANCH: 'trunk',
            HEAD_SHA: head,
            PUSH_BRANCHES: 'main t*',
        })
        expect(globbed.status).toBe(1)
        expect(globbed.err).toContain('the default branch (trunk) is not one')
        // a push is scanned whatever the variable says: the trigger, not the script, chose the branch
        expect(range(dir, { EVENT_NAME: 'push', PUSH_BRANCHES: '' }).out).toBe('HEAD\n')
    })

    it('fails, printing no range, for a head or default branch it cannot use', () => {
        const { dir, base, head } = repository()
        const missing = 'f'.repeat(40)
        const cases: [string, string, string, string][] = [
            ['an unset head', 'main', '', 'HEAD_SHA is not a full commit id'],
            ['a ref name for the head', 'main', 'main', 'HEAD_SHA is not a full commit id'],
            ['an option for the head', 'main', '--all', 'HEAD_SHA is not a full commit id'],
            ['a short id', 'main', head.slice(0, 12), 'HEAD_SHA is not a full commit id'],
            ['a range for the head', 'main', `${base}..${head}`, 'HEAD_SHA is not a full commit id'],
            ['an id the clone lacks', 'main', missing, `HEAD_SHA (${missing}) is not a commit in this clone`],
            ['a tree, not a commit', 'main', git(dir, 'rev-parse', 'HEAD^{tree}'), 'is not a commit in this clone'],
            ['an unset default branch', '', head, 'DEFAULT_BRANCH is not a branch name'],
            ['an option for the default branch', '--all', head, 'DEFAULT_BRANCH is not a branch name'],
            ['a range for the default branch', 'main..other', head, 'DEFAULT_BRANCH is not a branch name'],
            ['a default branch with a space', 'main other', head, 'DEFAULT_BRANCH is not a branch name'],
            ['a default branch the clone lacks', 'trunk', head, 'has no refs/remotes/origin/trunk in this clone'],
        ]
        for (const [label, defaultBranch, headSha, message] of cases) {
            const { status, out, err } = range(dir, {
                EVENT_NAME: 'pull_request',
                DEFAULT_BRANCH: defaultBranch,
                HEAD_SHA: headSha,
            })
            expect(status, label).toBe(1)
            expect(out, label).toBe('')
            expect(err, label).toContain(message)
        }
    })
})

/**
 * The workflow steps that run it. The script's answer reaches gitleaks only if the step asks for it: a step that drops
 * `--log-opts`, or captures the range inside the gitleaks command's arguments (where a failed script does not stop the
 * step, and gitleaks runs with no range, which is `--all`), brings the bug back with this file's cases still green.
 */
describe('the secret-scan step of checks.yml', () => {
    const step = (text: string) => {
        const workflow = parseYaml(text) as {
            jobs: Record<string, { steps: { name?: string; env?: Record<string, string>; run?: string }[] }>
        }
        const found = workflow.jobs['secret-scan']?.steps.find((s) => s.name?.startsWith('gitleaks'))
        if (!found) throw new Error('no gitleaks step')
        return found
    }

    it('names the range script, on its own line before gitleaks, and passes gitleaks the range', () => {
        const found = step(readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8'))
        const lines = (found.run ?? '').split('\n').map((line) => line.trim())
        const captured = lines.indexOf('range=$(bash .github/scripts/secret-scan-range.sh)')
        const scan = lines.findIndex((line) => line.startsWith('./gitleaks git'))
        expect(captured).toBeGreaterThanOrEqual(0)
        expect(scan).toBeGreaterThan(captured)
        expect(lines.slice(scan).filter((line) => line !== '')).toEqual([
            './gitleaks git --ignore-gitleaks-allow --redact --config .gitleaks.toml --log-opts="--text --no-textconv --no-ext-diff --no-renames --diff-merges=first-parent ${range:?}"',
        ])
        expect(found.env).toEqual({
            EVENT_NAME: '${{ github.event_name }}',
            DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
            HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
            PUSH_BRANCHES: 'main integration int-*',
        })
    })

    it('hands the script the branches its push trigger names, the default branch among them', () => {
        const text = readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8')
        const workflow = parseYaml(text) as { on: { push: { branches: string[] } } }
        expect(step(text).env?.PUSH_BRANCHES).toBe(workflow.on.push.branches.join(' '))
        expect(workflow.on.push.branches).toContain('main')
    })

    it('runs on the events the script has a range for, and no others', () => {
        const workflow = parseYaml(readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8')) as {
            on: Record<string, unknown>
        }
        expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push'])
    })
})

/** The version CI's secret-scan job downloads; the cases below run only where that gitleaks is on the PATH. */
const GITLEAKS_VERSION = /^\s*GITLEAKS_VERSION: (\d+\.\d+\.\d+)\s*$/m.exec(
    readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8'),
)?.[1]
const gitleaksFound = spawnSync('gitleaks', ['version'], { encoding: 'utf8' })
const gitleaks = gitleaksFound.status === 0 && gitleaksFound.stdout.trim() === GITLEAKS_VERSION ? 'gitleaks' : undefined

/**
 * What the scan line reads (safeinsights/sssb#902), run as the workflow writes it over a pull request's range. `git log
 * -p` shows a file marked `-diff` in .gitattributes as "Binary files differ", and a merge commit's own changes not at
 * all, so a secret in either passed the scan with "no leaks found". The values are made up here, never written into
 * this repository.
 */
describe.skipIf(!gitleaks)(`the secret-scan line, running gitleaks ${GITLEAKS_VERSION}`, () => {
    const secret = () =>
        `sk_live_${[...Array(24)].map(() => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 56)]).join('')}`
    const scanLines = (() => {
        const workflow = parseYaml(readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8')) as {
            jobs: Record<string, { steps: { name?: string; run?: string }[] }>
        }
        const run = workflow.jobs['secret-scan']?.steps.find((s) => s.name?.startsWith('gitleaks'))?.run ?? ''
        return run
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.startsWith('./gitleaks git'))
    })()

    /** The files gitleaks reports, once each, for `lines` over `range` in `dir`, each run as the step runs it. */
    function reported(dir: string, lines: readonly string[], range: string): string[] {
        const files = new Set<string>()
        for (const line of lines) {
            const report = path.join(makeTestTmpDir('scan-report-'), 'report.json')
            const command = `${line.replace(/^\.\/gitleaks /, 'gitleaks ')} --report-format json --report-path '${report}' --exit-code 0`
            const result = spawnSync('bash', ['-eo', 'pipefail', '-c', command], {
                cwd: dir,
                encoding: 'utf8',
                env: { ...GIT_ENV, range },
            })
            if (result.status !== 0) throw new Error(`the scan line exited ${result.status}: ${result.stderr}`)
            for (const f of JSON.parse(readFileSync(report, 'utf8')) as { File: string }[]) files.add(f.File)
        }
        return [...files].sort()
    }

    /**
     * A repository whose pull request range holds a secret in each place `git log -p` did not show: under `-diff`, added
     * while resolving a merge, added while resolving a merge of three parents (an octopus), renamed into source from a
     * path gitleaks skips (a lockfile), and moved out of such a path by git's own merge (a directory rename).
     */
    function blindSpots(): { dir: string; range: string } {
        const dir = makeTestTmpDir('scan-blind-')
        git(dir, 'init', '-q', '-b', 'main')
        writeFileSync(path.join(dir, '.gitleaks.toml'), readFileSync(path.join(ROOT, '.gitleaks.toml')))
        commit(dir, 'a vendored directory', 'node_modules/keep.js', 'keep\n')
        const base = commit(dir, 'base', 'README.md', 'base\n')
        git(dir, 'switch', '-q', '-c', 'feature')
        writeFileSync(path.join(dir, '.gitattributes'), 'hidden.ts -diff\n')
        git(dir, 'add', '.gitattributes')
        commit(dir, 'hide a file from git log -p', 'hidden.ts', `const key = '${secret()}'\n`)
        git(dir, 'switch', '-q', 'main')
        commit(dir, 'main moves on', 'README.md', 'base\nmoved\n')
        git(dir, 'switch', '-q', 'feature')
        git(dir, 'merge', '-q', '--no-commit', 'main')
        writeFileSync(path.join(dir, 'evil.ts'), `const key = '${secret()}'\n`)
        git(dir, 'add', 'evil.ts')
        git(dir, 'commit', '-q', '-m', 'merge main into feature')
        for (const branch of ['one', 'two']) {
            git(dir, 'switch', '-q', '-c', branch, 'main')
            commit(dir, branch, `${branch}.txt`, `${branch}\n`)
        }
        git(dir, 'switch', '-q', 'feature')
        git(dir, 'merge', '-q', '--no-commit', 'one', 'two')
        writeFileSync(path.join(dir, 'octopus.ts'), `const key = '${secret()}'\n`)
        git(dir, 'add', 'octopus.ts')
        git(dir, 'commit', '-q', '-m', 'merge one and two into feature')
        // a value committed in a lockfile, which gitleaks skips, then renamed into source
        commit(dir, 'a lockfile', 'pnpm-lock.yaml', `token: '${secret()}'\n`)
        git(dir, 'mv', 'pnpm-lock.yaml', 'config.ts')
        git(dir, 'commit', '-q', '-m', 'rename it')
        // a value added under node_modules on one side, moved into src by the merge's directory-rename detection
        git(dir, 'switch', '-q', '-c', 'side', base)
        commit(dir, 'add under node_modules', 'node_modules/cfg.ts', `const key = '${secret()}'\n`)
        // and, on the merged side, a value committed and deleted again: leaked all the same, and only a walk of every
        // parent's commits reads it (a scan limited to the first-parent chain would not)
        commit(dir, 'leak one', 'deleted.ts', `const key = '${secret()}'\n`)
        commit(dir, 'delete it', 'deleted.ts', null)
        git(dir, 'switch', '-q', 'feature')
        git(dir, 'mv', 'node_modules', 'src')
        git(dir, 'commit', '-q', '-m', 'node_modules becomes src')
        spawnSync('git', ['merge', '-q', '--no-commit', 'side'], { cwd: dir, env: GIT_ENV })
        git(dir, 'add', '-A')
        git(dir, 'commit', '-q', '-m', 'merge side into feature')
        if (!readFileSync(path.join(dir, 'src/cfg.ts'), 'utf8').includes('sk_live_'))
            throw new Error('no directory rename')
        return { dir, range: `${base}..${git(dir, 'rev-parse', 'HEAD')}` }
    }

    it('reads a file marked -diff, a merge’s own changes (an octopus’s included), and a value renamed or moved out of a skipped path', () => {
        const { dir, range } = blindSpots()
        const all = ['config.ts', 'deleted.ts', 'evil.ts', 'hidden.ts', 'octopus.ts', 'src/cfg.ts']
        expect(scanLines).toHaveLength(1)
        expect(reported(dir, scanLines, range)).toEqual(all)
        // and the whole history, as a push to main scans it
        expect(reported(dir, scanLines, 'HEAD')).toEqual(all)
    })

    it('read none of the five with the range alone, as the line was before #902', () => {
        const { dir, range } = blindSpots()
        const before = (scanLines[0] ?? '').replace(/--log-opts="[^"]*"/, '--log-opts="${range:?}"')
        expect(before).not.toBe(scanLines[0])
        // the plain commit that added and the one that deleted a value were read before too
        expect(reported(dir, [before], range)).toEqual(['deleted.ts'])
    })
})
