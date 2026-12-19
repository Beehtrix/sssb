import * as auditSeam from '@sssb/app-config/audit'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Transaction } from 'kysely'
import { authSettings } from '../adapters/auth-tenancy'
import { abilityActorFromUser, authorize } from '../authz/authorize'
import { serverSeam, warnSeamFailed } from '../adapters/server-seam'
import { type AbilityAction, type AbilitySubject, defineAbilitiesFor } from '../core/abilities'
import { type AuditActors, type AuditTranslator, auditActorsOf, isFrameworkAuditAction } from '../core/audit'
import {
    type AuditGroup,
    type AuditHookRow,
    type AuditListItem,
    type AuditListQuery,
    type AuditListRow,
    type AuditRowExtra,
    type AuditRowFilter,
    type AuditRowSearch,
    type AuditSubjectRef,
    auditActorOptions,
    auditGroupsOf,
    auditHookRows,
    auditRowExtra,
    auditSystemWriterName,
    auditSystemWriters,
    resolveAuditSearch,
    seamAuditVerbGroups,
    toAuditListItems,
} from '../core/audit-list'
import type { KeysetPosition } from '../core/keyset'
import { PEOPLE_DIRECTORY_MAX_IDS, type PeopleDirectoryReader } from '../core/people-directory'
import { personIds } from '../core/person-ids'
import { canonicalTimeZone, zonedDayEnd, zonedDayStart } from '../core/time-zone'
import { AUDIT_LIST_MAX_IDS, auditActorActsIn, listAuditActorIds, listAuditEvents } from '../db/audit-list'
import { auditListScope, type AuditListScope } from '../db/audit-list-scope'
import { orgIdForSlug } from '../db/org-lookup'
import type { DB } from '../db/schema'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthPort, AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { NotFoundError } from '../ports/errors'
import { loadAuditActors } from './audit-actors'
import { judgeAuditListSubject } from './audit-list-subject'

/**
 * Who may read a team's audit trail as a list (safeinsights/sssb#473), and the scope the list's query reads in.
 *
 * - **The subject.** SSSB's `AuditEvent` on the session's own org: its admins and staff may read it, operators through
 *   the staff org, and nobody else (`@sssb/kit/core/abilities`). Under a fixed org source every person is `none` or
 *   `restricted` and `AuditEvent` admits no one, so the app names a subject of its OWN, `auditListSubject`, on the audit
 *   seam (`AuditListSubjectOf` in `@sssb/kit/core/audit-list`) or on the server-only seam
 *   (`ServerAuditListSubjectOf`), which its `appAbilityRules` grant to its own admins. It is one export, read here, so the route, the page and everything the list asks of later all
 *   authorize the same subject; never an argument a caller could vary.
 * - **The scope.** Only {@link authorizeAuditList} mints the scope `@sssb/kit/db/audit-list` reads in, after it
 *   authorized, from the SESSION's tenant and org: never an org a request names.
 */

/**
 * The subject a person's read of the list is authorized on: the app's `auditListSubject(user)` when it exports one, from
 * the audit seam (`src/app-config/audit.ts`) or the server-only seam (`src/app-config/server.ts`, which may read the
 * deployment's parameters or the database and answer with a promise), else `AuditEvent` on the session's org. Throws
 * when both seams export one ("export it from one seam"), and when the app's names one of SSSB's subjects other than
 * `AuditEvent`: a subject anyone may read (`Notification` with the reader as owner, say) would open the trail to all. A
 * server seam that fails to load throws too, so the list is refused rather than read on a subject the app did not name.
 */
export async function auditListSubjectFor(user: AuthUser): Promise<AbilitySubject> {
    return judgeAuditListSubject({ audit: auditSeam, server: await serverSeam() }, user)
}

/** {@link auditListSubjectFor} over a server seam already read. */
async function subjectOver(server: unknown, user: AuthUser): Promise<AbilitySubject> {
    return judgeAuditListSubject({ audit: auditSeam, server }, user)
}

/**
 * Whether the person may read their org's audit trail, without throwing for a refusal: for a page that sends a person
 * who may not elsewhere, and a link that is offered only to those who may. The same subject as
 * {@link authorizeAuditList} (`auditListSubjectFor`, the app's own under a fixed org source), so the two never disagree
 * on a person they both answer for. Where the subject cannot be had, it answers false, with a warning in the log, where
 * the other two throw: a server seam that fails to load, and an app's `auditListSubject` that throws, rejects or is
 * refused (exported from both seams, naming one of SSSB's other subjects, answering no subject).
 * It authorizes nothing: a page that shows the trail calls
 * `authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))` on its own path.
 */
export async function canReadAuditList(user: AuthUser): Promise<boolean> {
    let server: unknown
    try {
        server = await serverSeam()
    } catch (error) {
        // Only a link hangs on this answer, so a seam that cannot load hides it, in the log once, rather than turning
        // the page that offers it into a 500. The list itself (`auditListSubjectFor`) still refuses.
        warnSeamFailed(error, 'the audit list is offered to no one')
        return false
    }
    try {
        return defineAbilitiesFor(abilityActorFromUser(user, user.orgSlug)).can('read', await subjectOver(server, user))
    } catch (error) {
        // The same for a subject the app's export cannot give: the link is hidden, and the list still refuses.
        warnSubjectFailed(error)
        return false
    }
}

/** The judgements' messages already warned of, so a broken export is one line, not one per page that offers the list. */
const warnedSubjects = new Set<string>()
/** How many distinct messages are remembered before they are forgotten all at once. */
const WARNED_SUBJECTS_MAX = 100

/** Warns, once per message, that the list's subject could not be judged, naming the judgement's message. */
function warnSubjectFailed(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (warnedSubjects.has(message)) return
    if (warnedSubjects.size >= WARNED_SUBJECTS_MAX) warnedSubjects.clear()
    warnedSubjects.add(message)
    console.warn(`SSSB: the audit list's subject could not be judged, so the list is offered to no one: ${message}`)
}

/**
 * Authorizes the person's read of their org's audit trail and returns the scope the list reads in: their own tenant and
 * org, resolved from the session, with the person as its actor. A refusal is `authorize`'s `ForbiddenError`; an org
 * with no row is a `NotFoundError`, after the refusal, so nobody learns whether an org exists that they may not read.
 *
 * A route's own handler still calls `authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))` on its path, as
 * the authorization scan asks of every handler; this checks again, so the scope can never be had without it.
 */
export async function authorizeAuditList(deps: { db: DbPort }, user: AuthUser): Promise<AuditListScope> {
    authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))
    const tenantId = await tenantIdForSlug(deps.db, user.tenantSlug)
    const orgId = tenantId === null ? null : await orgIdForSlug(deps.db, tenantId, user.orgSlug)
    if (tenantId === null || orgId === null) throw new NotFoundError()
    return auditListScope({
        tenantId,
        orgId,
        orgSlug: user.orgSlug,
        // Anchored to the org's row id, as `sessionCaller` anchors one: what the list later asks of the reader is asked
        // about rows, whose `orgId` is that id, never the slug.
        actor: abilityActorFromUser(user, orgId),
    })
}

/**
 * A query the reader may not ask: a group the list does not offer, an actor it does not offer, a day a zone has no
 * instants for, or a zone that is not an IANA name. Answer it with a 400 naming `field`.
 */
export class AuditListQueryError extends Error {
    readonly field: 'group' | 'actor' | 'from' | 'to' | 'q' | 'tz'
    constructor(field: AuditListQueryError['field']) {
        super(`invalid audit list query: ${field}`)
        this.name = 'AuditListQueryError'
        this.field = field
    }
}

/**
 * What a detail hook, and a subject search, are handed with their rows: the reader's scope (one tenant, one org, the
 * reader as an actor anchored to that org's row id), and the means to read the app's own tables there and to ask what
 * the reader may see.
 */
export interface AuditHookContext {
    readonly scope: AuditListScope
    /** The reader's locale, for a detail line the app words itself. */
    readonly locale: string
    /** A transaction in the scope's tenant (RLS holds it there). Keep every lookup to `scope.orgId` too. */
    withTenant<T>(work: (trx: Transaction<DB>) => Promise<T>): Promise<T>
    /**
     * Whether the reader may `action` `subject`, by the same rules as `authorize`. Give a detail or a link only for a
     * subject this admits: a row's subject may be another org's record (a two-sided one), which the reader may not see.
     */
    can(action: AbilityAction, subject: AbilitySubject): boolean
    /**
     * The names of these people as the list shows its actors: only people the reader may see in this team, never an id
     * holding a `:`, never an erased person. Name a person in a detail only through this, never from a column of the
     * app's own. Call it outside `withTenant`'s callback, where it throws: it reads the database too, and on a
     * one-connection driver (pglite) a call inside would wait forever on the transaction it sits in.
     */
    personLabels(ids: readonly string[]): Promise<ReadonlyMap<string, string>>
}

/**
 * An app's detail hook for one of its verbs: handed the page's rows of that verb (never a row an erasure touched, never
 * an actor), it answers, by row id, a line of text and a link to the subject while it exists. Read the app's own
 * tables once for the whole batch. What it answers passes through `auditRowExtra`.
 */
export type AuditDetailResolver = (
    rows: readonly AuditHookRow[],
    context: AuditHookContext,
) => Promise<ReadonlyMap<string, AuditRowExtra>>

/** The app's detail hooks, by verb. A verb with none shows its label and actor alone. */
export type AuditDetailResolvers<Verb extends string = string> = { readonly [V in Verb]?: AuditDetailResolver }

/**
 * An app's subject search: the subjects whose own text (a ticket's title, say) holds `term`, at most
 * {@link AUDIT_LIST_MAX_IDS}, among those the reader may open in `context.scope.orgId` (`context.can`). The list then
 * shows the rows that name them. It never matches a row's detail, and an id holding a `:` is dropped.
 */
export type AuditSubjectSearch = (term: string, context: AuditHookContext) => Promise<readonly AuditSubjectRef[]>

/** One page of the list, as a route hands it to its screen. */
export interface AuditListRequest {
    /** The URL's filters, from `parseAuditListQuery`. */
    query: AuditListQuery
    /** Where the page starts: a position from `parseDbKeysetCursor`, or null for the first page. */
    after: KeysetPosition | null
    /**
     * Offer the actors on a later page too (`AuditListPage.actors`), for a reader who lands mid-walk (a reload, a shared
     * link, Back), whose screen has not read the first page. It costs a read of the team's whole trail, as a first page
     * does: ask for it once, when the screen has no actors yet.
     */
    offerActors?: boolean
    limit: number
    /** The zone the reader's screen shows times in (an IANA name): the day filters' days are its days. */
    timeZone: string
    /** A translator with no namespace over the merged catalog, in the reader's locale: search reads verb labels. */
    translator: AuditTranslator
    locale: string
}

/** The app's parts of the list: its people, its detail hooks and its subject search. Each is optional. */
export interface AuditListParts<Verb extends string = string> {
    /** The app's own people, asked after the team's members and the people directory (`loadAuditActors`). */
    appPeople?: PeopleDirectoryReader
    details?: AuditDetailResolvers<Verb>
    subjectSearch?: AuditSubjectSearch
}

/** One page of the list, for the screen. */
export interface AuditListPage {
    items: AuditListItem[]
    nextCursor: string | null
    /** The groups the filter offers, labelled at `auditGroupLabelKey(group)`. */
    groups: Array<Pick<AuditGroup, 'id' | 'owner'>>
    /**
     * The actors the filter offers, by id with the label the list shows: the org's people who acted, whom the reader's
     * people source names, then SSSB's writers who acted (`system:scheduler`, "The scheduler"). Only on a walk's first
     * page (`after` null), or a later one the request asks them on (`offerActors`); an empty list hides the actor filter.
     */
    actors?: Array<{ id: string; label: string }>
}

/** The page size the list asks for when the route is not told one. */
export const AUDIT_LIST_PAGE_SIZE = 50

/** A people source bound to the reader: names for ids, by the reader's own authorization (`loadAuditActors`). */
type PeopleSource = (ids: readonly string[]) => Promise<AuditActors>

/**
 * `source`, asked once per id in one page's loading: the offered actors, the page's actors and the hooks' names share
 * its answers, so a page asks the identity provider's member list, and the directory, as seldom as it can. The names
 * are the scope's org's (`orgId`), whatever a call returns for no id.
 */
function cachedPeople(source: PeopleSource, orgId: string): PeopleSource {
    const known = new Map<string, string | null>()
    return async (ids) => {
        const unseen = [...new Set(ids)].filter((id) => !known.has(id))
        // An id the source is never asked about (a `:` id, an empty one) is no one; the rest are asked, in the
        // source's own batches, and only an id it was asked about is recorded.
        for (const id of unseen) if (id === '' || id.includes(':')) known.set(id, null)
        const asking = unseen.filter((id) => !known.has(id))
        for (let start = 0; start < asking.length; start += PEOPLE_DIRECTORY_MAX_IDS) {
            const batch = asking.slice(start, start + PEOPLE_DIRECTORY_MAX_IDS)
            const answer = await source(batch)
            for (const id of batch) known.set(id, answer.names.get(id) ?? null)
        }
        const names = new Map<string, string>()
        for (const id of ids) {
            const label = known.get(id)
            if (label) names.set(id, label)
        }
        return { orgId, names }
    }
}

function peopleSourceFor(
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> },
    user: AuthUser,
    appPeople: PeopleDirectoryReader | undefined,
): PeopleSource {
    // Under a fixed org source SSSB's Membership rule cannot tell the app's admins from anyone, so the people are read
    // under the app's own authorization: the list's, which `authorizeAuditList` has just passed on the seam's subject
    // (never `AuditEvent` there, which admits no one). The flag is set here, and only here, for the list.
    const fixed = authSettings().orgSource.kind === 'fixed'
    return async (ids) => {
        // Never an id holding a `:` (an erasure token, a machine, a system writer), at most the reader's own source's
        // bound; an id the source does not name stays unnamed.
        const wanted = personIds(ids).slice(0, PEOPLE_DIRECTORY_MAX_IDS)
        if (wanted.length === 0) return auditActorsOf('', [])
        return loadAuditActors(deps, user, {
            ids: wanted,
            ...(appPeople ? { appPeople } : {}),
            ...(fixed ? { authorizedByApp: true } : {}),
        })
    }
}

/** Ids that are no erasure token, machine or system writer's, at most the list's bound. */
function plainIds(ids: readonly string[]): string[] {
    return personIds(ids).slice(0, AUDIT_LIST_MAX_IDS)
}

/**
 * One page of a team's audit trail, for the session's own org, after authorizing the read (`authorizeAuditList`).
 *
 * - **Filters.** A group is the verbs the list offers under it; an actor must be a person the reader's people source
 *   names, or one of SSSB's writers the catalog names, who acted in the org (`auditActorActsIn`), on every page, so no
 *   pseudonym, machine or unnamed id is a filter; a day range is turned into instants in `request.timeZone` here, never in SQL.
 *   Failed sign-ins are listed only when the query asks for them (`failed`), in every group.
 * - **Search** resolves the term to lists of values first, then filters the log by them: the verbs whose label (in
 *   the reader's language) or name holds it, the offered people whose shown label holds it, SSSB's writers whose label
 *   holds it, and the subjects the app's `subjectSearch` finds. It never reads a row's `detail` or a hook's line, and
 *   an erased person, whom no source names, is never found.
 * - **Names** come from the reader's people source (`loadAuditActors` by id: the team's members, its people
 *   directory, the app's people), for the page's actors only.
 * - **Hooks** run once per verb on the page, on rows no erasure touched and without their actors, and what they answer
 *   is kept only as `auditRowExtra` keeps it. A hook that throws leaves its rows without detail.
 *
 * Throws `ForbiddenError` for a reader the list's subject refuses, `NotFoundError` for an org with no row, and
 * {@link AuditListQueryError} for a query the reader may not ask.
 */
export async function loadAuditPage<Verb extends string = string>(
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> },
    user: AuthUser,
    request: AuditListRequest,
    parts: AuditListParts<Verb> = {},
): Promise<AuditListPage> {
    const scope = await authorizeAuditList(deps, user)
    const { query, translator, locale } = request
    const timeZone = canonicalTimeZone(request.timeZone)
    if (timeZone === undefined) throw new AuditListQueryError('tz')
    const groups = auditGroupsOf(seamAuditVerbGroups())
    const people = cachedPeople(peopleSourceFor(deps, user, parts.appPeople), scope.orgId)
    const context = hookContext(deps.db, scope, locale, people)

    // Failed sign-ins only when the reader asks, in any group: the `sign-ins` group alone still leaves them out.
    const filter: AuditRowFilter = query.failed === true ? { failedSignIns: true } : {}
    if (query.group !== undefined) {
        const group = groups.find((each) => each.id === query.group)
        if (group === undefined) throw new AuditListQueryError('group')
        filter.verbs = group.verbs
    }
    if (query.from !== undefined) {
        const from = zonedDayStart(query.from, timeZone)
        if (from === null) throw new AuditListQueryError('from')
        filter.from = from
    }
    if (query.to !== undefined) {
        const to = zonedDayEnd(query.to, timeZone)
        if (to === null) throw new AuditListQueryError('to')
        filter.to = to
    }

    // The actor filter takes a person the reader's source names, or one of SSSB's writers the catalog names, who acted
    // in the org: the same answer on every page of a walk, whoever has acted since. An unnamed id, any other `:` id and
    // an id that never acted here are refused alike.
    if (query.actor !== undefined) {
        const actor = query.actor
        const writer = auditSystemWriterName(actor)
        // Both asked, always, and refused alike: the answer never tells "the source names this id" from "this id acted
        // here". How long it takes may tell whether the id acted here (with no index on the actor, the read may scan the
        // team's whole trail for an id with none, safeinsights/sssb#507), which the reader may read anyway.
        const [names, acted] = await Promise.all([people([actor]), auditActorActsIn(deps.db, scope, actor)])
        const known = writer === null ? names.names.has(actor) : auditSystemWriters(translator).includes(writer)
        if (!known || !acted) throw new AuditListQueryError('actor')
        filter.actorIds = [actor]
    }

    // The actors the filter offers, and search matches: the org's most recent actors, people named by the reader's
    // source and SSSB's writers the catalog names. Read on a walk's first page, and on each page of a search, where a
    // person who acts mid-walk may join them.
    const offering = request.after === null || request.offerActors === true
    const needOffered = offering || query.q !== undefined
    const candidates = needOffered ? await listAuditActorIds(deps.db, scope) : []
    const offered = auditActorOptions(candidates, await people(candidates), translator)
    // Search matches people among those offered, and SSSB's writers by their labels (`resolveAuditSearch`).
    if (query.q !== undefined)
        filter.search = await resolveSearch(query.q, translator, locale, groups, offered, parts, context)

    const page = await listAuditEvents(deps.db, scope, filter, { after: request.after, limit: request.limit })
    const actors = await people(page.rows.map((row) => row.actorUserId))
    const extras = await runDetailHooks(page.rows, parts.details, context)
    return {
        items: toAuditListItems(page.rows, actors, extras),
        nextCursor: page.nextCursor,
        groups: groups.map(({ id, owner }) => ({ id, owner })),
        ...(offering ? { actors: offered } : {}),
    }
}

/** The search's lists: SSSB's own (`resolveAuditSearch`), then the app's subjects. Never the term, never a row's text. */
async function resolveSearch(
    term: string,
    translator: AuditTranslator,
    locale: string,
    groups: readonly AuditGroup[],
    offered: ReadonlyArray<{ id: string; label: string }>,
    parts: AuditListParts<string>,
    context: AuditHookContext,
): Promise<AuditRowSearch> {
    const search = resolveAuditSearch(term, translator, locale, groups, offered)
    if (search === null) throw new AuditListQueryError('q')
    const found = await searchSubjects(parts.subjectSearch, term, context)
    const subjects = found
        .filter((ref) => typeof ref?.type === 'string' && typeof ref.id === 'string' && !ref.id.includes(':'))
        .slice(0, AUDIT_LIST_MAX_IDS)
        .map(({ type, id }) => ({ type, id }))
    return { ...search, subjects }
}

/**
 * The context the list hands its hooks, for the reader `user` after authorizing their read of the list, as
 * `loadAuditPage` builds it: for an app's own tests of its hooks (`expectAuditHooksScoped`, `@sssb/kit/testing`).
 */
export async function auditHookContext(
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> },
    user: AuthUser,
    options: { locale?: string; appPeople?: PeopleDirectoryReader } = {},
): Promise<AuditHookContext> {
    const scope = await authorizeAuditList(deps, user)
    return hookContext(deps.db, scope, options.locale ?? user.locale, peopleSourceFor(deps, user, options.appPeople))
}

/**
 * The app's subject search's answer, or none: a search that throws or answers no array leaves the search to its verbs
 * and people, and is logged by name alone, never with the term.
 */
async function searchSubjects(
    search: AuditSubjectSearch | undefined,
    term: string,
    context: AuditHookContext,
): Promise<readonly AuditSubjectRef[]> {
    if (search === undefined) return []
    try {
        const found = await search(term, context)
        return Array.isArray(found) ? found : []
    } catch {
        console.warn("SSSB: the audit list's subject search failed; the search goes on without subjects")
        return []
    }
}

/** Set while a hook's own `withTenant` callback runs, so `personLabels` can refuse to be called inside it. */
const insideHookTransaction = new AsyncLocalStorage<true>()

/** The context a hook is handed: the reader's scope, a tenant transaction, the reader's abilities, and names. */
function hookContext(db: DbPort, scope: AuditListScope, locale: string, people: PeopleSource): AuditHookContext {
    const ability = defineAbilitiesFor(scope.actor)
    return {
        scope,
        locale,
        withTenant: (work) => insideHookTransaction.run(true, () => db.withTenant(scope.tenantId, work)),
        can: (action, subject) => ability.can(action, subject),
        personLabels: async (ids) => {
            // Names are read with the database too: asked from inside the hook's own transaction, they would wait on
            // it, forever on a one-connection driver (pglite), so they are refused there rather than hang the page.
            if (insideHookTransaction.getStore() === true)
                throw new Error("SSSB: call personLabels outside withTenant's callback, not inside it")
            const names = await people(ids)
            return new Map(
                plainIds(ids).flatMap((id) => {
                    const label = names.names.get(id)
                    return label === undefined ? [] : [[id, label] as const]
                }),
            )
        },
    }
}

/** The hooks' answers by row id, each kept as `auditRowExtra` keeps it, and only for a row the hook was handed. */
async function runDetailHooks(
    rows: readonly AuditListRow[],
    details: AuditDetailResolvers<string> | undefined,
    context: AuditHookContext,
): Promise<Map<string, AuditRowExtra>> {
    const extras = new Map<string, AuditRowExtra>()
    if (details === undefined) return extras
    const byVerb = new Map<string, AuditHookRow[]>()
    for (const row of auditHookRows(rows)) byVerb.set(row.action, [...(byVerb.get(row.action) ?? []), row])
    await Promise.all(
        [...byVerb].map(async ([verb, handed]) => {
            // SSSB's own verbs keep SSSB's `which`; an app's hook sees its own verbs' rows only.
            if (isFrameworkAuditAction(verb)) return
            const resolver = Object.hasOwn(details, verb) ? details[verb] : undefined
            if (typeof resolver !== 'function') return
            let answers: ReadonlyMap<string, AuditRowExtra>
            try {
                answers = await resolver(handed, context)
            } catch {
                // The verb alone: a row's data never reaches a log.
                console.warn(`SSSB: the audit list's detail hook for ${verb} failed; its rows show no detail`)
                return
            }
            if (!(answers instanceof Map)) return
            for (const row of handed) {
                const extra = auditRowExtra(answers.get(row.id))
                if (extra.detail !== undefined || extra.href !== undefined) extras.set(row.id, extra)
            }
        }),
    )
    return extras
}
