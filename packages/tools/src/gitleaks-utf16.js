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
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { canaryCase, CheckError, plant } from './gitleaks-check.js'

/** The scan's own log options, ahead of the range (`.github/workflows/checks.yml`'s secret-scan step). */
export const SCAN_LOG_OPTIONS = [
    '--text',
    '--no-textconv',
    '--no-ext-diff',
    '--no-renames',
    '--diff-merges=first-parent',
]

/**
 * The shortest run read from a line that is mostly binary: shorter runs there are noise. A line that is mostly wide text
 * (at least half its bytes in the runs of one reading) keeps every run, so a key wrapped in short lines (a PEM body)
 * keeps its lines.
 */
const MIN_RUN = 8

/**
 * The runs of printable ASCII (and tab) in `bytes` encoded as UTF-16 or UTF-32, little- or big-endian, at every
 * alignment, in order, each reading's runs together; a run two readings share (one alignment's text read again) once.
 *
 * @param {Uint8Array} bytes
 * @returns {string[]}
 */
export function wideRuns(bytes) {
    /** @type {string[]} */
    const runs = []
    const seen = new Set()
    for (const width of [2, 4]) {
        for (const bigEndian of [false, true]) {
            for (let offset = 0; offset < width; offset++) {
                /** @type {string[]} */
                const reading = []
                let run = ''
                let covered = 0
                const close = () => {
                    if (run !== '') reading.push(run)
                    covered += run.length * width
                    run = ''
                }
                for (let at = offset; at + width <= bytes.length; at += width) {
                    let char = -1
                    let zeros = true
                    for (let k = 0; k < width; k++) {
                        const byte = /** @type {number} */ (bytes[at + k])
                        if (k === (bigEndian ? width - 1 : 0)) char = byte
                        else if (byte !== 0) zeros = false
                    }
                    if (zeros && ((char >= 0x20 && char <= 0x7e) || char === 0x09)) run += String.fromCharCode(char)
                    else close()
                }
                close()
                const wide = covered * 2 >= bytes.length
                for (const kept of reading) {
                    if ((wide || kept.length >= MIN_RUN) && !seen.has(kept)) {
                        seen.add(kept)
                        runs.push(kept)
                    }
                }
            }
        }
    }
    return runs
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
    // git ends an unquoted name that holds a space with a tab, so the header's end is never read as part of it
    if (!text.startsWith('"')) {
        const name = text.endsWith('\t') ? text.slice(0, -1) : text
        return name.startsWith('b/') ? name.slice(2) : name
    }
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
 * hold a NUL, read from the diff the scan itself reads. The diff is read as git writes it, a line at a time, never
 * whole: SSSB's own history is over 200 MB of it, and a larger one would outgrow any buffer, failing the push scan for
 * good. What is held at once is the longest single line (a binary file read with `--text` can be one) and the runs found.
 *
 * @param {string} root the repository
 * @param {string} range what the scan reads (`HEAD` or `<commit id>..<commit id>`)
 * @returns {Promise<WideText[]>}
 */
export async function wideText(root, range) {
    // The prefixes and colour pinned, so a developer's own git config (diff.noprefix, color.ui) reads the same diff as CI.
    const args = ['log', '-p', '-U0', ...SCAN_LOG_OPTIONS, '--no-color', '--src-prefix=a/', '--dst-prefix=b/']
    args.push('--format=commit %H', range, '--')
    const child = spawn('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    /** @type {Buffer[]} */
    const stderr = []
    let stderrBytes = 0
    child.stderr.on('data', (/** @type {Buffer} */ chunk) => {
        // git's diagnostics, for the error below; a run that writes more than this says enough in its first part
        if (stderrBytes < 64 * 1024) stderr.push(chunk)
        stderrBytes += chunk.length
    })
    /** @type {Promise<{ code: number | null, signal: NodeJS.Signals | null }>} */
    const closed = new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (code, signal) => resolve({ code, signal }))
    })
    // handled when awaited below; this keeps a spawn failure during the read from being an unhandled rejection
    closed.catch(() => {})
    let entries
    try {
        entries = await wideTextOf(child.stdout)
    } catch (error) {
        child.kill()
        throw error
    } finally {
        // every line read or the read abandoned: either way git's output is no longer wanted
        child.stdout.destroy()
    }
    let exit
    try {
        exit = await closed
    } catch (error) {
        throw new CheckError(`git log for the wide-text pass did not run: ${/** @type {Error} */ (error).message}`)
    }
    if (exit.code !== 0) {
        throw new CheckError(
            `git log for the wide-text pass exited ${exit.code ?? exit.signal}: ${Buffer.concat(stderr).toString()}`,
        )
    }
    return entries
}

/**
 * The wide text in a diff `git log -p -U0 --format='commit %H'` writes, read from `chunks` as they arrive, cut at any
 * byte: a line is parsed once its newline (or the end) has arrived, and a line split across chunks is joined first.
 *
 * @param {AsyncIterable<Uint8Array>} chunks
 * @returns {Promise<WideText[]>}
 */
export async function wideTextOf(chunks) {
    /** @type {Map<string, WideText>} */
    const found = new Map()
    let commit = ''
    /** @type {string | undefined} */
    let file
    let inHunk = false
    /** @param {Buffer} line */
    const take = (line) => {
        const first = line[0]
        // Inside a hunk (-U0) every line opens with `+`, `-` or `\`; the headers outside one are git's own.
        if (inHunk && (first === 0x2b || first === 0x2d || first === 0x5c)) {
            if (first === 0x2b && file !== undefined && line.includes(0)) {
                const runs = wideRuns(line.subarray(1))
                if (runs.length > 0) {
                    const key = `${commit}\0${file}`
                    const entry = found.get(key) ?? { commit, file, runs: [] }
                    for (const run of runs) entry.runs.push(run)
                    found.set(key, entry)
                }
            }
            return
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
    // The pieces of a line whose newline has not arrived yet, joined once it has: joining on every chunk would copy a
    // long line over and over.
    /** @type {Buffer[]} */
    let pending = []
    for await (const piece of chunks) {
        const chunk = Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength)
        let start = 0
        for (let end = chunk.indexOf(0x0a, start); end >= 0; end = chunk.indexOf(0x0a, start)) {
            const tail = chunk.subarray(start, end)
            take(pending.length === 0 ? tail : Buffer.concat([...pending, tail]))
            pending = []
            start = end + 1
        }
        if (start < chunk.length) pending.push(chunk.subarray(start))
    }
    if (pending.length > 0) take(Buffer.concat(pending))
    return [...found.values()]
}

/**
 * What opens every scratch file: plain text, longer than the 512 bytes `gitleaks dir` sniffs for a file type, so no run a
 * commit chose (`MZ`, `%PDF`, `ustar` at byte 257) can make it skip the file as binary.
 */
const HEADER = `${'# sssb check-gitleaks: text a commit stored as UTF-16 or UTF-32, one run of it per line.\n'.repeat(8)}\n`

/** The most a scratch file holds: under the 100 KB `gitleaks dir` reads at once, so it never cuts a line in two. */
const CHUNK = 90_000

/** How much of a run longer than a chunk the next chunk repeats, so a secret across the cut is whole in one of them. */
const OVERLAP = 4_096

/**
 * The neutral name each entry's wide text is also written under. `gitleaks dir` skips a file by its name (an archive's
 * extension, `.zip`, `.tar`, `.gz`, `.7z`, whatever the config says), so wide text read from `fixtures/w.tar` and
 * written only under that name would never be read. A few of gitleaks' default rules fire only on a name of their own
 * (`hashicorp-tf-password` on `.tf`, `kubernetes-secret-yaml` on `.yaml`, `nuget-config-password`,
 * `freemius-secret-key` on `.php`), so it is written under its own path too, and a finding of either copy counts. A
 * finding is mapped back to its commit and path by the directory's index.
 */
const SCRATCH_NAME = 'wide.txt'

/**
 * Writes `runs` under `dir`, in files of at most CHUNK bytes each, twice: at `<segment>-<n>/wide.txt`, and at
 * `<segment>-<n>-path/<file>`, its path kept to its printable ASCII, each other byte replaced and each part cut to 200
 * bytes. One line per run, in order, and a run longer than a chunk cut with OVERLAP.
 *
 * @param {string} dir
 * @param {string} segment the entry's index, or `canary`
 * @param {string} file the path, latin1
 * @param {readonly string[]} runs
 */
function writeWide(dir, segment, file, runs) {
    const safe = file
        .replace(/[^\x20-\x7e]/g, '_')
        .split('/')
        .map((part) => (part === '..' || part === '.' || part === '' ? '_' : part.slice(0, 200)))
        .join('/')
    for (const [n, chunk] of wideChunks(runs).entries()) {
        const neutral = path.join(dir, `${segment}-${n}`, SCRATCH_NAME)
        const named = path.join(dir, `${segment}-${n}-path`, safe)
        if (!named.startsWith(path.join(dir, `${segment}-${n}-path`) + path.sep)) {
            throw new CheckError('a path git printed leaves the scratch directory')
        }
        for (const target of [neutral, named]) {
            mkdirSync(path.dirname(target), { recursive: true })
            writeFileSync(target, chunk, 'latin1')
        }
    }
}

/**
 * The scratch files' contents for `runs`: HEADER, then one run per line, in order, each at most CHUNK bytes; a run
 * longer than a chunk is cut, each piece repeating the last OVERLAP characters of the one before.
 *
 * @param {readonly string[]} runs
 * @returns {string[]}
 */
export function wideChunks(runs) {
    /** @type {string[]} */
    const chunks = []
    let current = ''
    const room = CHUNK - HEADER.length - 1
    for (const run of runs) {
        const pieces = []
        if (run.length <= room) pieces.push(run)
        else for (let at = 0; at < run.length; at += room - OVERLAP) pieces.push(run.slice(at, at + room))
        for (const piece of pieces) {
            if (current !== '' && current.length + piece.length + 1 > room) {
                chunks.push(current)
                current = ''
            }
            current += `${piece}\n`
        }
    }
    if (current !== '' || chunks.length === 0) chunks.push(current)
    return chunks.map((chunk) => HEADER + chunk)
}

/**
 * What a secret in the range's wide text leaves unseen by the scan, one line each; empty when nothing. Each commit's
 * path is written under directories of its own in `workDir`, numbered by its place in the range's list, beside the
 * canary's, under a neutral name and its own (`writeWide`), and one `gitleaks dir` run reads them all with the config
 * it is given. A finding in both copies is said once.
 *
 * @param {{ gitleaks: string, config: string, root: string, range: string, workDir: string }} options
 * @returns {Promise<{ problems: string[], files: number }>}
 */
export async function wideTextProblems({ gitleaks, config, root, range, workDir }) {
    const dir = path.join(workDir, 'wide')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const canary = canaryCase()
    writeWide(dir, 'canary', canary.file, wideRuns(Buffer.from(plant(canary, canary.allowed), 'utf16le')))
    const entries = await wideText(root, range)
    for (const [index, entry] of entries.entries()) writeWide(dir, String(index), entry.file, entry.runs)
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
        if (file.startsWith('canary-')) {
            canarySeen ||= rule === canary.rule
            continue
        }
        const entry = entries[Number(file.split('/')[0]?.split('-')[0])]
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
    return { problems: [...new Set(problems)], files: entries.length }
}
