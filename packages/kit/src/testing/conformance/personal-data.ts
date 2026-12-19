import { Kysely, type QueryExecutorProvider, type RawBuilder, sql } from 'kysely'
import type { AppContext } from '../../core/app-context'
import { expect } from 'vitest'
import { openPglite, PGliteDialect } from '../../adapters/fake/pglite-dialect'
import type {
    AnyAppPersonalData,
    PersonalDataExportContribution,
    PersonalDataHookContext,
    PersonEraseAction,
    PersonMatch,
} from '../../core/personal-data'
import { family } from '../../db/family'
import { familySuite } from '../../db/family-suite'
import {
    personEraserName,
    personEraserSpecProblems,
    personEraserSql,
    type PersonEraserSpec,
} from '../../db/person-eraser'
import type { PersonalDataRequest } from '../../db/personal-data'
import type { DB } from '../../db/schema'
import type { Account, Membership } from '../../ports/auth'
import type { DbPort } from '../../ports/db'
import type { StoragePort } from '../../ports/storage'
import type { SeedPerson } from '../../seed/contracts'
import { type ErasedAccount, expectPersonErased, personFinder, textColumns } from '../person-erased'
import type { CheckImpl } from './types'

/**
 * `personal-data`: the app's personal-data inventory (`src/app-config/personal-data.ts`, ADR-0016) against the app's
 * own migrations and seed. It has two parts.
 *
 * STATIC. Every table the app's migrations create must be classified: listed in the inventory's `tables`, declared as
 * holding no personal data (`noPersonalData`), or left to the app's `erase` hook (`covers`). A new table that nobody
 * classified fails the build. This part needs no data: it reads a migrated database's catalog (the app's tables are
 * those its migrations add after the framework's), each entry's columns, and what `app_user` may do to them. An entry
 * that says `eraser: 'generated'` must match the function its migration generated: the check writes the function the
 * entry's spec would generate, under another name, and compares the two definitions as Postgres prints them.
 *
 * DYNAMIC. On a throwaway in-memory database, it proves the inventory actually works. To do that it needs a person with
 * rows in the app's tables, and the only data such a database has is the app's seed world (its sample people and
 * records). So it erases sample people IN THAT THROWAWAY DATABASE. Nothing real is ever touched.
 *
 * How: the database is migrated and seeded once (the framework's seeder and the app's `appSeedRows`, as `pnpm dev`
 * seeds its world), dumped, and each seed person is erased on a FRESH COPY of it (pglite loads a dump in well under a
 * second), so every erasure starts from the seed. Through the real request service (`@sssb/kit/server-lib/personal-data`):
 * `requestErasure` as an operator, then `runPersonalDataRequest` with its clock moved past the hold, the first pass, the
 * settle pass and any backoff, until the request is `done`. The auth port is a stand-in built from the seed (it finds
 * each seed person in their tenant, and deletes nobody real); storage is an in-memory one holding what the seeder put.
 * Then, per person:
 *
 * - the request ended `done`;
 * - `expectPersonErased` (../person-erased.ts) finds neither their id nor any of their addresses in any text or json
 *   column of their tenant, the framework's tables and the app's, in every schema;
 * - no stored object's key holds their id or one of their addresses, and every object whose key was, before the
 *   erasure, the whole value of a text column of a row that named them and that the erasure deleted, is gone;
 * - every row of another tenant is exactly as it was, whatever it names;
 * - every row that did not name them is exactly as it was, in every table of every tenant; a row that did changed only
 *   as the inventory says (an entry's `erase` columns, to the value its action writes, a match column only where it
 *   named them, rows deleted only for `rows: 'delete'`; for a table in `covers`, only columns that named them, or the
 *   row deleted) or as the framework's eraser says (`sssb_erase_person`, migration 0023), and never lost another
 *   person's id or address that a changed column also held (a ticket created by one and assigned to the other loses
 *   only the erased person).
 *
 * EXPORT. Each seed person's copy of their data is made too, on a fresh copy of its own (an export leaves a request, its
 * events and a stored copy behind, which an erasure would then expire, so the erasure tests never start from it):
 * `requestExport` as an operator, the run until the export is `done`, and the stored zip read back (`exportOne`). The
 * copy holds each inventory table's rows that name them in its entry's section, exactly those, with only its
 * `export.columns`; for each `covers` table that names them, export hook output carrying one of those rows' ids, and
 * for every `covers` table none carrying the id of a row that does not name them; no other seed person's identifiers
 * in an inventory or hook section's row that does not name them (and none at all, anywhere, of another tenant's);
 * `account.json`; and never the framework's name.
 */

/** The operator the check erases as. Not a seed person: the service takes an already-authorized actor. */
const OPERATOR = 'sssb-conformance-operator'

/** How many runs an erasure gets before the check gives up on it reaching `done`. */
const MAX_RUNS = 12

/** Where the app keeps its inventory, for the messages. */
const HOME = 'src/app-config/personal-data.ts'

const SELF_ERASE = ['immediate', 'request', 'none']
const NOTIFY = ['team-admins', 'operators', 'none']
const TEXT_TYPES = new Set(['text', 'character varying', 'character', 'citext'])
const REPLACEMENT = /^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** How long a replacement is: `erased:` and a uuid. */
const REPLACEMENT_LENGTH = 'erased:'.length + 36

/**
 * What `sssb_erase_person` (migration 0023, replaced by 0024, 0028, 0039, 0040 and 0043) may do to a framework row that names the person,
 * beyond replacing what named them: delete it (their own notifications, preferences, directory rows, personal tokens, command-line login codes and device logins), or blank more
 * of it (the words of mail they sent).
 */
const FRAMEWORK_ERASURE: Readonly<Record<string, { deletes?: true; blanks?: readonly string[] }>> = {
    notifications: { deletes: true },
    notification_prefs: { deletes: true },
    people_directory: { deletes: true },
    personal_tokens: { deletes: true },
    cli_login_codes: { deletes: true },
    device_logins: { deletes: true },
    inbound_emails: { blanks: ['subject', 'body_text', 'body_html', 'error'] },
}

/** An inventory entry as the eraser spec it is, and whether its migration generated its eraser. */
interface Entry {
    spec: PersonEraserSpec
    generated: boolean
    exportColumns: readonly string[] | null
    exportSection: unknown
}

function entryOf(entry: AnyAppPersonalData['tables'][number]): Entry {
    const loose = entry as unknown as {
        table: string
        match?: Record<string, PersonMatch>
        erase?: Record<string, PersonEraseAction>
        rows: 'keep' | 'delete'
        eraser?: string
        export: { section: unknown; columns: readonly string[] } | null
    }
    // As written: an `erase` beside `rows: 'delete'` is a fault `personEraserSpecProblems` names, so it is kept for that.
    const spec = {
        table: loose.table,
        match: { ...loose.match },
        ...(loose.erase !== undefined && { erase: { ...loose.erase } }),
        rows: loose.rows,
    } as PersonEraserSpec
    return {
        spec,
        generated: loose.eraser === 'generated',
        exportColumns: loose.export === null || loose.export === undefined ? null : [...(loose.export.columns ?? [])],
        exportSection: loose.export?.section,
    }
}

interface ColumnInfo {
    dataType: string
    nullable: boolean
    maxLength: number | null
}

/** What the migrated, seeded database told the static tests, and the dump the dynamic ones copy. */
interface Prepared {
    inventory: AnyAppPersonalData
    /** The tables in `public` the app's migrations create (those not there after the framework's alone). */
    appTables: string[]
    frameworkTables: Set<string>
    columns: Map<string, Map<string, ColumnInfo>>
    grantProblems: string[]
    /** Each generated eraser that is not the one its entry's spec would generate. */
    eraserProblems: string[]
    dump: Blob | File
    /** Objects the seeder stored, copied into each erasure's own storage. */
    stored: Map<string, { body: Uint8Array; contentType: string }>
    people: readonly SeedPerson[]
    tenants: Map<string, { id: string; orgId: string | null }>
}

const pglite = (dump?: Blob | File) => {
    const client = openPglite(undefined, dump === undefined ? {} : { loadDataDir: dump })
    const dialect = new PGliteDialect(client)
    return { client, dialect, db: new Kysely<DB>({ dialect }) }
}

/** The tables in `public`. */
async function publicTables(db: QueryExecutorProvider): Promise<string[]> {
    const { rows } = await sql<{ table: string }>`
        SELECT c.relname AS table FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1
    `.execute(db)
    return rows.map((row) => row.table)
}

async function columnsOf(db: QueryExecutorProvider): Promise<Map<string, Map<string, ColumnInfo>>> {
    const { rows } = await sql<{
        table_name: string
        column_name: string
        data_type: string
        udt_name: string
        is_nullable: string
        character_maximum_length: number | string | null
    }>`
        SELECT table_name, column_name, data_type, udt_name, is_nullable, character_maximum_length
        FROM information_schema.columns WHERE table_schema = 'public'
    `.execute(db)
    const tables = new Map<string, Map<string, ColumnInfo>>()
    for (const row of rows) {
        const columns = tables.get(row.table_name) ?? new Map<string, ColumnInfo>()
        columns.set(row.column_name, {
            // citext is a USER-DEFINED type to information_schema: its udt_name says what it is.
            dataType: row.data_type === 'USER-DEFINED' ? row.udt_name : row.data_type,
            nullable: row.is_nullable === 'YES',
            maxLength: row.character_maximum_length === null ? null : Number(row.character_maximum_length),
        })
        tables.set(row.table_name, columns)
    }
    return tables
}

/** What `app_user` lacks for each entry to be carried out. */
async function grantProblemsOf(
    db: QueryExecutorProvider,
    entries: readonly Entry[],
    columns: Map<string, Map<string, ColumnInfo>>,
): Promise<string[]> {
    const problems: string[] = []
    const may = async (query: RawBuilder<{ ok: boolean }>) => (await query.execute(db)).rows[0]?.ok === true
    for (const { spec, generated } of entries) {
        const own = columns.get(spec.table)
        if (!own) continue // not a table: the classification test names it
        const qualified = `public.${spec.table}`
        if (generated) {
            const name = personEraserName(spec.table)
            const { rows } = await sql<{ oid: number }>`
                SELECT p.oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname = ${name}
            `.execute(db)
            if (rows.length === 0) {
                problems.push(
                    `\`${spec.table}\` says eraser: 'generated', but there is no function public.${name}: its migration ` +
                        'must run createPersonEraser (@sssb/kit/db/person-eraser) with the same spec',
                )
            }
            for (const row of rows) {
                if (
                    !(await may(
                        sql<{
                            ok: boolean
                        }>`SELECT pg_catalog.has_function_privilege('app_user', ${row.oid}::oid, 'EXECUTE') AS ok`,
                    ))
                ) {
                    problems.push(`app_user may not EXECUTE public.${name}, the eraser \`${spec.table}\` names`)
                }
            }
            continue
        }
        // The statement reads the match columns and tenant_id to find the rows, as app_user.
        for (const column of ['tenant_id', ...Object.keys(spec.match)]) {
            if (!own.has(column)) continue
            if (
                !(await may(
                    sql<{
                        ok: boolean
                    }>`SELECT pg_catalog.has_column_privilege('app_user', ${qualified}, ${column}, 'SELECT') AS ok`,
                ))
            ) {
                problems.push(`app_user may not SELECT \`${spec.table}.${column}\`, which finds the person's rows`)
            }
        }
        if (spec.rows === 'delete') {
            if (
                !(await may(
                    sql<{
                        ok: boolean
                    }>`SELECT pg_catalog.has_table_privilege('app_user', ${qualified}, 'DELETE') AS ok`,
                ))
            ) {
                problems.push(
                    `app_user may not DELETE from \`${spec.table}\` (rows: 'delete'): grant it, or generate the ` +
                        "table's eraser with createPersonEraser and say eraser: 'generated'",
                )
            }
            continue
        }
        for (const column of Object.keys(spec.erase ?? {})) {
            if (!own.has(column)) continue
            if (
                !(await may(
                    sql<{
                        ok: boolean
                    }>`SELECT pg_catalog.has_column_privilege('app_user', ${qualified}, ${column}, 'UPDATE') AS ok`,
                ))
            ) {
                problems.push(
                    `app_user may not UPDATE \`${spec.table}.${column}\`, which the entry erases: grant it, or generate ` +
                        "the table's eraser with createPersonEraser and say eraser: 'generated'",
                )
            }
        }
    }
    return problems
}

/** The name the check writes an entry's would-be eraser under, beside the one the app's migration wrote. */
const CANDIDATE = 'sssb_conformance_eraser_candidate'

/** `public.<name>`'s definitions, as Postgres prints them (`pg_get_functiondef`), in a stable order. */
async function definitionsOf(db: QueryExecutorProvider, name: string): Promise<string[]> {
    const { rows } = await sql<{ definition: string }>`
        SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ${name} ORDER BY p.oid
    `.execute(db)
    return rows.map((row) => row.definition)
}

/**
 * Each `eraser: 'generated'` entry whose generated function is not the one its spec would generate (its migration ran
 * `createPersonEraser` with another spec, or wrote its own). The check writes the entry's function under
 * {@link CANDIDATE}, from the very text `createPersonEraser` runs (`personEraserSql`), and compares the two as
 * `pg_get_functiondef` prints them: printed from the catalog by the same server, two functions made from the same text
 * differ only in their name, which is put back before comparing. The candidate is dropped again.
 */
async function generatedEraserProblems(db: QueryExecutorProvider, entries: readonly Entry[]): Promise<string[]> {
    const problems: string[] = []
    for (const { spec, generated } of entries) {
        // A spec with faults cannot be generated: the spec test names them. A missing function: the grants test.
        if (!generated || personEraserSpecProblems(spec).length > 0) continue
        const name = personEraserName(spec.table)
        const live = await definitionsOf(db, name)
        if (live.length !== 1) continue
        const header = `public."${name}"(`
        await sql.raw(personEraserSql(spec).replace(header, `public."${CANDIDATE}"(`)).execute(db)
        try {
            const [candidate] = await definitionsOf(db, CANDIDATE)
            if (candidate?.replaceAll(CANDIDATE, name) !== live[0]) {
                problems.push(
                    `\`${spec.table}\`: public.${name} is not the eraser the entry's spec generates: its migration must run ` +
                        'createPersonEraser with the very spec the entry gives (the same columns and actions, in the same ' +
                        'order); spread the spec the migration exports into the entry',
                )
            }
        } finally {
            await sql.raw(`DROP FUNCTION IF EXISTS public."${CANDIDATE}"(text, text[], text, text)`).execute(db)
        }
    }
    return problems
}

/** An in-memory storage port: what the seeder stores, and what an erase hook deletes. */
function memoryStorage(objects: Map<string, { body: Uint8Array; contentType: string }>): StoragePort {
    const unavailable = () => Promise.reject(new Error('the personal-data check stores objects in memory only'))
    return {
        async put(key, body, contentType) {
            objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
        },
        async get(key) {
            return objects.get(key) ?? null
        },
        getSignedDownloadUrl: unavailable,
        createUploadTarget: unavailable,
        async list(prefix) {
            return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
        },
        async delete(keys) {
            for (const key of keys) objects.delete(key)
        },
        async copy(from, to) {
            const object = objects.get(from)
            if (object) objects.set(to, object)
        },
        async head(key) {
            const object = objects.get(key)
            return object
                ? {
                      size: object.body.byteLength,
                      contentType: object.contentType,
                      etag: `"${key}"`,
                      lastModified: new Date(0),
                  }
                : null
        },
    }
}

/**
 * The auth port's personal-data methods over the seed's people: each found in their own tenant only, by id or by
 * address; removing them from orgs and revoking invitations touches nothing (the seed is static); a deleted account is
 * found no more.
 */
function seedAuth(people: readonly SeedPerson[]) {
    const deleted = new Set<string>()
    const live = (tenantSlug: string) =>
        people.filter((person) => person.tenantSlug === tenantSlug && !deleted.has(person.id))
    const account = (person: SeedPerson): Account => ({ id: person.id, name: person.name, emails: [person.email] })
    return {
        async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
            const found = live(tenantSlug).find((person) =>
                'id' in lookup ? person.id === lookup.id : person.email.toLowerCase() === lookup.email.toLowerCase(),
            )
            return found ? account(found) : null
        },
        async revokeInvites() {
            return 0
        },
        async removeFromOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]) {
            const person = live(tenantSlug).find((p) => p.id === userId)
            return person ? person.memberships.filter((m) => orgSlugs.includes(m.orgSlug)).length : 0
        },
        async memberOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]) {
            const person = live(tenantSlug).find((p) => p.id === userId)
            return person ? orgSlugs.filter((slug) => person.memberships.some((m) => m.orgSlug === slug)) : []
        },
        async deleteAccount(tenantSlug: string, userId: string) {
            if (!live(tenantSlug).some((p) => p.id === userId)) return 'absent' as const
            deleted.add(userId)
            return 'deleted' as const
        },
        async listMembers(orgSlug: string): Promise<Membership[]> {
            return people
                .filter((person) => !deleted.has(person.id))
                .flatMap((person) =>
                    person.memberships
                        .filter((m) => m.orgSlug === orgSlug)
                        .map((m) => ({
                            id: person.id,
                            name: person.name,
                            email: person.email,
                            role: m.role,
                            status: 'active' as const,
                        })),
                )
        },
    }
}

/**
 * The db port over a pglite: `withTenant` switches to `app_user`, so the grants and policies hold as in production. A
 * transaction asked for inside one (an app hook's nested `withTenant`, or a `getDb()` read) is refused with the simulated
 * database's own message, rather than waiting on the one connection forever (safeinsights/sssb#685).
 */
function portOver(db: Kysely<DB>, dialect: PGliteDialect): DbPort {
    return {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) =>
            family.runWithTenant(db, tenantId, (trx) => dialect.insideTransaction(() => fn(trx))),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
}

async function prepare(): Promise<Prepared> {
    const { migrateRegistryToLatest } = await familySuite.migrator()
    const { frameworkMigrations, migrations } = await familySuite.migrations()
    const { personalData } = await import('@sssb/app-config/personal-data')
    const seed = await import('@sssb/app-config/seed')
    const { seedDb, seedPeopleDirectory } = await import('../../db/seed')
    const { client, db } = pglite()
    try {
        await migrateRegistryToLatest(db, frameworkMigrations)
        const frameworkTables = new Set(await publicTables(db))
        await migrateRegistryToLatest(db, migrations)
        const appTables = (await publicTables(db)).filter((table) => !frameworkTables.has(table))
        const columns = await columnsOf(db)
        const entries = personalData.tables.map(entryOf)
        const grantProblems = await grantProblemsOf(db, entries, columns)
        const eraserProblems = await generatedEraserProblems(db, entries)

        const stored = new Map<string, { body: Uint8Array; contentType: string }>()
        await seedDb(db, { storage: memoryStorage(stored), email: { send: () => Promise.resolve() } })
        // Every seed person in their teams' directory, so each erasure below deletes rows there too.
        await seedPeopleDirectory(db)
        const tenants = new Map<string, { id: string; orgId: string | null }>()
        const orgs = await db.selectFrom('organizations').select(['tenant_id', 'id', 'slug']).orderBy('slug').execute()
        for (const tenant of await db.selectFrom('tenants').select(['id', 'slug']).execute()) {
            tenants.set(tenant.slug, {
                id: tenant.id,
                orgId: orgs.find((org) => org.tenant_id === tenant.id)?.id ?? null,
            })
        }
        const dump = await client.dumpDataDir('none')
        return {
            inventory: personalData,
            appTables,
            frameworkTables,
            columns,
            grantProblems,
            eraserProblems,
            dump,
            stored,
            people: seed.people,
            tenants,
        }
    } finally {
        await db.destroy()
        await client.close()
    }
}

/** One table's rows, by key: the primary key's values where it has one, else the row itself (counted). */
interface TableRows {
    schema: string
    table: string
    textColumns: readonly string[]
    rows: Map<string, Record<string, unknown>>
}

async function snapshot(db: Kysely<DB>): Promise<Map<string, TableRows>> {
    const { rows: tables } = await sql<{ schema: string; table: string; key: string[] | null }>`
        SELECT n.nspname AS schema, c.relname AS table,
               (SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_catalog.pg_index i
                JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
                WHERE i.indrelid = c.oid AND i.indisprimary) AS key
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname !~ '^pg_(toast|temp)'
        ORDER BY 1, 2
    `.execute(db)
    const text = new Map<string, string[]>()
    for (const column of await textColumns(db)) {
        const name = `${column.schema}.${column.table}`
        text.set(name, [...(text.get(name) ?? []), column.column])
    }
    const result = new Map<string, TableRows>()
    for (const { schema, table, key } of tables) {
        const { rows } = await sql<{ row: Record<string, unknown> }>`
            SELECT pg_catalog.to_jsonb(t) AS row FROM ${sql.id(schema, table)} AS t
        `.execute(db)
        const byKey = new Map<string, Record<string, unknown>>()
        for (const { row } of rows) {
            const id = key ? JSON.stringify(key.map((column) => row[column])) : JSON.stringify(row)
            let unique = id
            for (let n = 2; byKey.has(unique); n += 1) unique = `${id}#${n}`
            byKey.set(unique, row)
        }
        const name = `${schema}.${table}`
        result.set(name, { schema, table, textColumns: text.get(name) ?? [], rows: byKey })
    }
    return result
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''))
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** How a table may change for a person who is erased. */
type Rule =
    | { kind: 'inventory'; entry: Entry }
    | { kind: 'covers' }
    | { kind: 'framework'; deletes: boolean; blanks: readonly string[] }
    | { kind: 'none' }

function ruleFor(prepared: Prepared, schema: string, table: string): Rule {
    if (schema !== 'public') return { kind: 'none' }
    const entry = prepared.inventory.tables.map(entryOf).find((candidate) => candidate.spec.table === table)
    if (entry && prepared.appTables.includes(table)) return { kind: 'inventory', entry }
    const covers: readonly string[] = prepared.inventory.covers
    if (covers.includes(table) && prepared.appTables.includes(table)) return { kind: 'covers' }
    if (prepared.frameworkTables.has(table)) {
        const known = FRAMEWORK_ERASURE[table]
        return { kind: 'framework', deletes: known?.deletes === true, blanks: known?.blanks ?? [] }
    }
    return { kind: 'none' }
}

/** Whether a match column's value names the person, as the executor and the generated erasers decide it. */
function matchNames(value: unknown, how: PersonMatch, account: ErasedAccount): boolean {
    if (typeof value !== 'string') return false
    if (how === 'id') return value === account.id
    return account.emails.some((email) => email.toLowerCase() === value.toLowerCase())
}

/** What an `erase` action writes, to compare a changed column with. */
function written(action: PersonEraseAction, value: unknown, pseudonym: string | null): boolean {
    switch (action) {
        case 'pseudonym':
            return pseudonym !== null && value === pseudonym
        case 'unlinked':
            return typeof value === 'string' && REPLACEMENT.test(value) && value !== pseudonym
        case 'blank':
            return value === ''
        case 'null':
            return value === null
    }
}

/**
 * What changed that should not have, between `before` and `after` an erasure of `account`: every row that did not name
 * them must be as it was; one that did may change only as its table's rule says.
 */
function unexpectedChanges(
    prepared: Prepared,
    before: Map<string, TableRows>,
    after: Map<string, TableRows>,
    tenantId: string,
    account: ErasedAccount,
    others: readonly ErasedAccount[],
    pseudonym: string | null,
): string[] {
    const problems: string[] = []
    const holds = personFinder(account)
    const othersFinders = others.map((other) => ({ id: other.id, find: personFinder(other) }))
    for (const [name, table] of before) {
        const later = after.get(name)?.rows ?? new Map<string, Record<string, unknown>>()
        const rule = ruleFor(prepared, table.schema, table.table)
        for (const [key, row] of table.rows) {
            const where = `${name} row ${key}`
            const now = later.get(key)
            // Another tenant's row is never the erasure's business, whatever it names.
            if (typeof row['tenant_id'] === 'string' && row['tenant_id'] !== tenantId) {
                if (!now) problems.push(`${where} is another tenant's, and was deleted`)
                else if (!same(row, now)) {
                    const changed = Object.keys(row).filter((column) => !same(row[column], now[column]))
                    problems.push(`${where} is another tenant's, and its ${changed.join(', ')} changed`)
                }
                continue
            }
            const named = table.textColumns.some((column) => holds(asText(row[column])).length > 0)
            if (!named) {
                if (!now) problems.push(`${where} named someone else (or nobody), and was deleted`)
                else if (!same(row, now)) {
                    const changed = Object.keys(row).filter((column) => !same(row[column], now[column]))
                    problems.push(`${where} named someone else (or nobody), and its ${changed.join(', ')} changed`)
                }
                continue
            }
            if (!now) {
                const deletes =
                    (rule.kind === 'inventory' &&
                        rule.entry.spec.rows === 'delete' &&
                        Object.entries(rule.entry.spec.match).some(([column, how]) =>
                            matchNames(row[column], how, account),
                        )) ||
                    rule.kind === 'covers' ||
                    (rule.kind === 'framework' && rule.deletes)
                if (!deletes)
                    problems.push(`${where} named the person, and was deleted, which ${describe(rule)} does not`)
                continue
            }
            for (const column of Object.keys(row)) {
                if (same(row[column], now[column])) continue
                const what = `${where}: ${column}`
                const heldThem = holds(asText(row[column])).length > 0
                if (rule.kind === 'inventory') {
                    const { spec } = rule.entry
                    const action = spec.rows === 'keep' ? spec.erase[column] : undefined
                    const how = spec.match[column]
                    if (action === undefined) {
                        problems.push(`${what} changed, which the inventory's \`${spec.table}\` entry does not erase`)
                    } else if (how !== undefined && !matchNames(row[column], how, account)) {
                        problems.push(`${what} named someone else, and changed`)
                    } else if (!written(action, now[column], pseudonym)) {
                        problems.push(`${what} became ${JSON.stringify(now[column])}, not what '${action}' writes`)
                    }
                    // The entry replaces the whole value, as its action says: what else it held goes with it.
                    continue
                } else if (rule.kind === 'framework' && rule.blanks.includes(column)) {
                    continue
                } else if (rule.kind === 'none') {
                    problems.push(`${what} changed, in a table erasure does not write`)
                    continue
                } else if (!heldThem) {
                    problems.push(`${what} did not name the person, and changed`)
                    continue
                }
                // A column that named the person may lose them, never anyone else it named.
                for (const other of othersFinders) {
                    const lost = other
                        .find(asText(row[column]))
                        .filter((value) => !other.find(asText(now[column])).includes(value))
                    if (lost.length > 0) {
                        problems.push(`${what} also named ${other.id} (${lost.join(', ')}), and lost them`)
                    }
                }
            }
        }
    }
    return problems
}

function describe(rule: Rule): string {
    switch (rule.kind) {
        case 'inventory':
            return `the inventory's \`${rule.entry.spec.table}\` entry (rows: '${rule.entry.spec.rows}')`
        case 'covers':
            return 'the erase hook'
        case 'framework':
            return "the framework's eraser"
        case 'none':
            return 'an unclassified table'
    }
}

/**
 * What an erasure left in storage: an object whose key holds the person's id or one of their addresses, and an object
 * whose key was the whole value of a text column of a row that named them and that the erasure deleted (the file of an
 * attachment the erasure removed, say).
 */
function storageLeft(
    stored: ReadonlyMap<string, unknown>,
    left: ReadonlyMap<string, unknown>,
    before: Map<string, TableRows>,
    after: Map<string, TableRows>,
    account: ErasedAccount,
): string[] {
    const problems: string[] = []
    const holds = personFinder(account)
    for (const key of left.keys()) {
        const found = holds(key)
        if (found.length > 0) problems.push(`the stored object \`${key}\` is named by their ${found.join(', ')}`)
    }
    for (const [name, table] of before) {
        const later = after.get(name)?.rows
        for (const [key, row] of table.rows) {
            if (later?.has(key) || !table.textColumns.some((column) => holds(asText(row[column])).length > 0)) continue
            for (const column of table.textColumns) {
                const value = row[column]
                if (typeof value === 'string' && stored.has(value) && left.has(value)) {
                    problems.push(
                        `${name} row ${key} was deleted, but the object its ${column} names, \`${value}\`, is still stored`,
                    )
                }
            }
        }
    }
    return problems
}

/** One seed person's erasure, as the dynamic tests read it. */
interface Erasure {
    person: string
    /** Each run's outcome, in order; the request's last state. */
    runs: string[]
    state: string | null
    error: string | null
    /**
     * What the app's `precheck` or `erase` hook last threw, if it did: the run keeps only the step's code, and the message
     * is what says why (a nested transaction's refusal, say).
     */
    hookError: string | null
    traces: string | null
    /** What the erasure left in storage (`storageLeft`). */
    storage: string[]
    changes: string[]
}

/** `inventory`, with its `precheck` and `erase` hooks recording what they throw in `erasure.hookError`, then rethrowing. */
function recordingHooks(inventory: AnyAppPersonalData, erasure: Erasure): AnyAppPersonalData {
    const recorded =
        <T>(name: string, hook: (context: PersonalDataHookContext) => Promise<T>) =>
        async (context: PersonalDataHookContext): Promise<T> => {
            try {
                // Called on the inventory, as the run calls it: a hook written as a method keeps its `this`.
                return await hook.call(inventory, context)
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                erasure.hookError = `the ${name} hook threw: ${message.replace(/\s+/g, ' ').slice(0, 400)}`
                throw error
            }
        }
    return {
        ...inventory,
        ...(inventory.precheck && { precheck: recorded('precheck', inventory.precheck) }),
        ...(inventory.erase && { erase: recorded('erase', inventory.erase) }),
    }
}

async function eraseOne(prepared: Prepared, person: SeedPerson, app: AppContextSource): Promise<Erasure> {
    const { requestErasure, runPersonalDataRequest } = await import('../../server-lib/personal-data')
    const { getPersonalDataRequest } = await import('../../db/personal-data')
    const erasure: Erasure = {
        person: person.id,
        runs: [],
        state: null,
        error: null,
        hookError: null,
        traces: null,
        storage: [],
        changes: [],
    }
    const tenant = prepared.tenants.get(person.tenantSlug)
    if (!tenant || tenant.orgId === null) {
        erasure.error = `the seed put no tenant \`${person.tenantSlug}\` with an org in the database`
        return erasure
    }
    const account: ErasedAccount = { id: person.id, emails: [person.email] }
    const others = prepared.people
        .filter((other) => other.id !== person.id)
        .map((other) => ({ id: other.id, emails: [other.email] }))
    const { client, db, dialect } = pglite(prepared.dump)
    try {
        const before = await snapshot(db)
        const port = portOver(db, dialect)
        // This erasure's own store, kept to see what the erasure left in it.
        const store = new Map(prepared.stored)
        // Nobody is notified: the check is about what the erasure leaves, not who hears of it.
        const deps = {
            auth: seedAuth(prepared.people),
            storage: memoryStorage(store),
            notify: null,
            erasureLog: null,
            inventory: recordingHooks(prepared.inventory, erasure),
            ...app,
        }
        let now = new Date()
        let pseudonym: string | null = null
        try {
            const { request } = await requestErasure(
                { ...deps, db: port },
                {
                    tenantId: tenant.id,
                    orgId: tenant.orgId,
                    actor: { userId: OPERATOR },
                    by: 'operator',
                    subjectUserId: person.id,
                    now,
                },
            )
            pseudonym = request.pseudonym
            let current = request
            for (let run = 0; run < MAX_RUNS && current.state !== 'done'; run += 1) {
                // The clock moves to the request's next run (the hold's end, the settle pass, a backoff), never waits.
                const next = current.state === 'held' ? current.holdUntil : current.nextRunAt
                now = new Date(Math.max(now.getTime(), next === null ? 0 : Date.parse(next)) + 1)
                const outcome = await runPersonalDataRequest(port, tenant.id, request.id, deps, now)
                erasure.runs.push('code' in outcome ? `${outcome.outcome} (${outcome.code})` : outcome.outcome)
                const read = await getPersonalDataRequest(port, tenant.id, request.id)
                if (!read) break
                current = read
            }
            erasure.state = current.state
        } catch (error) {
            erasure.error = error instanceof Error ? error.message : String(error)
            return erasure
        }
        try {
            await expectPersonErased(db, tenant.id, account)
        } catch (error) {
            erasure.traces = error instanceof Error ? error.message : String(error)
        }
        const after = await snapshot(db)
        erasure.storage = storageLeft(prepared.stored, store, before, after, account)
        erasure.changes = unexpectedChanges(prepared, before, after, tenant.id, account, others, pseudonym)
        return erasure
    } finally {
        await db.destroy()
        await client.close()
    }
}

/** What the copy must never hold: the framework's name, in a file's name or its contents. */
const FRAMEWORK_NAME = /sssb/i

/** One section file of a copy: rows filed by team, and the rest (`personal-data-archive.ts`'s `sectionFile`). */
interface SectionFile {
    teams?: { rows?: unknown[] }[]
    rows?: unknown[]
}

/** Every row a section file holds, its teams' and the rest. */
function sectionRows(file: SectionFile): Record<string, unknown>[] {
    return [...(file.teams ?? []).flatMap((team) => team.rows ?? []), ...(file.rows ?? [])].filter(
        (row): row is Record<string, unknown> => typeof row === 'object' && row !== null && !Array.isArray(row),
    )
}

/** Every row of `public.<table>`, every tenant's, its values as the driver reads them (as the export's reader does). */
async function rowsOf(db: Kysely<DB>, table: string): Promise<Record<string, unknown>[]> {
    const { rows } = await sql<Record<string, unknown>>`SELECT * FROM ${sql.id('public', table)}`.execute(db)
    return rows
}

/**
 * A value as the copy writes it (`personal-data-archive.ts`'s `plain`): an instant as an ISO-8601 string, bytes as
 * base64, a bigint as its digits; and an object's keys in order, so two equal values compare equal as text.
 */
function plainValue(value: unknown): unknown {
    if (value === null || value === undefined) return null
    if (typeof value === 'bigint') return value.toString()
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64')
    if (Array.isArray(value)) return value.map(plainValue)
    if (typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .filter(([, item]) => item !== undefined)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([key, item]) => [key, plainValue(item)]),
        )
    }
    return value
}

/** A row projected to `columns`, as text: what a multiset of rows is counted by. */
const projected = (row: Record<string, unknown>, columns: readonly string[]): string =>
    JSON.stringify(columns.map((column) => plainValue(row[column])))

/** How many of each value `items` holds. */
function tally(items: readonly string[]): Map<string, number> {
    const counts = new Map<string, number>()
    for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
    return counts
}

/** What `a` holds more of than `b`, each as many times as the difference. */
function surplus(a: Map<string, number>, b: Map<string, number>): string[] {
    return [...a].flatMap(([item, count]) => Array<string>(Math.max(0, count - (b.get(item) ?? 0))).fill(item))
}

/** Whether a file's path holds `id` as one of its segments' words (`attachments/<id>/name.pdf`). */
const pathHolds = (path: string, id: string): boolean => path.split(/[^A-Za-z0-9_-]+/).includes(id)

/** Whether two column lists hold the same names, in any order. */
const sameColumns = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && b.every((column) => a.includes(column))
/** Whether a row's keys are exactly `columns`. */
const sameKeys = (row: Record<string, unknown>, columns: readonly string[]): boolean =>
    sameColumns(Object.keys(row), columns)

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
/** `n rows name` / `1 row names`. */
const rowsName = (count: number) => `${plural(count, 'row')} ${count === 1 ? 'names' : 'name'}`
/** Runs for a message, a repeated outcome once with its count: `failed (export.read) ×12`. */
function runsLine(runs: readonly string[]): string {
    const groups: { run: string; count: number }[] = []
    for (const run of runs) {
        const last = groups.at(-1)
        if (last?.run === run) last.count += 1
        else groups.push({ run, count: 1 })
    }
    return groups.map(({ run, count }) => (count === 1 ? run : `${run} ×${count}`)).join(', ')
}
/** Ids for a message: the first few, and how many more. */
const someIds = (ids: readonly string[]) =>
    ids.length <= 5 ? ids.join(', ') : `${ids.slice(0, 5).join(', ')} and ${ids.length - 5} more`

/**
 * One seed person's copy of their data, made on a FRESH copy of the seeded database before anything is erased (the
 * export leaves an export request, its events and a stored copy behind, which an erasure then expires; the erasure
 * tests start from an untouched copy of their own). Returns every way the copy falls short:
 *
 * - each inventory table's rows that name the person (a `match` column naming them, as the executor decides it: an id
 *   exactly, an address ignoring case, in their tenant) are in their entry's section, exactly those (matched by the
 *   exported `id` where the entry exports one, else compared row by row, as a multiset, on `export.columns`), each with
 *   the entry's `export.columns` as its only keys; no row of the table that does not name them is;
 * - for each `covers` table holding their id or one of their addresses (the catalog scan), the export hook's output
 *   carries an identifier of one of the rows that name them (a section row with that row's `id`, or a file whose path
 *   holds it); for every `covers` table, it carries none of a row that does not; each of its sections and files is in
 *   the zip;
 * - no other seed person's id or address is anywhere in the copy if that person is of another tenant; of their own
 *   tenant, none is in a row of an inventory or hook section that does not name them (their own rows may name a
 *   colleague: an assignee, a reviewer);
 * - `account.json` is there, and no file's name or contents names the framework.
 */
async function exportOne(prepared: Prepared, person: SeedPerson, app: AppContextSource): Promise<string[]> {
    const { requestExport, runPersonalDataRequest } = await import('../../server-lib/personal-data')
    const { getPersonalDataRequest } = await import('../../db/personal-data')
    const { FRAMEWORK_EXPORT_SECTIONS } = await import('../../db/personal-data-export')
    const { strFromU8, unzipSync } = await import('fflate')
    const tenant = prepared.tenants.get(person.tenantSlug)
    if (!tenant || tenant.orgId === null)
        return [`the seed put no tenant \`${person.tenantSlug}\` with an org in the database`]
    const account: ErasedAccount = { id: person.id, emails: [person.email] }
    const holds = personFinder(account)
    const { client, db, dialect } = pglite(prepared.dump)
    try {
        // What names them, read before the export, as the owner (row-level security does not filter it).
        const entries = prepared.inventory.tables
            .map(entryOf)
            .filter((entry) => prepared.appTables.includes(entry.spec.table))
        const expected: { entry: Entry; ids: Set<string>; count: number; others: Set<string>; rows: string[] }[] = []
        for (const entry of entries) {
            const ids = new Set<string>()
            const others = new Set<string>()
            const rows: string[] = []
            let count = 0
            for (const row of await rowsOf(db, entry.spec.table)) {
                const names =
                    row['tenant_id'] === tenant.id &&
                    Object.entries(entry.spec.match).some(([column, how]) => matchNames(row[column], how, account))
                if (names) {
                    count += 1
                    rows.push(projected(row, entry.exportColumns ?? []))
                }
                if (row['id'] !== undefined && row['id'] !== null) (names ? ids : others).add(String(row['id']))
            }
            expected.push({ entry, ids, count, others, rows })
        }
        const text = await textColumns(db)
        // Each covers table, whether it names them, and the ids of its rows that do and of those that do not.
        const covered: { table: string; named: boolean; ids: Set<string>; others: Set<string> }[] = []
        for (const table of prepared.inventory.covers) {
            if (!prepared.appTables.includes(table)) continue
            const columns = text.filter((column) => column.schema === 'public' && column.table === table)
            const ids = new Set<string>()
            const others = new Set<string>()
            let named = false
            for (const row of await rowsOf(db, table)) {
                const names =
                    (row['tenant_id'] === undefined || row['tenant_id'] === tenant.id) &&
                    columns.some((column) => holds(asText(row[column.column])).length > 0)
                named ||= names
                if (row['id'] !== undefined && row['id'] !== null) (names ? ids : others).add(String(row['id']))
            }
            covered.push({ table, named, ids, others })
        }

        // The export, through the real service, as an operator; the hook's contribution seen on its way to the copy.
        const port = portOver(db, dialect)
        const store = new Map(prepared.stored)
        // What the hook handed the run, if it ran.
        const seen: { contribution: PersonalDataExportContribution | null } = { contribution: null }
        const hook = prepared.inventory.export
        const inventory: AnyAppPersonalData = {
            ...prepared.inventory,
            ...(hook && {
                export: async (context) => {
                    const made = await hook(context)
                    seen.contribution = made
                    return made
                },
            }),
        }
        const deps = {
            auth: seedAuth(prepared.people),
            storage: memoryStorage(store),
            notify: null,
            erasureLog: null,
            inventory,
            ...app,
        }
        let now = new Date()
        const runs: string[] = []
        let current: PersonalDataRequest
        try {
            ;({ request: current } = await requestExport(
                { ...deps, db: port },
                {
                    tenantId: tenant.id,
                    orgId: tenant.orgId,
                    actor: { userId: OPERATOR },
                    by: 'operator',
                    subjectUserId: person.id,
                    now,
                },
            ))
            for (let run = 0; run < MAX_RUNS && current.state !== 'done'; run += 1) {
                now = new Date(
                    Math.max(now.getTime(), current.nextRunAt === null ? 0 : Date.parse(current.nextRunAt)) + 1,
                )
                const outcome = await runPersonalDataRequest(port, tenant.id, current.id, deps, now)
                runs.push('code' in outcome ? `${outcome.outcome} (${outcome.code})` : outcome.outcome)
                const read = await getPersonalDataRequest(port, tenant.id, current.id)
                if (!read) break
                current = read
            }
        } catch (error) {
            return [`the export failed: ${error instanceof Error ? error.message : String(error)}`]
        }
        const stored = current.artifactKey === null ? undefined : store.get(current.artifactKey)
        if (current.state !== 'done' || !stored) {
            return [
                `the export ended ${current.state}${stored ? '' : ', with no stored copy'}` +
                    (runs.length > 0 ? ` (runs: ${runsLine(runs)})` : ''),
            ]
        }

        const files = unzipSync(stored.body)
        const problems: string[] = []
        const section = (name: string): Record<string, unknown>[] | null => {
            const file = files[`sections/${name}.json`]
            return file ? sectionRows(JSON.parse(strFromU8(file)) as SectionFile) : null
        }
        for (const { entry, ids, count, others } of expected) {
            const { table } = entry.spec
            const name = String(entry.exportSection)
            const columns = entry.exportColumns ?? []
            const where = `\`${table}\` → section \`${name}\``
            const rows = section(name)
            if (rows === null) {
                if (count > 0)
                    problems.push(`${where}: ${rowsName(count)} them, but the copy has no sections/${name}.json`)
                continue
            }
            if (columns.includes('id')) {
                const found = rows.filter((row) => ids.has(String(row['id'])))
                const got = new Set(found.map((row) => String(row['id'])))
                const missing = [...ids].filter((id) => !got.has(id))
                if (missing.length > 0 || found.length !== ids.size) {
                    problems.push(
                        `${where}: ${rowsName(ids.size)} them, the section holds ${found.length}` +
                            (missing.length > 0 ? ` (missing id ${someIds(missing)})` : ''),
                    )
                }
                const strangers = rows.filter((row) => others.has(String(row['id'])))
                if (strangers.length > 0) {
                    problems.push(
                        `${where}: the section holds ${plural(strangers.length, 'row')} of the table that ` +
                            `${strangers.length === 1 ? 'does' : 'do'} not name them (id ${someIds(strangers.map((row) => String(row['id'])))})`,
                    )
                }
                for (const row of found) {
                    if (!sameKeys(row, columns)) {
                        problems.push(
                            `${where}: row ${String(row['id'])} has the keys ${Object.keys(row).join(', ')}, not export.columns ` +
                                `(${columns.join(', ')})`,
                        )
                    }
                }
            } else {
                // No id to match by: the rows shaped as this entry's (and any other entry's of the section and shape),
                // compared value by value, as a multiset, with the rows that name them.
                const shaped = tally(rows.filter((row) => sameKeys(row, columns)).map((row) => projected(row, columns)))
                const owed = tally(
                    expected
                        .filter(
                            (other) =>
                                other.entry.exportSection === entry.exportSection &&
                                sameColumns(other.entry.exportColumns ?? [], columns),
                        )
                        .flatMap((other) => other.rows),
                )
                const missing = surplus(owed, shaped)
                const strange = surplus(shaped, owed)
                if (missing.length > 0 || strange.length > 0) {
                    problems.push(
                        `${where}: the rows with export.columns (${columns.join(', ')}) as their keys are not the ` +
                            `${rowsName(count)} them` +
                            (missing.length > 0 ? `; missing ${someIds(missing)}` : '') +
                            (strange.length > 0 ? `; not theirs ${someIds(strange)}` : ''),
                    )
                }
            }
        }
        const made = seen.contribution
        const hooked = Object.entries(made?.sections ?? {}).filter(([, rows]) => rows.length > 0)
        const added = made?.files ?? []
        const hookIds = new Set(
            hooked.flatMap(([, rows]) =>
                rows.flatMap((row) => (row['id'] === undefined || row['id'] === null ? [] : [String(row['id'])])),
            ),
        )
        const carries = (id: string) => hookIds.has(id) || added.some((file) => pathHolds(file.path, id))
        for (const { table, named, ids, others } of covered) {
            // Whether or not the table names them: none of another person's rows.
            const strange = [...others].filter(carries)
            if (strange.length > 0) {
                problems.push(
                    `\`${table}\` (covers): the export hook put in their copy ${plural(strange.length, 'row')} ` +
                        `that ${strange.length === 1 ? 'does' : 'do'} not name them (id ${someIds(strange)})`,
                )
            }
            if (!named) continue
            if (hooked.length === 0 && added.length === 0) {
                problems.push(
                    `\`${table}\` (covers) holds rows that name them, but ${hook ? 'the export hook added no section rows and no file to their copy' : 'the inventory has no export hook'}: ` +
                        `${HOME}'s \`export\` must put in the copy what the erase hook takes care of`,
                )
                continue
            }
            if (ids.size > 0 && ![...ids].some(carries)) {
                problems.push(
                    `\`${table}\` (covers): ${rowsName(ids.size)} them (id ${someIds([...ids])}), but no section row or ` +
                        "file path of the export hook's carries one of their ids",
                )
            }
        }
        for (const [name] of hooked) {
            if (!files[`sections/${name}.json`])
                problems.push(`the export hook's section \`${name}\` is not in the copy`)
        }
        for (const file of added) {
            if (!files[`files/${file.path}`])
                problems.push(`the export hook's file \`${file.path}\` is not in the copy`)
        }

        // Another seed person's identifiers: of another tenant, nowhere; of theirs, only in a row that names them.
        const framework: readonly string[] = FRAMEWORK_EXPORT_SECTIONS
        const ownSections = new Set(
            [...entries.map((entry) => String(entry.exportSection)), ...hooked.map(([name]) => name)].filter(
                (name) => !framework.includes(name),
            ),
        )
        const namingIds = new Set([
            ...expected.flatMap(({ ids }) => [...ids]),
            ...covered.flatMap(({ ids }) => [...ids]),
        ])
        const namesThem = (row: Record<string, unknown>) =>
            (row['id'] !== undefined && row['id'] !== null && namingIds.has(String(row['id']))) ||
            holds(JSON.stringify(row)).length > 0
        const texts = Object.entries(files).map(([name, body]) => ({ name, text: strFromU8(body, true) }))
        for (const other of prepared.people) {
            if (other.id === person.id) continue
            const find = personFinder({ id: other.id, emails: [other.email] })
            if (other.tenantSlug !== person.tenantSlug) {
                for (const { name, text: body } of texts) {
                    if (find(name).length > 0 || find(body).length > 0) {
                        problems.push(`the copy's \`${name}\` holds another tenant's person (${other.id})`)
                    }
                }
                continue
            }
            for (const name of ownSections) {
                const strangers = (section(name) ?? []).filter(
                    (row) => find(JSON.stringify(row)).length > 0 && !namesThem(row),
                )
                if (strangers.length > 0) {
                    problems.push(
                        `section \`${name}\`: ${plural(strangers.length, 'row')} ${strangers.length === 1 ? 'holds' : 'hold'} ` +
                            `${other.id} and ${strangers.length === 1 ? 'does' : 'do'} not name them`,
                    )
                }
            }
        }

        if (!files['account.json']) problems.push('the copy has no account.json')
        for (const { name, text: body } of texts) {
            if (FRAMEWORK_NAME.test(name) || FRAMEWORK_NAME.test(body)) {
                problems.push(
                    `the copy's \`${name}\` names the framework (${FRAMEWORK_NAME.source}): it is the person's, about the app`,
                )
            }
        }
        return problems
    } finally {
        await db.destroy()
        await client.close()
    }
}

/** Every problem `lines` holds, as one message, or none. */
const listed = (heading: string, lines: readonly string[]) =>
    lines.length === 0
        ? ''
        : `${heading}:\n  ${lines.slice(0, 40).join('\n  ')}${lines.length > 40 ? `\n  … and ${lines.length - 40} more` : ''}`

/**
 * Where the runs' hooks get `context.app`: the app's own, passed to the suite (`ConformanceOptions.appContext`), or
 * nothing. Never the server seam: an app's imports its registry, and so `server-only`, which refuses to load under
 * Vitest, and what another check mocked could let it load half-built.
 */
type AppContextSource = { appContext?: () => Promise<AppContext | undefined> }

export const personalDataCheck: CheckImpl = (() => {
    let app: AppContextSource = {}
    let prepared: Promise<Prepared> | undefined
    let erased: Promise<Erasure[]> | undefined
    const ready = () => (prepared ??= prepare())
    const erasures = () =>
        (erased ??= (async () => {
            const world = await ready()
            const results: Erasure[] = []
            for (const person of world.people) results.push(await eraseOne(world, person, app))
            return results
        })())
    return {
        // A fresh database for each file that registers the check, even where one worker runs several.
        setup: (context) => {
            prepared = undefined
            erased = undefined
            const given = context.appContext
            // With none given, the hooks get none, whatever another check's mocks would let the seam load.
            app = { appContext: async () => (given ? (given.value as AppContext | undefined) : undefined) }
        },
        timeouts: {
            "every table the app's migrations create is in exactly one of tables, noPersonalData and covers, and every name listed is an app table": 60_000,
            "each tables entry is a sound eraser spec over the table's own columns, matches the eraser its migration generated, and its export names real columns": 60_000,
            'app_user holds what each tables entry needs: UPDATE on its erase columns, DELETE for its rows, or EXECUTE on its generated eraser': 60_000,
            'erasing each seed person through the request service, as an operator, ends done': 120_000,
            "after each erasure no text or json column of the person's tenant, and no stored object, holds their id or any of their addresses, and the files of their deleted rows are gone": 120_000,
            "each erasure leaves every other person's rows as they were, and changes the person's own only as the inventory and the framework say": 120_000,
            "each seed person's copy holds exactly the app rows that name them, the hook's part for the tables it covers, and no other seed person's identifiers": 120_000,
        },
        tests: {
            "every table the app's migrations create is in exactly one of tables, noPersonalData and covers, and every name listed is an app table":
                async () => {
                    const { inventory, appTables, frameworkTables } = await ready()
                    const lists: [string, readonly string[]][] = [
                        ['tables', inventory.tables.map((entry) => entry.table)],
                        ['noPersonalData', inventory.noPersonalData],
                        ['covers', inventory.covers],
                    ]
                    const problems: string[] = []
                    for (const table of appTables) {
                        const homes = lists.filter(([, names]) => names.includes(table)).map(([list]) => list)
                        if (homes.length === 0) {
                            problems.push(
                                `\`${table}\` is in none of tables, noPersonalData and covers: classify it in ${HOME}`,
                            )
                        } else if (homes.length > 1) {
                            problems.push(`\`${table}\` is in ${homes.join(' and ')}: it belongs in exactly one`)
                        }
                    }
                    for (const [list, names] of lists) {
                        const seen = new Set<string>()
                        for (const name of names) {
                            if (seen.has(name)) problems.push(`\`${name}\` is listed twice in ${list}`)
                            seen.add(name)
                            if (appTables.includes(name)) continue
                            problems.push(
                                frameworkTables.has(name)
                                    ? `${list} names \`${name}\`, which is the framework's: sssb_erase_person erases the person from it`
                                    : `${list} names \`${name}\`, which no migration of the app creates`,
                            )
                        }
                    }
                    expect(problems, listed(`the personal-data inventory (${HOME})`, problems)).toEqual([])
                },
            'covers names a table only when the app has an erase hook': async () => {
                const { personalData } = await import('@sssb/app-config/personal-data')
                const problems =
                    personalData.covers.length > 0 && typeof personalData.erase !== 'function'
                        ? [
                              `covers names ${personalData.covers.map((table) => `\`${table}\``).join(', ')}, but the ` +
                                  'inventory has no erase hook to take care of them: nothing would erase the person there',
                          ]
                        : []
                expect(problems, listed(`the personal-data inventory (${HOME})`, problems)).toEqual([])
            },
            "each tables entry is a sound eraser spec over the table's own columns, matches the eraser its migration generated, and its export names real columns":
                async () => {
                    const { inventory, columns, eraserProblems } = await ready()
                    // The rule the export reads a section's name by (its file is named by it).
                    const { EXPORT_SECTION } = await import('../../db/personal-data-inventory')
                    const problems: string[] = [...eraserProblems]
                    for (const entry of inventory.tables.map(entryOf)) {
                        const { spec } = entry
                        for (const problem of personEraserSpecProblems(spec))
                            problems.push(`\`${spec.table}\`: ${problem}`)
                        const own = columns.get(spec.table)
                        if (!own) continue // the classification test names it
                        if (own.get('tenant_id') === undefined) {
                            problems.push(
                                `\`${spec.table}\` has no tenant_id column, so its erasure could not keep to one tenant`,
                            )
                        }
                        for (const column of Object.keys(spec.match)) {
                            const found = own.get(column)
                            if (!found) problems.push(`\`${spec.table}\` has no column \`${column}\` (match)`)
                            else if (!TEXT_TYPES.has(found.dataType)) {
                                problems.push(
                                    `\`${spec.table}.${column}\` is ${found.dataType}; an id or an address is text`,
                                )
                            }
                        }
                        for (const [column, action] of Object.entries(spec.erase ?? {})) {
                            const found = own.get(column)
                            if (!found) problems.push(`\`${spec.table}\` has no column \`${column}\` (erase)`)
                            else if (action === 'null' && !found.nullable) {
                                problems.push(
                                    `\`${spec.table}.${column}\` is NOT NULL, so it cannot be erased to 'null'`,
                                )
                            } else if (action !== 'null' && !TEXT_TYPES.has(found.dataType)) {
                                problems.push(
                                    `\`${spec.table}.${column}\` is ${found.dataType}; '${action}' writes text`,
                                )
                            } else if (
                                (action === 'pseudonym' || action === 'unlinked') &&
                                found.maxLength !== null &&
                                found.maxLength < REPLACEMENT_LENGTH
                            ) {
                                problems.push(
                                    `\`${spec.table}.${column}\` holds at most ${found.maxLength} characters; a replacement is ${REPLACEMENT_LENGTH}`,
                                )
                            }
                        }
                        if (entry.exportColumns === null) {
                            problems.push(
                                `\`${spec.table}\`: \`export\` is required: a table that names a person goes into their copy`,
                            )
                        } else {
                            if (typeof entry.exportSection !== 'string' || !EXPORT_SECTION.test(entry.exportSection)) {
                                problems.push(
                                    `\`${spec.table}\`: export.section must be a name (${EXPORT_SECTION.source}): it names the section's file`,
                                )
                            }
                            if (entry.exportColumns.length === 0) {
                                problems.push(`\`${spec.table}\`: export.columns names no column`)
                            }
                            for (const column of entry.exportColumns) {
                                if (!own.has(column))
                                    problems.push(`\`${spec.table}\`: export names no column \`${column}\``)
                            }
                        }
                    }
                    // Sections that differ only by case: two files on a disk that keeps case, one where it is ignored
                    // (macOS's, Windows'), so the person unzips one section over the other.
                    const { FRAMEWORK_EXPORT_SECTIONS } = await import('../../db/personal-data-export')
                    const sections = new Map<string, { section: string; owner: string }>(
                        FRAMEWORK_EXPORT_SECTIONS.map((section) => [
                            section.toLowerCase(),
                            { section, owner: "the framework's" },
                        ]),
                    )
                    for (const entry of inventory.tables.map(entryOf)) {
                        if (typeof entry.exportSection !== 'string') continue
                        const owner = `\`${entry.spec.table}\`'s`
                        const taken = sections.get(entry.exportSection.toLowerCase())
                        if (taken && taken.section !== entry.exportSection) {
                            problems.push(
                                `\`${entry.spec.table}\`: export.section \`${entry.exportSection}\` and ${taken.owner} ` +
                                    `\`${taken.section}\` differ only by case: name them alike, or apart`,
                            )
                        } else if (!taken) {
                            sections.set(entry.exportSection.toLowerCase(), { section: entry.exportSection, owner })
                        }
                    }
                    expect(problems, listed(`the personal-data inventory's tables (${HOME})`, problems)).toEqual([])
                },
            'app_user holds what each tables entry needs: UPDATE on its erase columns, DELETE for its rows, or EXECUTE on its generated eraser':
                async () => {
                    const { grantProblems } = await ready()
                    expect(
                        grantProblems,
                        listed("app_user's grants for the personal-data inventory", grantProblems),
                    ).toEqual([])
                },
            'the policy is well formed': async () => {
                const { personalData } = await import('@sssb/app-config/personal-data')
                const { policy } = personalData
                const problems: string[] = []
                if (!SELF_ERASE.includes(policy.selfErase)) {
                    problems.push(
                        `policy.selfErase is ${JSON.stringify(policy.selfErase)}, not one of ${SELF_ERASE.join(', ')}`,
                    )
                }
                if (!Number.isInteger(policy.holdDays) || policy.holdDays < 0) {
                    problems.push(
                        `policy.holdDays is ${JSON.stringify(policy.holdDays)}, not a whole number of days, 0 or more`,
                    )
                }
                if (!NOTIFY.includes(policy.notifyDuringHold)) {
                    problems.push(
                        `policy.notifyDuringHold is ${JSON.stringify(policy.notifyDuringHold)}, not one of ${NOTIFY.join(', ')}`,
                    )
                }
                if (typeof policy.selfExport !== 'boolean') {
                    problems.push(`policy.selfExport is ${JSON.stringify(policy.selfExport)}, not true or false`)
                }
                for (const hook of ['precheck', 'erase', 'export'] as const) {
                    const value: unknown = personalData[hook]
                    if (value !== undefined && typeof value !== 'function') problems.push(`${hook} is not a function`)
                }
                expect(problems, listed(`the personal-data policy (${HOME})`, problems)).toEqual([])
            },
            'erasing each seed person through the request service, as an operator, ends done': async () => {
                const problems = (await erasures())
                    .filter((erasure) => erasure.state !== 'done')
                    .map(
                        (erasure) =>
                            `${erasure.person}: ${erasure.error ?? `ended ${erasure.state ?? 'nowhere'}`}` +
                            (erasure.runs.length > 0 ? ` (runs: ${erasure.runs.join(', ')})` : '') +
                            (erasure.hookError === null ? '' : `; ${erasure.hookError}`),
                    )
                expect(problems, listed('erasures that did not end done', problems)).toEqual([])
            },
            "after each erasure no text or json column of the person's tenant, and no stored object, holds their id or any of their addresses, and the files of their deleted rows are gone":
                async () => {
                    const problems = (await erasures()).flatMap((erasure) => [
                        ...(erasure.traces === null ? [] : [`${erasure.person}: ${erasure.traces}`]),
                        ...erasure.storage.map((left) => `${erasure.person}: ${left}`),
                    ])
                    expect(problems, listed('people an erasure left traces of', problems)).toEqual([])
                },
            "each erasure leaves every other person's rows as they were, and changes the person's own only as the inventory and the framework say":
                async () => {
                    const problems = (await erasures()).flatMap((erasure) =>
                        erasure.changes.map((change) => `erasing ${erasure.person}: ${change}`),
                    )
                    expect(problems, listed('rows an erasure changed that it should not have', problems)).toEqual([])
                },
            "each seed person's copy holds exactly the app rows that name them, the hook's part for the tables it covers, and no other seed person's identifiers":
                async () => {
                    const world = await ready()
                    const problems: string[] = []
                    for (const person of world.people) {
                        for (const problem of await exportOne(world, person, app))
                            problems.push(`${person.id}: ${problem}`)
                    }
                    expect(problems, listed("copies of a person's data that fall short", problems)).toEqual([])
                },
        },
    }
})()
