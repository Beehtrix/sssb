import type { Kysely } from 'kysely'
import type { AnyAppPersonalData, PersonMatch } from '../core/personal-data'
import type { DbPort } from '../ports/db'
import type { PersonalDataRequestState } from './personal-data'

/**
 * The database reads of the replay after a backup restore (safeinsights/sssb#101, ADR-0016 decision 7;
 * `@sssb/kit/server-lib/personal-data`'s replay is the caller): what a tenant's database still says about the requests
 * its erasure log names, and every value in it that could name a person, which the replay hashes to find the people the
 * log says were erased. Internal.
 */

/** A column that names a person, by id or by address. `array`: a text[] column, each element a value. */
interface PersonColumn {
    table: string
    column: string
    match: PersonMatch
    array?: true
}

/**
 * The framework's columns that name a person: those `sssb_erase_person` (migration 0023, replaced by 0024 and 0028)
 * erases by them, and the request table's own subject (a restored database can hold a request that still names them,
 * an export's included).
 * A value only inside a JSON document (an audit row's `detail`, a job's `payload`) is not a candidate: the person it
 * names appears in one of these columns too, or there is nothing of theirs to find.
 */
export const FRAMEWORK_PERSON_COLUMNS: readonly PersonColumn[] = [
    { table: 'notifications', column: 'recipient_user_id', match: 'id' },
    { table: 'notification_prefs', column: 'user_id', match: 'id' },
    { table: 'people_directory', column: 'user_id', match: 'id' },
    { table: 'people_directory', column: 'email', match: 'email' },
    { table: 'agreement_acceptances', column: 'user_id', match: 'id' },
    { table: 'audit_events', column: 'actor_user_id', match: 'id' },
    { table: 'audit_events', column: 'actor_user_id', match: 'email' },
    { table: 'audit_events', column: 'subject_id', match: 'id' },
    { table: 'audit_events', column: 'subject_id', match: 'email' },
    { table: 'jobs', column: 'requested_by', match: 'id' },
    { table: 'job_schedules', column: 'created_by', match: 'id' },
    { table: 'webhook_endpoints', column: 'created_by', match: 'id' },
    { table: 'inbound_emails', column: 'from_email', match: 'email' },
    { table: 'inbound_emails', column: 'to_email', match: 'email' },
    { table: 'personal_data_requests', column: 'subject_user_id', match: 'id' },
    { table: 'personal_data_requests', column: 'subject_emails', match: 'email', array: true },
]

/** The app's columns that name a person: each inventory entry's `match` columns. */
export function inventoryPersonColumns(inventory: AnyAppPersonalData): PersonColumn[] {
    return inventory.tables.flatMap((entry) => {
        const { table, match } = entry as unknown as { table: string; match: Record<string, PersonMatch> }
        return Object.entries(match).map(([column, kind]) => ({ table, column, match: kind }))
    })
}

/** How many values one page of the candidate scan reads: under the RDS Data API's 1 MB for any reasonable value. */
const CANDIDATES_PAGE = 2_000

/** What can be a person's id: set, not a replacement already written, not a machine actor's (no colon). */
const PERSON_ID = /^[^:]+$/
/** What can be an address. */
const ADDRESS = /^[^@\s]+@[^@\s]+$/

/** Every distinct value in the tenant's person columns that could be an id, and every one (lower-cased) an address. */
export interface PersonCandidates {
    ids: ReadonlySet<string>
    emails: ReadonlySet<string>
}

/** Any table of the tenant, by name: the columns `PERSON_COLUMNS` and the inventory name are read untyped. */
type AnyTables = Kysely<Record<string, Record<string, unknown>>>

/**
 * Thrown by `personCandidates` when its `stop` says the deadline has passed between two reads: what it has read is part
 * of the tenant's values only, which must never be taken for "nothing of the person is left".
 */
export class CandidateScanStoppedError extends Error {
    constructor() {
        super('SSSB personal data: the scan of the tenant for erased people stopped at its deadline')
        this.name = 'CandidateScanStoppedError'
    }
}

/**
 * Every distinct value of the tenant that could name a person, read as `app_user` inside `withTenant` and filtered by the
 * tenant explicitly too (a superuser connection skips row-level security). Each (table, column) is read once, for
 * every kind of value it may hold (an audit row's actor and subject can each be an id or an address), in pages of
 * `pageSize`: a plain column's distinct values, after the last one read; an array column (the request table's
 * addresses) row by row, after the last id. Addresses are lower-cased here, and an array's elements taken one by one, so
 * no query needs an engine function (the database family fence).
 *
 * `stop`, checked before every read, says when to stop (the replay's deadline): it then throws
 * `CandidateScanStoppedError`, having cut no read short (safeinsights/sssb#101, C-H2).
 */
export async function personCandidates(
    db: DbPort,
    tenantId: string,
    columns: readonly PersonColumn[],
    pageSize: number = CANDIDATES_PAGE,
    stop: () => boolean = () => false,
): Promise<PersonCandidates> {
    const ids = new Set<string>()
    const emails = new Set<string>()
    // One read per (table, column), with every kind it is listed under.
    const reads = new Map<string, { table: string; column: string; array: boolean; matches: Set<PersonMatch> }>()
    for (const { table, column, match, array } of columns) {
        const key = JSON.stringify([table, column, array === true])
        const read = reads.get(key) ?? { table, column, array: array === true, matches: new Set<PersonMatch>() }
        read.matches.add(match)
        reads.set(key, read)
    }
    await db.withTenant(tenantId, async (trx) => {
        const any = trx as unknown as AnyTables
        const keep = (value: unknown, matches: ReadonlySet<PersonMatch>) => {
            if (typeof value !== 'string' || value === '') return
            if (matches.has('id') && PERSON_ID.test(value)) ids.add(value)
            const lowered = value.toLowerCase()
            if (matches.has('email') && ADDRESS.test(lowered)) emails.add(lowered)
        }
        for (const { table, column, array, matches } of reads.values()) {
            // In pages, each after the last value (an array column's rows after the last id), so no one response grows
            // past what a transport returns at once (the RDS Data API's 1 MB).
            let after: string | null = null
            for (;;) {
                if (stop()) throw new CandidateScanStoppedError()
                const key = array ? 'id' : column
                const rows: Record<string, unknown>[] = await any
                    .selectFrom(table)
                    .select((eb) => [eb.ref(column).as('v'), eb.ref(key).as('k')])
                    .$if(!array, (qb) => qb.distinct())
                    .where('tenant_id', '=', tenantId)
                    .where(column, 'is not', null)
                    .$if(after !== null, (qb) => qb.where(key, '>', after))
                    .orderBy(key, 'asc')
                    .limit(pageSize)
                    .execute()
                for (const row of rows) {
                    for (const value of array ? (Array.isArray(row['v']) ? row['v'] : []) : [row['v']])
                        keep(value, matches)
                }
                if (rows.length < pageSize) break
                after = String(rows[rows.length - 1]!['k'])
            }
        }
    })
    return { ids, emails }
}

/** How many ids one `loggedRequests` call takes. */
export const LOGGED_REQUESTS_CHUNK = 500

/** What the database says about a request a log entry names. */
export interface LoggedRequestRow {
    id: string
    state: PersonalDataRequestState
    pseudonym: string | null
    subjectUserId: string | null
}

/**
 * The tenant's erase requests among `ids`, or holding one of `pseudonyms`, in one query: each value is a parameter of
 * its own, so a caller with many sends them in chunks (`LOGGED_REQUESTS_CHUNK`).
 */
export async function loggedRequests(
    db: DbPort,
    tenantId: string,
    ids: readonly string[],
    pseudonyms: readonly string[] = [],
): Promise<LoggedRequestRow[]> {
    if (ids.length === 0 && pseudonyms.length === 0) return []
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .select(['id', 'state', 'pseudonym', 'subject_user_id'])
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where((eb) =>
                eb.or([
                    ...(ids.length > 0 ? [eb('id', 'in', [...ids])] : []),
                    ...(pseudonyms.length > 0 ? [eb('pseudonym', 'in', [...pseudonyms])] : []),
                ]),
            )
            .execute(),
    )
    return rows.map((row) => ({
        id: row.id,
        state: row.state as PersonalDataRequestState,
        pseudonym: row.pseudonym,
        subjectUserId: row.subject_user_id,
    }))
}
