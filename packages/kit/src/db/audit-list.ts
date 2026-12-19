import type { Transaction } from 'kysely'
import { PERSONAL_COPY_AUDIT_ACTIONS } from '../core/audit'
import {
    AUDIT_LIST_MAX_IDS,
    FAILED_SIGN_IN_ACTION,
    type AuditListRow,
    type AuditRowFilter,
    type AuditSubjectRef,
    auditSystemWriterName,
    isAuditInstant,
} from '../core/audit-list'
import type { KeysetPosition } from '../core/keyset'
import type { DbPort } from '../ports/db'
import { requireAuditListScope, type AuditListScope } from './audit-list-scope'
import { keysetPage, type KeysetPage } from './keyset'
import type { DB } from './schema'

/**
 * A team's audit trail as a list (safeinsights/sssb#473): one org's `audit_events`, newest first, a page at a time,
 * narrowed by filters a server resolved. The query half: who may read it, what a filter or a search resolves to, and
 * how a row is shown are decided above this module, by the list's authorization (safeinsights/sssb#473).
 *
 * - **Scope.** It reads in an {@link AuditListScope}, which only SSSB's own authorization mints (./audit-list-scope.ts
 *   has no published subpath), never an org taken from a request. The tenant is `withTenant`'s, so RLS holds every
 *   page to it, and every query here names it too, as the people directory's do (./people-directory.ts): a pool role
 *   that skips row-level security (a superuser owner skips even forced RLS, migration 0028) still reads one tenant,
 *   and the page query names both leading columns of 0029's index. The org is a conjunct of the one query `keysetPage` re-runs on
 *   every page, so a cursor can only narrow it.
 * - **Order.** Newest first by `at`, the id breaking ties, fixed here and never chosen by a caller. The index is
 *   migration 0029's `audit_events_org_at_id_idx`.
 * - **Filters.** Lists of values, never text: verbs, actor ids, a window of instants, and a search already resolved to
 *   the verbs, actors and subjects it matched. Nothing here reads `detail` or matches a term against a column, so no
 *   search can find a row by what its `detail` holds. Each list holds at most {@link AUDIT_LIST_MAX_IDS} values; a
 *   longer one is a caller's bug, refused before any query.
 * - **What is never listed.** A person's own copy of their data (`PERSONAL_COPY_AUDIT_ACTIONS`): the rows stay in the
 *   table, as evidence, and a team's list leaves them out whatever its filters ask.
 * - **What is listed only when asked.** Failed sign-ins (`sign-in.failed`), unless the filter's `failedSignIns` is
 *   `true`.
 * - **No cursor carries the filters.** A page re-applies the filter it is given. A caller keeps the filter it walked
 *   with, and starts again from the top when the filter changes.
 */

/** The most values one filter list, or one list of a search, may hold: one definition, `@sssb/kit/core/audit-list`'s. */
export { AUDIT_LIST_MAX_IDS }

/**
 * The filters of one walk, and the search a server resolved a term to: `AuditRowFilter` (`@sssb/kit/core/audit-list`),
 * whose meaning this query holds in SQL as `filterAuditRowsInMemory` holds it in memory. Each filter given narrows the
 * list; an empty `verbs` or `actorIds`, or a search with nothing in it, admits no row at all, so a filter that resolved
 * to nothing never reads as "no filter".
 */
export type AuditEventFilter = AuditRowFilter

/**
 * One row of the list, camel-cased: an `AuditListRow`, its `at` as Postgres renders it, in UTC with microseconds
 * (`2026-12-10T09:30:00.123456Z`). `detail` is the row's own, unchecked: render it as text or not at all. `credentialKind`
 * is its `credential_kind`, null where the writer recorded none.
 */
export interface AuditEventRow extends AuditListRow {
    detail: unknown
    credentialKind: string | null
}

const EMPTY: KeysetPage<AuditEventRow> = { rows: [], nextCursor: null }

/** What every SSSB writer's actor id starts with (`system:scheduler`). */
const SYSTEM_WRITER_PREFIX = 'system:'

/** A list, checked against the bound, or undefined when the caller gave none. */
function bounded<T>(name: string, list: readonly T[] | undefined): readonly T[] | undefined {
    if (list !== undefined && list.length > AUDIT_LIST_MAX_IDS)
        throw new Error(
            `SSSB: listAuditEvents: ${name} holds ${list.length} values, over the ${AUDIT_LIST_MAX_IDS} a list may hold (@sssb/kit, src/db/audit-list.ts)`,
        )
    return list
}

/**
 * A bound, checked so that a malformed one is refused here, never failing as a cast error inside the query (which the
 * Data API reports with no SQLSTATE) or read in a zone it does not name.
 */
function instant(name: string, value: string | undefined): string | undefined {
    if (value !== undefined && !isAuditInstant(value))
        throw new Error(
            `SSSB: listAuditEvents: ${name} is not an ISO 8601 instant with a zone (@sssb/kit, src/db/audit-list.ts)`,
        )
    return value
}

/** The search's subjects, grouped by type: one `subject_type = … AND subject_id IN (…)` per type. */
function subjectsByType(subjects: readonly AuditSubjectRef[]): Array<[string, string[]]> {
    const byType = new Map<string, string[]>()
    for (const { type, id } of subjects) byType.set(type, [...(byType.get(type) ?? []), id])
    return [...byType]
}

/**
 * One page of the org's audit trail, newest first. `page.limit` is clamped by `keysetPage` (at most 100); `page.after`
 * is a position from `parseDbKeysetCursor`, never a raw cursor.
 */
export async function listAuditEvents(
    db: DbPort,
    scope: AuditListScope,
    filter: AuditEventFilter,
    page: { after: KeysetPosition | null; limit: number },
): Promise<KeysetPage<AuditEventRow>> {
    requireAuditListScope(scope)
    const verbs = bounded('verbs', filter.verbs)
    const actorIds = bounded('actorIds', filter.actorIds)
    const searchVerbs = bounded('search.verbs', filter.search?.verbs) ?? []
    const searchActors = bounded('search.actorIds', filter.search?.actorIds) ?? []
    const searchSubjects = subjectsByType(bounded('search.subjects', filter.search?.subjects) ?? [])
    const from = instant('from', filter.from)
    const to = instant('to', filter.to)
    // A filter that resolved to nothing admits nothing: no query is run for it.
    if (verbs?.length === 0 || actorIds?.length === 0) return EMPTY
    if (filter.search !== undefined && searchVerbs.length + searchActors.length + searchSubjects.length === 0)
        return EMPTY

    // Named and typed, so `keysetPage` infers the table before it checks `orderBy` (./keyset.ts, the inference note).
    const build = (trx: Transaction<DB>) => {
        let query = trx
            .selectFrom('audit_events')
            .select([
                'id',
                'org_id',
                'actor_user_id',
                'action',
                'subject_type',
                'subject_id',
                'detail',
                'credential_kind',
            ])
            .where('tenant_id', '=', scope.tenantId)
            .where('org_id', '=', scope.orgId)
            .where('action', 'not in', PERSONAL_COPY_AUDIT_ACTIONS)
        if (filter.failedSignIns !== true) query = query.where('action', '!=', FAILED_SIGN_IN_ACTION)
        if (verbs !== undefined) query = query.where('action', 'in', verbs)
        if (actorIds !== undefined) query = query.where('actor_user_id', 'in', actorIds)
        if (from !== undefined) query = query.where('at', '>=', from)
        if (to !== undefined) query = query.where('at', '<', to)
        if (filter.search !== undefined)
            query = query.where((eb) =>
                eb.or([
                    ...(searchVerbs.length > 0 ? [eb('action', 'in', searchVerbs)] : []),
                    ...(searchActors.length > 0 ? [eb('actor_user_id', 'in', searchActors)] : []),
                    ...searchSubjects.map(([type, ids]) =>
                        eb.and([eb('subject_type', '=', type), eb('subject_id', 'in', ids)]),
                    ),
                ]),
            )
        return query
    }
    const result = await keysetPage(db, { tenantId: scope.tenantId, after: page.after, limit: page.limit }, build, 'at')
    return {
        rows: result.rows.map((row) => ({
            id: row.id,
            // The pager's own rendering of the ordering key: full precision, and the same text on every driver.
            at: row.keyset_at,
            orgId: row.org_id,
            actorUserId: row.actor_user_id,
            action: row.action,
            subjectType: row.subject_type,
            subjectId: row.subject_id,
            detail: row.detail,
            credentialKind: row.credential_kind,
        })),
        nextCursor: result.nextCursor,
    }
}

/**
 * Who acted in the org, as the list may offer them: its distinct actor ids, most recently active first, at most `limit`
 * of them (clamped to 1..{@link AUDIT_LIST_MAX_IDS}): people, and SSSB's own writers (`system:<name>`). Never another
 * id with a `:` (an erased person's pseudonym, a machine), and never someone whose only rows are their own copy of
 * their data. These are candidates only: the list offers a person only once the reader's people source has named
 * them, and a writer only when SSSB's catalog does (`auditActorOptions`, `@sssb/kit/core/audit-list`).
 *
 * It reads the org's whole trail (a GROUP BY cannot stop early), so its cost grows with the trail: `loadAuditPage`
 * calls it on a walk's first page, for the filter's options, and on each page of a search, never on a later page of an
 * unsearched walk.
 */
export async function listAuditActorIds(
    db: DbPort,
    scope: AuditListScope,
    limit: number = AUDIT_LIST_MAX_IDS,
): Promise<string[]> {
    const take = Number.isFinite(limit)
        ? Math.min(Math.max(Math.floor(limit), 1), AUDIT_LIST_MAX_IDS)
        : AUDIT_LIST_MAX_IDS
    requireAuditListScope(scope)
    const rows = await db.withTenant(scope.tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .where('tenant_id', '=', scope.tenantId)
            .where('org_id', '=', scope.orgId)
            .where('action', 'not in', PERSONAL_COPY_AUDIT_ACTIONS)
            .where((eb) =>
                eb.or([
                    eb('actor_user_id', 'not like', '%:%'),
                    eb('actor_user_id', 'like', `${SYSTEM_WRITER_PREFIX}%`),
                ]),
            )
            .select('actor_user_id')
            .groupBy('actor_user_id')
            .orderBy((eb) => eb.fn.max('at'), 'desc')
            .orderBy('actor_user_id', 'asc')
            .limit(take)
            .execute(),
    )
    return rows.map((row) => row.actor_user_id)
}

/**
 * Whether `actorId` acted in the org: a row of theirs the list would show. What the actor filter asks of an actor it
 * offers (a person the people source names, or one of SSSB's writers), on any page of a walk, so a walk never depends
 * on the actor still being among the most recent {@link AUDIT_LIST_MAX_IDS}. Never true for an id holding a `:` but a
 * writer's `system:<name>`.
 */
export async function auditActorActsIn(db: DbPort, scope: AuditListScope, actorId: string): Promise<boolean> {
    requireAuditListScope(scope)
    if (actorId === '' || (actorId.includes(':') && auditSystemWriterName(actorId) === null)) return false
    const row = await db.withTenant(scope.tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select('id')
            .where('tenant_id', '=', scope.tenantId)
            .where('org_id', '=', scope.orgId)
            .where('actor_user_id', '=', actorId)
            .where('action', 'not in', PERSONAL_COPY_AUDIT_ACTIONS)
            .limit(1)
            .executeTakeFirst(),
    )
    return row !== undefined
}
