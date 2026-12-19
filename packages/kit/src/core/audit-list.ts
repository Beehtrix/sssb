import type { AppSubjectType } from '@sssb/app-config/abilities'
import * as auditSeam from '@sssb/app-config/audit'
import type { AuthUser } from '../ports/auth'
import type { AbilitySubject, FrameworkPersonCredentialKind } from './abilities'
import {
    type AuditActors,
    type AuditActorView,
    type AuditTranslator,
    auditActionLabel,
    auditActorLabel,
    auditWhich,
    clipAuditText,
    FRAMEWORK_AUDIT_ACTIONS,
    type FrameworkAuditAction,
    isAuditVerb,
    PERSONAL_COPY_AUDIT_ACTIONS,
    resolveAuditActor,
} from './audit'
import { parseKeysetCursor } from './keyset'
import { sameOriginPath } from './same-origin-path'
import { isFilterDay } from './time-zone'

/**
 * A team's audit trail as a list (safeinsights/sssb#473): the pure half, shared by the server that reads the list, the
 * screen that shows it and the static demo's twin, so all three agree on what a filter means and on what reaches a
 * browser.
 *
 * - **Groups.** SSSB groups its own verbs ({@link FRAMEWORK_AUDIT_GROUPS}); an app groups its own, and may claim one of
 *   SSSB's, on the audit seam's optional `auditVerbGroups`. A filter names a group, never a list of verbs.
 * - **The query** a page holds in its URL ({@link AuditListQuery}): a group, an actor, a range of days, a search term
 *   and whether failed sign-ins are shown, parsed and written by the two functions here, so no screen or route parses
 *   it its own way.
 * - **The wire.** What a row becomes on its way to a browser ({@link AuditListItem}): its label's parts, never an
 *   actor's id, and never an erased person's pseudonym.
 * - **Hooks' input and output.** Which rows an app's detail hook may see ({@link auditHookRows}), and what of its answer
 *   is kept ({@link auditRowExtra}).
 * - **The subject the list is read on**, under a fixed org source, is the app's (`auditListSubject` on the seam,
 *   {@link AuditListSubjectOf}); `@sssb/kit/server-lib/audit-list` reads it and refuses one of SSSB's.
 */

/** The prefix of both tokens erasing a person leaves (`erased:<uuid>`, the pseudonym, and the unlinked one). */
const ERASURE_TOKEN = 'erased:'

/**
 * SSSB's own verbs, grouped for the list's filter. Every framework verb is in exactly one group, but a person's own
 * copy of their data (`PERSONAL_COPY_AUDIT_ACTIONS`), which the list never shows; the kit's test holds that.
 */
export const FRAMEWORK_AUDIT_GROUPS = {
    team: [
        'membership.invited',
        'membership.role-changed',
        'membership.removed',
        'membership.invite-revoked',
        'agreement.accepted',
        'org.binding-refused',
        'org.time-zone-set',
        'org.renamed',
        'audit.purged',
        'personal-token.created',
        'personal-token.revoked',
        'cli-login.approved',
        'device-login.approved',
        'device-login.denied',
    ],
    // Failed sign-ins are listed only when the reader asks (`AuditListQuery.failed`), whatever group is chosen.
    'sign-ins': ['sign-in.succeeded', 'sign-in.failed'],
    jobs: ['job.submitted', 'schedule.fired', 'schedule.disabled'],
    integrations: [
        'webhook-endpoint.created',
        'webhook-endpoint.enabled',
        'webhook-endpoint.disabled',
        'webhook-endpoint.deleted',
        'webhook.delivered',
        'webhook.dead',
        'inbound-email.received',
    ],
    'personal-data': [
        'personal-data.erasure-requested',
        'personal-data.erasure-approved',
        'personal-data.erasure-held',
        'personal-data.erasure-paused',
        'personal-data.erasure-resumed',
        'personal-data.erased',
        'personal-data.erasure-cancelled',
        'personal-data.erasure-replayed',
        'personal-data.erasure-stuck',
    ],
} as const satisfies Readonly<Record<string, readonly FrameworkAuditAction[]>>

/**
 * The shape of the audit seam's optional `auditVerbGroups`: each group's id (lower-case letters, digits and hyphens,
 * none of SSSB's) and its verbs, each verb in one group at most. Label each group in the app's catalog under
 * `auditGroups.<id>`, in every locale, as plain text.
 *
 *     export const auditVerbGroups = { tickets: ['ticket.created', 'ticket.assigned'] } satisfies AuditVerbGroups<AppAuditAction>
 */
export type AuditVerbGroups<Verb extends string = string> = { readonly [group: string]: readonly Verb[] }

/** One group the list's filter offers: SSSB's, labelled `auditList.groups.<id>`, or the app's, `auditGroups.<id>`. */
export interface AuditGroup {
    id: string
    owner: 'framework' | 'app'
    verbs: readonly string[]
}

const GROUP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
/**
 * The most values one filter list, or one list of a search, may hold: what the list's query takes
 * (`@sssb/kit/db/audit-list`, which publishes it too) and what a filter or a resolved search is cut to here.
 */
export const AUDIT_LIST_MAX_IDS = 200
const FRAMEWORK_GROUP_IDS: ReadonlySet<string> = new Set(Object.keys(FRAMEWORK_AUDIT_GROUPS))
const PERSONAL_COPY: ReadonlySet<string> = new Set(PERSONAL_COPY_AUDIT_ACTIONS)

/**
 * What is wrong with an app's `auditVerbGroups`, one line per problem; empty when it is well formed or absent. With
 * `sizes: false` a group's size is not judged: the `audit-seam` check judges it, while loading the list's groups leaves
 * an oversized group to fail only the filter that names it.
 */
export function auditVerbGroupProblems(groups: unknown, { sizes = true }: { sizes?: boolean } = {}): string[] {
    if (groups === undefined) return []
    if (typeof groups !== 'object' || groups === null || Array.isArray(groups))
        return ['auditVerbGroups is not an object of group ids to lists of verbs']
    const problems: string[] = []
    const seen = new Map<string, string>()
    for (const [id, verbs] of Object.entries(groups)) {
        if (!GROUP_ID.test(id))
            problems.push(`group "${id}" is not an id (lower-case letters, digits and hyphens, at most 63)`)
        else if (FRAMEWORK_GROUP_IDS.has(id)) problems.push(`group "${id}" is one of SSSB's own groups`)
        if (!Array.isArray(verbs) || verbs.length === 0) {
            problems.push(`group "${id}" lists no verbs`)
            continue
        }
        if (sizes && verbs.length > AUDIT_LIST_MAX_IDS)
            problems.push(`group "${id}" lists ${verbs.length} verbs, over the ${AUDIT_LIST_MAX_IDS} a filter may hold`)
        for (const verb of verbs as unknown[]) {
            if (typeof verb !== 'string' || !isAuditVerb(verb))
                problems.push(`group "${id}" lists ${JSON.stringify(verb)}, which is not an audit verb`)
            else if (PERSONAL_COPY.has(verb))
                problems.push(`group "${id}" lists ${verb}, which the list never shows (a person's own copy)`)
            else if (seen.has(verb)) problems.push(`${verb} is in both group "${seen.get(verb)}" and group "${id}"`)
            else seen.set(verb, id)
        }
    }
    return problems
}

/** The audit seam's `auditVerbGroups`, looked up rather than imported by name since an app need not export it. */
export function seamAuditVerbGroups(): unknown {
    return 'auditVerbGroups' in auditSeam ? (auditSeam as Record<string, unknown>)['auditVerbGroups'] : undefined
}

/**
 * The list's groups: the app's, in the order it declares them, then SSSB's, less any verb the app claimed (a group
 * left with none is dropped). Throws, naming the problems, when the app's are malformed; the conformance suite's
 * `audit-seam` check fails the app first.
 */
export function auditGroupsOf(appGroups: unknown): AuditGroup[] {
    const problems = auditVerbGroupProblems(appGroups, { sizes: false })
    if (problems.length > 0)
        throw new Error(`SSSB: the audit seam's auditVerbGroups is malformed: ${problems.join('; ')}`)
    const app = Object.entries((appGroups ?? {}) as AuditVerbGroups).map(([id, verbs]): AuditGroup => ({
        id,
        owner: 'app',
        verbs: [...verbs],
    }))
    const claimed = new Set(app.flatMap((group) => group.verbs))
    const framework = Object.entries(FRAMEWORK_AUDIT_GROUPS)
        .map(([id, verbs]): AuditGroup => ({ id, owner: 'framework', verbs: verbs.filter((v) => !claimed.has(v)) }))
        .filter((group) => group.verbs.length > 0)
    return [...app, ...framework]
}

/** Where a group's label lives in the merged catalog. */
export function auditGroupLabelKey(group: Pick<AuditGroup, 'id' | 'owner'>): string {
    return group.owner === 'framework' ? `auditList.groups.${group.id}` : `auditGroups.${group.id}`
}

/**
 * The filters a page holds in its URL. Every field is optional; a day is `YYYY-MM-DD` in the zone the screen shows
 * times in (turned into instants on the server with `zonedDayStart` / `zonedDayEnd`), and `to` is inclusive.
 */
export interface AuditListQuery {
    group?: string
    actor?: string
    from?: string
    to?: string
    q?: string
    /**
     * List failed sign-ins (`sign-in.failed`, a refused personal API token) too: `failed=1` in the URL. Without it they
     * are left out, whatever the other filters say, the `sign-ins` group included: a token a script keeps sending after
     * it was revoked would otherwise crowd out the team's activity.
     */
    failed?: boolean
}

/** The verb the list leaves out unless the reader asks for it (`AuditListQuery.failed`). */
export const FAILED_SIGN_IN_ACTION = 'sign-in.failed' satisfies FrameworkAuditAction

/** The shortest and longest search term, in code points, once trimmed. */
const AUDIT_SEARCH_MIN = 2
const AUDIT_SEARCH_MAX = 100
const ACTOR_MAX = 256

/**
 * Which page of a walk the list shows, as its URL holds it (safeinsights/sssb#557), beside the filters: so a reload,
 * the browser's Back and Forward, and a shared link land on the same page.
 *
 * - `cursor`: where the page starts, the `nextCursor` the page before it answered with; absent on the first page.
 * - `back`: where each page between the first and this one starts, oldest first, so Previous can return to the page
 *   before. At most {@link AUDIT_LIST_BACK_MAX}: past that many, the oldest are dropped, and Previous from the oldest
 *   page kept returns to the first page.
 *
 * A cursor carries no filter and no scope (`@sssb/kit/db/audit-list`): a page re-applies the URL's filters, and the
 * server reads the session's own team whatever a cursor says.
 */
export interface AuditListPosition {
    cursor?: string
    back?: readonly string[]
}

/** The most page starts {@link AuditListPosition}'s `back` holds. */
export const AUDIT_LIST_BACK_MAX = 20

/** What joins `back`'s cursors in the URL: a character no cursor holds (they are base64url). */
const BACK_SEPARATOR = '.'

/** A parsed query and position, or the field that made it invalid (answer 400, or send the page to its plain path). */
export type AuditListQueryParse =
    | { kind: 'query'; query: AuditListQuery; position: AuditListPosition }
    | { kind: 'invalid'; field: keyof AuditListQuery | keyof AuditListPosition }

type ParamSource = URLSearchParams | Readonly<Record<string, string | readonly string[] | undefined>>

const QUERY_FIELDS = ['group', 'actor', 'from', 'to', 'q'] as const

/** The URL's value for {@link AuditListQuery.failed}: the one value it takes. */
const FAILED_ON = '1'

/** Every value `params` holds for `name`. */
function valuesOf(params: ParamSource, name: string): string[] {
    if (params instanceof URLSearchParams) return params.getAll(name)
    const value = params[name]
    return value === undefined ? [] : typeof value === 'string' ? [value] : [...value]
}

const CONTROL = /\p{Cc}/u

/**
 * The list's query and position from a page's `searchParams` or a route's `URLSearchParams`, total: an empty value is
 * an absent one, other parameters are ignored, and anything else malformed (a field given twice, a group that is not a
 * group's shape, an actor holding a `:` but one of SSSB's writers' `system:<name>`, a day that is no calendar day in
 * 1970..9998, `from` after `to`, a search term too short or too long, a `failed` other than `1`, a cursor that is no
 * keyset cursor, a `back` without a cursor, or holding more than {@link AUDIT_LIST_BACK_MAX} or one that is no cursor)
 * is `invalid`. Whether a
 * group or an actor is one the reader is OFFERED is the server's to check, and whether a cursor's row id is one its
 * table holds (`parseDbKeysetCursor`): this reads shapes only.
 */
export function parseAuditListQuery(params: ParamSource): AuditListQueryParse {
    const query: AuditListQuery = {}
    for (const field of QUERY_FIELDS) {
        const values = valuesOf(params, field)
        if (values.length > 1) return { kind: 'invalid', field }
        const raw = values[0]
        const value = field === 'q' ? raw?.trim() : raw
        if (value === undefined || value === '') continue
        if (CONTROL.test(value)) return { kind: 'invalid', field }
        const valid =
            field === 'group'
                ? GROUP_ID.test(value)
                : field === 'actor'
                  ? value.length <= ACTOR_MAX && (!value.includes(':') || auditSystemWriterName(value) !== null)
                  : field === 'q'
                    ? Array.from(value).length >= AUDIT_SEARCH_MIN && Array.from(value).length <= AUDIT_SEARCH_MAX
                    : isFilterDay(value)
        if (!valid) return { kind: 'invalid', field }
        query[field] = value
    }
    if (query.from !== undefined && query.to !== undefined && query.from > query.to)
        return { kind: 'invalid', field: 'to' }
    const failed = valuesOf(params, 'failed')
    if (failed.length > 1 || (failed[0] !== undefined && failed[0] !== '' && failed[0] !== FAILED_ON))
        return { kind: 'invalid', field: 'failed' }
    if (failed[0] === FAILED_ON) query.failed = true
    const position = parsePosition(params)
    return 'field' in position ? { kind: 'invalid', field: position.field } : { kind: 'query', query, position }
}

/** Whether `value` is a keyset cursor naming a position (`parseKeysetCursor`). */
function isCursor(value: string): boolean {
    return parseKeysetCursor(value).kind === 'after'
}

/** The URL's position, or the field that made it invalid. */
function parsePosition(params: ParamSource): AuditListPosition | { field: keyof AuditListPosition } {
    const cursors = valuesOf(params, 'cursor')
    const backs = valuesOf(params, 'back')
    if (cursors.length > 1) return { field: 'cursor' }
    if (backs.length > 1) return { field: 'back' }
    const cursor = cursors[0] ?? ''
    const back = backs[0] ?? ''
    if (cursor === '') return back === '' ? {} : { field: 'back' }
    if (!isCursor(cursor)) return { field: 'cursor' }
    if (back === '') return { cursor }
    const earlier = back.split(BACK_SEPARATOR)
    if (earlier.length > AUDIT_LIST_BACK_MAX || !earlier.every(isCursor)) return { field: 'back' }
    return { cursor, back: earlier }
}

/**
 * The query, and the position when one is given, as a URL's search string without the `?`: the filters in a fixed
 * order, then `failed`, then `cursor` and `back`, absent ones left out. The first page has no position.
 */
export function auditListQueryString(query: AuditListQuery, position: AuditListPosition = {}): string {
    const params = new URLSearchParams()
    for (const field of QUERY_FIELDS) {
        const value = query[field]
        if (value !== undefined && value !== '') params.set(field, value)
    }
    if (query.failed === true) params.set('failed', FAILED_ON)
    if (position.cursor !== undefined && position.cursor !== '') {
        params.set('cursor', position.cursor)
        if (position.back !== undefined && position.back.length > 0)
            params.set('back', position.back.join(BACK_SEPARATOR))
    }
    return params.toString()
}

/**
 * The page after the one at `position`, which answered `nextCursor`: it starts there, and remembers where this one
 * started, keeping the {@link AUDIT_LIST_BACK_MAX} most recent.
 */
export function nextAuditListPosition(position: AuditListPosition, nextCursor: string): AuditListPosition {
    const back = position.cursor === undefined ? [] : [...(position.back ?? []), position.cursor]
    const kept = back.slice(-AUDIT_LIST_BACK_MAX)
    return kept.length === 0 ? { cursor: nextCursor } : { cursor: nextCursor, back: kept }
}

/**
 * The page before the one at `position`: where the last of `back` starts, or the first page when `back` is empty (or
 * its oldest pages were dropped). The first page's previous is the first page.
 */
export function previousAuditListPosition(position: AuditListPosition): AuditListPosition {
    const back = position.back ?? []
    const cursor = back.at(-1)
    if (position.cursor === undefined || cursor === undefined) return {}
    const earlier = back.slice(0, -1)
    return earlier.length === 0 ? { cursor } : { cursor, back: earlier }
}

/**
 * The search a server resolved a term to, and the filters of one walk: lists of values, never text. A row matches the
 * search when ANY of its lists holds the row's value; an empty `verbs` or `actorIds` filter, or a search with nothing
 * in it, admits no row. The same meaning in SQL (`@sssb/kit/db/audit-list`) and in memory
 * ({@link filterAuditRowsInMemory}).
 */
export interface AuditSubjectRef {
    type: string
    id: string
}
export interface AuditRowSearch {
    verbs?: readonly string[]
    actorIds?: readonly string[]
    subjects?: readonly AuditSubjectRef[]
}
export interface AuditRowFilter {
    verbs?: readonly string[]
    actorIds?: readonly string[]
    search?: AuditRowSearch
    /** An instant (ISO 8601, naming its zone): rows at or after it. */
    from?: string
    /** An instant (ISO 8601, naming its zone): rows strictly before it. */
    to?: string
    /**
     * Whether failed sign-ins ({@link FAILED_SIGN_IN_ACTION}) are listed: only when this is `true`. Left out, they are
     * not, whatever `verbs` or `search` hold (`AuditListQuery.failed`).
     */
    failedSignIns?: boolean
}

/** A row as the list reads it: the columns of `audit_events` a filter or a line needs. */
export interface AuditListRow {
    id: string
    /** The row's instant, ISO 8601. */
    at: string
    orgId: string
    actorUserId: string
    action: string
    subjectType: string
    subjectId: string | null
    detail?: unknown
    /**
     * How the actor proved who they were (`credential_kind`, migration 0014): `session`, `api-token`, `service-key`,
     * `inbound-email`, or a kind of the app's own; null (or absent) where the writer recorded none.
     */
    credentialKind?: string | null
}

/**
 * An ISO 8601 instant that names its zone: a date, a time to the minute (seconds and up to six fraction digits
 * optional), and `Z` or an offset. Without the zone Postgres would read the bound in the session's time zone, which no
 * adapter pins.
 */
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2}))$/

/**
 * Whether `text` is an instant {@link INSTANT} describes on a real calendar day, in a year `timestamptz` holds: what a
 * filter's `from` and `to` must be, in SQL (`@sssb/kit/db/audit-list`) and in memory alike.
 */
export function isAuditInstant(text: string): boolean {
    const match = INSTANT.exec(text)
    if (match === null) return false
    const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] = match
        .slice(1)
        .map((part) => (part === undefined ? undefined : Number(part)))
    if (year! < 1 || hour! > 23 || minute! > 59 || second > 59 || offsetHour > 15 || offsetMinute > 59) return false
    // Round-trip the date, so a day the month does not have (`2021-02-30`) is refused rather than rolled over.
    const date = new Date(Date.UTC(2000, month! - 1, day!))
    date.setUTCFullYear(year!)
    return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

/** An instant in microseconds since the epoch, so instants compare to the microsecond, as SQL compares them. */
function instantKey(at: string): number {
    const ms = Date.parse(at)
    if (Number.isNaN(ms)) throw new Error('SSSB: filterAuditRowsInMemory: a row or a bound holds no instant')
    // `Date.parse` keeps milliseconds (truncating); the digits below them are taken from the text.
    const belowMs = Number((/\.\d{3}(\d{1,3})/.exec(at)?.[1] ?? '').padEnd(3, '0'))
    return ms * 1000 + belowMs
}

/**
 * {@link AuditRowFilter} over rows in memory, as the static demo's twin holds them: the org's rows only, never a
 * person's own copy, newest first with the id breaking ties, as the server's query returns them. The tenant is the
 * caller's to hold: hand it one tenant's rows (the server's query gets its tenant from `withTenant`). Page the result with
 * `keysetPageInMemory` (`@sssb/kit/core/keyset`).
 */
export function filterAuditRowsInMemory<Row extends AuditListRow>(
    rows: readonly Row[],
    scope: { orgId: string },
    filter: AuditRowFilter,
): Row[] {
    const { verbs, actorIds, search, from, to, failedSignIns } = filter
    for (const bound of [from, to])
        if (bound !== undefined && !isAuditInstant(bound))
            throw new Error('SSSB: filterAuditRowsInMemory: a bound is not an ISO 8601 instant with a zone')
    const fromAt = from === undefined ? undefined : instantKey(from)
    const toAt = to === undefined ? undefined : instantKey(to)
    const searched = (row: Row) =>
        search === undefined ||
        (search.verbs ?? []).includes(row.action) ||
        (search.actorIds ?? []).includes(row.actorUserId) ||
        (search.subjects ?? []).some((s) => s.type === row.subjectType && s.id === row.subjectId)
    return rows
        .filter(
            (row) =>
                row.orgId === scope.orgId &&
                !PERSONAL_COPY.has(row.action) &&
                (failedSignIns === true || row.action !== FAILED_SIGN_IN_ACTION) &&
                (verbs === undefined || verbs.includes(row.action)) &&
                (actorIds === undefined || actorIds.includes(row.actorUserId)) &&
                (fromAt === undefined || instantKey(row.at) >= fromAt) &&
                (toAt === undefined || instantKey(row.at) < toAt) &&
                searched(row),
        )
        .map((row) => ({ row, key: instantKey(row.at) }))
        .sort((a, b) =>
            a.key !== b.key ? (a.key < b.key ? 1 : -1) : a.row.id < b.row.id ? 1 : a.row.id > b.row.id ? -1 : 0,
        )
        .map(({ row }) => row)
}

/**
 * Who acted, as it reaches a browser: never an id. A person is their name as the reader's people source gives it, or
 * nobody named; an erased person is that alone, the pseudonym left on the server; a machine is "a service
 * credential", its id left there too. The reader is offered ids only as the actor filter's options.
 */
export type AuditActorWire =
    | { kind: 'person'; label: string | null }
    | { kind: 'erased' }
    | { kind: 'system'; name: string }
    | { kind: 'machine' }

/** An actor as {@link resolveAuditActor} resolved it, made fit for a browser. */
export function auditActorWire(actor: AuditActorView): AuditActorWire {
    switch (actor.kind) {
        case 'person':
            return { kind: 'person', label: actor.label }
        case 'erased':
            return { kind: 'erased' }
        case 'system':
            return { kind: 'system', name: actor.name }
        case 'machine':
            return { kind: 'machine' }
    }
}

/** Who acted, in words: `auditActorLabel`'s, but a machine, whose id the wire does not carry, is `auditList.actor.machine`. */
export function auditWireActorLabel(translator: AuditTranslator, actor: AuditActorWire): string {
    switch (actor.kind) {
        case 'person':
            return auditActorLabel(translator, { kind: 'person', id: '', label: actor.label })
        case 'erased':
            return auditActorLabel(translator, { kind: 'erased', pseudonym: '' })
        case 'system':
            return auditActorLabel(translator, actor)
        case 'machine':
            // A key no row writes: a constant, never built from a row.
            return (translator as unknown as (key: string) => string)('auditList.actor.machine')
    }
}

/** The credential kinds SSSB words itself on a row (`auditList.credential.<kind>`); every other kind but `session` is "another". */
const WORDED_CREDENTIALS: ReadonlySet<string> = new Set([
    'api-token',
    'service-key',
    'inbound-email',
] satisfies ReadonlyArray<Exclude<FrameworkPersonCredentialKind, 'session'> | 'service-key'>)

/**
 * The catalog key of the badge a row shows for how its actor proved who they were, or null for none: none for a
 * session, or where no credential was recorded; `auditList.credential.<kind>` for SSSB's own kinds; and
 * `auditList.credential.other` for any other (an app's own kind), so the kind's own text is never shown.
 */
export function auditCredentialLabelKey(kind: string | null | undefined): string | null {
    if (kind === null || kind === undefined || kind === 'session') return null
    return `auditList.credential.${WORDED_CREDENTIALS.has(kind) ? kind : 'other'}`
}

/** What an app's detail hook adds to a row: a line of text, and a link to the subject while it exists. */
export interface AuditRowExtra {
    detail?: string
    href?: string
}

/** One row as the screen shows it, built on the server. */
export interface AuditListItem {
    id: string
    at: string
    action: string
    /** For SSSB's verbs, which thing it acted on (`auditWhich`); null for an app's, whose detail its hook gives. */
    which: string | null
    actor: AuditActorWire
    /**
     * The credential's kind (`AuditListRow.credentialKind`), or null where none was recorded: always set by
     * `toAuditListItems`, optional so an item written by hand (a story, a test) need not say. The screen shows a badge
     * for any kind but `session`, worded from the catalog, never the kind itself (`auditCredentialLabelKey`).
     */
    credentialKind?: string | null
    detail?: string
    href?: string
}

/**
 * Whether `value`, or any key or string inside it, holds an erasure token, in any letter case. Past 8 levels an
 * object counts as holding one: a check that gives up must withhold, never pass.
 */
function holdsErasureToken(value: unknown, depth = 0): boolean {
    if (typeof value === 'string') return value.toLowerCase().includes(ERASURE_TOKEN)
    if (typeof value !== 'object' || value === null) return false
    if (depth > 8) return true
    return Object.entries(value).some(([key, child]) => holdsErasureToken(key) || holdsErasureToken(child, depth + 1))
}

/** How many times a path is percent-decoded looking for a token; one still changing after that is withheld. */
const DECODE_ROUNDS = 4

/**
 * Whether a path holds an erasure token, as written or percent-decoded, as often as it nests (an encoded path inside a
 * query parameter): each round decodes every `%XX` escape to its byte as a character, which never throws, so a lone
 * `%` or a non-UTF-8 escape is no reason to drop a link. A path still changing after {@link DECODE_ROUNDS} rounds
 * counts as holding one.
 */
function pathHoldsErasureToken(path: string): boolean {
    let text = path.replace(/\+/g, ' ')
    for (let round = 0; round <= DECODE_ROUNDS; round++) {
        if (holdsErasureToken(text)) return true
        const decoded = text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
        if (decoded === text) return false
        text = decoded
    }
    return true
}

/** A row as a detail hook sees it: never its actor. */
export interface AuditHookRow {
    id: string
    action: string
    at: string
    subjectType: string
    subjectId: string | null
    detail: unknown
    /**
     * How the actor proved who they were: `AuditListRow.credentialKind`, null where none was recorded. Always set on
     * the rows SSSB hands a hook; optional so a row an app's test seeds (`expectAuditHooksScoped`) need not say.
     */
    credentialKind?: string | null
}

/**
 * The rows an app's detail hook may see, as {@link AuditHookRow}s: never one whose subject, or any key or string of
 * whose detail, an erasure replaced with a token, so no hook can look a token up and no detail is shown for what an
 * erased person was; and never a row's actor, which is not copied.
 */
export function auditHookRows(rows: readonly AuditListRow[]): AuditHookRow[] {
    return rows
        .filter((row) => !holdsErasureToken(row.subjectId) && !holdsErasureToken(row.detail))
        .map((row) => ({
            id: row.id,
            action: row.action,
            at: row.at,
            subjectType: row.subjectType,
            subjectId: row.subjectId,
            detail: row.detail ?? null,
            credentialKind: row.credentialKind ?? null,
        }))
}

/**
 * What is kept of a hook's answer for one row: a `detail` that is a string, cut to 120 code points; an `href` that is a
 * path on this origin (`sameOriginPath`), so never a script or another site. Either is dropped when it holds an
 * erasure token, an `href` percent-decoded too, which would tie the rows of an erased person together.
 */
export function auditRowExtra(answer: unknown): AuditRowExtra {
    if (typeof answer !== 'object' || answer === null) return {}
    const { detail, href } = answer as { detail?: unknown; href?: unknown }
    const extra: AuditRowExtra = {}
    if (typeof detail === 'string' && detail.trim() !== '' && !holdsErasureToken(detail))
        extra.detail = clipAuditText(detail)
    const path = sameOriginPath(href)
    if (path !== null && !pathHoldsErasureToken(path)) extra.href = path
    return extra
}

/**
 * The rows of one page as the screen shows them. `actors` are the names the reader's people source gave for the
 * rows' org (`auditActorsOf`); `extras` are the hooks' answers, already passed through {@link auditRowExtra}.
 */
export function toAuditListItems(
    rows: readonly AuditListRow[],
    actors: AuditActors | null,
    extras: ReadonlyMap<string, AuditRowExtra> = new Map(),
): AuditListItem[] {
    return rows.map((row) => {
        const which = auditWhich(row)
        const extra = extras.get(row.id)
        return {
            id: row.id,
            at: row.at,
            action: row.action,
            // An erasure rewrites a detail string equal to the person's id or address, which `which` can repeat.
            which: which === null || holdsErasureToken(which) ? null : which,
            actor: auditActorWire(resolveAuditActor(row, actors)),
            credentialKind: row.credentialKind ?? null,
            // By name, so nothing else an extra carries can stand in for the fields above.
            ...(extra?.detail === undefined ? {} : { detail: extra.detail }),
            ...(extra?.href === undefined ? {} : { href: extra.href }),
        }
    })
}

/**
 * The shape of the audit seam's optional `auditListSubject`: the subject a person's read of the list is authorized on,
 * for an app under a fixed org source, where SSSB's `AuditEvent` admits no one. Return one of the app's own subjects,
 * which its `appAbilityRules` grant to its own admins from its own data, never one of SSSB's.
 *
 *     export const auditListSubject: AuditListSubjectOf = (user) => ({ type: 'Desk', orgId: user.orgSlug })
 */
export type AuditListSubjectOf = (user: AuthUser) => AbilitySubject & { type: AppSubjectType | 'AuditEvent' }

/**
 * The same export on the server-only seam (`src/app-config/server.ts`), which may read the deployment's parameters or
 * the database, and so may answer with a promise: name the app's admins from its own data. Export it from one seam:
 * both is refused when the list is read.
 *
 *     export const auditListSubject: ServerAuditListSubjectOf = async (user) => ({ type: 'Desk', orgId: user.orgSlug })
 */
export type ServerAuditListSubjectOf = (
    user: AuthUser,
) =>
    | (AbilitySubject & { type: AppSubjectType | 'AuditEvent' })
    | Promise<AbilitySubject & { type: AppSubjectType | 'AuditEvent' }>

/**
 * `text` for matching: lower-cased in the reader's locale first (so a Turkish `İ` is an `i`), then its Latin accents
 * dropped (U+0300 to U+036F, after decomposing), and composed again. Marks that are letters' own in other scripts (a
 * dakuten, a Devanagari vowel sign) are kept.
 */
function folded(text: string, locale: string): string {
    return text
        .toLocaleLowerCase(locale)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .normalize('NFC')
}

/** Whether `text` holds `term`, in the reader's locale, letter case and accents aside (`escalacion`, `Escalación`). */
function holds(text: string, term: string, locale: string): boolean {
    return folded(text, locale).includes(folded(term, locale))
}

/** A translator read by any key, for the catalog's own lists of verbs and system writers. */
function rawCatalog(translator: AuditTranslator): { has(key: string): boolean; raw(key: string): unknown } {
    return translator as unknown as { has(key: string): boolean; raw(key: string): unknown }
}

/** The verbs the app labels in its catalog (`auditActions.<verb>`), read from the merged catalog. */
function labelledAppVerbs(translator: AuditTranslator): string[] {
    const t = rawCatalog(translator)
    if (!t.has('auditActions')) return []
    const verbs: string[] = []
    const walk = (node: unknown, prefix: string) => {
        if (typeof node === 'string') verbs.push(prefix)
        else if (typeof node === 'object' && node !== null)
            for (const [key, child] of Object.entries(node)) walk(child, prefix ? `${prefix}.${key}` : key)
    }
    walk(t.raw('auditActions'), '')
    return verbs.filter(isAuditVerb)
}

/**
 * SSSB's own writers the catalog names (`auditTrail.systemActors.<name>`), by name: the writers the list offers as
 * actors and search matches by label. A `system:` writer the catalog does not name reads as "System" and is neither.
 */
export function auditSystemWriters(translator: AuditTranslator): string[] {
    const t = rawCatalog(translator)
    const node = t.has('auditTrail.systemActors') ? t.raw('auditTrail.systemActors') : undefined
    return typeof node === 'object' && node !== null
        ? Object.keys(node).filter((name) => /^[a-z0-9][a-z0-9-]*$/i.test(name))
        : []
}

/** A writer's name as an actor id holds it: `system:` and one catalog segment. */
const SYSTEM_WRITER_ID = /^system:([a-z0-9][a-z0-9-]*)$/i

/** The writer's name when `actorId` is one of SSSB's writers' shape (`system:scheduler`), else null. */
export function auditSystemWriterName(actorId: string): string | null {
    return SYSTEM_WRITER_ID.exec(actorId)?.[1] ?? null
}

/**
 * The actors the list's "Who" filter offers, from the team's recent actor ids (`listAuditActorIds`, most recent
 * first): the people `actors` names, as the list shows them, then SSSB's writers among the ids that the catalog names
 * (`auditSystemWriters`), labelled as their rows read ("The scheduler"). Never an unnamed person, an erased person's
 * pseudonym, a machine, or a `system:` id the catalog does not name. The same for the server and the static demo.
 */
export function auditActorOptions(
    ids: readonly string[],
    actors: AuditActors,
    translator: AuditTranslator,
): Array<{ id: string; label: string }> {
    const people = ids.flatMap((id) => {
        const view = resolveAuditActor({ orgId: actors.orgId, actorUserId: id }, actors)
        return view.kind === 'person' && view.label !== null ? [{ id, label: view.label }] : []
    })
    const named: ReadonlySet<string> = new Set(auditSystemWriters(translator))
    const writers = [...new Set(ids)].flatMap((id) => {
        const name = auditSystemWriterName(id)
        return name !== null && named.has(name)
            ? [{ id, label: auditActorLabel(translator, { kind: 'system', name }) }]
            : []
    })
    return [...people, ...writers]
}

/** The fewest characters a search term holds once folded. */
const AUDIT_SEARCH_FOLDED_MIN = 2

/**
 * What a search term finds, as SSSB itself resolves it, for the server and the static demo alike: the verbs whose label
 * (in the reader's language) or name holds it, among SSSB's (less a person's own copy), the app's labelled
 * (`auditActions`) and the grouped ones; the people among `offered` whose shown label holds it; and SSSB's writers
 * whose label holds it (named by SSSB, never taken from a source). Matching sets letter case and Latin accents aside.
 * Each list holds at most 200. The app's own subjects are the server's to add. Null when the term folds to fewer than
 * two characters (accents alone), which would match every label.
 */
export function resolveAuditSearch(
    term: string,
    translator: AuditTranslator,
    locale: string,
    groups: readonly AuditGroup[],
    offered: ReadonlyArray<{ id: string; label: string }>,
): AuditRowSearch | null {
    if (Array.from(folded(term, locale).trim()).length < AUDIT_SEARCH_FOLDED_MIN) return null
    const personalCopy: ReadonlySet<string> = new Set(PERSONAL_COPY_AUDIT_ACTIONS)
    const candidates = new Set([
        ...FRAMEWORK_AUDIT_ACTIONS.filter((verb) => !personalCopy.has(verb)),
        ...labelledAppVerbs(translator),
        ...groups.flatMap((group) => group.verbs),
    ])
    const verbs = [...candidates]
        .filter(
            (verb) => holds(verb, term, locale) || holds(auditActionLabel(translator, { action: verb }), term, locale),
        )
        .slice(0, AUDIT_LIST_MAX_IDS)
    const people = offered
        .filter((person) => !person.id.includes(':') && holds(person.label, term, locale))
        .map((person) => person.id)
    const writers = auditSystemWriters(translator)
        .filter((name) => holds(auditActorLabel(translator, { kind: 'system', name }), term, locale))
        .map((name) => `system:${name}`)
    return { verbs, actorIds: [...new Set([...people, ...writers])].slice(0, AUDIT_LIST_MAX_IDS) }
}
