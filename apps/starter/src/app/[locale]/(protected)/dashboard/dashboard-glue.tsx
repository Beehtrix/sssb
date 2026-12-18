'use client'

import { useEffect, useRef, useState } from 'react'
import { useKitFetch } from '@sssb/kit/components/kit-fetch'
import { DashboardScreen, type DashboardUser } from '@/components/dashboard-screen'
import { ItemsCard, type Item } from '@/components/items-card'

/**
 * The first page with the rows added on this page put back above it, each once. A row can be added before the first
 * page lands: a page read after the insert already holds it, and one read before it does not, so each added row the
 * page lacks goes above the page, newest first.
 */
function withAdded(page: Item[], added: Item[]): Item[] {
    const onPage = new Set(page.map((item) => item.id))
    return [...added.filter((item) => !onPage.has(item.id)), ...page]
}

/** One page of items; no cursor is the first page. Null when the request failed, so a flaky network is a page that does not grow, not an unhandled rejection. */
async function fetchItemsPage(
    fetchJson: (input: string, init?: RequestInit) => Promise<Response>,
    after: string | null,
    signal?: AbortSignal,
): Promise<{ items: Item[]; nextCursor: string | null } | null> {
    try {
        const response = await fetchJson(
            after === null ? '/api/items' : `/api/items?cursor=${encodeURIComponent(after)}`,
            { signal: signal ?? null },
        )
        return response.ok ? ((await response.json()) as { items: Item[]; nextCursor: string | null }) : null
    } catch {
        return null
    }
}

export function DashboardGlue({ user, canCreateItem }: { user: DashboardUser; canCreateItem: boolean }) {
    // `fetch` that rides out a waking database and sends a refused session to sign in (`@sssb/kit/components/kit-fetch`).
    const fetchJson = useKitFetch()
    const [items, setItems] = useState<Item[]>([])
    // The cursor for the NEXT page, or null at the end. The glue owns fetching; the card stays a plain list.
    const [cursor, setCursor] = useState<string | null>(null)
    // The rows added on this page, newest first, for the first page to keep when it lands after them.
    const added = useRef<Item[]>([])

    useEffect(() => {
        // Sets state only once the response lands — the legitimate "sync with an external system"
        // case, so the react-hooks set-state-in-effect rule does not fire here.
        // Aborted when the page goes, so a read still waiting on a waking database stops with it.
        const left = new AbortController()
        void fetchItemsPage(fetchJson, null, left.signal).then((page) => {
            if (!page) return
            setItems(withAdded(page.items, added.current))
            setCursor(page.nextCursor)
        })
        return () => left.abort()
    }, [fetchJson])

    /** "Show older items" APPENDS the next page, so what the reader has scrolled past stays put. */
    async function loadMore() {
        const page = await fetchItemsPage(fetchJson, cursor)
        if (!page) return
        // A row added on this page can come round again on an older page when many newer rows were written before the
        // first page was read, so a row already shown is not appended twice.
        setItems((previous) => {
            const shown = new Set(previous.map((item) => item.id))
            return [...previous, ...page.items.filter((item) => !shown.has(item.id))]
        })
        setCursor(page.nextCursor)
    }

    return (
        <DashboardScreen user={user}>
            <ItemsCard
                items={items}
                canCreate={canCreateItem}
                hasMore={cursor !== null}
                onLoadMore={loadMore}
                onAdd={async (title) => {
                    // A write is not asked again after a 503: the item may have been added.
                    const response = await fetchJson('/api/items', {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ title }),
                    })
                    // A refusal rejects, so the card keeps the draft and shows its error.
                    if (!response.ok) throw new Error(`POST /api/items answered ${response.status}`)
                    const { item } = (await response.json()) as { item: Item }
                    added.current = [item, ...added.current]
                    // A first page that landed first, read after the insert, already shows it.
                    setItems((prev) => (prev.some((shown) => shown.id === item.id) ? prev : [item, ...prev]))
                }}
            />
        </DashboardScreen>
    )
}
