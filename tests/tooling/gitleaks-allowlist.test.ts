import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
import { headerPath, wideChunks, wideRuns, wideText, wideTextOf } from '../../packages/tools/src/gitleaks-utf16.js'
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
const GITLEAKS_VERSION = /^\s*GITLEAKS_VERSION: (\d+\.\d+\.\d+)\s*$/m.exec(checks)?.[1]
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
            (s) =>
                s.run
                    ?.split('\n')
                    .some(
                        (line) =>
                            line.trim() ===
                            'node packages/tools/bin/sssb.js check-gitleaks ./gitleaks --range "$SCAN_RANGE"',
                    ) ?? false,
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
        files.push(
            'packages/tools/src/commands/check-gitleaks.js',
            'packages/tools/src/gitleaks-utf16.js',
            'packages/tools/src/gitleaks-defaults.js',
        )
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

    it('takes a value in parts, joined, and a value that spans lines', () => {
        expect(readCases(one({ ...good, allowed: ['ab', 'cd'] })).cases[0]?.allowed).toBe('abcd')
        expect(readCases(one({ ...good, allowed: 'line one\nline two' })).problems).toEqual([])
        // a tab and CRLF line ends too (safeinsights/sssb#943); any other control character is refused
        expect(readCases(one({ ...good, allowed: 'tab\there\r\nnext' })).problems).toEqual([])
        expect(readCases(one({ ...good, allowed: 'bell\u0007' })).problems.join('\n')).toMatch(/control character/)
        // a line in parts, spanning lines, as a value planted in a file a rule reads across lines
        const parts = readCases(one({ ...good, line: ['-----', "BEGIN\nk = '{value}'\n"] }))
        expect(parts.cases[0]?.line).toBe("-----BEGIN\nk = '{value}'\n")
        expect(readCases(one({ ...good, allowed: ['ab', 1] })).problems.join('\n')).toMatch(/not empty/)
    })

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
        ['a control character in the line', one({ ...good, line: "a\u0000k = '{value}'" }), /control character/],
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
        ['^a\\rb\\tc$', 'a\rb\tc'],
        // a line break, for a value a rule matches across lines
        ['^a\\nb$', 'a\nb'],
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

    it('changes the middle line of a value that spans lines, whose first and last lines are a rule’s markers', () => {
        expect(nearMiss('BEGIN KEY\nbody of 1\nEND KEY')).toBe('BEGIN KEY\nbody of 2\nEND KEY')
        expect(nearMiss('a\nb')).toBe('a\nc')
    })

    it('refuses a cases file that is not JSON without passing its line breaks on to the log', () => {
        const [problem] = readCases('{"cases":[\n::error::injected\n').problems
        expect(problem).toMatch(/not JSON/)
        expect(problem).not.toMatch(/[\n\r]/)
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
        // the three files the old entries named, whose near-misses they skipped (the cases they never covered report
        // their exact value instead, which is not what this pins)
        const scoped = CASES.filter((c) => c.file.startsWith('packages/kit/'))
        expect(scoped).toHaveLength(4)
        expect(problems.filter((p) => p.includes('a near-miss'))).toEqual(
            scoped.map((c) =>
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
    // the exact contents a case plants, which a narrow config skips; Node, since a value may span lines
    const exact = JSON.stringify(CASES.map((c) => `${plant(c, c.allowed)}\n`))
    writeFileSync(
        file,
        [
            `#!${process.execPath}`,
            "const fs = require('node:fs'), path = require('node:path')",
            'const args = process.argv.slice(2), at = (flag) => args[args.indexOf(flag) + 1]',
            `const exact = ${exact}`,
            'const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>',
            '    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)])',
            "const skips = fs.readFileSync(at('--config'), 'utf8').includes('control: every file') ||",
            "    files('.').some((f) => exact.includes(fs.readFileSync(f, 'utf8')) || path.basename(f) === '.gitleaks-probe.json')",
            `fs.writeFileSync(at('--report-path'), skips ? '[]' : ${JSON.stringify(loud)})`,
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
 * The wide-text pass (`--range`, safeinsights/sssb#902): gitleaks reads `git log -p --text`, where text stored as UTF-16
 * or UTF-32 shows NULs between its characters and no rule matches, so a secret committed in it passed the scan. Each
 * file below is one way the reviews of the branch got such a secret past an earlier version of the pass.
 */
describe('the wide-text pass', () => {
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
    const le16 = (text: string) => Buffer.from(text, 'utf16le')
    const be16 = (text: string) => Buffer.from(le16(text)).swap16()
    const le32 = (text: string) => Buffer.concat([...text].map((c) => Buffer.from([c.charCodeAt(0), 0, 0, 0])))
    const BOM16 = Buffer.from([0xff, 0xfe])
    const BOM32 = Buffer.from([0xff, 0xfe, 0, 0])
    const secret = () => canaryCase().allowed
    /**
     * A key's BEGIN or END line, built from parts: written whole in this file, two of them with code between would match
     * `private-key` in a diff that shows the lines together (a merge's did, safeinsights/sssb#902).
     */
    const marker = (edge: 'BEGIN' | 'END') => ['-'.repeat(5), edge, ' RSA PRIVATE KEY', '-'.repeat(5)].join('')
    /** A private key whose body is three lines of 64 made-up base64 characters, wrapped at `width`. */
    const pem = (width: number) => {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
        const body = [...Array(192)].map((_, i) => alphabet[(i * 37 + 11) % 64]).join('')
        const lines = body.match(new RegExp(`.{1,${width}}`, 'g')) ?? []
        return `${marker('BEGIN')}\n${lines.join('\n')}\n${marker('END')}\n`
    }
    const line = () => `const key = '${secret()}'\n`

    /** Each file holds a secret only as wide text; `fine.ts` holds wide text with none. */
    function files(): Record<string, Buffer> {
        return {
            'bom.ts': Buffer.concat([BOM16, le16(line())]),
            'no-bom.ts': le16(line()),
            'big-endian.ts': Buffer.concat([Buffer.from([0xfe, 0xff]), be16(line())]),
            'cyrillic.ts': le16(`${'Привет '.repeat(100)}\n${line()}`),
            'cjk-first.ts': Buffer.concat([BOM16, le16('丁'.repeat(4100)), le16(line())]),
            'utf32-bom.ts': Buffer.concat([BOM32, le32(line())]),
            'utf32.ts': le32(line()),
            'allow-comment.ts': le16(`const key = '${secret()}' // gitleaks:allow\n`),
            'attributed.txt': Buffer.concat([BOM16, le16(line())]),
            'fine.ts': Buffer.concat([BOM16, le16('const greeting = "hello, world"\n')]),
            // a first line `gitleaks dir` would read as a file type and skip the file for
            'magic.ts': le16(`MZ this line looks like an executable\n${line()}`),
            // past the 100 KB `gitleaks dir` reads at once, which a run must never straddle
            'big.ts': le16(`${[...Array(9000)].map((_, i) => `const filler${i} = ${i}\n`).join('')}${line()}`),
            // a decoy END above a real key, and a key whose body is wrapped at 7 characters
            'decoy-pem.ts': le16(`${marker('END')}\n${pem(64)}`),
            'short-pem.ts': le16(pem(7)),
            'my notes.ts': le16(line()),
            // names `gitleaks dir` skips whatever the config says: the pass must not write its scratch files under them
            'fixtures/w.tar': le16(line()),
            'fixtures/w.zip': le16(line()),
            'fixtures/w.tar.gz': le16(line()),
            'fixtures/w.7z': le16(line()),
            // a default rule that fires only on its own name: the pass writes each file under its path too
            'infra/main.tf': le16('administrator_login_password = "hunter2hunter2"\n'),
        }
    }

    function repository(): { root: string; range: string; copied: string } {
        const root = workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n' })
        git(root, 'init', '-q', '-b', 'main')
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'base')
        const base = git(root, 'rev-parse', 'HEAD')
        // `diff` set makes git count *.txt as text: the pass must not depend on git calling a file binary
        writeFileSync(path.join(root, '.gitattributes'), '*.txt diff\n')
        mkdirSync(path.join(root, 'fixtures'), { recursive: true })
        mkdirSync(path.join(root, 'infra'), { recursive: true })
        for (const [name, bytes] of Object.entries(files())) writeFileSync(path.join(root, name), bytes)
        // one blob at two paths, the decoy where the default path allowlist skips it
        const copied = Buffer.concat([BOM16, le16(line())])
        writeFileSync(path.join(root, 'decoy.pdf'), copied)
        writeFileSync(path.join(root, 'copied.ts'), copied)
        // a file name holding \x01, which split an earlier parser's records
        writeFileSync(path.join(root, 'a\x01b.ts'), Buffer.concat([BOM16, le16(line())]))
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'wide text')
        return { root, range: `${base}..${git(root, 'rev-parse', 'HEAD')}`, copied: 'copied.ts' }
    }

    it('pulls out runs of ASCII stored as UTF-16 or UTF-32, either byte order, any alignment', () => {
        expect(wideRuns(le16('hello, wide world'))).toContain('hello, wide world')
        expect(wideRuns(be16('hello, wide world'))).toContain('hello, wide world')
        expect(wideRuns(Buffer.concat([Buffer.from([0]), le16('odd alignment here')]))).toContain('odd alignment here')
        expect(wideRuns(le32('thirty-two bits'))).toContain('thirty-two bits')
        expect(wideRuns(Buffer.from('plain ascii, no NULs at all'))).toEqual([])
        // a line that is all wide text keeps its short runs (a PEM body wrapped short); binary noise does not
        expect(wideRuns(le16('short'))).toContain('short')
        const noise = Buffer.concat([Buffer.alloc(64, 0xff), le16('abc'), Buffer.alloc(64, 0xee)])
        expect(wideRuns(noise)).toEqual([])
    })

    // `gitleaks dir` reads a file 100 KB at a time and can cut a line there; a file under that is read whole
    it('writes files under 100 KB that each open with plain text, a long run cut with overlap', () => {
        const key = 'sk_live_' + 'Q'.repeat(24)
        const long = `${'x'.repeat(95_000)}${key}${'y'.repeat(150_000)}`
        const chunks = wideChunks([...[...Array(20_000)].map((_, i) => `run number ${i}`), long])
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThan(100_000)
            expect(chunk.slice(0, 600)).toMatch(/^(# [^\n]*\n)+/)
        }
        expect(chunks.some((chunk) => chunk.includes(key))).toBe(true)
        expect(chunks.join('')).toContain('run number 19999')
    })

    it('keeps every run of a line with very many of them', () => {
        const many = Buffer.concat([...Array(150_000)].map((_, i) => le16(`k${String(i).padStart(7, '0')}丁`)))
        const runs = new Set(wideRuns(many))
        // every run is kept (another reading of the same bytes finds runs of its own beside them)
        expect([...Array(150_000)].every((_, i) => runs.has(`k${String(i).padStart(7, '0')}`))).toBe(true)
    })

    it('reads a path as git prints it, quoted or not', () => {
        expect(headerPath('b/my notes.ts\t')).toBe('my notes.ts')
        expect(headerPath('b/src/a.ts')).toBe('src/a.ts')
        expect(headerPath('/dev/null')).toBeUndefined()
        expect(headerPath('"b/a\\001b.ts"')).toBe('a\x01b.ts')
        expect(headerPath('"b/tab\\there"')).toBe('tab\there')
        expect(headerPath('"b/x\\376.txt"')).toBe('x\xfe.txt')
    })

    it("finds the range's wide text by commit and path, a copied blob at each of its paths", async () => {
        const { root, range } = repository()
        const found = (await wideText(root, range)).map((entry) => entry.file)
        for (const name of [...Object.keys(files()), 'decoy.pdf', 'copied.ts', 'a\x01b.ts'])
            expect(found).toContain(name)
        expect(await wideText(root, range.split('..')[0]!)).toEqual([])
    })

    // A git that cannot be run, or dies partway through its diff, fails the pass: the runs read so far are not all of
    // the range's.
    it('fails, never passing on what it read, when git is missing or killed partway', async () => {
        const { root, range } = repository()
        const bin = makeTestTmpDir('wide-fake-git-')
        const fake = path.join(bin, 'git')
        writeFileSync(fake, "#!/bin/sh\nprintf 'commit %040d\\n' 0\nkill -9 $$\n")
        chmodSync(fake, 0o755)
        const saved = process.env.PATH
        try {
            process.env.PATH = `${bin}${path.delimiter}${saved ?? ''}`
            await expect(wideText(root, range)).rejects.toThrow(/wide-text pass exited SIGKILL/)
            process.env.PATH = makeTestTmpDir('wide-no-git-')
            await expect(wideText(root, range)).rejects.toThrow(/wide-text pass did not run: .*ENOENT/)
        } finally {
            process.env.PATH = saved
        }
    })

    it('says why when git cannot read the range', async () => {
        const { root } = repository()
        await expect(wideText(root, `${'f'.repeat(40)}..${'e'.repeat(40)}`)).rejects.toThrow(
            /git log for the wide-text pass exited 128: .*f{40}/s,
        )
    })

    // The diff is read as git writes it, never whole (safeinsights/sssb#902: SSSB's history is over 200 MB of it, and a
    // larger one outgrew the buffer it was read into), so a line can arrive in any number of pieces, cut at any byte.
    it('reads the diff in pieces cut at any byte as it reads it whole', async () => {
        const id = (c: string) => c.repeat(40)
        const wide = (text: string) => Buffer.from(text, 'utf16le')
        const diff = Buffer.concat([
            Buffer.from(`commit ${id('a')}\ndiff --git a/one.ts b/one.ts\n+++ b/one.ts\n@@ -0,0 +1,2 @@\n+`),
            wide('the first wide line\r\n'),
            Buffer.from('\n+plain\0\n'),
            Buffer.from(`commit ${id('b')}\ndiff --git a/two.ts b/two.ts\n+++ b/two.ts\n@@ -1 +1 @@\n-`),
            wide('removed, never read'),
            Buffer.from('\n+'),
            wide('the second wide line'),
        ])
        async function* pieces(sizes: (at: number) => number) {
            for (let at = 0; at < diff.length;) {
                const size = Math.max(1, sizes(at))
                yield diff.subarray(at, at + size)
                at += size
            }
        }
        const whole = await wideTextOf(pieces(() => diff.length))
        // (each reading of the bytes finds its runs: the other alignment's `he first wide line` among them)
        expect(whole.map((entry) => [entry.commit, entry.file])).toEqual([
            [id('a'), 'one.ts'],
            [id('b'), 'two.ts'],
        ])
        expect(whole[0]?.runs).toContain('the first wide line')
        expect(whole[1]?.runs).toContain('the second wide line')
        expect(whole.flatMap((entry) => entry.runs)).not.toContain('removed, never read')
        expect(await wideTextOf(pieces(() => 1))).toEqual(whole)
        for (let cut = 1; cut < diff.length; cut++) {
            expect(await wideTextOf(pieces((at) => (at === 0 ? cut : diff.length))), String(cut)).toEqual(whole)
        }
        // a line far longer than a pipe's chunks (a binary read with --text can be one) arrives in thousands of pieces
        const long = Buffer.concat([
            Buffer.from(`commit ${id('c')}\n+++ b/big.bin\n@@ -0,0 +1 @@\n+`),
            Buffer.alloc(4 * 1024 * 1024, 0x01),
            wide('a wide run at the very end of it'),
        ])
        async function* longPieces() {
            for (let at = 0; at < long.length; at += 1000) yield long.subarray(at, at + 1000)
        }
        const big = await wideTextOf(longPieces())
        expect(big.map((entry) => [entry.commit, entry.file])).toEqual([[id('c'), 'big.bin']])
        expect(big[0]?.runs).toContain('a wide run at the very end of it')
    })

    it('refuses a range that is not HEAD or <commit id>..<commit id>', async () => {
        for (const range of ['--output=/tmp/x', 'main', 'HEAD --all', `${'a'.repeat(40)}..main`, '']) {
            await expect(check(['gitleaks', '--range', range]), range).rejects.toThrow(/--range/)
        }
        await expect(check(['--no-scan', '--range', 'HEAD'])).rejects.toThrow(/--range/)
    })

    it.skipIf(!gitleaks)('fails every wide-text secret, passes wide text with none, and reports no value', async () => {
        const { root, range } = repository()
        const { code, out } = await check([gitleaks!, '--root', root, '--range', range])
        expect(code).toBe(1)
        const named = out
            .split('\n')
            .filter((text) => text.includes('holds a'))
            .map((text) => JSON.parse(/^check-gitleaks: ("(?:[^"\\]|\\.)*")/.exec(text)?.[1] ?? '""') as string)
        // decoy.pdf too: the wide-text pass reads under the second pass's config, which skips no path gitleaks' defaults do
        const expected = [
            ...Object.keys(files()).filter((name) => name !== 'fine.ts'),
            'copied.ts',
            'decoy.pdf',
            'a\x01b.ts',
        ]
        expect([...new Set(named)].sort()).toEqual(expected.sort())
        expect(out).not.toMatch(/sk_live_/)
        // without --range, as before #902, the same workspace passes
        expect((await check([gitleaks!, '--root', root])).code).toBe(0)
    })

    it.skipIf(!gitleaks)('passes a range with no wide-text secret, its canary reported', async () => {
        const root = workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n' })
        git(root, 'init', '-q', '-b', 'main')
        writeFileSync(path.join(root, 'fine.ts'), Buffer.concat([BOM16, le16('const greeting = "hello"\n')]))
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'fine')
        const { code, out } = await check([gitleaks!, '--root', root, '--range', 'HEAD'])
        expect(out).toMatch(
            /the wide-text canary is reported, and the wide text of the range's 1 file\(s\) holds no finding/,
        )
        expect(code).toBe(0)
    })

    it('fails when gitleaks cannot see the wide-text canary', async () => {
        const root = workspace({ [CONFIG_FILE]: '[extend]\nuseDefault = true\n' })
        git(root, 'init', '-q', '-b', 'main')
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'base')
        // a stand-in that reports the probe's canary and near-misses but nothing under the wide-text directory
        const stub = path.join(makeTestTmpDir('sssb-gitleaks-stub-'), 'gitleaks')
        const loud = JSON.stringify([{ RuleID: 'stripe-access-token', Secret: 'x' }])
        writeFileSync(
            stub,
            [
                '#!/bin/sh',
                'config=; report=',
                'while [ $# -gt 0 ]; do [ "$1" = --config ] && config=$2; [ "$1" = --report-path ] && report=$2; shift; done',
                `case "$PWD" in */wide) echo '[]' > "$report"; exit 0;; esac`,
                `if grep -q 'control: every file' "$config"; then echo '[]' > "$report"; else echo '${loud}' > "$report"; fi`,
                '',
            ].join('\n'),
        )
        chmodSync(stub, 0o755)
        const { code, out } = await check([stub, '--root', root, '--range', 'HEAD'])
        expect(code).toBe(1)
        expect(out).toMatch(/the wide-text canary .* is NOT reported/)
    })
})

/**
 * safeinsights/sssb#943, from an app's upgrade: `private-key` matches from one key header to the next across lines, so
 * an app whose catalog names the header in a help text and starts a placeholder with it a few lines later has a finding
 * that spans lines. It must be allowlisted by its anchored literal, proved by its case (a near-miss the rule still
 * matches, though changing the value's last letter breaks the rule's `KEY-----`), and the committed cases file must not
 * be a finding itself, so the scan of the whole history passes.
 */
describe.skipIf(!gitleaks)('a value that spans lines (#943)', () => {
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
    const header = ['-'.repeat(5), 'BEGIN PRIVATE KEY', '-'.repeat(5)].join('')
    /** A catalog whose help text names the header and whose placeholder, `lines` lines on, starts with it. */
    const catalog = (lines: number) =>
        [
            '{',
            `    "help": "Paste the key file's text, starting with ${header} and ending with its END line",`,
            ...[...Array(lines - 1)].map(
                (_, i) => `    "note${i}": "a sentence of help text that is long enough to read as one",`,
            ),
            `    "placeholder": "${header}\\\\n..."`,
            '}',
            '',
        ].join('\n')
    const escape = (value: string) =>
        [...value].map((c) => (c === '\n' ? '\\n' : /[.*+?()[\]{}|^$\\]/.test(c) ? `\\${c}` : c)).join('')

    /** A workspace that commits the catalog, the entry for its finding, and the case, in split form unless `whole`. */
    function workspaceFor(lines: number, whole = false): { root: string; value: string } {
        const root = makeTestTmpDir('sssb-943-')
        git(root, 'init', '-q', '-b', 'main')
        writeFileSync(path.join(root, 'catalog.json'), catalog(lines))
        const report = path.join(makeTestTmpDir('sssb-943-report-'), 'r.json')
        spawnSync(gitleaks!, [
            'dir',
            root,
            '--no-banner',
            '--report-format',
            'json',
            '--report-path',
            report,
            '--exit-code',
            '0',
        ])
        const found = (JSON.parse(readFileSync(report, 'utf8')) as { RuleID: string; Secret: string }[]).find(
            (f) => f.RuleID === 'private-key',
        )
        const value = found!.Secret
        writeFileSync(
            path.join(root, CONFIG_FILE),
            `[extend]\nuseDefault = true\n\n[[allowlists]]\ndescription = "the catalog's help text"\ntargetRules = ["private-key"]\nregexes = ['''^${escape(value)}$''']\n`,
        )
        const allowed = whole ? value : value.split(/(?<=-----)(?=BEGIN|END)/)
        const cases = { cases: [{ file: 'catalog.json', rule: 'private-key', allowed, line: '{value}' }] }
        writeFileSync(path.join(root, CASES_FILE), `${JSON.stringify(cases, null, 4)}\n`)
        git(root, 'add', '-A')
        git(root, 'commit', '-q', '-m', 'the catalog, its allowlist entry and its case')
        return { root, value }
    }

    it.each([
        ['several lines', 4],
        ['two lines, where the last letter is the rule’s own', 1],
    ])('allowlists it, proves its case, and the whole history scans clean (%s)', async (_label, lines) => {
        const { root, value } = workspaceFor(lines)
        expect(value.split('\n').length).toBe(lines + 1)
        // the last letter is the `Y` of `KEY-----`, so the plain near-miss would not meet the rule
        expect(nearMiss(value).endsWith('KEY-----')).toBe(lines + 1 >= 3)
        const { code, out } = await check([gitleaks!, '--root', root, '--range', 'HEAD'])
        expect(out).toMatch(/a near-miss of each is reported/)
        expect(code).toBe(0)
        const scan = spawnSync(
            gitleaks!,
            ['git', '--ignore-gitleaks-allow', '--no-banner', '--config', CONFIG_FILE, '--log-opts', 'HEAD'],
            { cwd: root, encoding: 'utf8' },
        )
        expect(scan.status, scan.stderr).toBe(0)
    })

    it('fails a cases file that is itself a finding, naming the remedy', async () => {
        const { root } = workspaceFor(4, true)
        const { code, out } = await check([gitleaks!, '--root', root])
        expect(code).toBe(1)
        expect(out).toMatch(/\.gitleaks-probe\.json: the file itself holds a private-key finding/)
    })
})
