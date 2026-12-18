// @ts-check
// The secret scan's UTF-16 pass, `sssb check-gitleaks <gitleaks> --range <range>` (safeinsights/sssb#902): gitleaks reads
// `git log -p --text`, which shows a UTF-16 file with a NUL between its characters, so no rule matches a secret in one
// (with or without a byte-order mark; `gitleaks dir` misses it the same way). This finds every UTF-16 blob the range's
// commits add or change, decodes it, and runs gitleaks over the decoded text with the workspace's config, so a
// legitimate UTF-16 file passes and one holding a secret fails. Failing on any UTF-16 file instead would fail the
// push-to-main scan, which reads the whole history, for good once one was ever committed.
//
// The blobs it reads are the ones git counts as binary (a NUL in the first 8000 bytes, as every UTF-16 file has), from
// `git log --raw --numstat --no-renames --diff-merges=first-parent`, the same commits and the same view of merges and
// renames as the scan. Node's own modules only, as the rest of the command.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { CheckError } from './gitleaks-check.js'

/** A blob the range adds or changes, where it was committed. @typedef {{ commit: string, file: string, blob: string }} RangeBlob */

const ZERO = /^0+$/

/**
 * The blobs `range`'s commits add or change that git counts as binary, once each (by blob id; the first commit and
 * path that bring one).
 *
 * @param {string} root the repository
 * @param {string} range what the scan reads, as `--log-opts` gives it: space-separated
 * @returns {RangeBlob[]}
 */
export function binaryBlobs(root, range) {
    const args = ['log', '--format=%x01%H', '--raw', '--numstat', '--no-abbrev', '--no-renames']
    args.push('--diff-merges=first-parent', '-z', ...range.split(' ').filter(Boolean), '--')
    const result = spawnSync('git', args, { cwd: root, encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 })
    if (result.status !== 0) {
        throw new CheckError(`git log for the UTF-16 pass exited ${result.status}: ${result.stderr?.toString()}`)
    }
    /** @type {Map<string, RangeBlob>} */
    const found = new Map()
    for (const chunk of result.stdout.toString('utf8').split('\x01').slice(1)) {
        const tokens = chunk.split('\0')
        const commit = (tokens.shift() ?? '').trim()
        /** @type {Map<string, string>} */
        const blobs = new Map()
        for (let i = 0; i < tokens.length; i++) {
            const token = (tokens[i] ?? '').replace(/^\n/, '')
            const raw = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*$/.exec(token)
            if (raw) {
                const file = tokens[++i] ?? ''
                if (!ZERO.test(/** @type {string} */ (raw[1]))) blobs.set(file, /** @type {string} */ (raw[1]))
                continue
            }
            const numstat = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(token)
            if (numstat && numstat[1] === '-' && numstat[2] === '-') {
                const file = /** @type {string} */ (numstat[3])
                const blob = blobs.get(file)
                if (blob && !found.has(blob)) found.set(blob, { commit, file, blob })
            }
        }
    }
    return [...found.values()]
}

/**
 * The encoding a blob is in, when it is UTF-16: a byte-order mark, or (with none) text whose every other byte is NUL,
 * as UTF-16 holds mostly-ASCII text (at least 9 in 10 of the first 1,024 bytes' high bytes NUL, and at most 1 in 10 of
 * their low bytes).
 *
 * @param {Buffer} bytes
 * @returns {'utf-16le' | 'utf-16be' | undefined}
 */
export function utf16Encoding(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be'
    const sample = bytes.subarray(0, Math.min(bytes.length, 1024) & ~1)
    const pairs = sample.length / 2
    if (pairs < 4) return undefined
    let evenNul = 0
    let oddNul = 0
    for (let i = 0; i < sample.length; i += 2) {
        if (sample[i] === 0) evenNul++
        if (sample[i + 1] === 0) oddNul++
    }
    if (oddNul >= pairs * 0.9 && evenNul <= pairs * 0.1) return 'utf-16le'
    if (evenNul >= pairs * 0.9 && oddNul <= pairs * 0.1) return 'utf-16be'
    return undefined
}

/**
 * What a secret in a UTF-16 file of the range leaves unseen by the scan, one line each; empty when nothing. Each UTF-16
 * blob is decoded into `workDir` under its own directory, at its path, and one `gitleaks dir` run reads them all with
 * the workspace's config.
 *
 * @param {{ gitleaks: string, config: string, root: string, range: string, workDir: string }} options
 * @returns {{ problems: string[], decoded: number }}
 */
export function utf16Problems({ gitleaks, config, root, range, workDir }) {
    const dir = path.join(workDir, 'utf16')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    /** @type {RangeBlob[]} */
    const decoded = []
    for (const entry of binaryBlobs(root, range)) {
        const blob = spawnSync('git', ['cat-file', 'blob', entry.blob], {
            cwd: root,
            encoding: 'buffer',
            maxBuffer: 1024 * 1024 * 1024,
        })
        if (blob.status !== 0) throw new CheckError(`git cat-file ${entry.blob} exited ${blob.status}`)
        const encoding = utf16Encoding(blob.stdout)
        if (!encoding) continue
        // A directory per blob keeps two versions of one path apart; the path under it is git's, which holds no `..`.
        const target = path.join(dir, String(decoded.length), entry.file)
        if (!target.startsWith(path.join(dir, String(decoded.length)) + path.sep)) continue
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, new TextDecoder(encoding).decode(blob.stdout))
        decoded.push(entry)
    }
    if (decoded.length === 0) return { problems: [], decoded: 0 }
    const report = path.join(workDir, 'utf16.json')
    rmSync(report, { force: true })
    const result = spawnSync(
        gitleaks,
        ['dir', '.', '--config', config, '--no-banner', '--redact', '--report-format', 'json', '--report-path', report],
        { cwd: dir, encoding: 'utf8' },
    )
    // gitleaks exits 1 when it finds a leak; anything else but 0 is a run that failed.
    if (result.status !== 0 && result.status !== 1) {
        throw new CheckError(`gitleaks exited ${result.status ?? result.signal} on the UTF-16 files: ${result.stderr}`)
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
    for (const finding of findings) {
        const file = typeof finding?.File === 'string' ? finding.File : ''
        const [index] = file.replace(/^\.\//, '').split('/')
        const entry = decoded[Number(index)]
        const rule = typeof finding?.RuleID === 'string' ? finding.RuleID : 'a rule'
        problems.push(
            entry
                ? `${JSON.stringify(entry.file)} in ${entry.commit.slice(0, 12)}: a UTF-16 file holds a ${rule} finding, ` +
                      'which the scan cannot read in it'
                : `a UTF-16 file holds a ${rule} finding (${JSON.stringify(file)})`,
        )
    }
    return { problems, decoded: decoded.length }
}
