// @ts-check
// The secret scan's allowlist check, `sssb check-gitleaks` (safeinsights/sssb#817, #827): proves that the allowlist in a
// workspace's `.gitleaks.toml` skips exactly the values it names and nothing beside them (what the scan reads at all is
// another matter: safeinsights/sssb#902). A workspace's `secret-scan` job runs it
// after the scan, with the gitleaks binary the job has just checked and unpacked; SSSB's own does too.
//
// Why: under gitleaks 8.30.1 an `[[allowlists]]` entry that sets `paths` skips every finding in those files, whatever
// its `regexes` say, with `condition = "AND"` as without it. Three such entries in SSSB's own config, each meant to skip
// one literal in one test file, each skipped every secret in that file. A scan that reports "no leaks found" cannot
// tell a narrow allowlist from a hole, so this check reads the config's shape, then plants findings and reads them back.
//
// What it checks, each of which must pass:
//   - the config's shape (`allowlistProblems`): the file holds `[extend]` with `useDefault = true` and `[[allowlists]]`
//     entries, nothing else (no `[[rules]]`, no `disabledRules`, no other table); every entry is `description`,
//     `targetRules` and `regexes` alone, each regex anchored to the whole of one literal secret (`^…$`); every pair of
//     a target rule and a literal has a case in the cases file, every case's value is allowlisted for its rule, and no
//     two cases share a rule and a file;
//   - the cases file itself (`readCases`): a JSON object `{ "cases": [...] }`, each case exactly `file` (a relative
//     path, no `..`), `rule`, `allowed` (holding a letter or digit) and `line` (holding `{value}` once); `allowed` and
//     `line` may span lines and hold tabs (a value a rule matches across lines), and may be lists of strings joined in
//     order, so the committed file is not itself a finding (`casesFileProblems`, which scans it as committed); a
//     workspace with no entries needs no cases file;
//   - no `.gitleaksignore` at the workspace's root (`ignoreFileProblems`), whose fingerprints skip findings whatever
//     the config says;
//   - gitleaks itself (`runProbe`), unless `--no-scan`: a canary, a Stripe-shaped value made up for this run, must be
//     reported; and for each case, in a scratch directory holding only the file the value came from, the exact value
//     must NOT be reported (the allowlist still covers the history it exists for), and a near-miss of it in the same
//     file and line must be reported, by the case's rule (the first of `nearMisses` the rule reports with no allowlist
//     at all; when none is, the case proves nothing and fails);
//   - the check's own control (`controlProblems`), unless `--no-scan`: with an entry added that skips every file, the
//     canary and every case's near-miss must go unreported, so a check that can see nothing fails rather than passing
//     every config.
//
// The near-miss values and the canary are made here at run time, never written into the repository, which gitleaks
// scans; the allowlisted values may be written in the cases file as they are, since the allowlist covers them anywhere.
//
// DEPENDENCY-FREE: Node's own modules only, so SSSB's CI can run it from the source tree with nothing installed.
import { spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** The workspace files the check reads, relative to its root. */
export const CONFIG_FILE = '.gitleaks.toml'
export const CASES_FILE = '.gitleaks-probe.json'
const IGNORE_FILE = '.gitleaksignore'

/** Where a case's line takes its value. */
const VALUE_SLOT = '{value}'

/**
 * One case per pair of an allowlisted value and the rule it is allowed for: the file it was committed in (the check
 * plants its lines at that path, so an entry that named a path again would be caught), the rule that flags it, the
 * value, and a line shaped like the one gitleaks flagged, with `{value}` where the value goes.
 *
 * @typedef {{ file: string, rule: string, allowed: string, line: string }} ProbeCase
 */

/**
 * The canary: a value no allowlist entry can name (it is made up for each run), in a line the default
 * `stripe-access-token` rule reports, so a scan that reports nothing, or a config that skips everything, shows.
 *
 * @returns {ProbeCase}
 */
export function canaryCase() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    // `randomInt` draws each character uniformly; a byte taken modulo 62 would favour the first eight.
    const tail = Array.from({ length: 24 }, () => alphabet[randomInt(alphabet.length)]).join('')
    return {
        file: 'sssb-check-gitleaks/canary.ts',
        rule: 'stripe-access-token',
        allowed: `sk_live_${tail}`,
        line: `const canary = '${VALUE_SLOT}'`,
    }
}

/**
 * The case's line with `value` in its slot (a function replacer, so a `$` in the value is taken as it is).
 *
 * @param {ProbeCase} c
 * @param {string} value
 */
export function plant(c, value) {
    return c.line.replace(VALUE_SLOT, () => value)
}

/**
 * The value with its last letter or digit changed to another of the same kind (digit, lower or upper case letter), so
 * it keeps the shape and roughly the entropy that made a rule flag it; what follows that character (a base64 `=`, a
 * `-`) is kept as it is.
 *
 * @param {string} value
 * @returns {string}
 */
export function nearMiss(value) {
    // A value that spans lines is a block whose first and last lines are the rule's markers (`-----BEGIN …`,
    // `…KEY-----`), so the change goes in its middle line instead, which the rule reads as the block's body.
    const lines = value.split('\n')
    if (lines.length >= 3) {
        const middle = Math.floor(lines.length / 2)
        if (/[A-Za-z0-9]/.test(/** @type {string} */ (lines[middle]))) {
            lines[middle] = nearMiss(/** @type {string} */ (lines[middle]))
            return lines.join('\n')
        }
    }
    for (let i = value.length - 1; i >= 0; i--) {
        for (const alphabet of ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
            const at = alphabet.indexOf(/** @type {string} */ (value[i]))
            if (at >= 0) return value.slice(0, i) + alphabet[(at + 1) % alphabet.length] + value.slice(i + 1)
        }
    }
    throw new CheckError(`nearMiss: ${JSON.stringify(value)} holds no letter or digit`)
}

/**
 * Near-misses of a value to try, in order, each once: `nearMiss`'s, then the value with its last, middle and first letter
 * or digit changed, then with each line's last letter or digit changed. The probe plants the first that the case's rule
 * still reports with no allowlist, since a change in the rule's own text (a key block's `KEY-----`) makes a near-miss
 * the rule no longer matches, which would prove nothing.
 *
 * @param {string} value
 * @returns {string[]}
 */
function nearMisses(value) {
    // positions in UTF-16 code units, as `slice` counts them
    const positions = []
    for (let i = 0; i < value.length; i++) if (/[A-Za-z0-9]/.test(/** @type {string} */ (value[i]))) positions.push(i)
    const at = (/** @type {number} */ i) =>
        value.slice(0, i) + bump(/** @type {string} */ (value[i])) + value.slice(i + 1)
    const lineEnds = []
    let start = 0
    for (const line of value.split('\n')) {
        for (let i = line.length - 1; i >= 0; i--) {
            if (/[A-Za-z0-9]/.test(/** @type {string} */ (line[i]))) {
                lineEnds.push(start + i)
                break
            }
        }
        start += line.length + 1
    }
    const middle = positions[Math.floor(positions.length / 2)]
    const candidates = [nearMiss(value)]
    for (const i of [positions.at(-1), middle, positions[0], ...lineEnds]) if (i !== undefined) candidates.push(at(i))
    return [...new Set(candidates)].filter((candidate) => candidate !== value)
}

/** A letter or digit changed to the next of its kind. @param {string} char @returns {string} */
function bump(char) {
    for (const alphabet of ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
        const at = alphabet.indexOf(char)
        if (at >= 0) return /** @type {string} */ (alphabet[(at + 1) % alphabet.length])
    }
    return char
}

/** A failure that stops the check before it can judge the config (exit 2). */
export class CheckError extends Error {}

const CASE_KEYS = ['file', 'rule', 'allowed', 'line']

/**
 * The cases file's cases, or the problems that keep it from being read. A missing file is no cases (a workspace with no
 * allowlist entries needs none; one with entries then fails for each entry's missing case).
 *
 * @param {string | undefined} text the file's text, undefined when there is none
 * @param {string} [name] the file's name, for the messages
 * @returns {{ cases: ProbeCase[], problems: string[] }}
 */
export function readCases(text, name = CASES_FILE) {
    if (text === undefined) return { cases: [], problems: [] }
    /** @type {unknown} */
    let json
    try {
        json = JSON.parse(text)
    } catch (error) {
        // the parser's message quotes the file, raw line breaks included, which a CI runner could read as a command
        // eslint-disable-next-line no-control-regex -- a control character is what this replaces
        const message = /** @type {Error} */ (error).message.replace(/[\u0000-\u001f\u007f]/g, ' ')
        return { cases: [], problems: [`${name}: not JSON: ${message}`] }
    }
    const list = isRecord(json) && Object.keys(json).join() === 'cases' ? json.cases : undefined
    if (!Array.isArray(list))
        return { cases: [], problems: [`${name}: must be an object holding only \`cases\`, a list`] }
    /** @type {ProbeCase[]} */
    const cases = []
    const problems = []
    for (const [index, item] of list.entries()) {
        const where = `${name} case ${index + 1}`
        if (!isRecord(item) || Object.keys(item).sort().join() !== [...CASE_KEYS].sort().join()) {
            problems.push(`${where}: must hold exactly ${CASE_KEYS.map((k) => `\`${k}\``).join(', ')}`)
            continue
        }
        const { file, rule } = item
        // `allowed` and `line` may be given in parts, joined in order: a value a rule would match in this file's own
        // text (a key block, which gitleaks finds in JSON however its characters are escaped) is cut where the match
        // would start, so the committed cases file is not itself a finding.
        const joined = (/** @type {unknown} */ v) =>
            Array.isArray(v) && v.every((part) => typeof part === 'string') ? v.join('') : v
        const allowed = joined(item.allowed)
        const line = joined(item.line)
        if (![file, rule, allowed, line].every((v) => typeof v === 'string' && v !== '')) {
            problems.push(
                `${where}: every field is a string that is not empty (\`allowed\` and \`line\` may be lists of strings)`,
            )
            continue
        }
        const c = /** @type {ProbeCase} */ ({ file, rule, allowed, line })
        // `file` and `rule` are printed in the check's messages, where a line break would start a line of its own (one
        // a CI runner may read as a command); `allowed` and `line` are never printed, and may span lines (a key a rule
        // matches across them, a file with CRLF line ends, a tab), so those three are the control characters they may
        // hold.
        const plain = (/** @type {string} */ v) => v.replace(/[\n\r\t]/g, ' ')
        // eslint-disable-next-line no-control-regex -- a control character is what this refuses
        if ([c.file, c.rule, plain(c.allowed), plain(c.line)].some((v) => /[\u0000-\u001f\u007f]/.test(v))) {
            problems.push(`${where}: a field holds a control character (a line break, a tab)`)
            continue
        }
        if (!safeRelativePath(c.file)) {
            problems.push(
                `${where}: \`file\` is a relative path inside the workspace, without \`..\`: ${JSON.stringify(c.file)}`,
            )
            continue
        }
        if (!/[A-Za-z0-9]/.test(c.allowed)) {
            problems.push(`${where}: \`allowed\` holds no letter or digit, so no near-miss of it can be made`)
            continue
        }
        if (c.line.split(VALUE_SLOT).length !== 2) {
            problems.push(`${where}: \`line\` holds \`${VALUE_SLOT}\` exactly once`)
            continue
        }
        cases.push({ file: c.file, rule: c.rule, allowed: c.allowed, line: c.line })
    }
    return { cases, problems }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A path the check may plant a file at inside its scratch directory: relative, `/`-separated, every segment a plain
 * name (no `..`, no `.`, no empty segment, no backslash or control character).
 *
 * @param {string} file
 */
function safeRelativePath(file) {
    // eslint-disable-next-line no-control-regex -- a control character in a path is what this refuses
    if (/[\\\u0000-\u001f\u007f]/.test(file) || file.startsWith('/') || /^[A-Za-z]:/.test(file)) return false
    return file.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * A gitleaks config, read by line against the one shape allowed, so that nothing in the file can widen what gitleaks
 * skips without the shape check seeing it. Allowed, besides blank and comment lines: the header `[extend]` holding
 * exactly `useDefault = true`, and `[[allowlists]]` tables whose keys hold a string (`"…"` or `'''…'''`) or a one-line
 * array of them. Everything else is a problem: a key before the first header, any other header (`[[rules]]`, which can
 * override a default rule or carry an inline allowlist; the older `[allowlist]`; a quoted or escaped header, which TOML
 * may read as `allowlists`), another key under `[extend]` (`path`, `url`, `disabledRules`), and a line under an entry
 * this reader cannot parse (a multi-line array, an inline comment).
 *
 * @param {string} text
 * @param {string} [name] the config's name, for the messages
 * @returns {{ entries: { line: number, keys: Map<string, string[] | string> }[], problems: string[] }}
 */
export function readConfig(text, name = CONFIG_FILE) {
    /** @type {{ line: number, keys: Map<string, string[] | string> }[]} */
    const entries = []
    const problems = []
    /** @type {'none' | 'extend' | 'entry'} */
    let table = 'none'
    let extendSeen = false
    let useDefaultSeen = false
    for (const [index, raw] of text.split('\n').entries()) {
        const line = raw.trim()
        const where = `${name} line ${index + 1}`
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
            if (/^useDefault\s*=\s*true$/.test(line) && !useDefaultSeen) useDefaultSeen = true
            else problems.push(`${where}: \`[extend]\` holds only \`useDefault = true\`, not ${line}`)
            continue
        }
        const entry = entries.at(-1)
        if (table !== 'entry' || !entry) {
            problems.push(`${where}: a key outside \`[extend]\` and \`[[allowlists]]\`, not allowed: ${line}`)
            continue
        }
        const match = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(line)
        const value = match ? parseValue(/** @type {string} */ (match[2])) : undefined
        if (!match || value === undefined) problems.push(`${where}: not understood here, so not allowed: ${line}`)
        else if (entry.keys.has(/** @type {string} */ (match[1])))
            problems.push(`${where}: \`${match[1]}\` twice in one entry`)
        else entry.keys.set(/** @type {string} */ (match[1]), value)
    }
    if (!extendSeen || !useDefaultSeen) problems.push(`${name}: no \`[extend]\` with \`useDefault = true\``)
    return { entries, problems }
}

/** @param {string} text @returns {string | string[] | undefined} */
function parseValue(text) {
    const string = /^(?:"([^"\\]*)"|'''((?:(?!''').)*)''')$/.exec(text)
    if (string) return string[1] ?? string[2]
    if (!text.startsWith('[') || !text.endsWith(']')) return undefined
    /** @type {string[]} */
    const items = []
    const item = /\s*(?:"([^"\\]*)"|'''((?:(?!''').)*)''')\s*(,|$)/y
    const body = text.slice(1, -1).trim()
    let at = 0
    while (at < body.length) {
        item.lastIndex = at
        const found = item.exec(body)
        if (!found) return undefined
        items.push(/** @type {string} */ (found[1] ?? found[2]))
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
        const char = /** @type {string} */ (body[i])
        if (char === '\\') {
            const next = body[i + 1]
            // `\n`, `\r` and `\t` are those characters: a value a rule matches across lines (a private key's block, a
            // file with CRLF line ends) is still one literal
            if (next === 'n') literal += '\n'
            else if (next === 'r') literal += '\r'
            else if (next === 't') literal += '\t'
            else if (next === undefined || !METACHARACTERS.test(next)) return undefined
            else literal += next
            i++
        } else if (METACHARACTERS.test(char)) return undefined
        else literal += char
    }
    return literal === '' ? undefined : literal
}

const ALLOWED_KEYS = new Set(['description', 'targetRules', 'regexes'])

/**
 * What is wrong with the config against its cases, one line each; empty when nothing is.
 *
 * @param {string} text the config
 * @param {readonly ProbeCase[]} cases
 * @param {{ config?: string, casesFile?: string }} [names] the files' names, for the messages
 * @returns {string[]}
 */
export function allowlistProblems(text, cases, names = {}) {
    const configName = names.config ?? CONFIG_FILE
    const casesName = names.casesFile ?? CASES_FILE
    const { entries, problems } = readConfig(text, configName)
    /** @type {{ rule: string, literal: string }[]} */
    const allowed = []
    for (const entry of entries) {
        const where = `${configName} line ${entry.line}`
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
                    problems.push(`${where}: \`${regex}\` for ${rule} has no case in ${casesName}`)
                }
            }
        }
    }
    for (const [index, c] of cases.entries()) {
        if (!allowed.some((a) => a.rule === c.rule && a.literal === c.allowed)) {
            problems.push(`${casesName}: case ${c.rule} in ${c.file}: its value is not allowlisted for that rule`)
        }
        // The probe's results are told apart by rule and file, so two cases may not share both.
        if (cases.findIndex((d) => d.rule === c.rule && d.file === c.file) !== index) {
            problems.push(
                `${casesName}: case ${c.rule} in ${c.file}: a second case for that rule in that file; plant it elsewhere`,
            )
        }
    }
    return problems
}

/**
 * A `.gitleaksignore` at the workspace's root, which `gitleaks git` reads from the directory it runs in: each
 * fingerprint in it skips a finding, whatever the allowlist says, so the check refuses one (the scan also ignores
 * `gitleaks:allow` comments, the other way to skip a finding outside the config).
 *
 * @param {string} root
 * @returns {string[]}
 */
export function ignoreFileProblems(root) {
    return existsSync(path.join(root, IGNORE_FILE))
        ? [`${IGNORE_FILE}: not allowed; allowlist the value in ${CONFIG_FILE}, with a case in ${CASES_FILE}, instead`]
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
    rmSync(report, { force: true })
    const result = spawnSync(
        gitleaks,
        [
            'dir',
            '.',
            '--config',
            config,
            '--no-banner',
            // as the scan does: a `gitleaks:allow` comment in a planted line must not skip its finding
            '--ignore-gitleaks-allow',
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
        throw new CheckError(
            `gitleaks exited ${result.status ?? result.signal}: ${result.error?.message ?? result.stderr}`,
        )
    }
    /** @type {unknown} */
    let findings
    try {
        findings = JSON.parse(readFileSync(report, 'utf8'))
    } catch (error) {
        throw new CheckError(`gitleaks wrote no report it can read: ${/** @type {Error} */ (error).message}`)
    }
    rmSync(report, { force: true })
    const finding = (/** @type {unknown} */ f) =>
        isRecord(f) && typeof f.RuleID === 'string' && typeof f.Secret === 'string'
    if (!Array.isArray(findings) || !findings.every(finding)) {
        throw new CheckError('gitleaks wrote a report that is not a list of findings')
    }
    return findings.map((/** @type {{ RuleID: string, Secret: string }} */ f) => ({ rule: f.RuleID, secret: f.Secret }))
}

/** The problem `runProbe` reports when a case's near-miss goes unreported; the control looks for it. */
const nearMissProblem = (/** @type {ProbeCase} */ c) =>
    `${c.rule} in ${c.file}: a near-miss of the allowlisted value is NOT reported, so the allowlist skips more than ` +
    'the value it names'
const canaryProblem = (/** @type {ProbeCase} */ c) =>
    `the canary (a ${c.rule} value made up for this run, in ${c.file}) is NOT reported, so the scan cannot see a ` +
    'secret at all'

/**
 * What gitleaks gets wrong under this config, one line each; empty when nothing.
 *
 * @param {{ gitleaks: string, config: string, workDir: string, cases: readonly ProbeCase[], canary: ProbeCase }} options
 * @returns {string[]}
 */
export function runProbe({ gitleaks, config, workDir, cases, canary }) {
    const problems = []
    const planted = scan({
        gitleaks,
        config,
        dir: path.join(workDir, 'canary'),
        file: canary.file,
        line: plant(canary, canary.allowed),
    })
    // The file holds the canary's line alone, so a finding by its rule is the canary.
    if (!planted.some((f) => f.rule === canary.rule)) problems.push(canaryProblem(canary))
    for (const [index, c] of cases.entries()) {
        const dir = path.join(workDir, `case-${index}`)
        const exact = scan({ gitleaks, config, dir, file: c.file, line: plant(c, c.allowed) })
        if (exact.length > 0) {
            problems.push(
                `${c.rule} in ${c.file}: the allowlisted value is reported (${exact.map((f) => f.rule).join(', ')}), ` +
                    'so the history it is in fails the scan',
            )
        }
        // The first near-miss the rule reports with no allowlist at all, which this config must then report too.
        const bare = path.join(workDir, 'bare.toml')
        writeFileSync(bare, '[extend]\nuseDefault = true\n')
        const meets = nearMisses(c.allowed).find((candidate) =>
            scan({ gitleaks, config: bare, dir, file: c.file, line: plant(c, candidate) }).some(
                (f) => f.rule === c.rule,
            ),
        )
        if (meets === undefined) {
            problems.push(
                `${nearMissProblem(c)}; no near-miss of it is reported even with no allowlist, so the case proves ` +
                    `nothing: give its \`line\` the context ${c.rule} needs around a changed value`,
            )
            continue
        }
        const near = scan({ gitleaks, config, dir, file: c.file, line: plant(c, meets) })
        if (!near.some((f) => f.rule === c.rule)) problems.push(nearMissProblem(c))
    }
    return problems
}

/**
 * The cases file as committed, scanned at its path: its cases hold allowlisted values and the lines around them, and a
 * rule that matches across lines (`private-key`, from one key header to the next) can find a span between them that is
 * none of the allowlisted values, which would fail the scan of the commit that adds the file. One line each; empty when
 * nothing.
 *
 * @param {{ gitleaks: string, config: string, workDir: string, text: string | undefined }} options
 * @returns {string[]}
 */
export function casesFileProblems({ gitleaks, config, workDir, text }) {
    if (text === undefined) return []
    const found = scan({
        gitleaks,
        config,
        dir: path.join(workDir, 'cases-file'),
        file: CASES_FILE,
        line: text.trimEnd(),
    })
    return found.map(
        (f) =>
            `${CASES_FILE}: the file itself holds a ${f.rule} finding, which the scan of the commit that adds it would ` +
            'report: give the case’s `allowed` or `line` as a list of strings, cut inside the text the rule matches ' +
            '(for private-key, between `-----` and `BEGIN`)',
    )
}

/**
 * The check's own control: the config with an entry added that skips every file, in which `runProbe` must find a hole
 * for the canary and for every case. Without it a check that could see nothing (a gitleaks that reports nothing, a
 * broken comparison) would pass every config, and CI only ever hands it the good one.
 *
 * @param {{ gitleaks: string, text: string, workDir: string, cases: readonly ProbeCase[], canary: ProbeCase }} options
 * @returns {string[]}
 */
export function controlProblems({ gitleaks, text, workDir, cases, canary }) {
    const control = path.join(workDir, 'control.toml')
    writeFileSync(control, `${text}\n[[allowlists]]\ndescription = "control: every file"\npaths = ['''.*''']\n`)
    const seen = runProbe({ gitleaks, config: control, workDir: path.join(workDir, 'control'), cases, canary })
    const problems = seen.includes(canaryProblem(canary))
        ? []
        : ['the check saw the canary in a config that skips every file']
    for (const c of cases) {
        if (!seen.some((problem) => problem.startsWith(nearMissProblem(c)))) {
            problems.push(`${c.rule} in ${c.file}: the check saw no hole in a config that skips every file`)
        }
    }
    return problems
}
