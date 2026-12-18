import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ENTRY_NAME, RECORDS, entryProblems, main, recordEntries } from '../../scripts/records.mjs'
import { makeTestTmpDir } from '../support/tmp-dir'

/**
 * SSSB's two dated records, one file per entry since 2026-12-18 (safeinsights/sssb#932): `docs/decisions/` and
 * `docs/build-notes/`, with the old single-file logs frozen. Appending to one file made every pull request that added
 * an entry conflict with every other (GitHub ignores the union merge driver), so a file per entry, an index generated
 * when it is read (scripts/records.mjs), and the old files pinned here.
 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))

/**
 * The frozen logs' content, as sha256 of the text with line endings normalised. A change here is an entry appended to
 * a frozen log (a branch cut before the freeze, merged in): move it to a file of its own under the record's
 * directory, rather than updating the pin.
 */
const FROZEN = {
    'docs/decision-log.md': '07abde852fb48ad361d6e7bfca8c6990804ad356d2c2239a91bcab88e67b01b5',
    'docs/build-notes.md': '2736ea5ea55835458ee55079f07eeba32834d8f8c9e1b2e3c5c6b2a1cf1bdd2a',
}
const sha256 = (text: string) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex')

describe("SSSB's dated records", () => {
    it('keeps the frozen logs as they were frozen: a new entry is a file of its own', () => {
        for (const [file, pinned] of Object.entries(FROZEN)) {
            const text = readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')
            expect(text, `${file} is frozen`).toMatch(/^# [^\n]+\n\n> \*\*Frozen on 2026-12-18\*\*/)
            expect(
                sha256(text),
                `${file} changed since it was frozen (\`git log -p -- ${file}\` shows what was added): move an entry ` +
                    `appended to it into a file of its own, ${RECORDS.decisions.dir}/ or ${RECORDS.notes.dir}/` +
                    '<yyyy-mm-dd>-<slug>.md, and leave the frozen file as it was',
            ).toBe(pinned)
        }
    })

    it('names and shapes every entry: <yyyy-mm-dd>-<slug>.md, opening with its one # heading', () => {
        for (const { dir } of Object.values(RECORDS)) {
            const at = path.join(ROOT, dir)
            if (!existsSync(at)) continue
            // The files git would hold: a dotfile a desktop leaves (`.DS_Store`) and a directory are not entries.
            const files = readdirSync(at, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.'))
            const problems = files.flatMap(({ name }) => entryProblems(name, readFileSync(path.join(at, name), 'utf8')))
            expect(problems, dir).toEqual([])
        }
    })

    it('indexes every entry of both records, the files newest first, then the frozen log, last section first', () => {
        const decisions = recordEntries('decisions')
        expect(decisions.length).toBeGreaterThan(300)
        const frozen = decisions.filter((entry) => entry.at === RECORDS.decisions.frozen)
        const log = readFileSync(path.join(ROOT, RECORDS.decisions.frozen), 'utf8')
        expect(frozen.length).toBe(log.match(/^## /gm)?.length)
        expect(recordEntries('notes').length).toBeGreaterThan(50)
    })
})

describe('scripts/records.mjs', () => {
    /** A scratch repository with one record's directory and frozen log. */
    const scratch = (files: Record<string, string>) => {
        const root = makeTestTmpDir('sssb-records-')
        for (const [file, text] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
            writeFileSync(path.join(root, file), text)
        }
        return root
    }

    it('lists the files newest first, then the frozen sections, and finds a term in a title or a text', () => {
        const root = scratch({
            'docs/decisions/2026-12-19-later.md': '# Later\n\nabout ponies\n',
            'docs/decisions/2026-12-18-earlier.md': '# Earlier\n\nabout cats\n',
            'docs/decision-log.md':
                '# Decision log\n\nintro\n\n## First (2026-11-01, `a`)\n\nx\n\n## Second (2026-11-02, `b`)\n\ny\n',
        })
        expect(recordEntries('decisions', root).map((entry) => [entry.date, entry.title, entry.at])).toEqual([
            ['2026-12-19', 'Later', 'docs/decisions/2026-12-19-later.md'],
            ['2026-12-18', 'Earlier', 'docs/decisions/2026-12-18-earlier.md'],
            ['2026-11-02', 'Second (2026-11-02, `b`)', 'docs/decision-log.md'],
            ['2026-11-01', 'First (2026-11-01, `a`)', 'docs/decision-log.md'],
        ])
        const lines: string[] = []
        expect(main(['decisions', 'PONIES'], { log: (line) => lines.push(line), root })).toBe(0)
        expect(lines).toEqual(['2026-12-19  Later  (docs/decisions/2026-12-19-later.md)'])
        expect(main(['nothing'], { log: () => {} })).toBe(2)
    })

    it('fails a name without a date or a kebab-case slug, a date that is none, and a missing or second # heading', () => {
        expect(entryProblems('2026-12-18-good-slug.md', '# Title\n\nText\n')).toEqual([])
        expect(entryProblems('good-slug.md', '# Title\n')).toEqual([expect.stringMatching(/not named <yyyy-mm-dd>/)])
        expect(entryProblems('2026-12-18-Bad_Slug.md', '# Title\n')).toEqual([expect.stringMatching(/not named/)])
        expect(entryProblems('2026-02-30-slug.md', '# Title\n')).toEqual([
            '2026-02-30-slug.md: 2026-02-30 is not a date',
        ])
        expect(entryProblems('2026-12-18-slug.md', 'Title\n')).toEqual([
            '2026-12-18-slug.md: its first line is not its `# Title`',
        ])
        expect(entryProblems('2026-12-18-slug.md', '# Title\n\n# Again\n')).toEqual([
            '2026-12-18-slug.md: it has a second `# ` heading',
        ])
        expect(ENTRY_NAME.test('2026-12-18-a.md')).toBe(true)
    })

    it('reads a `# ` line in a fenced code block as code, and names a byte-order mark', () => {
        const fenced = '# Title\n\n```sh\n# a shell comment\n```\n\n~~~\n# another\n~~~\n'
        expect(entryProblems('2026-12-18-slug.md', fenced)).toEqual([])
        expect(entryProblems('2026-12-18-slug.md', '# Title\r\n\r\nText\r\n')).toEqual([])
        expect(entryProblems('2026-12-18-slug.md', '\uFEFF# Title\n')).toEqual([
            '2026-12-18-slug.md: it starts with a byte-order mark; save it without one',
        ])
        expect(entryProblems('2026-12-18-slug.md', '# Title\n\n```\ncode\n```\n# Again\n')).toEqual([
            '2026-12-18-slug.md: it has a second `# ` heading',
        ])
    })
})
