import { spawnSync } from 'node:child_process'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'
import { run } from '../../packages/tools/src/commands/check-gitleaks.js'
import {
    allowlistProblems,
    anchoredLiteral,
    canaryCase,
    CASES_FILE,
    CONFIG_FILE,
    controlProblems,
    ignoreFileProblems,
    nearMiss,
    plant,
    readCases,
    readConfig,
    runProbe,
    type ProbeCase,
} from '../../packages/tools/src/gitleaks-check.js'
import { binaryBlobs, utf16Encoding } from '../../packages/tools/src/gitleaks-utf16.js'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * `.gitleaks.toml`'s allowlist and `sssb check-gitleaks` (`packages/tools/src/gitleaks-check.js`), which CI's
 * `secret-scan` job runs to prove it, as a generated workspace's does (safeinsights/sssb#817, #827). Under gitleaks
 * 8.30.1 an entry that pairs `paths` with `regexes` skips every finding in its paths, whatever its regexes say, so
 * three entries meant to skip one literal each skipped every secret in their files. The shape cases run everywhere;
 * the cases that run gitleaks need the version CI pins on the PATH (CI's unit jobs have none; its `secret-scan` job
 * runs the check itself, with the binary it checked).
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const config = readFileSync(path.join(ROOT, CONFIG_FILE), 'utf8')
const casesRead = readCases(readFileSync(path.join(ROOT, CASES_FILE), 'utf8'))
const CASES: ProbeCase[] = casesRead.cases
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
const FIRST = CASES[0] as ProbeCase
const ONE_CASE = [FIRST]
const GOOD = `targetRules = ["generic-api-key"]\nregexes = ['''^env-secret-abcdef0123456789$''']`

/** A scratch workspace root holding `files`, for the command's `--root`. */
function workspace(files: Record<string, string>): string {
    const dir = makeTestTmpDir('sssb-gitleaks-ws-')
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
    return dir
}

/** Runs the command, collecting what it prints. */
async function check(args: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = []
    const code = await run(args, { log: (line) => lines.push(line), cwd: ROOT })
    return { code, out: lines.join('\n') }
}

describe("the repository's .gitleaks.toml", () => {
    it('is probed with the gitleaks version CI downloads', () => {
        expect(GITLEAKS_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    })

    it('has the shape the check holds it to, and a case for every allowlisted value', () => {
        expect(casesRead.problems).toEqual([])
        expect(allowlistProblems(config, CASES)).toEqual([])
        expect(readConfig(config).entries.length).toBeGreaterThan(0)
    })

    it("is probed by CI's secret-scan job, with the binary it checked, after the history scan", () => {
        const workflow = parseYaml(checks) as {
            jobs: Record<string, { steps: { name?: string; run?: string; uses?: string }[] }>
        }
        const steps = workflow.jobs['secret-scan'].steps
        const scan = steps.findIndex((s) => s.run?.includes('./gitleaks git'))
        const probe = steps.findIndex(
            (s) => s.run?.trim() === 'node packages/tools/bin/sssb.js check-gitleaks ./gitleaks --range "$SCAN_RANGE"',
        )
        expect(scan).toBeGreaterThanOrEqual(0)
        // A `gitleaks:allow` comment on a line would skip its finding whatever the allowlist says.
        expect(steps[scan].run).toMatch(/\.\/gitleaks git --ignore-gitleaks-allow /)
        expect(probe).toBeGreaterThan(scan)
        expect(steps.findIndex((s) => s.uses?.startsWith('actions/setup-node@'))).toBeLessThan(probe)
    })

    // SSSB's job runs the command from the source tree with nothing installed, so what it loads must be Node's own.
    it("loads nothing but Node's own modules, so CI runs it with no install", () => {
        const files = [
            'packages/tools/bin/sssb.js',
            'packages/tools/src/app.js',
            'packages/tools/src/gitleaks-check.js',
        ]
        files.push('packages/tools/src/commands/check-gitleaks.js', 'packages/tools/src/gitleaks-utf16.js')
        for (const file of files) {
            const text = readFileSync(path.join(ROOT, file), 'utf8')
            for (const [, specifier] of text.matchAll(/(?:\bfrom|\bimport\(?)\s*'([^']+)'/g)) {
                expect(specifier, file).toMatch(/^(node:|\.\.?\/)/)
            }
        }
    })
})

describe('readCases', () => {
    const one = (c: Record<string, unknown>) => JSON.stringify({ cases: [c] })
    const good = { file: 'src/a.ts', rule: 'generic-api-key', allowed: 'x', line: "k = '{value}'" }

    it('reads a list of cases, and no file as no cases', () => {
        expect(readCases(one(good))).toEqual({ cases: [good], problems: [] })
        expect(readCases(undefined)).toEqual({ cases: [], problems: [] })
    })

    it.each([
        ['not JSON', '{', /not JSON/],
        ['no cases list', '{"cases": {}}', /holding only `cases`, a list/],
        ['another top-level key', '{"cases": [], "x": 1}', /holding only `cases`/],
        ['a missing field', one({ ...good, line: undefined }), /exactly `file`, `rule`, `allowed`, `line`/],
        ['an extra field', one({ ...good, paths: 'x' }), /exactly/],
        ['an empty field', one({ ...good, rule: '' }), /not empty/],
        ['a parent path', one({ ...good, file: '../outside.ts' }), /relative path inside the workspace/],
        ['a nested parent path', one({ ...good, file: 'src/../../outside.ts' }), /relative path inside/],
        ['an absolute path', one({ ...good, file: '/etc/x' }), /relative path inside/],
        ['a backslash', one({ ...good, file: 'src\\..\\x' }), /relative path inside/],
        ['a line with no slot', one({ ...good, line: 'k = x' }), /exactly once/],
        ['a line with two slots', one({ ...good, line: '{value}{value}' }), /exactly once/],
        ['two lines', one({ ...good, line: "a\nk = '{value}'" }), /control character/],
        ['a line break in the rule', one({ ...good, rule: 'x\n::error::y' }), /control character/],
        ['a value with no letter or digit', one({ ...good, allowed: '==' }), /no letter or digit/],
        ['a control character in the path', one({ ...good, file: 'src/a\n::error::x.ts' }), /control character/],
    ])('refuses %s', (_name, text, problem) => {
        expect(readCases(text).problems.join('\n')).toMatch(problem)
    })

    it('plants a value as it is, a `$` pattern included', () => {
        expect(plant({ ...good, line: "k = '{value}'" }, "a$&b$'")).toBe("k = 'a$&b$''")
    })
})

describe('allowlistProblems', () => {
    it('passes an entry of targetRules and anchored literal regexes, with its case', () => {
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
    // passed it (#817's reviews built them and confirmed the leak with gitleaks).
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

    it('refuses an [extend] whose useDefault is only in a comment, or given twice', () => {
        const commented = `[extend]\n# useDefault = true\n\n[[allowlists]]\ndescription = "x"\n${GOOD}\n`
        expect(allowlistProblems(commented, ONE_CASE)).toEqual([
            '.gitleaks.toml: no `[extend]` with `useDefault = true`',
        ])
        const twice = `[extend]\nuseDefault = true\nuseDefault = true\n\n[[allowlists]]\ndescription = "x"\n${GOOD}\n`
        expect(allowlistProblems(twice, ONE_CASE).join('\n')).toMatch(/holds only `useDefault = true`/)
    })

    it("refuses an inline comment that holds ''', which this reader and TOML would read apart", () => {
        expect(allowlistProblems(entry(`${GOOD}\nkeywords = '''x''' # '''`), ONE_CASE).join('\n')).toMatch(
            /not understood here/,
        )
        expect(
            allowlistProblems(
                entry(
                    `targetRules = ["generic-api-key"]\nregexes = ['''^env-secret-abcdef0123456789$''', '''x''' # ''']`,
                ),
                ONE_CASE,
            ).join('\n'),
        ).toMatch(/not understood here/)
    })

    it('refuses a multi-line array and a key given twice', () => {
        const multi = `targetRules = ["generic-api-key"]\nregexes = [\n'''^env-secret-abcdef0123456789$''',\n]`
        expect(allowlistProblems(entry(multi), ONE_CASE).join('\n')).toMatch(/not understood here/)
        expect(allowlistProblems(entry(`${GOOD}\nregexes = ['''^x$''']`), ONE_CASE).join('\n')).toMatch(/twice/)
    })

    it('refuses two cases for one rule in one file', () => {
        expect(allowlistProblems(entry(GOOD), [FIRST, FIRST])).toEqual([
            expect.stringMatching(/a second case for that rule in that file/),
        ])
    })

    it('wants a case for every rule an entry targets, not only one of them', () => {
        const two = `targetRules = ["generic-api-key", "aws-access-token"]\nregexes = ['''^env-secret-abcdef0123456789$''']`
        expect(allowlistProblems(entry(two), ONE_CASE)).toEqual([
            expect.stringMatching(/for aws-access-token has no case/),
        ])
    })

    it('refuses an allowlisted value with no case, and a case whose value is not allowlisted', () => {
        expect(allowlistProblems(entry(GOOD), [])).toEqual([
            expect.stringMatching(/has no case in \.gitleaks-probe\.json/),
        ])
        expect(allowlistProblems(entry(GOOD), [{ ...FIRST, rule: 'stripe-access-token' }])).toEqual([
            expect.stringMatching(/has no case/),
            expect.stringMatching(/case stripe-access-token .*: its value is not allowlisted for that rule/),
        ])
    })

    it('refuses the path-scoped entries #817 replaced', () => {
        expect(allowlistProblems(PATH_SCOPED, CASES).join('\n')).toMatch(/`paths` is not allowed/)
    })

    it('passes a config with no entries and no cases, as a generated workspace starts', () => {
        expect(allowlistProblems('[extend]\nuseDefault = true\n', [])).toEqual([])
    })
})

describe('ignoreFileProblems', () => {
    it("refuses a .gitleaksignore at the workspace's root, and the repository has none", () => {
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

describe('nearMiss and the canary', () => {
    it('changes the last character to another of its kind', () => {
        expect(nearMiss('abc9')).toBe('abc0')
        expect(nearMiss('ab1z')).toBe('ab1a')
        expect(nearMiss('ab1Y')).toBe('ab1Z')
        for (const c of CASES) expect(nearMiss(c.allowed)).not.toBe(c.allowed)
        // what follows the last letter or digit (base64's padding, a dash) is kept
        expect(nearMiss('dGhpcw==')).toBe('dGhpcx==')
        expect(nearMiss('abc-')).toBe('abd-')
        expect(() => nearMiss('--')).toThrow(/holds no letter or digit/)
    })

    it('makes a new Stripe-shaped canary for each run', () => {
        const [a, b] = [canaryCase(), canaryCase()]
        expect(a.allowed).toMatch(/^sk_live_[A-Za-z0-9]{24}$/)
        expect(a.allowed).not.toBe(b.allowed)
        expect(plant(a, a.allowed)).toBe(`const canary = '${a.allowed}'`)
    })
})

describe.skipIf(!gitleaks)(`sssb check-gitleaks, running gitleaks ${GITLEAKS_VERSION}`, () => {
    it("passes the repository's config: the canary reported, each value skipped, a near-miss of each reported", () => {
        const workDir = makeTestTmpDir('sssb-gitleaks-')
        const options = { gitleaks: gitleaks!, workDir, cases: CASES, canary: canaryCase() }
        expect(runProbe({ ...options, config: path.join(ROOT, CONFIG_FILE) })).toEqual([])
    })

    it('fails the path-scoped entries: a near-miss in each of their files goes unreported', () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        const file = path.join(dir, 'path-scoped.toml')
        writeFileSync(file, PATH_SCOPED)
        const workDir = path.join(dir, 'work')
        const problems = runProbe({ gitleaks: gitleaks!, config: file, workDir, cases: CASES, canary: canaryCase() })
        expect(problems).toEqual(
            CASES.filter((c) => !c.file.startsWith('packages/cdk/')).map((c) =>
                expect.stringContaining(`${c.rule} in ${c.file}: a near-miss of the allowlisted value is NOT reported`),
            ),
        )
    })

    it('exits 1 on the path-scoped entries and 0 on the repository config, its control seeing the hole', async () => {
        const cases = readFileSync(path.join(ROOT, CASES_FILE), 'utf8')
        const bad = await check([gitleaks!, '--root', workspace({ [CONFIG_FILE]: PATH_SCOPED, [CASES_FILE]: cases })])
        expect(bad.code).toBe(1)
        expect(bad.out).toMatch(/NOT reported/)
        expect((await check([gitleaks!])).code).toBe(0)
    })

    it('passes a config with no entries, the canary its only case, and fails one that disables its rule', async () => {
        expect(
            (await check([gitleaks!, '--root', workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n' })])).code,
        ).toBe(0)
        const disabled = '[extend]\nuseDefault = true\ndisabledRules = ["stripe-access-token"]\n'
        const out = await check([gitleaks!, '--root', workspace({ [CONFIG_FILE]: disabled })])
        expect(out.code).toBe(1)
        expect(out.out).toMatch(/the canary .* is NOT reported/)
    })
})

describe('sssb check-gitleaks arguments', () => {
    it('refuses no binary without --no-scan, both, and an unknown flag; exits 2 on a config it cannot read', async () => {
        await expect(check([])).rejects.toThrow(/usage/)
        await expect(check(['gitleaks', '--no-scan'])).rejects.toThrow(/usage/)
        await expect(check(['gitleaks', '--nope'])).rejects.toThrow(/unexpected argument --nope/)
        expect((await check(['gitleaks', '--root', makeTestTmpDir('sssb-gitleaks-')])).code).toBe(2)
    })

    it('checks the shapes alone with --no-scan', async () => {
        expect((await check(['--no-scan'])).code).toBe(0)
        const out = await check(['--no-scan', '--root', workspace({ [CONFIG_FILE]: PATH_SCOPED })])
        expect(out.code).toBe(1)
        expect(out.out).toMatch(/`paths` is not allowed/)
    })

    it('fails a cases file it cannot read, naming it', async () => {
        const root = workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n', [CASES_FILE]: '{"cases": [{}]}' })
        const out = await check(['--no-scan', '--root', root])
        expect(out.code).toBe(1)
        expect(out.out).toMatch(/\.gitleaks-probe\.json case 1: must hold exactly/)
    })
})

/**
 * A stand-in for gitleaks that runs anywhere, CI's unit jobs included: it writes the report `--report-path` names,
 * holding no findings (`blind`), a finding of each probed rule whatever it scans (`loud`), or nothing at all (`silent`).
 */
function stubGitleaks(kind: 'blind' | 'loud' | 'silent'): string {
    const file = path.join(makeTestTmpDir('sssb-gitleaks-stub-'), 'gitleaks')
    const rules = new Set([...CASES.map((c) => c.rule), canaryCase().rule])
    const findings = JSON.stringify(kind === 'loud' ? [...rules].map((rule) => ({ RuleID: rule, Secret: 'x' })) : [])
    const write = kind === 'silent' ? ':' : `echo '${findings}' > "$2"`
    writeFileSync(
        file,
        `#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = --report-path ]; then ${write}; fi\n  shift\ndone\n`,
    )
    chmodSync(file, 0o755)
    return file
}

/**
 * A stand-in that answers as gitleaks would for a narrow config, anywhere: no finding when the planted file holds one
 * of SSSB's allowlisted values exactly (followed by its closing quote), none under the control's skip-every-file entry,
 * and a finding by each probed rule otherwise. So a run's probe and control pass, and only the shape check or the
 * ignore file can fail it.
 */
function realisticGitleaks(): string {
    const file = path.join(makeTestTmpDir('sssb-gitleaks-stub-'), 'gitleaks')
    const rules = new Set([...CASES.map((c) => c.rule), canaryCase().rule])
    const loud = JSON.stringify([...rules].map((rule) => ({ RuleID: rule, Secret: 'x' })))
    const allowed = CASES.map((c) => `-e "${c.allowed}['\\"]"`).join(' ')
    writeFileSync(
        file,
        [
            '#!/bin/sh',
            'config=; report=',
            'while [ $# -gt 0 ]; do',
            '  [ "$1" = --config ] && config=$2',
            '  [ "$1" = --report-path ] && report=$2',
            '  shift',
            'done',
            `if grep -q 'control: every file' "$config" || grep -rqE ${allowed} .; then echo '[]' > "$report"`,
            `else echo '${loud}' > "$report"; fi`,
            '',
        ].join('\n'),
    )
    chmodSync(file, 0o755)
    return file
}

describe('sssb check-gitleaks, against a stand-in gitleaks', () => {
    it('passes what the realistic stand-in passes, and fails on the shape alone or the ignore file alone', async () => {
        const cases = readFileSync(path.join(ROOT, CASES_FILE), 'utf8')
        const stub = realisticGitleaks()
        expect((await check([stub])).code).toBe(0)
        // an entry for a file no case covers: the probe is clean, and only the shape check sees the `paths`
        const widened = `${config}\n[[allowlists]]\ndescription = "x"\ntargetRules = ["stripe-access-token"]\npaths = ['''^src/payments\\.ts$''']\n`
        const shape = await check([stub, '--root', workspace({ [CONFIG_FILE]: widened, [CASES_FILE]: cases })])
        expect(shape.code).toBe(1)
        expect(shape.out).toMatch(/`paths` is not allowed/)
        expect(shape.out).not.toMatch(/NOT reported|saw no hole/)
        const ignore = workspace({ [CONFIG_FILE]: config, [CASES_FILE]: cases, '.gitleaksignore': 'abc:f:x:1\n' })
        const ignored = await check([stub, '--root', ignore])
        expect(ignored.code).toBe(1)
        expect(ignored.out.split('\n')).toEqual([expect.stringMatching(/\.gitleaksignore: not allowed/)])
    })

    it('fails a gitleaks that reports nothing: neither the canary nor any near-miss is reported', async () => {
        const { code, out } = await check([stubGitleaks('blind')])
        expect(code).toBe(1)
        expect(out).toMatch(/the canary .* is NOT reported/)
        expect(
            out.split('\n').filter((line) => line.includes('a near-miss of the allowlisted value is NOT reported')),
        ).toHaveLength(CASES.length)
    })

    it('fails a check that cannot see a hole: its control, which skips every file, must show one for every case', async () => {
        const { code, out } = await check([stubGitleaks('loud')])
        expect(code).toBe(1)
        const lines = out.split('\n')
        // the exact values too: a scan that reports them would fail the history they are allowlisted for
        expect(lines.filter((line) => line.includes('the allowlisted value is reported'))).toHaveLength(CASES.length)
        expect(lines).toContain('check-gitleaks: the check saw the canary in a config that skips every file')
        for (const c of CASES) {
            expect(lines).toContain(
                `check-gitleaks: ${c.rule} in ${c.file}: the check saw no hole in a config that skips every file`,
            )
        }
        const workDir = makeTestTmpDir('sssb-gitleaks-')
        const blind = { gitleaks: stubGitleaks('blind'), text: config, workDir, cases: CASES, canary: canaryCase() }
        expect(controlProblems(blind)).toEqual([])
    })

    it('exits 2 when gitleaks writes a report that is not a list of findings, having said what else is wrong', async () => {
        const dir = makeTestTmpDir('sssb-gitleaks-')
        const odd = path.join(dir, 'gitleaks')
        writeFileSync(
            odd,
            `#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = --report-path ]; then echo '[null]' > "$2"; fi\n  shift\ndone\n`,
        )
        chmodSync(odd, 0o755)
        const root = workspace({ [CONFIG_FILE]: `${config}\n[[rules]]\nid = "x"\n` })
        const { code, out } = await check([odd, '--root', root])
        expect(code).toBe(2)
        expect(out).toMatch(/not `\[\[rules\]\]`[\s\S]*not a list of findings/)
    })

    it('exits 2 when gitleaks writes no report', async () => {
        const { code, out } = await check([stubGitleaks('silent')])
        expect(code).toBe(2)
        expect(out).toMatch(/gitleaks wrote no report it can read/)
    })

    it('exits 1 on a shape problem and on a .gitleaksignore, whatever gitleaks reports', async () => {
        const cases = readFileSync(path.join(ROOT, CASES_FILE), 'utf8')
        const rules = `${config}\n[[rules]]\nid = "aws-access-token"\nregex = '''nevermatches'''\n`
        const shape = await check([
            stubGitleaks('blind'),
            '--root',
            workspace({ [CONFIG_FILE]: rules, [CASES_FILE]: cases }),
        ])
        expect(shape.code).toBe(1)
        expect(shape.out).toMatch(/not `\[\[rules\]\]`/)
        const ignore = workspace({
            [CONFIG_FILE]: config,
            [CASES_FILE]: cases,
            '.gitleaksignore': 'abc:f:generic-api-key:1\n',
        })
        const ignored = await check([stubGitleaks('blind'), '--root', ignore])
        expect(ignored.code).toBe(1)
        expect(ignored.out).toMatch(/\.gitleaksignore: not allowed/)
    })
})

/**
 * The UTF-16 pass (`--range`, safeinsights/sssb#902): gitleaks reads `git log -p --text`, where a UTF-16 file shows a
 * NUL between its characters and no rule matches, so a secret committed in one passed the scan.
 */
describe('the UTF-16 pass', () => {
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
    const utf16le = (text: string, bom: boolean) =>
        Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])
    const utf16be = (text: string) => Buffer.from(utf16le(text, false).swap16())
    const secret = () => `sk_live_${canaryCase().allowed.slice('sk_live_'.length)}`

    /** A workspace whose last commit adds UTF-16 files (two holding a secret), a UTF-8 one and a binary one. */
    function repository(): { root: string; range: string } {
        const root = workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n' })
        git(root, 'init', '-q', '-b', 'main')
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'base')
        const base = git(root, 'rev-parse', 'HEAD')
        writeFileSync(path.join(root, 'bom.ts'), utf16le(`const key = '${secret()}'\n`, true))
        writeFileSync(path.join(root, 'no bom.ts'), utf16le(`const key = '${secret()}'\n`, false))
        writeFileSync(path.join(root, 'fine.ts'), utf16be('const greeting = "hello, world"\n'))
        writeFileSync(path.join(root, 'image.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0, 255, 7]))
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'utf-16')
        return { root, range: `${base}..${git(root, 'rev-parse', 'HEAD')}` }
    }

    it('tells UTF-16 from other bytes', () => {
        expect(utf16Encoding(utf16le('abcdef', true))).toBe('utf-16le')
        expect(utf16Encoding(Buffer.from([0xfe, 0xff, 0, 0x61]))).toBe('utf-16be')
        expect(utf16Encoding(utf16le('const a = 1', false))).toBe('utf-16le')
        expect(utf16Encoding(utf16be('const a = 1'))).toBe('utf-16be')
        expect(utf16Encoding(Buffer.from('plain text, no NULs'))).toBeUndefined()
        expect(utf16Encoding(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0, 255, 7]))).toBeUndefined()
        expect(utf16Encoding(Buffer.from([0x61, 0]))).toBeUndefined()
    })

    it("finds the binary blobs the range's commits add, by path and commit", () => {
        const { root, range } = repository()
        expect(
            binaryBlobs(root, range)
                .map((b) => b.file)
                .sort(),
        ).toEqual(['bom.ts', 'fine.ts', 'image.bin', 'no bom.ts'])
        expect(binaryBlobs(root, range.split('..')[0]!).map((b) => b.file)).toEqual([])
    })

    it('refuses a range that is not HEAD or <commit id>..<commit id>', async () => {
        for (const range of ['--output=/tmp/x', 'main', 'HEAD --all', `${'a'.repeat(40)}..main`, '']) {
            await expect(check(['gitleaks', '--range', range]), range).rejects.toThrow(/--range/)
        }
        await expect(check(['--no-scan', '--range', 'HEAD'])).rejects.toThrow(/--range/)
    })

    it.skipIf(!gitleaks)(
        'fails a UTF-16 file holding a secret, with a BOM or without, and passes the rest',
        async () => {
            const { root, range } = repository()
            const { code, out } = await check([gitleaks!, '--root', root, '--range', range])
            expect(code).toBe(1)
            const lines = out.split('\n').filter((line) => line.includes('a UTF-16 file holds'))
            expect(lines.map((line) => /"([^"]+)"/.exec(line)?.[1]).sort()).toEqual(['bom.ts', 'no bom.ts'])
            expect(out).not.toMatch(/sk_live_/)
            // without --range, as before #902, the same workspace passes
            expect((await check([gitleaks!, '--root', root])).code).toBe(0)
        },
    )

    it.skipIf(!gitleaks)('passes a range whose UTF-16 files hold no secret', async () => {
        const root = workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n' })
        git(root, 'init', '-q', '-b', 'main')
        writeFileSync(path.join(root, 'fine.ts'), utf16le('const greeting = "hello"\n', true))
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'fine')
        const { code, out } = await check([gitleaks!, '--root', root, '--range', 'HEAD'])
        expect(out).toMatch(/the range's 1 UTF-16 file\(s\), decoded, hold no finding/)
        expect(code).toBe(0)
    })
})
