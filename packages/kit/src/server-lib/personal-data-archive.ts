import { strToU8, type Zippable, zipSync } from 'fflate'
import { DEFAULT_LOCALE, isLocale, type Locale } from '../core/locale'
import type { PersonalDataExportContribution } from '../core/personal-data'
import { type InventoryExport, EXPORT_SECTION } from '../db/personal-data-inventory'
import { type ExportRow, FRAMEWORK_EXPORT_SECTIONS, type FrameworkExport } from '../db/personal-data-export'
import { loadMessages } from '../i18n/load'
import { mergeMessages, type MessageTree } from '../i18n/messages'

/**
 * A person's copy of their data, as one zip (safeinsights/sssb#101, ADR-0016 decision 6), built in memory with
 * `fflate`. Internal: the request service's export run (`./personal-data.ts`) is the only caller.
 *
 * WHAT IT HOLDS:
 * - `account.json`: `{ name, emails }`, the account as the auth port finds it;
 * - `sections/<section>.json`, one per section: the framework's sections (`FRAMEWORK_EXPORT_SECTIONS`), then the app's
 *   in its inventory's order, then any only the export hook names. Sections of one name are merged into one, whoever
 *   contributed them. Each file is `{ title, description, teams: [{ team: { slug, name }, rows }], rows }`: a row whose
 *   `org_id` names one of the tenant's teams is filed under that team (teams in slug order), every other row in `rows`;
 * - `files/<path>`, each file the hook adds;
 * - `README.html`, which says what each file holds.
 *
 * LABELS come from the catalogs, in the person's locale (the default locale's where a key is missing): the framework's
 * sections and the README from the framework catalog's `personalData` namespace (or the app's override of a key in
 * it), the app's sections from the app catalog's `personalDataSections.<section>.title` and `.description`; a
 * section with no label is titled by its name.
 * Nothing in the archive the framework writes names the product or the framework: it is the person's, about the app.
 */

/** What the archive is built from. */
export interface ArchiveInput {
    locale: Locale
    account: { name: string | null; emails: readonly string[] }
    framework: FrameworkExport
    app: readonly InventoryExport[]
    contribution: PersonalDataExportContribution
    /** When the copy was made: the README says it, and every entry carries it. */
    now: Date
}

/** How deep a row's value may nest before the archive refuses it (a cycle, or a structure no person reads). */
const MAX_DEPTH = 32

/** A row's value as plain JSON: an instant as an ISO-8601 string, bytes as base64, a bigint as its digits. */
function plain(value: unknown, depth = 0): unknown {
    if (depth > MAX_DEPTH) throw new Error('SSSB personal data: an exported value nests too deep')
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
    if (typeof value === 'bigint') return value.toString()
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64')
    if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : plain(item, depth + 1)))
    if (typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue
            out[key] = plain(item, depth + 1)
        }
        return out
    }
    return undefined
}

/** A message by its dotted key, or undefined. */
function lookup(tree: MessageTree, key: string): string | undefined {
    let node: string | MessageTree | undefined = tree
    for (const part of key.split('.')) {
        if (typeof node !== 'object' || node === null) return undefined
        node = node[part]
    }
    return typeof node === 'string' ? node : undefined
}

/**
 * The merged catalog for `locale`, over the default locale's (so a missing key reads the default's). A locale the app
 * does not serve, which a resolver may still answer, reads as the default: the app has no catalog for it.
 */
async function catalogFor(requested: Locale): Promise<MessageTree> {
    const locale = isLocale(requested) ? requested : DEFAULT_LOCALE
    const locales = locale === DEFAULT_LOCALE ? [DEFAULT_LOCALE] : [DEFAULT_LOCALE, locale]
    const trees = await Promise.all(locales.map(loadMessages))
    return mergeMessages(...trees)
}

const escapeHtml = (text: string): string =>
    text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;')

/** Refuses a hook file's path that could leave `files/`, or that another file already took (`seen`: lower-cased). */
function filePathProblem(path: unknown, seen: ReadonlySet<string>): string | null {
    if (typeof path !== 'string' || path === '') return 'a file has no path'
    if (path.startsWith('/')) return 'a file path starts with "/"'
    if (path.includes('\\')) return 'a file path holds a backslash'
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(path)) return 'a file path holds a control character'
    if (path.split('/').some((segment) => segment === '..' || segment === '.' || segment === '')) {
        return 'a file path holds a "..", "." or empty segment'
    }
    // Ignoring case: on a disk that ignores it (macOS's, Windows'), two such paths unzip as one file.
    if (seen.has(path.toLowerCase())) return 'two files share a path, or differ only by case'
    return null
}

interface Section {
    name: string
    framework: boolean
    rows: ExportRow[]
}

/** The sections, merged by name, in the copy's order. */
function sectionsOf(input: ArchiveInput): Section[] {
    const byName = new Map<string, Section>()
    const add = (name: string, framework: boolean, rows: readonly ExportRow[]) => {
        const section = byName.get(name) ?? { name, framework, rows: [] }
        section.rows.push(...rows)
        byName.set(name, section)
    }
    for (const name of FRAMEWORK_EXPORT_SECTIONS) add(name, true, input.framework.sections[name])
    for (const part of input.app) add(part.section, false, part.rows)
    const hooked = input.contribution.sections ?? {}
    for (const [name, rows] of Object.entries(hooked)) {
        if (!EXPORT_SECTION.test(name)) {
            throw new Error(`SSSB personal data: the export hook's section is not a name (${EXPORT_SECTION.source})`)
        }
        if (!Array.isArray(rows) || rows.some((row) => typeof row !== 'object' || row === null || Array.isArray(row))) {
            throw new Error('SSSB personal data: an export hook section must be a list of records')
        }
        add(name, false, rows as ExportRow[])
    }
    return [...byName.values()]
}

/** One section's file: its labels, its rows filed by team, and the rest. */
function sectionFile(
    section: Section,
    teams: FrameworkExport['teams'],
    labels: { title: string; description: string },
): unknown {
    const byTeam = new Map<string, unknown[]>()
    const rest: unknown[] = []
    for (const row of section.rows) {
        const orgId = row['org_id']
        const value = plain(row)
        if (typeof orgId === 'string' && teams.has(orgId)) {
            const list = byTeam.get(orgId) ?? []
            list.push(value)
            byTeam.set(orgId, list)
        } else {
            rest.push(value)
        }
    }
    return {
        title: labels.title,
        description: labels.description,
        // In the teams' slug order (the map's), whatever order the rows came in.
        teams: [...teams.entries()]
            .filter(([id]) => byTeam.has(id))
            .map(([id, team]) => ({ team: { slug: team.slug, name: team.name }, rows: byTeam.get(id) })),
        rows: rest,
    }
}

const json = (value: unknown): Uint8Array => strToU8(`${JSON.stringify(value, null, 2)}\n`)

/** Builds the person's copy: the zip's bytes. Throws on a hook contribution it refuses (a section, a row, a path). */
export async function buildArchive(input: ArchiveInput): Promise<Uint8Array> {
    const catalog = await catalogFor(input.locale)
    const t = (key: string, values: Record<string, string> = {}): string => {
        const message = lookup(catalog, `personalData.${key}`) ?? ''
        return message.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)
    }
    const sections = sectionsOf(input)
    const labelled = sections.map((section) => {
        const prefix = section.framework
            ? `personalData.sections.${section.name}`
            : `personalDataSections.${section.name}`
        return {
            section,
            title: lookup(catalog, `${prefix}.title`) ?? section.name,
            description: lookup(catalog, `${prefix}.description`) ?? '',
        }
    })

    const files = input.contribution.files ?? []
    const seen = new Set<string>()
    for (const file of files) {
        const problem = filePathProblem(file.path, seen)
        if (problem) throw new Error(`SSSB personal data: the export hook's files: ${problem}`)
        if (!(file.body instanceof Uint8Array))
            throw new Error("SSSB personal data: an export hook file's body is not bytes")
        seen.add(file.path.toLowerCase())
    }

    const entries: Zippable = {
        'README.html': strToU8(readme(input, t, labelled, files.length > 0)),
        'account.json': json({ name: input.account.name, emails: [...input.account.emails] }),
    }
    for (const { section, title, description } of labelled) {
        entries[`sections/${section.name}.json`] = json(
            sectionFile(section, input.framework.teams, { title, description }),
        )
    }
    for (const file of files) entries[`files/${file.path}`] = file.body
    return zipSync(entries, { level: 6, mtime: input.now })
}

/** The README: what the copy is, and what each file holds. Every value is escaped. */
function readme(
    input: ArchiveInput,
    t: (key: string, values?: Record<string, string>) => string,
    labelled: readonly { section: Section; title: string; description: string }[],
    hasFiles: boolean,
): string {
    const e = escapeHtml
    const made = input.now.toISOString().slice(0, 10)
    const items = labelled
        .map(
            ({ section, title, description }) =>
                `      <li><code>sections/${e(section.name)}.json</code>: <strong>${e(title)}</strong>` +
                (description ? `. ${e(description)}` : '') +
                '</li>',
        )
        .join('\n')
    return [
        '<!doctype html>',
        `<html lang="${e(input.locale)}">`,
        '  <head>',
        '    <meta charset="utf-8">',
        `    <title>${e(t('readme.title'))}</title>`,
        '  </head>',
        '  <body>',
        `    <h1>${e(t('readme.title'))}</h1>`,
        `    <p>${e(t('readme.intro'))}</p>`,
        `    <p>${e(t('readme.made', { date: made }))}</p>`,
        `    <p>${e(t('readme.format'))}</p>`,
        `    <h2>${e(t('readme.accountHeading'))}</h2>`,
        `    <p><code>account.json</code>: ${e(t('readme.account'))}</p>`,
        `    <h2>${e(t('readme.sectionsHeading'))}</h2>`,
        `    <p>${e(t('readme.teams'))}</p>`,
        '    <ul>',
        items,
        '    </ul>',
        ...(hasFiles
            ? [`    <h2>${e(t('readme.filesHeading'))}</h2>`, `    <p><code>files/</code>: ${e(t('readme.files'))}</p>`]
            : []),
        '  </body>',
        '</html>',
        '',
    ].join('\n')
}
