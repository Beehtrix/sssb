// @ts-check
// The secret scan's wide-text pass, `sssb check-gitleaks <gitleaks> --range <range>` (safeinsights/sssb#902): gitleaks
// reads `git log -p --text`, where text stored as UTF-16 or UTF-32 shows NUL bytes between its characters, so no rule
// matches a secret in it, with a byte-order mark or without. This reads the same diff the scan reads (the same log
// options over the same range), takes every added line that holds a NUL, pulls out of it each run of printable ASCII
// encoded as UTF-16 or UTF-32 (either byte order, every alignment, as `strings -el` and `-eb` do), and runs gitleaks
// over those runs with the workspace's config, one file for each commit and path. A file whose wide text holds no
// secret passes; refusing every UTF-16 file instead would fail the push-to-main scan, which reads the whole history, for
// good once one was ever committed. A secret is ASCII, so encoded wide it always holds a NUL, wherever in the file it
// sits and whatever the attributes say.
//
// It also plants a canary, a made-up Stripe-shaped value encoded as UTF-16, through the same extraction and the same
// gitleaks run, which must be reported: so the pass is seen to work in every run, including one whose range holds no
// wide text (SSSB's history holds none). Node's own modules only, as the rest of the command.
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { canaryCase, CheckError, plant } from './gitleaks-check.js'

/** The scan's own log options, ahead of the range (`.github/workflows/checks.yml`'s secret-scan step). */
const SCAN_LOG_OPTIONS = [
    '--text',
    '--no-textconv',
    '--no-ext-diff',
    '--no-renames',
    '--diff-merges=first-parent',
]

/** The shortest run of characters worth reading: a secret is longer, and shorter runs are noise in binary files. */
const MIN_RUN = 8

/**
 * The runs of printable ASCII (and tab) in `bytes` encoded as UTF-16 or UTF-32, little- or big-endian, at every
 * alignment, each at least MIN_RUN characters, once each.
 *
 * @param {Uint8Array} bytes
 * @returns {string[]}
 */
export function wideRuns(bytes) {
    /** @type {Set<string>} */
    const runs = new Set()
    for (const width of [2, 4]) {
        for (const bigEndian of [false, true]) {
            for (let offset = 0; offset < width; offset++) {
                let run = ''
                for (let at = offset; at + width <= bytes.length; at += width) {
                    let char = -1
                    let zeros = true
                    for (let k = 0; k < width; k++) {
                        const byte = /** @type {number} */ (bytes[at + k])
                        if (k === (bigEndian ? width - 1 : 0)) char = byte
                        else if (byte !== 0) zeros = false
                    }
                    if (zeros && ((char >= 0x20 && char <= 0x7e) || char === 0x09)) run += String.fromCharCode(char)
                    else {
                        if (run.length >= MIN_RUN) runs.add(run)
                        run = ''
                    }
                }
                if (run.length >= MIN_RUN) runs.add(run)
            }
        }
    }
    return [...runs]
}

/**
 * A path as `git log -p` prints it after `+++ b/`: as it is, or in double quotes with C escapes (a name with a quote,
 * a backslash, a control character or a byte above 0x7f), which are undone here, byte for byte.
 *
 * @param {string} text the header's text after `+++ `, read as latin1 (one character per byte)
 * @returns {string | undefined} the path, latin1, or undefined for `/dev/null`
 */
export function headerPath(text) {
    if (text === '/dev/null') return undefined
    if (!text.startsWith('"')) return text.startsWith('b/') ? text.slice(2) : text
    const body = text.slice(1, text.endsWith('"') ? -1 : undefined)
    const escapes = /** @type {Record<string, string>} */ ({
        a: '\x07',
        b: '\b',
        t: '\t',
        n: '\n',
        v: '\v',
        f: '\f',
        r: '\r',
    })
    const unquoted = body.replace(/\\([0-7]{3}|.)/g, (_, code) =>
        code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : (escapes[code] ?? code),
    )
    return unquoted.startsWith('b/') ? unquoted.slice(2) : unquoted
}

/** Wide text one commit added at one path. @typedef {{ commit: string, file: string, runs: string[] }} WideText */

/**
 * The wide text the range's commits add: for each commit and path, the runs `wideRuns` finds in its added lines that
 * hold a NUL, read from the diff the scan itself reads.
 *
 * @param {string} root the repository
 * @param {string} range what the scan reads (`HEAD` or `<commit id>..<commit id>`)
 * @returns {WideText[]}
 */
export function wideText(root, range) {
    // The prefixes and colour pinned, so a developer's own git config (diff.noprefix, color.ui) reads the same diff as CI.
    const args = ['log', '-p', '-U0', ...SCAN_LOG_OPTIONS, '--no-color', '--src-prefix=a/', '--dst-prefix=b/']
    args.push('--format=commit %H', range, '--')
    const result = spawnSync('git', args, { cwd: root, maxBuffer: 4 * 1024 * 1024 * 1024 })
    if (result.status !== 0) {
        throw new CheckError(`git log for the wide-text pass exited ${result.status}: ${result.stderr?.toString()}`)
    }
    const out = result.stdout
    /** @type {Map<string, WideText>} */
    const found = new Map()
    let commit = ''
    /** @type {string | undefined} */
    let file
    let inHunk = false
    let start = 0
    while (start < out.length) {
        let end = out.indexOf(0x0a, start)
        if (end < 0) end = out.length
        const line = out.subarray(start, end)
        start = end + 1
        const first = line[0]
        // Inside a hunk (-U0) every line opens with `+`, `-` or `\`; the headers outside one are git's own.
        if (inHunk && (first === 0x2b || first === 0x2d || first === 0x5c)) {
            if (first === 0x2b && file !== undefined && line.includes(0)) {
                const runs = wideRuns(line.subarray(1))
                if (runs.length > 0) {
                    const key = `${commit}\0${file}`
                    const entry = found.get(key) ?? { commit, file, runs: [] }
                    entry.runs.push(...runs)
                    found.set(key, entry)
                }
            }
            continue
        }
        const text = line.toString('latin1')
        if (/^commit [0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(text)) {
            commit = text.slice('commit '.length)
            file = undefined
            inHunk = false
        } else if (text.startsWith('diff --git ')) {
            file = undefined
            inHunk = false
        } else if (text.startsWith('+++ ')) file = headerPath(text.slice(4))
        else if (text.startsWith('@@ ')) inHunk = true
    }
    return [...found.values()]
}

/**
 * What a secret in the range's wide text leaves unseen by the scan, one line each; empty when nothing. Each commit's
 * path is written under a directory of its own in `workDir` (the default path allowlist applies to it as to the scan),
 * beside the canary's, and one `gitleaks dir` run reads them all with the workspace's config.
 *
 * @param {{ gitleaks: string, config: string, root: string, range: string, workDir: string }} options
 * @returns {{ problems: string[], files: number }}
 */
export function wideTextProblems({ gitleaks, config, root, range, workDir }) {
    const dir = path.join(workDir, 'wide')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const canary = canaryCase()
    const canaryRuns = wideRuns(Buffer.from(plant(canary, canary.allowed), 'utf16le'))
    mkdirSync(path.join(dir, 'canary', path.dirname(canary.file)), { recursive: true })
    writeFileSync(path.join(dir, 'canary', canary.file), `${canaryRuns.join('\n')}\n`)
    const entries = wideText(root, range)
    for (const [index, entry] of entries.entries()) {
        // A directory per commit and path; git's path never holds a `..` segment, and one that would leave it fails.
        const base = path.join(dir, String(index))
        const target = path.join(base, entry.file)
        if (!target.startsWith(base + path.sep)) throw new CheckError(`a path git printed leaves the scratch directory`)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, `${[...new Set(entry.runs)].join('\n')}\n`, 'latin1')
    }
    const report = path.join(workDir, 'wide.json')
    rmSync(report, { force: true })
    const args = ['dir', '.', '--config', config, '--no-banner', '--redact', '--ignore-gitleaks-allow']
    args.push('--report-format', 'json', '--report-path', report)
    const result = spawnSync(gitleaks, args, { cwd: dir, encoding: 'utf8' })
    // gitleaks exits 1 when it finds a leak (the canary always is one); anything else but 0 is a run that failed.
    if (result.status !== 0 && result.status !== 1) {
        throw new CheckError(`gitleaks exited ${result.status ?? result.signal} on the wide text: ${result.stderr}`)
    }
    /** @type {unknown} */
    let findings
    try {
        findings = JSON.parse(readFileSync(report, 'utf8'))
    } catch (error) {
        throw new CheckError(`gitleaks wrote no report it can read: ${/** @type {Error} */ (error).message}`)
    }
    if (!Array.isArray(findings)) throw new CheckError('gitleaks wrote a report that is not a list of findings')
    const problems = []
    let canarySeen = false
    for (const finding of findings) {
        const file = (typeof finding?.File === 'string' ? finding.File : '').replace(/^\.\//, '')
        const rule = typeof finding?.RuleID === 'string' ? finding.RuleID : 'a rule'
        if (file === `canary/${canary.file}`) {
            canarySeen ||= rule === canary.rule
            continue
        }
        const entry = entries[Number(file.split('/')[0])]
        problems.push(
            entry
                ? `${JSON.stringify(entry.file)} in ${entry.commit.slice(0, 12)}: text stored as UTF-16 or UTF-32 holds ` +
                      `a ${rule} finding, which the scan cannot read in it`
                : `wide text holds a ${rule} finding (${JSON.stringify(file)})`,
        )
    }
    if (!canarySeen) {
        problems.push(
            'the wide-text canary (a stripe-access-token value made up for this run, encoded as UTF-16) is NOT ' +
                'reported, so the pass cannot see a secret in wide text at all',
        )
    }
    return { problems, files: entries.length }
}
