import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type NotificationFeed, type NotificationItem, useNotificationFeed } from './notification-bell'

/**
 * `useNotificationFeed` (safeinsights/sssb#565): the bell's data from the app's two routes. It reads the feed on mount
 * and when its key changes, marks read only the unread rows the bell lists (by id) when it opens, and drops a read
 * answered after a later one, so a slow poll never brings back a badge already cleared.
 */

const row = (id: string, readAt: string | null = null): NotificationItem => ({
    id,
    kind: 'job.completed',
    payload: { jobId: id, jobKind: 'export-dockets', status: 'completed' },
    readAt,
    createdAt: '2026-12-18T09:00:00Z',
})

const A = 'a0000000-0000-4000-8000-000000000001'
const B = 'b0000000-0000-4000-8000-000000000002'
const C = 'c0000000-0000-4000-8000-000000000003'

/** The fetch the hook calls: each call waits until the test answers it, so the order of answers is the test's. */
const calls: { url: string; body: unknown; answer: (json: unknown) => void }[] = []

beforeEach(() => {
    calls.length = 0
    vi.stubGlobal(
        'fetch',
        vi.fn(
            (url: string, init?: RequestInit) =>
                new Promise<Response>((resolve) => {
                    calls.push({
                        url,
                        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
                        answer: (json) => resolve(Response.json(json)),
                    })
                }),
        ),
    )
})

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.unstubAllGlobals()
})

async function mount(key: { value: unknown }) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const seen = { current: undefined as unknown as NotificationFeed }
    function Probe({ refreshKey }: { refreshKey: unknown }) {
        seen.current = useNotificationFeed(refreshKey)
        return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe refreshKey={key.value} />))
    unmounts.push(() => root.unmount())
    return {
        seen,
        rerender: (value: unknown) => act(async () => root.render(<Probe refreshKey={value} />)),
    }
}

async function answer(index: number, json: unknown) {
    await act(async () => {
        calls[index]!.answer(json)
    })
}

describe('useNotificationFeed', () => {
    test('reads the feed on mount, and again when its key changes', async () => {
        const { seen, rerender } = await mount({ value: '/en/dashboard' })
        expect(calls.map((call) => call.url)).toEqual(['/api/notifications'])
        await answer(0, { items: [row(A)], unread: 1 })
        expect(seen.current.items.map((item) => item.id)).toEqual([A])
        expect(seen.current.unread).toBe(1)

        await rerender('/en/org')
        expect(calls.map((call) => call.url)).toEqual(['/api/notifications', '/api/notifications'])
    })

    test('opening marks read the unread rows it lists, by id, clears the badge at once, then reads again', async () => {
        const { seen } = await mount({ value: 'k' })
        // Two unread listed, one already read: every unread notice is listed.
        await answer(0, { items: [row(A), row(B, '2026-12-18T08:00:00Z'), row(C)], unread: 2 })
        await act(async () => seen.current.onOpen())
        expect(seen.current.unread).toBe(0)
        expect(calls[1]).toMatchObject({ url: '/api/notifications/read', body: { ids: [A, C] } })
        await answer(1, { marked: 2 })
        expect(calls[2]?.url).toBe('/api/notifications')
        // A notice that arrived since the last read was never listed: it is still unread, and the badge says so again.
        await answer(2, { items: [row(B, 'now'), row(A, 'now'), row(C, 'now')], unread: 1 })
        expect(seen.current.unread).toBe(1)
    })

    test('with more unread than it lists, opening marks them all, so the badge can clear', async () => {
        const { seen } = await mount({ value: 'k' })
        // The badge counts a third unread notice, older than the list's newest rows.
        await answer(0, { items: [row(A), row(C)], unread: 3 })
        await act(async () => seen.current.onOpen())
        expect(calls[1]).toMatchObject({ url: '/api/notifications/read', body: {} })
    })

    test('opening with nothing unread listed posts nothing, and reads again', async () => {
        const { seen } = await mount({ value: 'k' })
        await answer(0, { items: [row(A, 'then')], unread: 0 })
        await act(async () => seen.current.onOpen())
        expect(calls.map((call) => call.url)).toEqual(['/api/notifications', '/api/notifications'])
    })

    test('a read answered after a later one is dropped: a slow poll never brings back a cleared badge', async () => {
        const { seen, rerender } = await mount({ value: '/en/dashboard' })
        await answer(0, { items: [row(A)], unread: 1 })
        // A navigation starts a read (call 1), and the person opens the bell before it is answered.
        await rerender('/en/org')
        await act(async () => seen.current.onOpen())
        expect(calls[2]).toMatchObject({ url: '/api/notifications/read', body: { ids: [A] } })
        await answer(2, { marked: 1 })
        await answer(3, { items: [row(A, 'now')], unread: 0 })
        expect(seen.current.unread).toBe(0)
        // The slow read, begun before the mark, arrives last: it is dropped.
        await answer(1, { items: [row(A)], unread: 1 })
        expect(seen.current.unread).toBe(0)
        expect(seen.current.items[0]?.readAt).toBe('now')
    })
})
