#!/usr/bin/env node
// The index of SSSB's two dated records, generated when it is read (safeinsights/sssb#932): the decisions made without a
// plan, and the build notes (lessons a later contributor would wish they had been told).
//
//   node scripts/records.mjs decisions [term]    (pnpm decisions [term])
//   node scripts/records.mjs notes [term]        (pnpm notes [term])
//
// Prints every entry, newest first, one line each: its date, its title and where it is. With a term, only the entries
// whose title or text holds it (case ignored). An entry since 2026-12-18 is a file of its own,
// `docs/decisions/<yyyy-mm-dd>-<slug>.md` or `docs/build-notes/<yyyy-mm-dd>-<slug>.md`, opening with its `# Title`;
// before that, a `## ` section of the frozen log (`docs/decision-log.md`, `docs/build-notes.md`).
//
// Why generated, and never committed: every pull request that adds an entry would edit a committed index at the same
// spot, its newest line, and two such pull requests would conflict there, as two that appended to the one log did. The
// entries' file names sort by date, so a directory listing reads in order too.
//
// DEPENDENCY-FREE: plain Node, loaded directly.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Each record: the directory of its entries and its frozen log, relative to the repository's root. */
export const RECORDS = {
    decisions: { dir: 'docs/decisions', frozen: 'docs/decision-log.md' },
    notes: { dir: 'docs/build-notes', frozen: 'docs/build-notes.md' },
}

/** An entry's file name: its date, then a slug of lower-case letters, digits and hyphens. */
export const ENTRY_NAME = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/

/** @typedef {{ date: string, title: string, at: string, text: string }} Entry */

/**
 * What is wrong with one entry file, one line each; empty when nothing is: its name, its date, and its first line
 * being its one `# ` heading.
 * @param {string} name the file's name
 * @param {string} text its content
 * @returns {string[]}
 */
export function entryProblems(name, text) {
    const match = ENTRY_NAME.exec(name)
    if (!match) return [`${name}: not named <yyyy-mm-dd>-<slug>.md (a lower-case slug of letters, digits and hyphens)`]
    const problems = []
    const date = match[1] ?? ''
    const parsed = new Date(`${date}T00:00:00Z`)
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
        problems.push(`${name}: ${date} is not a date`)
    }
    if (text.startsWith('\uFEFF')) problems.push(`${name}: it starts with a byte-order mark; save it without one`)
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
    if (!/^# \S/.test(lines[0] ?? '')) problems.push(`${name}: its first line is not its \`# Title\``)
    // A `# ` line inside a fenced code block (a shell comment) is code, not a heading.
    let fence = ''
    for (const line of lines.slice(1)) {
        const opens = /^(```|~~~)/.exec(line)?.[1]
        if (opens && (fence === '' || fence === opens)) fence = fence === '' ? opens : ''
        else if (fence === '' && /^# /.test(line)) {
            problems.push(`${name}: it has a second \`# \` heading`)
            break
        }
    }
    return problems
}

/**
 * The entries of one record, newest first: the files of its directory (by date, then name, descending), then the
 * frozen log's `## ` sections (last first).
 * @param {keyof typeof RECORDS} kind
 * @param {string} [root]
 * @returns {Entry[]}
 */
export function recordEntries(kind, root = ROOT) {
    const { dir, frozen } = RECORDS[kind]
    const at = path.join(root, dir)
    const files = existsSync(at)
        ? readdirSync(at)
              .filter((name) => ENTRY_NAME.test(name))
              .sort()
              .reverse()
        : []
    const entries = files.map((name) => {
        const text = readFileSync(path.join(at, name), 'utf8')
        return {
            date: ENTRY_NAME.exec(name)?.[1] ?? '',
            title: (text.split('\n')[0] ?? '').replace(/^# /, '').trim(),
            at: `${dir}/${name}`,
            text,
        }
    })
    const log = path.join(root, frozen)
    if (!existsSync(log)) return entries
    const sections = readFileSync(log, 'utf8')
        .split(/^(?=## )/m)
        .slice(1)
    const old = sections.map((section) => {
        const heading = (section.split('\n')[0] ?? '').replace(/^## /, '').trim()
        return {
            date: /\((\d{4}-\d{2}-\d{2})\b/.exec(heading)?.[1] ?? '',
            title: heading,
            at: frozen,
            text: section,
        }
    })
    return [...entries, ...old.reverse()]
}

/**
 * @param {string[]} argv
 * @param {{ log?: (line: string) => void, root?: string }} [io]
 * @returns {number} the exit code
 */
export function main(argv, io = {}) {
    const log = io.log ?? ((line) => console.log(line))
    const [kind, ...terms] = argv
    if (kind !== 'decisions' && kind !== 'notes') {
        console.error('usage: node scripts/records.mjs <decisions|notes> [term]')
        return 2
    }
    const term = terms.join(' ').toLowerCase()
    const entries = recordEntries(kind, io.root).filter(
        (entry) => term === '' || entry.title.toLowerCase().includes(term) || entry.text.toLowerCase().includes(term),
    )
    for (const entry of entries) log(`${entry.date || '          '}  ${entry.title}  (${entry.at})`)
    return 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2))
}
