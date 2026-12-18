import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'

/**
 * `docs/ci-checks.md` maps every CI job to what it runs, the command that runs it locally, and whether `pnpm verify`
 * covers it (safeinsights/sssb#110). A stale map is worse than none, so this holds it to the workflows: every job has
 * a row under its workflow's heading, no row names a job that is gone, every command a job runs is named in its row's
 * "Runs" cell, and a row that says `pnpm verify` covers it names only root scripts `verify` runs.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')

const WORKFLOWS = ['.github/workflows/app-checks.yml', '.github/workflows/checks.yml'] as const

/**
 * Commands a job's steps run that its row need not name, each with why: run by several jobs to decide whether they
 * skip, which the doc says once.
 */
const HELPERS: Record<string, string> = {
    '.github/scripts/docs-only.sh': 'decides whether a job skips a documentation-only pull request',
}

type Job = { uses?: string; steps?: { run?: string }[] }

/**
 * The commands a run step names, in the form the map writes them: `sssb ci <command>`, `pnpm <root script>`,
 * `pnpm --filter <package> <script>`, a repository script (`scripts/…`, `.github/scripts/…`), and `gitleaks git`.
 * Setup is not named: installs, Playwright's browsers, git plumbing, inline `node -e` summaries.
 */
export function commandsOf(run: string, rootScripts: Record<string, string>): string[] {
    const found = new Set<string>()
    for (const m of run.matchAll(/pnpm exec sssb ci ([\w-]+)/g)) found.add(`sssb ci ${m[1]}`)
    for (const m of run.matchAll(/(?:^|[\s;&|(])pnpm (?:run )?([\w:.-]+)/g)) {
        if (Object.hasOwn(rootScripts, m[1]!)) found.add(`pnpm ${m[1]}`)
    }
    for (const m of run.matchAll(/pnpm --filter ([\w@/.-]+) ([\w:.-]+)/g)) found.add(`pnpm --filter ${m[1]} ${m[2]}`)
    for (const m of run.matchAll(/(?:^|\s)((?:\.github\/)?scripts\/[\w./-]+\.(?:mjs|sh|ts))\b/g)) found.add(m[1]!)
    if (/\.\/gitleaks git\b/.test(run)) found.add('gitleaks git')
    return [...found].filter((command) => !Object.hasOwn(HELPERS, command))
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
        if (!current || !cells || cells.length !== 4) continue
        const job = /^\s*`([\w-]+)`/.exec(cells[0]!)?.[1]
        if (!job) continue
        current.push({ job, runs: cells[1]!, local: cells[2]!, verify: cells[3]!.trim() })
    }
    return sections
}

/** The problems with a map against the workflows, one line each. */
export function mapProblems(
    doc: string,
    workflows: Record<string, { jobs: Record<string, Job> }>,
    rootScripts: Record<string, string>,
): string[] {
    const problems: string[] = []
    const sections = mapRows(doc)
    const verify = rootScripts['verify'] ?? ''
    for (const [file, workflow] of Object.entries(workflows)) {
        const rows = sections.get(file)
        if (!rows) {
            problems.push(`no section for ${file}`)
            continue
        }
        for (const [name, job] of Object.entries(workflow.jobs)) {
            // A job that calls a reusable workflow is mapped by that workflow's own section.
            if (job.uses?.startsWith('./.github/workflows/')) continue
            const row = rows.find((r) => r.job === name)
            if (!row) {
                problems.push(`${file}: job ${name} has no row`)
                continue
            }
            for (const step of job.steps ?? []) {
                for (const command of commandsOf(step.run ?? '', rootScripts)) {
                    if (!row.runs.includes(command))
                        problems.push(`${file}: ${name} runs \`${command}\`, which its row does not name`)
                }
            }
        }
        for (const row of rows) {
            if (!Object.hasOwn(workflow.jobs, row.job)) problems.push(`${file}: a row for ${row.job}, which is no job`)
            if (!/^(yes|partly|no)\b/.test(row.verify)) {
                problems.push(`${file}: ${row.job}'s "In \`pnpm verify\`" is not yes, partly or no`)
            }
            if (row.verify.startsWith('yes')) {
                for (const m of row.local.matchAll(/(?:^|[`\s&])pnpm (?!exec\b|--)([\w:.-]+)/g)) {
                    if (!verify.includes(`pnpm:${m[1]}'`) && !new RegExp(`pnpm ${m[1]}(?:$| )`).test(verify)) {
                        problems.push(
                            `${file}: ${row.job} says \`pnpm verify\` covers it, but verify does not run ${m[1]}`,
                        )
                    }
                }
            }
        }
    }
    return problems
}

const doc = read('docs/ci-checks.md')
const workflows = Object.fromEntries(WORKFLOWS.map((file) => [file, parseYaml(read(file))])) as Record<
    string,
    { jobs: Record<string, Job> }
>
const rootScripts: Record<string, string> = JSON.parse(read('package.json')).scripts

describe('docs/ci-checks.md, the map of what CI runs', () => {
    it('has a row for every job, names every command each runs, and claims `pnpm verify` only for what it runs', () => {
        expect(mapProblems(doc, workflows, rootScripts)).toEqual([])
    })

    it('reads every job of both workflows, so an empty parse cannot pass', () => {
        const sections = mapRows(doc)
        expect(sections.get(WORKFLOWS[0])?.map((r) => r.job)).toContain('lint-typecheck-unit')
        expect(sections.get(WORKFLOWS[1])?.map((r) => r.job)).toContain('secret-scan')
        const jobs = WORKFLOWS.flatMap((file) => Object.keys(workflows[file]!.jobs))
        expect(jobs.length).toBeGreaterThan(15)
    })

    it('fails a job with no row, a command the row does not name, a row for no job, and a false claim on verify', () => {
        const extra = structuredClone(workflows)
        extra[WORKFLOWS[1]]!.jobs['new-job'] = { steps: [{ run: 'pnpm knip' }] }
        expect(mapProblems(doc, extra, rootScripts)).toEqual([`${WORKFLOWS[1]}: job new-job has no row`])

        const more = structuredClone(workflows)
        more[WORKFLOWS[1]]!.jobs['release-plan']!.steps!.push({ run: 'node scripts/licence-scan.mjs' })
        expect(mapProblems(doc, more, rootScripts)).toEqual([
            `${WORKFLOWS[1]}: release-plan runs \`scripts/licence-scan.mjs\`, which its row does not name`,
        ])

        const gone = structuredClone(workflows)
        delete gone[WORKFLOWS[1]]!.jobs['licence-scan']
        expect(mapProblems(doc, gone, rootScripts)).toEqual([
            `${WORKFLOWS[1]}: a row for licence-scan, which is no job`,
        ])

        const narrower = { ...rootScripts, verify: rootScripts['verify']!.replace(' && pnpm check:demo-size', '') }
        expect(mapProblems(doc, workflows, narrower)).toEqual([
            `${WORKFLOWS[0]}: demo-static says \`pnpm verify\` covers it, but verify does not run check:demo-size`,
        ])
    })
})
