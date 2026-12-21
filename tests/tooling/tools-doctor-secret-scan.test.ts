import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { secretScanBranchReport } from '../../packages/tools/src/commands/doctor-secret-scan.js'

/**
 * `sssb doctor`'s comparison of the secret scan's `PUSH_BRANCHES` with the workflow's `on.push.branches`
 * (safeinsights/sssb#1128): a report, never a failure, and `ok` only where both lists were read.
 */

const FILE = '.github/workflows/checks.yml'

function workflow(on: string, pushBranches: string | null = 'main', env = '') {
    return [
        on,
        env,
        'jobs:',
        '    secret-scan:',
        '        runs-on: ubuntu-latest',
        '        steps:',
        '            - name: gitleaks',
        '              env:',
        '                  EVENT_NAME: ${{ github.event_name }}',
        ...(pushBranches === null ? [] : [`                  PUSH_BRANCHES: ${pushBranches}`]),
        '              run: bash .github/scripts/secret-scan-range.sh',
        '',
    ].join('\n')
}

const push = (filter: string) => ['on:', '    pull_request:', '    push:', `        ${filter}`].join('\n')

const judge = (text: string) => secretScanBranchReport([{ file: FILE, text }])

/** The one result, its status and everything it says. */
function said(text: string) {
    const results = judge(text)
    expect(results).toHaveLength(1)
    const [result] = results
    return { status: result!.status, text: [result!.title, ...result!.lines].join('\n') }
}

describe('secretScanBranchReport', () => {
    it.each([
        ['the generated shape', push('branches: [main]'), 'main'],
        ['patterns, in another order', push("branches: [main, integration, 'int-*']"), 'int-* main integration'],
        ['a block list with comments', push('branches: # ours\n            - main\n            - trunk'), 'main trunk'],
        ['one name, not a list', push('branches: main'), 'main'],
        ['a quoted value', push('branches: [main]'), "'main'"],
    ])('agrees on %s', (_, on, value) => {
        expect(said(workflow(on, value))).toEqual({
            status: 'ok',
            text: `secret scan: PUSH_BRANCHES agrees with the push trigger (${FILE})`,
        })
    })

    it('reports a branch named in PUSH_BRANCHES and not in the trigger, whose pushes go unscanned', () => {
        const result = said(workflow(push('branches: [main]'), 'main trunk'))
        expect(result.status).toBe('report')
        expect(result.text).toContain('PUSH_BRANCHES does not repeat on.push.branches')
        expect(result.text).toContain('PUSH_BRANCHES names trunk, which on.push.branches does not')
        expect(result.text).not.toContain('which PUSH_BRANCHES does not')
    })

    it('reports a branch the trigger names and PUSH_BRANCHES does not', () => {
        const result = said(workflow(push('branches: [main, trunk]'), 'main'))
        expect(result.status).toBe('report')
        expect(result.text).toContain('on.push.branches names trunk, which PUSH_BRANCHES does not')
    })

    it('compares names exactly: a pattern in the trigger does not stand for a name it matches', () => {
        const result = said(workflow(push("branches: ['rel-*']"), 'rel-1'))
        expect(result.text).toContain('PUSH_BRANCHES names rel-1, which on.push.branches does not')
    })

    it('reads only the first line of a block value, as the script does', () => {
        const result = said(
            workflow(push('branches: [main, trunk]'), '|\n                      main\n                      trunk'),
        )
        expect(result.status).toBe('report')
        expect(result.text).toContain('has a second line')
        expect(result.text).toContain('on.push.branches names trunk, which PUSH_BRANCHES does not')
    })

    it.each([
        ['a branches list', push('branches: [main]'), ''],
        ['every branch', 'on: push', ''],
        ['every branch, an empty string', 'on: [push, pull_request]', '""'],
        ['no push trigger', 'on: [pull_request]', ''],
    ])('reports an empty PUSH_BRANCHES under %s: the range script fails every pull request on it', (_, on, value) => {
        const result = said(workflow(on, value))
        expect(result.status).toBe('report')
        expect(result.text).toContain("PUSH_BRANCHES's first line names no branch, so every pull request's scan fails")
    })

    it.each([
        ['no push trigger', 'on: [pull_request]'],
        ['a push trigger of tags alone', push("tags: ['v*']")],
    ])('reports %s: no branch push runs the scan', (_, on) => {
        const result = said(workflow(on))
        expect(result.status).toBe('report')
        expect(result.text).toContain('PUSH_BRANCHES names main, but no push to a branch runs this workflow')
    })

    it.each([
        ['on: push', 'on: push'],
        ['a list of events', 'on: [push, pull_request]'],
        ['a bare push key', 'on:\n    push:\n    pull_request:'],
    ])('takes %s as every branch, where no name can go unscanned', (_, on) => {
        expect(said(workflow(on, 'main trunk')).status).toBe('ok')
    })

    it.each([
        ['branches-ignore', push('branches-ignore: [wip]'), 'main', 'on.push uses branches-ignore'],
        ['an exclusion', push("branches: [main, '!ma*']"), 'main', 'excludes with `!`'],
        ['a branches that is no list', push('branches: { a: b }'), 'main', 'not a list of names'],
        ['a push that is no mapping', 'on:\n    push: main', 'main', 'on.push is not a mapping'],
        ['a called workflow', 'on: workflow_call', 'main', 'its caller holds the push trigger'],
        ['an expression', push('branches: [main]'), '${{ vars.BRANCHES }}', 'PUSH_BRANCHES is an expression'],
    ])('says it did not check %s, never ok', (_, on, value, why) => {
        const result = said(workflow(on, value))
        expect(result.status).toBe('report')
        expect(result.text).toContain('not checked')
        expect(result.text).toContain(why)
    })

    it('says it did not check a file that is not YAML', () => {
        const result = said('on: [push\nPUSH_BRANCHES: main\n  - :')
        expect(result.status).toBe('report')
        expect(result.text).toContain('not YAML doctor can read')
    })

    it.each([
        ['assigns', 'run: PUSH_BRANCHES="main trunk" bash'],
        ['reads into', 'run: read -r PUSH_BRANCHES <<< "main trunk"; bash'],
        ['exports', 'run: export PUSH_BRANCHES; bash'],
    ])('says it did not check a script that %s the variable', (_, run) => {
        const result = said(workflow(push('branches: [main]')).replace('run: bash', run))
        expect(result.status).toBe('report')
        expect(result.text).toContain("a step's script names PUSH_BRANCHES")
    })

    it('reads an action’s inline script too', () => {
        const text = workflow(push('branches: [main]')).replace(
            '        steps:',
            "        steps:\n            - uses: actions/github-script@x\n              with:\n                  script: core.exportVariable('PUSH_BRANCHES', 'main trunk')",
        )
        expect(said(text).text).toContain("a step's script names PUSH_BRANCHES")
    })

    it('agrees where a script only reads the variable', () => {
        const text = workflow(push('branches: [main]')).replace(
            'run: bash',
            'run: echo "$PUSH_BRANCHES ${PUSH_BRANCHES}"; bash',
        )
        expect(said(text).status).toBe('ok')
    })

    it.each([
        ['paths-ignore', push("branches: [main]\n        paths-ignore: ['docs/**']"), 'filters by path'],
        ['paths', push("paths: ['src/**']"), 'filters by path'],
    ])('never says ok under an on.push %s filter, where some pushes run no scan', (_, on, why) => {
        const result = said(workflow(on))
        expect(result.status).toBe('report')
        expect(result.text).toContain('not checked')
        expect(result.text).toContain(why)
    })

    it.each([
        [
            'job',
            '        runs-on: ubuntu-latest',
            "        if: github.event_name == 'pull_request'\n        runs-on: ubuntu-latest",
        ],
        [
            'step',
            '            - name: gitleaks',
            "            - if: github.event_name == 'pull_request'\n              name: gitleaks",
        ],
    ])('never says ok where an `if:` can skip the %s', (_, at, conditional) => {
        const result = said(workflow(push('branches: [main]')).replace(at, conditional))
        expect(result.status).toBe('report')
        expect(result.text).toContain('an `if:` can skip')
    })

    it.each(['jobs:\n    secret-scan:\n', '            - name: gitleaks\n'])(
        'never says ok where the value is the workflow’s and an `if:` can skip what runs the script (after %j)',
        (at) => {
            const indent = at.startsWith('jobs') ? '        ' : '              '
            const text = workflow(push('branches: [main]'), null, 'env:\n    PUSH_BRANCHES: main').replace(
                at,
                `${at}${indent}if: github.event_name == 'pull_request'\n`,
            )
            expect(said(text).text).toContain('an `if:` can skip')
        },
    )

    it('still reports disagreeing lists under a path filter', () => {
        const result = said(workflow(push("branches: [main]\n        paths: ['src/**']"), 'main trunk'))
        expect(result.text).toContain('PUSH_BRANCHES names trunk')
        expect(result.text).toContain('filters by path')
    })

    it('says it did not check a variable set where it does not read', () => {
        const text = workflow(push('branches: [main]'), null).replace(
            '        steps:',
            '        container:\n            env:\n                PUSH_BRANCHES: main trunk\n        steps:',
        )
        expect(said(text).text).toContain('somewhere doctor does not read')
    })

    it('reads a number as its text', () => {
        expect(said(workflow(push("branches: ['123']"), '123')).status).toBe('ok')
    })

    it('says when a pattern might match a name it reports', () => {
        const result = said(workflow(push("branches: ['ma*']"), 'main'))
        expect(result.text).toContain('unless a pattern there matches it')
    })

    it('prints no control character a workflow holds', () => {
        const result = said(workflow(push('branches: [main]'), '"main \\e[2Ktrunk"'))
        expect(result.text).toContain('?[2Ktrunk')
        expect(result.text).not.toContain('\u001b')
    })

    it('prints no control character a job id holds', () => {
        const text = workflow(push('branches: [main]'), 'main trunk').replace('    secret-scan:', '    "scan\\e[2K":')
        const result = said(text)
        expect(result.text).toContain('(job scan?[2K)')
        expect(result.text).not.toContain('\u001b')
    })

    it.each(['workflow', 'job'])('reads a value set in the %s env', (level) => {
        const env = 'env:\n    PUSH_BRANCHES: main trunk'
        const text =
            level === 'workflow'
                ? workflow(push('branches: [main]'), null, env)
                : workflow(push('branches: [main]'), null).replace(
                      '        steps:',
                      '        env:\n            PUSH_BRANCHES: main trunk\n        steps:',
                  )
        expect(said(text).text).toContain('PUSH_BRANCHES names trunk')
    })

    it('judges every workflow that sets it, and reports the one that disagrees', () => {
        const results = secretScanBranchReport([
            { file: FILE, text: workflow(push('branches: [main]')) },
            { file: '.github/workflows/nightly.yml', text: workflow(push('branches: [main]'), 'main trunk') },
        ])
        expect(results).toHaveLength(1)
        expect(results[0]!.status).toBe('report')
        expect(results[0]!.lines).toHaveLength(1)
        expect(results[0]!.lines[0]).toContain('nightly.yml (job secret-scan)')
    })

    it.each([
        ['no workflow', []],
        ['a workflow that never mentions it', [{ file: FILE, text: workflow(push('branches: [main]'), null) }]],
        ['a comment that mentions it', [{ file: FILE, text: 'on: push\njobs: {}\n# PUSH_BRANCHES\n' }]],
    ])('says nothing for %s', (_, workflows) => {
        expect(secretScanBranchReport(workflows)).toEqual([])
    })

    it('reads SSSB’s own workflow as agreeing', () => {
        const text = readFileSync(path.resolve(__dirname, '../..', FILE), 'utf8')
        expect(said(text).status).toBe('ok')
    })
})
