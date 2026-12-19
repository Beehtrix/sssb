import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityGlue } from './activity-glue'

// The glue's reading of `GET /api/audit`: which answer lands, what a failure keeps, when Previous and Next are offered,
// and where they move the URL. The screen is stood in for, so each prop it is handed can be read.

const h = vi.hoisted(() => ({
    props: null as null | Record<string, unknown>,
    replace: vi.fn(),
    push: vi.fn(),
    urls: [] as string[],
    signals: [] as Array<AbortSignal | undefined>,
}))
vi.mock('@sssb/kit/components/audit-list-screen', () => ({
    AuditListScreen: (props: Record<string, unknown>) => {
        h.props = props
        return null
    },
}))
vi.mock('next/navigation', () => ({
    useRouter: () => ({ replace: h.replace, push: h.push }),
    usePathname: () => '/en/org/activity',
}))

/** A fetch the test answers when it chooses. */
let waiting: Array<(response: Response) => void> = []
const page = (ids: string[], nextCursor: string | null) =>
    new Response(JSON.stringify({ items: ids.map((id) => ({ id })), nextCursor, groups: [], actors: [] }))
const answer = async (response: Response) => {
    await act(async () => {
        waiting.shift()!(response)
    })
}
const rows = () => (h.props!['rows'] as Array<{ id: string }>).map((row) => row.id)

const unmounts: Array<() => void> = []
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    waiting = []
    h.replace.mockReset()
    h.push.mockReset()
    h.urls = []
    h.signals = []
    vi.stubGlobal(
        'fetch',
        (url: string, init?: RequestInit) =>
            new Promise<Response>((resolve) => {
                h.urls.push(url)
                h.signals.push(init?.signal ?? undefined)
                waiting.push(resolve)
            }),
    )
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.unstubAllGlobals()
})

const C1 = 'MjAyNi0xMi0xMFQwOTowMDowMS4wMDAwMDBafDAwMDAwMDAwLTAwMDAtNDAwMC04MDAwLTAwMDAwMDAwMDAwMQ'
const C2 = 'MjAyNi0xMi0xMFQwOTowMDowMi4wMDAwMDBafDAwMDAwMDAwLTAwMDAtNDAwMC04MDAwLTAwMDAwMDAwMDAwMg'

async function mount(position: { cursor?: string; back?: string[] } = {}, query: object = {}) {
    const root = createRoot(document.createElement('div'))
    await act(async () =>
        root.render(
            <NextIntlClientProvider locale="en" messages={{}}>
                <ActivityGlue query={query} position={position} />
            </NextIntlClientProvider>,
        ),
    )
    unmounts.push(() => root.unmount())
}

const applySame = () =>
    act(async () => {
        ;(h.props!['onQueryChange'] as (query: object) => void)({})
    })
const press = (name: 'onNext' | 'onPrevious') =>
    act(async () => {
        ;(h.props![name] as () => void)()
    })

describe('ActivityGlue', () => {
    it('reads the page at the URL, and moves to the next and the one before by a new history entry', async () => {
        await mount({}, { group: 'team' })
        expect(h.props!['loading']).toBe(true)
        expect(h.urls[0]).not.toContain('cursor=')
        await answer(page(['a', 'b'], C1))
        expect(rows()).toEqual(['a', 'b'])
        expect(h.props!['hasPrevious']).toBe(false)
        expect(h.props!['hasNext']).toBe(true)
        await press('onNext')
        expect(h.push).toHaveBeenCalledWith(`/en/org/activity?group=team&cursor=${C1}`)
        expect(h.replace).not.toHaveBeenCalled()
    })

    it('reads a later page from its cursor, asking once for the actors, and goes back to the page before', async () => {
        await mount({ cursor: C2, back: [C1] })
        expect(h.urls[0]).toContain(`cursor=${C2}`)
        expect(h.urls[0]).toContain('actors=1')
        await answer(page(['c'], null))
        expect(h.props!['hasPrevious']).toBe(true)
        expect(h.props!['hasNext']).toBe(false)
        await press('onPrevious')
        expect(h.push).toHaveBeenCalledWith(`/en/org/activity?cursor=${C1}`)
        // The actors were read: a later read does not ask again.
        await applySame()
        expect(h.replace).toHaveBeenCalledWith('/en/org/activity')
    })

    it('starts new filters from their first page, replacing the history entry', async () => {
        await mount({ cursor: C1 })
        await answer(page(['b'], null))
        await act(async () => {
            ;(h.props!['onQueryChange'] as (query: object) => void)({ q: 'ada' })
        })
        expect(h.replace).toHaveBeenCalledWith('/en/org/activity?q=ada')
        expect(h.push).not.toHaveBeenCalled()
    })

    it('reads again on the same filters, offering no Next while it does', async () => {
        await mount()
        await answer(page(['a'], C1))
        await applySame()
        expect(h.replace).not.toHaveBeenCalled()
        expect(h.props!['loading']).toBe(true)
        expect(h.props!['hasNext']).toBe(false)
        await answer(page(['z', 'a'], C1))
        expect(rows()).toEqual(['z', 'a'])
        expect(h.props!['hasNext']).toBe(true)
    })

    it('keeps the rows a failed re-read already showed, and says it failed', async () => {
        await mount()
        await answer(page(['a'], null))
        await applySame()
        expect(h.props!['failed']).toBe(false)
        await answer(new Response('', { status: 500 }))
        expect(rows()).toEqual(['a'])
        expect(h.props!['failed']).toBe(true)
    })

    it('drops an answer that lands after the list was read again', async () => {
        await mount()
        await applySame()
        // The first read answers last-but-one: only the newest read's rows are shown.
        await answer(page(['b'], null))
        await answer(page(['z'], null))
        expect(rows()).toEqual(['z'])
    })

    it('reads through kitFetch, which asks again after a waking database answers 503', async () => {
        await mount()
        await answer(
            new Response(JSON.stringify({ error: 'database-unavailable' }), {
                status: 503,
                headers: { 'content-type': 'application/json', 'retry-after': '1' },
            }),
        )
        // Plain `fetch` would show the 503 as a failure; kitFetch waits the second and asks again.
        expect(h.props!['failed']).toBe(false)
        await vi.waitFor(() => expect(h.urls).toHaveLength(2), { timeout: 3_000 })
        expect(h.urls[1]).toBe(h.urls[0])
        await answer(page(['a'], null))
        expect(rows()).toEqual(['a'])
        expect(h.props!['failed']).toBe(false)
    })

    it('aborts a read that a newer read replaces, and the read in flight when the page goes', async () => {
        await mount()
        await applySame()
        // kitFetch cuts each attempt of a read with a signal of its own, which follows the glue's.
        expect(h.signals[0]?.aborted).toBe(true)
        expect(h.signals[1]?.aborted).toBe(false)
        for (const unmount of unmounts.splice(0)) act(unmount)
        expect(h.signals[1]?.aborted).toBe(true)
    })
})
