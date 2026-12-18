import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import {
    DEFAULT_CONFIG,
    PROBE_CASES,
    allowlistProblems,
    anchoredLiteral,
    controlProblems,
    ignoreFileProblems,
    main,
    nearMiss,
    readConfig,
    runProbe,
} from '../../scripts/secret-scan-probe.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `.gitleaks.toml`'s allowlist and `scripts/secret-scan-probe.mjs`, which CI's `secret-scan` job runs to prove it
 * (safeinsights/sssb#817). Under gitleaks 8.30.1 an entry that pairs `paths` with `regexes` skips every finding in its
 * paths, whatever its regexes say, so three entries meant to skip one literal each skipped every secret in their
 * files. The shape cases run everywhere; the cases that run gitleaks need the version CI pins on the PATH (CI's unit
 * jobs have none; its `secret-scan` job runs the probe itself, with the binary it checked).
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const config = readFileSync(DEFAULT_CONFIG, 'utf8')
const checks = readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8')

/** The version CI's secret-scan job downloads, so a bump keeps these cases on the binary CI runs. */
const GITLEAKS_VERSION = /gitleaks\/releases\/download\/v(\d+\.\d+\.\d+)\//.exec(checks)?.[1]
const gitleaksFound = spawnSync('gitleaks', ['version'], { encoding: 'utf8' })
const gitleaks = gitleaksFound.status === 0 && gitleaksFound.stdout.trim() === GITLEAKS_VERSION ? 'gitleaks' : undefined

/** The three entries as they were before #817: a path AND a string, which gitleaks 8.30.1 reads as the path alone. */
const PATH_SCOPED = `[extend]
useDefault = true

[[allowlists]]
description = "webhook"
condition = "AND"
paths = ['''packages/(keel|kit)/src/service-auth/webhook\\.test\\.ts''']
regexes = ['''env-secret-abcdef0123456789''']
regexTarget = "line"

[[allowlists]]
description = "audit"
condition = "AND"
paths = ['''packages/(keel|kit)/src/db/audit\\.test\\.ts''']
regexes = ['''sk_live_51HxYz''']
regexTarget = "line"

[[allowlists]]
description = "standard webhooks"
condition = "AND"
paths = ['''packages/kit/src/service-auth/standard-webhooks\\.test\\.ts''']
regexes = ['''MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw''']
regexTarget = "line"

[[allowlists]]
targetRules = ["generic-api-key"]
regexes = ['''^88669851e542be62d0b5f94321b4fb2ca48dfbc6e7de1d183af9d2b1a51259fd$''']
`

/** One entry, as the shape check wants it, around `body`. */
const entry = (body: string) => `[extend]\nuseDefault = true\n\n[[allowlists]]\ndescription = "x"\n${body}\n`
const ONE_CASE = [PROBE_CASES[0]]
const GOOD = `targetRules = ["generic-api-key"]\nregexes = ['''^env-secret-abcdef0123456789$''']`

describe("the repository's .gitleaks.toml", () => {
    it('is probed with the gitleaks version CI downloads', () => {
        expect(GITLEAKS_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    })

    it('has the shape the probe holds it to, and a probe case for every allowlisted value', () => {
        expect(allowlistProblems(config)).toEqual([])
        expect(readConfig(config).entries.length).toBeGreaterThan(0)
    })

    it("is probed by CI's secret-scan job, with the binary it checked, after the history scan", () => {
        const workflow = parseYaml(checks) as {
            jobs: Record<string, { steps: { name?: string; run?: string; uses?: string }[] }>
        }
        const steps = workflow.jobs['secret-scan'].steps
        const scan = steps.findIndex((s) => s.run?.includes('./gitleaks git'))
        const probe = steps.findIndex((s) => s.run?.trim() === 'node scripts/secret-scan-probe.mjs ./gitleaks')
        expect(scan).toBeGreaterThanOrEqual(0)
        // A `gitleaks:allow` comment on a line would skip its finding whatever the allowlist says.
        expect(steps[scan].run).toMatch(/\.\/gitleaks git --ignore-gitleaks-allow /)
        expect(probe).toBeGreaterThan(scan)
        expect(steps.findIndex((s) => s.uses?.startsWith('actions/setup-node@'))).toBeLessThan(probe)
    })
})

describe('allowlistProblems', () => {
    it('passes an entry of targetRules and anchored literal regexes, with its probe case', () => {
        expect(allowlistProblems(entry(GOOD), ONE_CASE)).toEqual([])
    })

    it.each([
        ['paths', `${GOOD}\npaths = ['''a\\.ts''']`, /`paths` is not allowed/],
        ['condition', `${GOOD}\ncondition = "AND"`, /`condition` is not allowed/],
        ['regexTarget', `${GOOD}\nregexTarget = "line"`, /`regexTarget` is not allowed/],
        ['stopwords', `${GOOD}\nstopwords = ["x"]`, /`stopwords` is not allowed/],
        ['no targetRules', `regexes = ['''^env-secret-abcdef0123456789$''']`, /no `targetRules`/],
        ['no regexes', `targetRules = ["generic-api-key"]`, /no `regexes`/],
        [
            'an unanchored regex',
            `targetRules = ["generic-api-key"]\nregexes = ['''env-secret-abcdef0123456789''']`,
            /is not `\^…\$` around one literal/,
        ],
        [
            'a pattern, not a literal',
            `targetRules = ["generic-api-key"]\nregexes = ['''^env-secret-.*$''']`,
            /is not `\^…\$` around one literal/,
        ],
        ['a value it cannot read', `${GOOD}\nkeywords = [1, 2]`, /not understood here/],
    ])('refuses %s', (_name, body, problem) => {
        expect(allowlistProblems(entry(body), ONE_CASE).join('\n')).toMatch(problem)
    })

    // Each of these widened what gitleaks skips while an earlier reader, which read only `[[allowlists]]` tables,
    // passed it (the branch's reviews built them and confirmed the leak with gitleaks).
    it.each([
        ['the older single allowlist table', `[allowlist]\npaths = ['''x''']`, /not `\[allowlist\]`/],
        [
            'a header TOML reads as `allowlists`',
            `[["allow\\u006cists"]]\npaths = ['''^src/''']`,
            /only `\[extend\]` and `\[\[allowlists\]\]`/,
        ],
        [
            'a rule with an inline allowlist',
            `[[rules]]\nid = "aws-access-token"\nallowlists = [{ paths = ['''src/aws\\.ts$'''] }]`,
            /not `\[\[rules\]\]`/,
        ],
        [
            'a default rule overridden',
            `[[rules]]\nid = "aws-access-token"\nregex = '''nevermatches'''`,
            /not `\[\[rules\]\]`/,
        ],
    ])('refuses %s', (_name, table, problem) => {
        expect(allowlistProblems(`${entry(GOOD)}\n${table}\n`, ONE_CASE).join('\n')).toMatch(problem)
    })

    it.each([
        ['disabledRules', `disabledRules = ["private-key"]`],
        ['another base config', `path = "/elsewhere/base.toml"`],
        ['no default rules', `useDefault = false`],
    ])('refuses %s under [extend]', (_name, line) => {
        const text = `[extend]\nuseDefault = true\n${line}\n\n[[allowlists]]\ndescription = "x"\n${GOOD}\n`
        expect(allowlistProblems(text, ONE_CASE).join('\n')).toMatch(/`\[extend\]` holds only `useDefault = true`/)
    })

    it('refuses a key before the first table, a second [extend], and a config with no [extend]', () => {
        expect(allowlistProblems(`title = "x"\n${entry(GOOD)}`, ONE_CASE).join('\n')).toMatch(/a key outside/)
        expect(allowlistProblems(`${entry(GOOD)}\n[extend]\n`, ONE_CASE).join('\n')).toMatch(/not `\[extend\]`/)
        const bare = `[[allowlists]]\ndescription = "x"\n${GOOD}\n`
        expect(allowlistProblems(bare, ONE_CASE)).toEqual(['.gitleaks.toml: no `[extend]` with `useDefault = true`'])
    })

    it('refuses a multi-line array and a key given twice', () => {
        const multi = `targetRules = ["generic-api-key"]\nregexes = [\n'''^env-secret-abcdef0123456789$''',\n]`
        expect(allowlistProblems(entry(multi), ONE_CASE).join('\n')).toMatch(/not understood here/)
        expect(allowlistProblems(entry(`${GOOD}\nregexes = ['''^x$''']`), ONE_CASE).join('\n')).toMatch(/twice/)
    })

    it('refuses two probe cases for one rule in one file', () => {
        expect(allowlistProblems(entry(GOOD), [PROBE_CASES[0], PROBE_CASES[0]])).toEqual([
            expect.stringMatching(/a second case for that rule in that file/),
        ])
    })

    it('wants a probe case for every rule an entry targets, not only one of them', () => {
        const two = `targetRules = ["generic-api-key", "aws-access-token"]\nregexes = ['''^env-secret-abcdef0123456789$''']`
        expect(allowlistProblems(entry(two), ONE_CASE)).toEqual([
            expect.stringMatching(/for aws-access-token has no case/),
        ])
    })

    it('refuses an allowlisted value with no probe case, and a probe case whose value is not allowlisted', () => {
        expect(allowlistProblems(entry(GOOD), [])).toEqual([expect.stringMatching(/has no case in .*PROBE_CASES/)])
        expect(allowlistProblems(entry(GOOD), [{ ...PROBE_CASES[0], rule: 'stripe-access-token' }])).toEqual([
            expect.stringMatching(/has no case/),
            expect.stringMatching(/probe case stripe-access-token .*: its value is not allowlisted for that rule/),
        ])
    })

    it('refuses the path-scoped entries #817 replaced', () => {
        expect(allowlistProblems(PATH_SCOPED).join('\n')).toMatch(/`paths` is not allowed/)
    })
})

describe('ignoreFileProblems', () => {
    it("refuses a .gitleaksignore at the repository's root, and the repository has none", () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        expect(ignoreFileProblems(dir)).toEqual([])
        writeFileSync(path.join(dir, '.gitleaksignore'), 'abc:file:generic-api-key:1\n')
        expect(ignoreFileProblems(dir)).toEqual([expect.stringMatching(/^\.gitleaksignore: not allowed/)])
        expect(ignoreFileProblems(ROOT)).toEqual([])
    })
})

describe('anchoredLiteral', () => {
    it.each([
        ['^abc$', 'abc'],
        ['^a\\.b$', 'a.b'],
        ['^a\\$$', 'a$'],
        ['abc', undefined],
        ['^abc', undefined],
        ['^a.b$', undefined],
        ['^a\\$', undefined],
        ['^a\\d$', undefined],
        ['^$', undefined],
    ])('%s is %s', (regex, literal) => {
        expect(anchoredLiteral(regex)).toBe(literal)
    })
})

describe('nearMiss', () => {
    it('changes the last character to another of its kind', () => {
        expect(nearMiss('abc9')).toBe('abc0')
        expect(nearMiss('ab1z')).toBe('ab1a')
        expect(nearMiss('ab1Y')).toBe('ab1Z')
        for (const c of PROBE_CASES) expect(nearMiss(c.allowed)).not.toBe(c.allowed)
        expect(() => nearMiss('abc-')).toThrow(/does not end in a letter or a digit/)
    })
})

describe.skipIf(!gitleaks)(`secret-scan-probe.mjs, running gitleaks ${GITLEAKS_VERSION}`, () => {
    it("passes the repository's config: each value skipped, a near-miss of each reported", () => {
        expect(
            runProbe({ gitleaks: gitleaks!, config: DEFAULT_CONFIG, workDir: makeTestTmpDir('sssb-gitleaks-') }),
        ).toEqual([])
    })

    it('fails the path-scoped entries: a near-miss in each of their files goes unreported', () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        const file = path.join(dir, 'path-scoped.toml')
        writeFileSync(file, PATH_SCOPED)
        const problems = runProbe({ gitleaks: gitleaks!, config: file, workDir: path.join(dir, 'work') })
        expect(problems).toEqual(
            PROBE_CASES.filter((c) => !c.file.startsWith('packages/cdk/')).map((c) =>
                expect.stringContaining(`${c.rule} in ${c.file}: a near-miss of the allowlisted value is NOT reported`),
            ),
        )
    })

    it('main exits 1 on the path-scoped entries and 0 on the repository config, its control seeing the hole', () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        const file = path.join(dir, 'path-scoped.toml')
        writeFileSync(file, PATH_SCOPED)
        const lines: string[] = []
        expect(main([gitleaks!, '--config', file], { log: (line) => lines.push(line) })).toBe(1)
        expect(lines.join('\n')).toMatch(/NOT reported/)
        expect(main([gitleaks!], { log: () => {} })).toBe(0)
    })
})

describe('secret-scan-probe.mjs arguments', () => {
    it('exits 2 without a gitleaks binary, on an unknown flag, and on a config it cannot read', () => {
        const quiet = { log: () => {} }
        expect(main([], quiet)).toBe(2)
        expect(main(['gitleaks', '--nope'], quiet)).toBe(2)
        expect(main(['gitleaks', '--config', path.join(makeTestTmpDir('sssb-gitleaks-'), 'missing.toml')], quiet)).toBe(
            2,
        )
    })
})

/**
 * A stand-in for gitleaks that runs anywhere, CI's unit jobs included: it writes the report `--report-path` names,
 * holding no findings (`blind`), a finding of each probed rule whatever it scans (`loud`), or nothing at all (`silent`).
 */
function stubGitleaks(kind: 'blind' | 'loud' | 'silent'): string {
    const file = path.join(makeTestTmpDir('sssb-gitleaks-stub-'), 'gitleaks')
    const findings = JSON.stringify(
        kind === 'loud'
            ? [...new Set(PROBE_CASES.map((c) => c.rule))].map((rule) => ({ RuleID: rule, Secret: 'x' }))
            : [],
    )
    const write = kind === 'silent' ? ':' : `echo '${findings}' > "$2"`
    writeFileSync(
        file,
        `#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = --report-path ]; then ${write}; fi\n  shift\ndone\n`,
    )
    chmodSync(file, 0o755)
    return file
}

describe('secret-scan-probe.mjs, against a stand-in gitleaks', () => {
    it('fails a gitleaks that reports nothing: no near-miss is reported', () => {
        const lines: string[] = []
        expect(main([stubGitleaks('blind')], { log: (line) => lines.push(line) })).toBe(1)
        expect(
            lines.filter((line) => line.includes('a near-miss of the allowlisted value is NOT reported')),
        ).toHaveLength(PROBE_CASES.length)
    })

    it('fails a probe that cannot see a hole: its control, which skips every file, must show one for every case', () => {
        const lines: string[] = []
        expect(main([stubGitleaks('loud')], { log: (line) => lines.push(line) })).toBe(1)
        // the exact values too: a scan that reports them would fail the history they are allowlisted for
        expect(lines.filter((line) => line.includes('the allowlisted value is reported'))).toHaveLength(
            PROBE_CASES.length,
        )
        for (const c of PROBE_CASES) {
            expect(lines).toContain(
                `secret-scan-probe: ${c.rule} in ${c.file}: the probe saw no hole in a config that skips every file`,
            )
        }
        expect(
            controlProblems({
                gitleaks: stubGitleaks('blind'),
                text: config,
                workDir: makeTestTmpDir('sssb-gitleaks-'),
            }),
        ).toEqual([])
    })

    it('exits 2 when gitleaks writes no report, or one that is not a list of findings, having said what else is wrong', () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        const odd = path.join(dir, 'gitleaks')
        writeFileSync(
            odd,
            `#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = --report-path ]; then echo '[null]' > "$2"; fi\n  shift\ndone\n`,
        )
        chmodSync(odd, 0o755)
        const file = path.join(dir, 'rules.toml')
        writeFileSync(file, `${config}\n[[rules]]\nid = "x"\n`)
        const lines: string[] = []
        expect(main([odd, '--config', file], { log: (line) => lines.push(line) })).toBe(2)
        expect(lines.join('\n')).toMatch(/not `\[\[rules\]\]`[\s\S]*not a list of findings/)
    })

    it('exits 2 when gitleaks writes no report', () => {
        const lines: string[] = []
        expect(main([stubGitleaks('silent')], { log: (line) => lines.push(line) })).toBe(2)
        expect(lines.join('\n')).toMatch(/gitleaks wrote no report it can read/)
    })

    it('exits 1 on a shape problem and on a .gitleaksignore, whatever gitleaks reports', () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        const file = path.join(dir, 'rules.toml')
        writeFileSync(file, `${config}\n[[rules]]\nid = "aws-access-token"\nregex = '''nevermatches'''\n`)
        const lines: string[] = []
        expect(main([stubGitleaks('blind'), '--config', file], { log: (line) => lines.push(line) })).toBe(1)
        expect(lines.join('\n')).toMatch(/not `\[\[rules\]\]`/)
        writeFileSync(path.join(dir, '.gitleaksignore'), 'abc:file:generic-api-key:1\n')
        lines.length = 0
        expect(main([stubGitleaks('blind')], { log: (line) => lines.push(line), root: dir })).toBe(1)
        expect(lines.join('\n')).toMatch(/\.gitleaksignore: not allowed/)
    })
})
