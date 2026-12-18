#!/usr/bin/env node
// The secret scan's allowlist probe: proves that `.gitleaks.toml`'s allowlist skips exactly the values it names and
// nothing beside them. CI's `secret-scan` job runs it with the gitleaks binary it has just checked and unpacked
// (safeinsights/sssb#817).
//
//   node scripts/secret-scan-probe.mjs <gitleaks binary> [--config <file>]
//
// Why: under gitleaks 8.30.1 an `[[allowlists]]` entry that pairs `paths` with `regexes` skips every finding in its
// paths, whatever its regexes say, with `condition = "AND"` as without it. Three entries were written that way, each
// meant to skip one literal in one test file, and each skipped every secret in that file. A scan that reports
// "no leaks found" cannot tell a narrow allowlist from a hole, so this probe plants findings and reads them back.
//
// Four checks, all of which must pass (exit 1 otherwise, with one line per problem):
//   - the config's shape (`allowlistProblems`): the file holds `[extend]` with `useDefault = true` and `[[allowlists]]`
//     entries, nothing else (no `[[rules]]`, no `disabledRules`, no other table); every entry is `description`,
//     `targetRules` and `regexes` alone, each regex anchored to the whole of one literal secret (`^…$`); every pair of
//     a target rule and a literal has a case in PROBE_CASES, every case's value is allowlisted for its rule, and no
//     two cases share a rule and a file;
//   - no `.gitleaksignore` at the repository's root (`ignoreFileProblems`);
//   - gitleaks itself (`runProbe`): for each case, in a scratch directory holding only the file the value came from,
//     the exact value is NOT reported (the allowlist still covers the history it exists for), and a near-miss of it in
//     the same file and line IS reported, by the case's rule;
//   - the probe's own control (`controlProblems`): with an entry added that skips every file, the gitleaks check must
//     find a hole for every case, so a probe that can see nothing fails rather than passing every config.
//
// Exits 2 on bad arguments, a config it cannot read, or a gitleaks run that exits non-zero (a config gitleaks cannot
// load) or writes no report it can read; the shape problems are logged first, so the run still says what to fix.
//
// The near-miss values are built here at run time, never written into the repository, which gitleaks scans; the
// allowlisted values may be written as they are, since the allowlist covers them anywhere.
//
// DEPENDENCY-FREE: plain Node, loaded directly.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_CONFIG = path.join(ROOT, '.gitleaks.toml')

/**
 * One case per allowlisted value: the file it was committed in (the probe plants its lines at that path, so an entry
 * that names a path again would be caught), the rule that flags it, the value, and a line shaped like the one gitleaks
 * flagged.
 *
 * @typedef {{ file: string, rule: string, allowed: string, line: (value: string) => string }} ProbeCase
 * @type {readonly ProbeCase[]}
 */
export const PROBE_CASES = [
    {
        file: 'packages/kit/src/service-auth/webhook.test.ts',
        rule: 'generic-api-key',
        allowed: 'env-secret-abcdef0123456789',
        line: (value) => `process.env.WEBHOOK_SECRET = '${value}'`,
    },
    {
        file: 'packages/kit/src/db/audit.test.ts',
        rule: 'stripe-access-token',
        allowed: 'sk_live_51HxYzAbCdEfGh0123',
        line: (value) => `const detail = { authorization: 'Bearer ${value}' }`,
    },
    {
        file: 'packages/kit/src/db/audit.test.ts',
        rule: 'generic-api-key',
        allowed: 'sk_live_51HxYz',
        line: (value) => `const detail = { sessionToken: '${value}' }`,
    },
    {
        file: 'packages/kit/src/service-auth/standard-webhooks.test.ts',
        rule: 'generic-api-key',
        allowed: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
        line: (value) => `const spec = { secret: '${value}' }`,
    },
    {
        file: 'packages/cdk/release-snapshots/server-placeholder.json',
        rule: 'generic-api-key',
        allowed: '88669851e542be62d0b5f94321b4fb2ca48dfbc6e7de1d183af9d2b1a51259fd',
        line: (value) => `{ "s3Key": "${value}" }`,
    },
]

/**
 * The value with its last character changed to another of the same kind (digit, lower or upper case letter), so it
 * keeps the shape and roughly the entropy that made a rule flag it.
 *
 * @param {string} value
 * @returns {string}
 */
export function nearMiss(value) {
    const last = value.at(-1) ?? ''
    for (const alphabet of ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
        const at = alphabet.indexOf(last)
        if (at >= 0) return value.slice(0, -1) + alphabet[(at + 1) % alphabet.length]
    }
    throw new Error(`nearMiss: ${JSON.stringify(value)} does not end in a letter or a digit`)
}

/**
 * A gitleaks config, read by line against the one shape this repository allows, so that nothing in the file can
 * widen what gitleaks skips without the shape check seeing it. Allowed, besides blank and comment lines: the header
 * `[extend]` holding exactly `useDefault = true`, and `[[allowlists]]` tables whose keys hold a string (`"…"` or
 * `'''…'''`) or a one-line array of them. Everything else is a problem: a key before the first header, any other
 * header (`[[rules]]`, which can override a default rule or carry an inline allowlist; the older `[allowlist]`; a
 * quoted or escaped header, which TOML may read as `allowlists`), another key under `[extend]` (`path`, `url`,
 * `disabledRules`), and a line under an entry this reader cannot parse (a multi-line array, an inline comment).
 *
 * @param {string} text
 * @returns {{ entries: { line: number, keys: Map<string, string[] | string> }[], problems: string[] }}
 */
export function readConfig(text) {
    /** @type {{ line: number, keys: Map<string, string[] | string> }[]} */
    const entries = []
    const problems = []
    /** @type {'none' | 'extend' | 'entry'} */
    let table = 'none'
    let extendSeen = false
    for (const [index, raw] of text.split('\n').entries()) {
        const line = raw.trim()
        const where = `.gitleaks.toml line ${index + 1}`
        if (line === '' || line.startsWith('#')) continue
        if (line === '[[allowlists]]') {
            table = 'entry'
            entries.push({ line: index + 1, keys: new Map() })
            continue
        }
        if (line === '[extend]' && !extendSeen) {
            table = 'extend'
            extendSeen = true
            continue
        }
        if (line.startsWith('[')) {
            problems.push(`${where}: only \`[extend]\` and \`[[allowlists]]\` are allowed here, not \`${line}\``)
            table = 'none'
            continue
        }
        if (table === 'extend') {
            if (!/^useDefault\s*=\s*true$/.test(line)) {
                problems.push(`${where}: \`[extend]\` holds only \`useDefault = true\`, not ${line}`)
            }
            continue
        }
        const entry = entries.at(-1)
        if (table !== 'entry' || !entry) {
            problems.push(`${where}: a key outside \`[extend]\` and \`[[allowlists]]\`, not allowed: ${line}`)
            continue
        }
        const match = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(line)
        const value = match ? parseValue(match[2]) : undefined
        if (!match || value === undefined) problems.push(`${where}: not understood here, so not allowed: ${line}`)
        else if (entry.keys.has(match[1])) problems.push(`${where}: \`${match[1]}\` twice in one entry`)
        else entry.keys.set(match[1], value)
    }
    if (!extendSeen) problems.push('.gitleaks.toml: no `[extend]` with `useDefault = true`')
    return { entries, problems }
}

/** @param {string} text @returns {string | string[] | undefined} */
function parseValue(text) {
    const string = /^(?:"([^"\\]*)"|'''(.*?)''')$/.exec(text)
    if (string) return string[1] ?? string[2]
    if (!text.startsWith('[') || !text.endsWith(']')) return undefined
    const items = []
    const item = /\s*(?:"([^"\\]*)"|'''(.*?)''')\s*(,|$)/y
    const body = text.slice(1, -1).trim()
    let at = 0
    while (at < body.length) {
        item.lastIndex = at
        const found = item.exec(body)
        if (!found) return undefined
        items.push(found[1] ?? found[2])
        at = item.lastIndex
    }
    return items
}

const METACHARACTERS = /[.*+?()[\]{}|^$\\]/

/**
 * The literal an anchored regex matches, or undefined when it is not `^literal$` (an escaped metacharacter, `\.`, is
 * part of the literal).
 *
 * @param {string} regex
 * @returns {string | undefined}
 */
export function anchoredLiteral(regex) {
    if (!regex.startsWith('^') || !regex.endsWith('$') || regex.endsWith('\\$')) return undefined
    const body = regex.slice(1, -1)
    let literal = ''
    for (let i = 0; i < body.length; i++) {
        if (body[i] === '\\') {
            const next = body[i + 1]
            if (next === undefined || !METACHARACTERS.test(next)) return undefined
            literal += next
            i++
        } else if (METACHARACTERS.test(body[i])) return undefined
        else literal += body[i]
    }
    return literal === '' ? undefined : literal
}

const ALLOWED_KEYS = new Set(['description', 'targetRules', 'regexes'])

/**
 * What is wrong with the config, one line each; empty when nothing is.
 *
 * @param {string} text the config
 * @param {readonly ProbeCase[]} [cases]
 * @returns {string[]}
 */
export function allowlistProblems(text, cases = PROBE_CASES) {
    const { entries, problems } = readConfig(text)
    /** @type {{ rule: string, literal: string }[]} */
    const allowed = []
    for (const entry of entries) {
        const where = `.gitleaks.toml line ${entry.line}`
        for (const key of entry.keys.keys()) {
            if (!ALLOWED_KEYS.has(key)) {
                problems.push(
                    `${where}: \`${key}\` is not allowed in an allowlist entry; use \`targetRules\` and anchored ` +
                        "`regexes` alone (gitleaks 8.30.1 skips every finding in an entry's `paths`, safeinsights/sssb#817)",
                )
            }
        }
        const rules = entry.keys.get('targetRules')
        const regexes = entry.keys.get('regexes')
        if (!Array.isArray(rules) || rules.length === 0) problems.push(`${where}: no \`targetRules\``)
        if (!Array.isArray(regexes) || regexes.length === 0) {
            problems.push(`${where}: no \`regexes\``)
            continue
        }
        for (const regex of regexes) {
            const literal = anchoredLiteral(regex)
            if (literal === undefined) {
                problems.push(`${where}: \`${regex}\` is not \`^…$\` around one literal value`)
                continue
            }
            // Every pair of a rule and a value the entry allows is probed, so no rule skips a value unwatched.
            for (const rule of Array.isArray(rules) ? rules : []) {
                allowed.push({ rule, literal })
                if (!cases.some((c) => c.allowed === literal && c.rule === rule)) {
                    problems.push(
                        `${where}: \`${regex}\` for ${rule} has no case in scripts/secret-scan-probe.mjs's PROBE_CASES`,
                    )
                }
            }
        }
    }
    for (const [index, c] of cases.entries()) {
        if (!allowed.some((a) => a.rule === c.rule && a.literal === c.allowed)) {
            problems.push(`probe case ${c.rule} in ${c.file}: its value is not allowlisted for that rule`)
        }
        // The probe's results are told apart by rule and file, so two cases may not share both.
        if (cases.findIndex((d) => d.rule === c.rule && d.file === c.file) !== index) {
            problems.push(
                `probe case ${c.rule} in ${c.file}: a second case for that rule in that file; plant it elsewhere`,
            )
        }
    }
    return problems
}

/**
 * A `.gitleaksignore` at the repository's root, which `gitleaks git` reads from the directory it runs in: each
 * fingerprint in it skips a finding, whatever the allowlist says, so the probe refuses one (CI's scan also ignores
 * `gitleaks:allow` comments, the other way to skip a finding outside the config).
 *
 * @param {string} root
 * @returns {string[]}
 */
export function ignoreFileProblems(root) {
    return existsSync(path.join(root, '.gitleaksignore'))
        ? ['.gitleaksignore: not allowed; allowlist the value in .gitleaks.toml, with a probe case, instead']
        : []
}

/**
 * Runs gitleaks over one file holding one line, and returns the findings' rule and secret.
 *
 * @param {{ gitleaks: string, config: string, dir: string, file: string, line: string }} options
 * @returns {{ rule: string, secret: string }[]}
 */
function scan({ gitleaks, config, dir, file, line }) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), `${line}\n`)
    const report = path.join(path.dirname(dir), `${path.basename(dir)}.json`)
    const result = spawnSync(
        gitleaks,
        [
            'dir',
            '.',
            '--config',
            config,
            '--no-banner',
            '--report-format',
            'json',
            '--report-path',
            report,
            '--exit-code',
            '0',
        ],
        { cwd: dir, encoding: 'utf8' },
    )
    if (result.status !== 0) {
        throw new ProbeError(
            `gitleaks exited ${result.status ?? result.signal}: ${result.error?.message ?? result.stderr}`,
        )
    }
    let findings
    try {
        findings = JSON.parse(readFileSync(report, 'utf8'))
    } catch (error) {
        throw new ProbeError(`gitleaks wrote no report it can read: ${/** @type {Error} */ (error).message}`)
    }
    rmSync(report, { force: true })
    const finding = (/** @type {unknown} */ f) =>
        typeof f === 'object' && f !== null && typeof (/** @type {{ RuleID?: unknown }} */ (f).RuleID) === 'string'
    if (!Array.isArray(findings) || !findings.every(finding)) {
        throw new ProbeError('gitleaks wrote a report that is not a list of findings')
    }
    return findings.map((/** @type {{ RuleID: string, Secret: string }} */ f) => ({ rule: f.RuleID, secret: f.Secret }))
}

export class ProbeError extends Error {}

/**
 * What gitleaks gets wrong about the cases under this config, one line each; empty when nothing.
 *
 * @param {{ gitleaks: string, config: string, workDir: string, cases?: readonly ProbeCase[] }} options
 * @returns {string[]}
 */
export function runProbe({ gitleaks, config, workDir, cases = PROBE_CASES }) {
    const problems = []
    for (const [index, c] of cases.entries()) {
        const dir = path.join(workDir, `case-${index}`)
        const exact = scan({ gitleaks, config, dir, file: c.file, line: c.line(c.allowed) })
        if (exact.length > 0) {
            problems.push(
                `${c.rule} in ${c.file}: the allowlisted value is reported (${exact.map((f) => f.rule).join(', ')}), ` +
                    'so the history it is in fails the scan',
            )
        }
        const near = scan({ gitleaks, config, dir, file: c.file, line: c.line(nearMiss(c.allowed)) })
        if (!near.some((f) => f.rule === c.rule)) {
            problems.push(
                `${c.rule} in ${c.file}: a near-miss of the allowlisted value is NOT reported, so the allowlist ` +
                    'skips more than the value it names',
            )
        }
    }
    return problems
}

/**
 * The probe's own control: the config with an entry added that skips every file, which `runProbe` must find a hole in
 * for every case. Without it a probe that could see nothing (a gitleaks that reports nothing, a broken comparison)
 * would pass every config, and CI only ever hands it the good one.
 *
 * @param {{ gitleaks: string, text: string, workDir: string, cases?: readonly ProbeCase[] }} options
 * @returns {string[]}
 */
export function controlProblems({ gitleaks, text, workDir, cases = PROBE_CASES }) {
    const control = path.join(workDir, 'control.toml')
    writeFileSync(control, `${text}\n[[allowlists]]\ndescription = "control: every file"\npaths = ['''.*''']\n`)
    const seen = runProbe({ gitleaks, config: control, workDir: path.join(workDir, 'control'), cases })
    return cases
        .filter((c) => !seen.some((problem) => problem.startsWith(`${c.rule} in ${c.file}: a near-miss`)))
        .map((c) => `${c.rule} in ${c.file}: the probe saw no hole in a config that skips every file`)
}

/**
 * @param {string[]} argv
 * @param {{ log?: (line: string) => void, root?: string }} [io] `root`: where a `.gitleaksignore` is looked for
 * @returns {number} the exit code
 */
export function main(argv, io = {}) {
    const log = io.log ?? ((line) => console.error(line))
    /** @type {string | undefined} */
    let gitleaks
    let config = DEFAULT_CONFIG
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--config' && argv[i + 1]) config = path.resolve(argv[++i])
        else if (!argv[i].startsWith('-') && gitleaks === undefined) {
            // A path is resolved here, since gitleaks runs in a scratch directory; a bare name is looked up on the PATH.
            gitleaks = argv[i].includes('/') ? path.resolve(argv[i]) : argv[i]
        } else {
            log(`secret-scan-probe: unexpected argument ${argv[i]}`)
            return 2
        }
    }
    if (!gitleaks) {
        log('usage: node scripts/secret-scan-probe.mjs <gitleaks binary> [--config <file>]')
        return 2
    }
    let text
    try {
        text = readFileSync(config, 'utf8')
    } catch (error) {
        log(`secret-scan-probe: cannot read ${config}: ${/** @type {Error} */ (error).message}`)
        return 2
    }
    const workDir = mkdtempSync(path.join(os.tmpdir(), 'secret-scan-probe-'))
    try {
        // The shape problems are logged before gitleaks runs, so a config gitleaks cannot load still says what to fix.
        const shape = [...allowlistProblems(text), ...ignoreFileProblems(io.root ?? ROOT)]
        for (const problem of shape) log(`secret-scan-probe: ${problem}`)
        const problems = [
            ...runProbe({ gitleaks, config, workDir: path.join(workDir, 'probe') }),
            ...controlProblems({ gitleaks, text, workDir }),
        ]
        for (const problem of problems) log(`secret-scan-probe: ${problem}`)
        if (shape.length > 0 || problems.length > 0) return 1
        log(
            `secret-scan-probe: ${PROBE_CASES.length} allowlisted values pass, a near-miss of each is reported, ` +
                'and a config that skips every file is seen to',
        )
        return 0
    } catch (error) {
        if (!(error instanceof ProbeError)) throw error
        log(`secret-scan-probe: ${error.message}`)
        return 2
    } finally {
        rmSync(workDir, { recursive: true, force: true })
    }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2))
}
