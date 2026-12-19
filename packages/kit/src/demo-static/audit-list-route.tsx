import { useLocale, useTranslations } from 'next-intl'
import { useEffect } from 'react'
import { AuditListScreen } from '../components/audit-list-screen'
import { useDisplayTimeZone } from '../components/time-zone'
import { type AuditActorMember, auditActorsOf, type AuditTranslator } from '../core/audit'
import { keysetPageInMemory, parseKeysetCursor } from '../core/keyset'
import {
    type AuditListPosition,
    type AuditListRow,
    type AuditRowFilter,
    auditActorOptions,
    auditGroupsOf,
    auditListQueryString,
    filterAuditRowsInMemory,
    nextAuditListPosition,
    parseAuditListQuery,
    previousAuditListPosition,
    resolveAuditSearch,
    seamAuditVerbGroups,
    toAuditListItems,
} from '../core/audit-list'
import { zonedDayEnd, zonedDayStart } from '../core/time-zone'
import type { AuditEntry } from '../components/simulator/events-app'
import { go } from './hash-route'

/** The demo's page of the list: how many rows a page holds. */
const PAGE = 20

/**
 * The hash route of the team's activity, with its filters and its page after a `?`, as the server's page holds them in
 * its URL.
 */
export const AUDIT_ROUTE = 'org/activity'

/**
 * The static demo's twin of the activity page (safeinsights/sssb#473): the kit's own screen over the simulated world's
 * audit rows, held to the server's meaning (`@sssb/kit/core/audit-list`): the active tenant and team's rows only, never
 * a person's own copy, names for this team's members only, the same filters, search and wire. It runs no app hooks, so
 * no row has a detail line or a link, and it has no subject search.
 */
export function AuditListRoute({
    entries,
    members,
    tenantSlug,
    orgSlug,
    search,
}: {
    entries: readonly AuditEntry[]
    /** The active team's members, whose names the rows may show. */
    members: readonly AuditActorMember[]
    tenantSlug: string
    orgSlug: string
    /** The query string after the route's `?`, or ''. */
    search: string
}) {
    const locale = useLocale()
    const translator = useTranslations() as unknown as AuditTranslator
    const zone = useDisplayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    const parsed = parseAuditListQuery(new URLSearchParams(search))
    const query = parsed.kind === 'query' ? parsed.query : {}
    const position: AuditListPosition = parsed.kind === 'query' ? parsed.position : {}
    // A query that cannot be read is replaced by the plain route, as the server's page redirects: replaced, not pushed,
    // so Back leaves the page instead of returning to it.
    useEffect(() => {
        if (parsed.kind === 'invalid') window.location.replace(`#/${AUDIT_ROUTE}`)
    }, [parsed.kind])
    const groups = auditGroupsOf(seamAuditVerbGroups())
    const actors = auditActorsOf(orgSlug, members)

    // The team's rows, an entry with no team left out, in the list's shape: the demo's rows are keyed by slugs.
    const rows: AuditListRow[] = entries.flatMap((entry) =>
        entry.tenantSlug === tenantSlug && entry.orgSlug === orgSlug
            ? [{ ...entry, orgId: orgSlug, subjectId: entry.subjectId, credentialKind: null }]
            : [],
    )
    const listed = filterAuditRowsInMemory(rows, { orgId: orgSlug }, {})
    // The team's actors, most recent first: its members by name, then SSSB's writers, as the server offers them.
    const offered = auditActorOptions([...new Set(listed.map((row) => row.actorUserId))], actors, translator)

    const filter: AuditRowFilter = query.failed === true ? { failedSignIns: true } : {}
    // A query the server would answer with a 400 shows as refused, and lists nothing.
    let refused = false
    if (query.group !== undefined) {
        const group = groups.find((each) => each.id === query.group)
        if (group) filter.verbs = group.verbs
        else refused = true
    }
    if (query.actor !== undefined) {
        if (offered.some((each) => each.id === query.actor)) filter.actorIds = [query.actor]
        else refused = true
    }
    for (const [name, bound] of [
        ['from', zonedDayStart],
        ['to', zonedDayEnd],
    ] as const) {
        const day = query[name]
        if (day === undefined) continue
        const at = bound(day, zone)
        if (at === null) refused = true
        else filter[name] = at
    }
    if (query.q !== undefined) {
        const found = resolveAuditSearch(query.q, translator, locale, groups, offered)
        if (found === null) refused = true
        else filter.search = found
    }

    const matched = refused ? [] : filterAuditRowsInMemory(rows, { orgId: orgSlug }, filter)
    // One page at the URL's cursor, by the same keyset the server pages with; a cursor that names no row of the
    // filtered list starts after where it points, as the server's does.
    const after = parseKeysetCursor(position.cursor)
    const page = keysetPageInMemory(matched, (row) => ({ at: row.at, id: row.id }), {
        after: after.kind === 'after' ? after.position : null,
        limit: PAGE,
    })
    const moveTo = (next: AuditListPosition) => {
        const string = auditListQueryString(query, next)
        go(string ? `${AUDIT_ROUTE}?${string}` : AUDIT_ROUTE)
    }
    return (
        <AuditListScreen
            rows={toAuditListItems(page.rows, actors)}
            query={query}
            groups={groups.map(({ id, owner }) => ({ id, owner }))}
            actors={offered}
            hasPrevious={position.cursor !== undefined}
            hasNext={page.nextCursor !== null}
            failed={refused}
            // A page is a new history entry, so Back returns to the page before.
            onPrevious={() => moveTo(previousAuditListPosition(position))}
            onNext={() => {
                if (page.nextCursor !== null) moveTo(nextAuditListPosition(position, page.nextCursor))
            }}
            onQueryChange={(next) => {
                // New filters replace the entry, as the server's page does: Back leaves the list rather than undoing them.
                const string = auditListQueryString(next)
                window.location.replace(`#/${string ? `${AUDIT_ROUTE}?${string}` : AUDIT_ROUTE}`)
            }}
        />
    )
}
