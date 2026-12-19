import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'

/**
 * `docs/ci-checks.md` maps every CI job to what it runs, the command that runs it locally, and whether `pnpm verify`
 * covers it (safeinsights/sssb#110). A stale map is worse than none, so this holds it to the workflows, deny by
 * default: every command a job's steps run and every action they use is either named setup (below) or named in the
 * job's row; every job has a row under its workflow's heading and no row names a job that is gone; a row that says
 * `pnpm verify` covers it names root scripts, every one of which `verify` runs; and every workflow file is either
 * mapped or named here as one no pull request is judged on.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')

/** The workflows a pull request is judged on, each a section of the map. */
const WORKFLOWS = [
    '.github/workflows/app-checks.yml',
    '.github/workflows/checks.yml',
    '.github/workflows/changeset.yml',
] as const

/** The other workflow files, each with why it is not mapped. */
const NOT_MAPPED: Record<string, string> = {
    '.github/workflows/release.yml': 'runs on a push to main or a release tag, after a pull request is merged',
    '.github/workflows/close-issues-on-integration-merge.yml': 'runs when a pull request is closed, and checks nothing',
}

/** Actions that set a job up rather than check anything. */
const SETUP_ACTIONS = new Set([
    'actions/checkout',
    'actions/setup-node',
    'pnpm/action-setup',
    'actions/cache',
    'actions/upload-artifact',
    'actions/download-artifact',
])

/**
 * The keys of commands that set a job up, plan it or report on it rather than check anything (see `commandKey`):
 * installs, Playwright's browsers, the git plumbing the workflows use (by subcommand: `git diff --exit-code` would be
 * a check), the shell's own tools and the words that end a block, an inline `node -e` summary, and
 * `.github/scripts/docs-only.sh` and `.github/scripts/int-pr.sh`, which only decide whether a job skips (the map says
 * so once). The words that open a
 * block or negate (`if`, `then`, `do`, `{`, `!`) are not here: `commandsIn` drops them, so the command after one is
 * read.
 */
const SETUP_COMMANDS = new Set([
    'pnpm install',
    'pnpm store',
    'playwright install',
    'playwright install-deps',
    'node -e',
    '.github/scripts/docs-only.sh',
    '.github/scripts/int-pr.sh',
    ...['git add', 'git bundle', 'git checkout', 'git commit', 'git fetch', 'git merge', 'git merge-base'],
    ...['git rev-parse', 'git tag'],
    ...['echo', 'printf', 'cp', 'mv', 'mkdir', 'ls', 'rm', 'cat', 'cd', 'jq', 'curl', 'tar', 'sha256sum'],
    ...['set', 'export', 'exit', 'true', 'false', 'test', '[', '[[', 'fi', 'for', 'done', 'case', 'esac', '}', 'shift'],
])

type Step = { uses?: string; run?: string }
type Job = { uses?: string; steps?: Step[] }
type Workflow = { jobs: Record<string, Job> }

/**
 * The commands of a `run` block, read as a shell would split them, near enough: lines continued with `\\` joined,
 * comments dropped, the separators inside quoted strings and the text of `[[ … ]]` tests blanked (a separator there is
 * text, or a regular expression's; a `$(` inside double quotes still runs, so it stays), then split at newlines, `&&`,
 * `||`, `;`, `|`, `&` and `$(`, with a subshell's `(`, a trailing `)` and the words that open a block or negate
 * (`if`, `then`, `else`, `elif`, `do`, `while`, `until`, `{`, `!`, `time`) dropped from the front.
 */
export function commandsIn(run: string): string[] {
    const joined = run.replace(/\\\n/g, ' ')
    const blanked = joined
        .replace(/'[^']*'/g, (quoted) => quoted.replace(/[;|&\n#]|\$\(/g, ' '))
        .replace(/"(?:[^"\\]|\\.)*"/g, (quoted) => quoted.replace(/[;|&\n#]/g, ' '))
        .replace(/\[\[.*?\]\]/g, '[[ ]]')
        .replace(/(^|\s)#.*$/gm, '$1')
    return blanked
        .split(/\n|&&|\|\||;|\||&|\$\(/)
        .map((command) =>
            command
                .replace(/^\s*\(/, '')
                .replace(/\)["']*\s*$/, '')
                .trim()
                .replace(/^(?:(?:if|then|else|elif|do|while|until|!|\{|time)(?:\s+|$))+/, ''),
        )
        .filter(Boolean)
}

/**
 * What names a command in the map:
 * - a repository script, by its path (`scripts/release.mjs`, `.github/scripts/check-bidi.sh`), run by `node`, `bash`
 *   or `sh` or directly;
 * - a script, `pnpm <script>` (`pnpm run`, `-w` and `--workspace-root` dropped), or one of pnpm's commands;
 * - another package's script, `pnpm --filter <selector> <script>` (`-F` and `--filter=` written that way, quotes
 *   dropped);
 * - a tool, by its name and its first word that is no flag (`sssb ci` by three: `sssb ci contract`), however it is
 *   run (`pnpm exec`, `npx`, a binary in the job's directory: `gitleaks git`).
 * - git, by its subcommand (`git merge`).
 * Flags and arguments are not part of a key: a row names what runs, not how it is called. Variable assignments before
 * a command are dropped; a command that is only an assignment has no key.
 */
export function commandKey(command: string): string | undefined {
    const tokens = command.split(/\s+/).map((token) => token.replace(/^['"]+|[)'"]+$/g, ''))
    while (tokens.length > 0 && /^[A-Za-z_]\w*=/.test(tokens[0]!)) tokens.shift()
    if (tokens.length === 0) return undefined
    const path = (token: string) => token.replace(/^\.\//, '')
    const isScript = (token: string | undefined) => token !== undefined && /^(\.\/)?(\.github\/)?scripts\//.test(token)
    if (['node', 'bash', 'sh'].includes(tokens[0]!) && isScript(tokens[1])) return path(tokens[1]!)
    // A script copied elsewhere first (`node "$RUNNER_TEMP/release.mjs"`), by the path as written.
    if (['node', 'bash', 'sh'].includes(tokens[0]!) && tokens[1]?.startsWith('$')) return tokens[1]
    if (isScript(tokens[0])) return path(tokens[0]!)
    if (tokens[0] === 'node' && tokens[1] === '-e') return 'node -e'
    let rest = tokens
    if (rest[0] === 'npx') rest = rest.slice(1)
    else if (rest[0] === 'pnpm') {
        rest = rest.slice(1)
        let filter: string | undefined
        for (;;) {
            const [head, next] = rest
            if (head === '-w' || head === '--workspace-root' || head === 'run' || head === '--fail-if-no-match') {
                rest = rest.slice(1)
            } else if ((head === '--filter' || head === '-F') && next !== undefined) {
                filter = next
                rest = rest.slice(2)
            } else if (head?.startsWith('--filter=')) {
                filter = head.slice('--filter='.length)
                rest = rest.slice(1)
            } else break
        }
        if (rest[0] === 'install' || rest[0] === 'store') return `pnpm ${rest[0]}`
        if (filter !== undefined) return `pnpm --filter ${filter} ${rest.filter((t) => !t.startsWith('-'))[0] ?? ''}`
        if (rest[0] === 'exec') rest = rest.slice(1)
        // A script or one of pnpm's own commands (`pnpm pack`), whether or not the root defines it.
        else if (rest[0] !== undefined && !rest[0].startsWith('-')) return `pnpm ${rest[0]}`
    }
    if (rest[0] === 'git') {
        // git's own options before the subcommand (`git -c user.name=x merge`).
        let at = 1
        while (rest[at]?.startsWith('-')) at += rest[at] === '-c' || rest[at] === '-C' ? 2 : 1
        return `git ${rest[at] ?? ''}`
    }
    const tool = path(rest[0] ?? '').replace(/^.*\//, '')
    const words = rest.slice(1).filter((t) => !t.startsWith('-'))
    if (tool === 'sssb' && words[0] === 'ci') return `sssb ci ${words[1] ?? ''}`
    if (SETUP_COMMANDS.has(tool)) return tool
    return words[0] !== undefined && !words[0].startsWith('$') ? `${tool} ${words[0]}` : tool
}

type Row = { job: string; runs: string; local: string; verify: string }

/** The rows of the map's tables under each workflow's heading, keyed by the workflow file the heading names. */
export function mapRows(doc: string): Map<string, Row[]> {
    const sections = new Map<string, Row[]>()
    let current: Row[] | undefined
    for (const line of doc.split('\n')) {
        const heading = /^## .*`(\.github\/workflows\/[\w.-]+\.yml)`/.exec(line)
        if (heading) {
            current = []
            sections.set(heading[1]!, current)
            continue
        }
        if (line.startsWith('## ')) current = undefined
        const cells = /^\|(.*)\|$/.exec(line.trim())?.[1]?.split(' | ')
        if (!current || !cells) continue
        const job = /^\s*`([\w-]+)`/.exec(cells[0]!)?.[1]
        if (!job) continue
        if (cells.length !== 4) {
            current.push({
                job,
                runs: '',
                local: '',
                verify: `(a row of ${cells.length} cells, not 4: a \`|\` in a cell?)`,
            })
        } else current.push({ job, runs: cells[1]!, local: cells[2]!, verify: cells[3]!.trim() })
    }
    return sections
}

/** `text` as a regular expression that matches it literally: every metacharacter, the backslash included, escaped. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether a cell names a key: as a whole, not as part of a longer word (`pnpm test` is not in `pnpm test:contract`). */
const names = (cell: string, key: string) => new RegExp(`(?<![\\w./:$-])${literal(key)}(?![\\w:.-])`).test(cell)

/** The problems with a map against the workflows, one line each. */
export function mapProblems(
    doc: string,
    workflows: Record<string, Workflow>,
    rootScripts: Record<string, string>,
    files: readonly string[] = [...Object.keys(workflows), ...Object.keys(NOT_MAPPED)],
): string[] {
    const problems: string[] = []
    for (const file of files) {
        if (!Object.hasOwn(workflows, file) && !Object.hasOwn(NOT_MAPPED, file)) {
            problems.push(`${file}: a workflow the map does not cover and NOT_MAPPED does not name`)
        }
    }
    for (const file of Object.keys(NOT_MAPPED)) {
        if (!files.includes(file)) problems.push(`${file}: named in NOT_MAPPED, and no such workflow exists`)
    }
    const sections = mapRows(doc)
    const verify = rootScripts['verify'] ?? ''
    const verifyRuns = (script: string) =>
        verify.includes(`'pnpm:${script}'`) || new RegExp(`(?:^| )pnpm ${literal(script)}(?:$| )`).test(verify)
    for (const [file, workflow] of Object.entries(workflows)) {
        const rows = sections.get(file)
        if (!rows) {
            problems.push(`no section for ${file}`)
            continue
        }
        for (const [name, job] of Object.entries(workflow.jobs)) {
            if (job.uses !== undefined) {
                // A call of a mapped workflow is mapped by that workflow's section; anything else is unread.
                if (!Object.hasOwn(workflows, job.uses.replace(/^\.\//, ''))) {
                    problems.push(`${file}: ${name} calls ${job.uses}, which the map does not cover`)
                }
                continue
            }
            const row = rows.find((r) => r.job === name)
            if (!row) {
                problems.push(`${file}: job ${name} has no row`)
                continue
            }
            for (const step of job.steps ?? []) {
                const action = step.uses?.replace(/@.*$/, '')
                if (action !== undefined && !SETUP_ACTIONS.has(action) && !names(row.runs, action)) {
                    problems.push(`${file}: ${name} uses \`${action}\`, which its row does not name`)
                }
                for (const command of commandsIn(step.run ?? '')) {
                    const key = commandKey(command)
                    if (key === undefined || SETUP_COMMANDS.has(key) || names(row.runs, key)) continue
                    problems.push(`${file}: ${name} runs \`${key}\`, which its row does not name`)
                }
            }
        }
        for (const row of rows) {
            if (!Object.hasOwn(workflow.jobs, row.job)) problems.push(`${file}: a row for ${row.job}, which is no job`)
            if (!/^(yes|partly|no)\b/.test(row.verify)) {
                problems.push(`${file}: ${row.job}'s "In \`pnpm verify\`" is not yes, partly or no: ${row.verify}`)
            }
            if (row.verify.startsWith('yes')) {
                const scripts = [...row.local.matchAll(/(?:^|[`\s&])pnpm (?!exec\b|-)([\w:.-]+)/g)].map((m) => m[1]!)
                if (scripts.length === 0) {
                    problems.push(
                        `${file}: ${row.job} says \`pnpm verify\` covers it, and its local command names no root script`,
                    )
                }
                for (const script of scripts) {
                    if (!verifyRuns(script)) {
                        problems.push(
                            `${file}: ${row.job} says \`pnpm verify\` covers it, but verify does not run ${script}`,
                        )
                    }
                }
            }
        }
    }
    return problems
}

const doc = read('docs/ci-checks.md')
const workflows = Object.fromEntries(WORKFLOWS.map((file) => [file, parseYaml(read(file))])) as Record<string, Workflow>
const rootScripts: Record<string, string> = JSON.parse(read('package.json')).scripts
const files = readdirSync(path.join(ROOT, '.github/workflows'))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => `.github/workflows/${name}`)

/** The map's problems with one step added to `release-plan`, whose row names `pnpm release:check` alone. */
const withStep = (step: Step) => {
    const changed = structuredClone(workflows)
    changed[WORKFLOWS[1]]!.jobs['release-plan']!.steps!.push(step)
    return mapProblems(doc, changed, rootScripts, files)
}

describe('docs/ci-checks.md, the map of what CI runs', () => {
    it('has a row for every job, names everything each runs, and claims `pnpm verify` only for what it runs', () => {
        expect(mapProblems(doc, workflows, rootScripts, files)).toEqual([])
    })

    it('reads every job of both workflows, so an empty parse cannot pass', () => {
        const sections = mapRows(doc)
        expect(sections.get(WORKFLOWS[0])?.map((r) => r.job)).toContain('lint-typecheck-unit')
        expect(sections.get(WORKFLOWS[1])?.map((r) => r.job)).toContain('secret-scan')
        const keys = Object.values(workflows)
            .flatMap((w) => Object.values(w.jobs))
            .flatMap((job) => job.steps ?? [])
            .flatMap((step) => commandsIn(step.run ?? '').map((c) => commandKey(c)))
        for (const key of ['sssb ci lint-typecheck-unit', 'pnpm knip', 'scripts/licence-scan.mjs', 'gitleaks git']) {
            expect(keys).toContain(key)
        }
    })

    it.each([
        ['pnpm -w jscpd', 'pnpm jscpd'],
        ['pnpm --workspace-root jscpd', 'pnpm jscpd'],
        ['pnpm run jscpd', 'pnpm jscpd'],
        ['pnpm exec eslint .', 'eslint .'],
        ['pnpm exec sssb check-fences --packages', 'sssb check-fences'],
        ['pnpm exec sssb ci contract', 'sssb ci contract'],
        ['npx jscpd', 'jscpd'],
        ['node ./scripts/licence-scan.mjs', 'scripts/licence-scan.mjs'],
        ['node scripts/new-check.js', 'scripts/new-check.js'],
        ['bash ./.github/scripts/check-bidi.sh', '.github/scripts/check-bidi.sh'],
        ['sh .github/scripts/new.sh', '.github/scripts/new.sh'],
        ["pnpm --filter './apps/*' test:e2e", 'pnpm --filter ./apps/* test:e2e'],
        ['pnpm --filter=x lint', 'pnpm --filter x lint'],
        ['pnpm -F x lint', 'pnpm --filter x lint'],
        ['set -e\nout=$(pnpm test:contract) || exit 1', 'pnpm test:contract'],
        ['echo "a; b" && ./tool check', 'tool check'],
        ['if [ "$X" = push ]; then pnpm lint; fi', 'pnpm lint'],
        ['[ -n "$X" ] || { pnpm lint; exit 1; }', 'pnpm lint'],
        ['for f in a b; do pnpm lint; done', 'pnpm lint'],
        ['if ! node scripts/new-check.mjs; then exit 1; fi', 'scripts/new-check.mjs'],
        ['[ "$(node scripts/new-check.mjs)" = ok ] || exit 1', 'scripts/new-check.mjs'],
        ['test -z "$(pnpm lint)"', 'pnpm lint'],
        ['pnpm test', 'pnpm test'],
        ['pnpm release', 'pnpm release'],
        ['git diff --exit-code', 'git diff'],
    ])('names `%s` as `%s`, which a row must then name', (run, key) => {
        expect(withStep({ run })).toEqual([
            `${WORKFLOWS[1]}: release-plan runs \`${key}\`, which its row does not name`,
        ])
    })

    it('fails an action that is not setup, and a call of a workflow the map does not cover', () => {
        expect(withStep({ uses: 'github/codeql-action/analyze@v3' })).toEqual([
            `${WORKFLOWS[1]}: release-plan uses \`github/codeql-action/analyze\`, which its row does not name`,
        ])
        expect(withStep({ uses: 'actions/checkout@v5' })).toEqual([])
        const calls = structuredClone(workflows)
        calls[WORKFLOWS[1]]!.jobs['codeql'] = { uses: './.github/workflows/codeql.yml' }
        expect(mapProblems(doc, calls, rootScripts, files)).toEqual([
            `${WORKFLOWS[1]}: codeql calls ./.github/workflows/codeql.yml, which the map does not cover`,
        ])
    })

    it('fails a workflow file that is neither mapped nor named as one no pull request is judged on, and a name for none', () => {
        expect(mapProblems(doc, workflows, rootScripts, [...files, '.github/workflows/codeql.yml'])).toEqual([
            '.github/workflows/codeql.yml: a workflow the map does not cover and NOT_MAPPED does not name',
        ])
        const without = files.filter((file) => !file.endsWith('/release.yml'))
        expect(mapProblems(doc, workflows, rootScripts, without)).toEqual([
            '.github/workflows/release.yml: named in NOT_MAPPED, and no such workflow exists',
        ])
    })

    it('fails a job with no row, a row for no job, and a claim on verify it cannot back', () => {
        const extra = structuredClone(workflows)
        extra[WORKFLOWS[1]]!.jobs['new-job'] = { steps: [{ run: 'pnpm knip' }] }
        expect(mapProblems(doc, extra, rootScripts, files)).toEqual([`${WORKFLOWS[1]}: job new-job has no row`])

        const gone = structuredClone(workflows)
        delete gone[WORKFLOWS[1]]!.jobs['licence-scan']
        expect(mapProblems(doc, gone, rootScripts, files)).toEqual([
            `${WORKFLOWS[1]}: a row for licence-scan, which is no job`,
        ])

        const narrower = { ...rootScripts, verify: rootScripts['verify']!.replace(' && pnpm check:demo-size', '') }
        expect(mapProblems(doc, workflows, narrower, files)).toEqual([
            `${WORKFLOWS[0]}: demo-static says \`pnpm verify\` covers it, but verify does not run check:demo-size`,
        ])

        const claim = doc.replace(/^(\| `contract` +\|.*\| )no( +)\|$/m, '$1yes$2|')
        expect(claim).not.toBe(doc)
        expect(mapProblems(claim, workflows, rootScripts, files)).toEqual([
            `${WORKFLOWS[0]}: contract says \`pnpm verify\` covers it, but verify does not run test:contract`,
        ])
        const bare = doc.replace(/^(\| `discover` +\|.*\| )no: [^|]*\|$/m, '$1yes |')
        expect(bare).not.toBe(doc)
        expect(mapProblems(bare, workflows, rootScripts, files)).toEqual([
            `${WORKFLOWS[0]}: discover says \`pnpm verify\` covers it, and its local command names no root script`,
        ])
    })
})
