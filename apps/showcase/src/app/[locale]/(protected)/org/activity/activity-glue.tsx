'use client'

import type { Route } from 'next'
import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuditListScreen } from '@sssb/kit/components/audit-list-screen'
import { useKitFetch } from '@sssb/kit/components/kit-fetch'
import { useDisplayTimeZone } from '@sssb/kit/components/time-zone'
import {
    type AuditGroup,
    type AuditListItem,
    type AuditListPosition,
    type AuditListQuery,
    auditListQueryString,
    nextAuditListPosition,
    previousAuditListPosition,
} from '@sssb/kit/core/audit-list'

interface Page {
    items: AuditListItem[]
    nextCursor: string | null
    groups: Array<Pick<AuditGroup, 'id' | 'owner'>>
    actors?: Array<{ id: string; label: string }>
}

/** What the list shows: the rows of the page `key` names (its filters, cursor and zone), and whether reading it failed. */
interface View {
    key: string | null
    rows: AuditListItem[]
    nextCursor: string | null
    failed: boolean
}

/**
 * The team's activity: the filters and the page are the URL's (the page reads them), the fetching is here, the screen
 * is SSSB's. Previous and Next push a history entry, so Back returns to the page before; new filters replace it.
 */
export function ActivityGlue({ query, position }: { query: AuditListQuery; position: AuditListPosition }) {
    const router = useRouter()
    const pathname = usePathname()
    const zone = useDisplayTimeZone()
    // `fetch` that rides out a waking database and sends a refused session to sign in (`@sssb/kit/components/kit-fetch`).
    const fetchJson = useKitFetch()
    const filters = auditListQueryString(query)
    const cursor = position.cursor ?? null
    // What the rows on screen answer: the filters, the page's start and the zone its days are read in.
    const key = `${filters}|${cursor ?? ''}|${zone ?? ''}`
    // The rows on screen and what they answer; a failure belongs to the page it answered.
    const [view, setView] = useState<View>({ key: null, rows: [], nextCursor: null, failed: false })
    // A page is being read: said as loading, and Previous and Next wait for it.
    const [reading, setReading] = useState(false)
    const [groups, setGroups] = useState<Page['groups']>([])
    const [actors, setActors] = useState<NonNullable<Page['actors']>>([])
    // Whether the actors have been read: a first page offers them, and a later one only when asked (a reload there).
    const actorsRead = useRef(false)
    // Bumped by every load, so an answer for an older page is dropped, never shown for the newer one.
    const sequence = useRef(0)
    // The read in flight, aborted by the next one and when the page goes, so an older read stops waiting with it.
    const inFlight = useRef<AbortController | null>(null)

    const load = useCallback(async () => {
        const mine = ++sequence.current
        inFlight.current?.abort()
        const controller = new AbortController()
        inFlight.current = controller
        setReading(true)
        const params = new URLSearchParams(filters)
        // Days are the days of the zone the screen shows times in: the display zone, else the browser's.
        params.set('tz', zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
        if (cursor !== null) params.set('cursor', cursor)
        // Landed on a later page (a reload, a shared link): ask for the filter's actors once, as the first page has them.
        if (cursor !== null && !actorsRead.current) params.set('actors', '1')
        let page: Page | null = null
        try {
            const response = await fetchJson(`/api/audit?${params.toString()}`, { signal: controller.signal })
            if (response.ok) page = (await response.json()) as Page
        } catch {
            // Offline past the waits, the server could not be reached, or a newer read aborted this one: said as a
            // refusal is (an aborted read's answer is dropped below).
        }
        if (mine !== sequence.current) return
        setReading(false)
        if (page === null) {
            // A failed read of the page already shown keeps its rows; a failed new page shows none.
            setView((previous) =>
                previous.key === key
                    ? { ...previous, failed: true }
                    : { key, rows: [], nextCursor: null, failed: true },
            )
            return
        }
        setGroups(page.groups)
        if (page.actors) {
            actorsRead.current = true
            setActors(page.actors)
        }
        setView({ key, rows: page.items, nextCursor: page.nextCursor, failed: false })
    }, [key, filters, cursor, zone, fetchJson])

    useEffect(() => {
        // `load` sets state only once the response lands: syncing with an external system, as the dashboard's refreshers.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load()
    }, [load])
    useEffect(() => () => inFlight.current?.abort(), [])

    /** The URL for filters and a page of them, without the page for the first. */
    const href = (nextQuery: AuditListQuery, nextPosition: AuditListPosition = {}) => {
        const string = auditListQueryString(nextQuery, nextPosition)
        return (string ? `${pathname}?${string}` : pathname) as Route
    }
    const current = view.key === key
    const nextCursor = current && !reading ? view.nextCursor : null
    return (
        <AuditListScreen
            rows={current ? view.rows : []}
            query={query}
            groups={groups}
            actors={actors}
            hasPrevious={cursor !== null}
            hasNext={nextCursor !== null}
            loading={!current || reading}
            failed={current && !reading && view.failed}
            onPrevious={() => router.push(href(query, previousAuditListPosition(position)))}
            onNext={() => {
                if (nextCursor !== null) router.push(href(query, nextAuditListPosition(position, nextCursor)))
            }}
            onQueryChange={(next) => {
                // The same filters again, on their first page: the URL does not change, so read it again here (a failed
                // page can be retried).
                if (auditListQueryString(next) === filters && cursor === null) return void load()
                router.replace(href(next))
            }}
        />
    )
}
