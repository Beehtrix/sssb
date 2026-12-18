import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { kitFetch, WakingNotice } from './kit-fetch'

/**
 * `kitFetch` (safeinsights/sssb#947, #449): a 503 `database-unavailable` is asked again after `Retry-After` (a back-off
 * without one) for up to 70 s, a GET by itself and a write only when the caller says it is repeatable, with a notice
 * after 3 s; a 401 sends the person to the security page or to sign in, with `returnTo`, except from those pages.
 */

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    Response.json(body, { status, headers })
const unavailable = (retryAfter?: string) =>
    json(
        503,
        { error: 'database-unavailable', reason: 'resuming' },
        retryAfter === undefined ? {} : { 'retry-after': retryAfter },
    )

/** A fetch that answers each call with the next of `answers`, and records what it was asked. */
function answering(...answers: Response[]) {
    const fetchMock = vi.fn(async () => answers.shift() ?? json(200, { ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
}

const waits: number[] = []
const sleep = async (ms: number) => void waits.push(ms)
const navigate = vi.fn()
const options = { locale: 'en', sleep, navigate }

beforeEach(() => {
    waits.length = 0
    navigate.mockReset()
    window.sessionStorage.clear()
    window.history.pushState({}, '', '/en/dashboard?tab=items')
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe('a 503 database-unavailable', () => {
    test('a GET is asked again after Retry-After, and answers what comes back', async () => {
        const fetchMock = answering(unavailable('2'), unavailable('5'), json(200, { items: [] }))
        const response = await kitFetch('/api/items', undefined, options)
        expect(response.status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(3)
        expect(waits).toEqual([2_000, 5_000])
    })

    test('without Retry-After it backs off, 1, 2, 4 and then 8 seconds each time', async () => {
        answering(unavailable(), unavailable(), unavailable(), unavailable(), unavailable(), json(200, {}))
        expect((await kitFetch('/api/items', undefined, options)).status).toBe(200)
        expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 8_000])
    })

    test('it gives up before waiting past 70 seconds in all, answering the last 503', async () => {
        const fetchMock = answering(unavailable('30'), unavailable('30'), unavailable('30'), json(200, {}))
        const response = await kitFetch('/api/items', undefined, options)
        expect(response.status).toBe(503)
        expect(waits).toEqual([30_000, 30_000])
        expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    test('a write is not asked again unless the caller says it is repeatable: it may have happened', async () => {
        const post = { method: 'POST', body: '{}' }
        let fetchMock = answering(unavailable('1'), json(201, {}))
        expect((await kitFetch('/api/items', post, options)).status).toBe(503)
        expect(fetchMock).toHaveBeenCalledTimes(1)

        fetchMock = answering(unavailable('1'), json(201, {}))
        expect((await kitFetch('/api/items', post, { ...options, repeatable: true })).status).toBe(201)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    test('another 503 (a model provider unavailable) is answered as it is', async () => {
        const fetchMock = answering(json(503, { error: 'llm-unavailable' }, { 'retry-after': '1' }))
        expect((await kitFetch('/api/assistant', undefined, options)).status).toBe(503)
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('the caller can still read the body of what it is answered', async () => {
        answering(unavailable('71'))
        const response = await kitFetch('/api/items', undefined, options)
        expect(await response.json()).toEqual({ error: 'database-unavailable', reason: 'resuming' })
    })
    test('a Retry-After of 0 still waits a second, and the cap still ends it', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => unavailable('0')),
        )
        const response = await kitFetch('/api/items', undefined, { ...options, maxWaitMs: 5_000 })
        expect(response.status).toBe(503)
        expect(waits).toEqual([1_000, 1_000, 1_000, 1_000, 1_000])
    })

    test('the cap counts the time the requests take too, not only the waits', async () => {
        let clock = 0
        const fetchMock = vi.fn(async () => {
            // A connection to a resuming database that hangs before it is refused.
            clock += 30_000
            return unavailable('1')
        })
        vi.stubGlobal('fetch', fetchMock)
        const response = await kitFetch('/api/items', undefined, { ...options, now: () => clock })
        expect(response.status).toBe(503)
        expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    test('a HEAD, whose answer has no body, is asked again on the status and Retry-After', async () => {
        const fetchMock = answering(
            new Response(null, { status: 503, headers: { 'retry-after': '2' } }),
            new Response(null, { status: 200 }),
        )
        expect((await kitFetch('/api/items', { method: 'HEAD' }, options)).status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    test('an abort ends the wait at once, with the abort', async () => {
        const fetchMock = answering(unavailable('30'), json(200, {}))
        const controller = new AbortController()
        const done = kitFetch('/api/items', { signal: controller.signal }, { locale: 'en', navigate })
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
        controller.abort()
        await expect(done).rejects.toThrow()
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })
})

describe('a 401', () => {
    test('second-factor-required sends the person to the security page, returning them to where they were', async () => {
        answering(json(401, { error: 'second-factor-required' }))
        const response = await kitFetch('/api/items', undefined, options)
        expect(response.status).toBe(401)
        expect(navigate).toHaveBeenCalledWith('/en/security?returnTo=%2Fen%2Fdashboard%3Ftab%3Ditems')
    })

    test('unauthorized sends the person to sign in, which sends a pending session on to the security page', async () => {
        answering(json(401, { error: 'unauthorized' }))
        await kitFetch('/api/items', { method: 'POST', body: '{}' }, { ...options, locale: 'es' })
        expect(navigate).toHaveBeenCalledWith('/es/signin?returnTo=%2Fen%2Fdashboard%3Ftab%3Ditems')
    })

    test('a 401 with no JSON body is a sign-in too', async () => {
        answering(new Response('nope', { status: 401 }))
        await kitFetch('/api/items', undefined, options)
        expect(navigate).toHaveBeenCalledWith('/en/signin?returnTo=%2Fen%2Fdashboard%3Ftab%3Ditems')
    })

    test('a second 401 within 30 seconds sends nobody to the same place again: sign-in sent them straight back', async () => {
        let clock = 1_000_000
        answering(
            json(401, { error: 'unauthorized' }),
            json(401, { error: 'unauthorized' }),
            json(401, { error: 'unauthorized' }),
        )
        await kitFetch('/api/items', undefined, { ...options, now: () => clock })
        clock += 10_000
        await kitFetch('/api/items', undefined, { ...options, now: () => clock })
        expect(navigate).toHaveBeenCalledTimes(1)
        clock += 31_000
        await kitFetch('/api/items', undefined, { ...options, now: () => clock })
        expect(navigate).toHaveBeenCalledTimes(2)
    })

    test('from the security or sign-in page itself, nothing is sent anywhere', async () => {
        for (const page of ['/en/security', '/en/signin']) {
            window.history.pushState({}, '', page)
            answering(json(401, { error: 'second-factor-required' }))
            await kitFetch('/api/x', undefined, options)
        }
        expect(navigate).not.toHaveBeenCalled()
    })
})

describe('WakingNotice', () => {
    async function mountNotice() {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () =>
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <WakingNotice />
                    </MantineProvider>
                </NextIntlClientProvider>,
            ),
        )
        return { container, unmount: () => act(() => root.unmount()) }
    }

    test('shows once a request has waited 3 seconds, and goes when it is answered', async () => {
        vi.useFakeTimers()
        const { container, unmount } = await mountNotice()
        answering(unavailable('2'), unavailable('2'), unavailable('2'), json(200, {}))
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        const done = kitFetch('/api/items', undefined, { locale: 'en', sleep: timerSleep, navigate })
        const notice = () => container.querySelector('[data-testid="waking-notice"]')

        await act(async () => vi.advanceTimersByTimeAsync(2_900))
        expect(notice()).toBeNull()
        await act(async () => vi.advanceTimersByTimeAsync(200))
        expect(notice()?.textContent).toBe(enFramework.shell.waking)
        expect(notice()?.getAttribute('role')).toBe('status')

        await act(async () => vi.advanceTimersByTimeAsync(3_000))
        expect((await done).status).toBe(200)
        await act(async () => undefined)
        expect(notice()).toBeNull()
        unmount()
    })

    test('goes when the request fails while it shows, and is one notice for two waiting requests', async () => {
        vi.useFakeTimers()
        const { container, unmount } = await mountNotice()
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        let calls = 0
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                calls++
                // The first request's third try fails outright (the network); the second's third is answered.
                if (calls === 5) throw new TypeError('network')
                return calls >= 8 ? json(200, {}) : unavailable('2')
            }),
        )
        const notices = () => container.querySelectorAll('[data-testid="waking-notice"]').length
        const first = kitFetch('/api/items', undefined, { locale: 'en', sleep: timerSleep, navigate }).catch(
            (error: unknown) => error,
        )
        const second = kitFetch('/api/personal-data', undefined, { locale: 'en', sleep: timerSleep, navigate })
        await act(async () => vi.advanceTimersByTimeAsync(3_100))
        expect(notices()).toBe(1)
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
        expect(await first).toBeInstanceOf(TypeError)
        // The second still waits: the notice stays for it.
        expect(notices()).toBe(1)
        await act(async () => vi.advanceTimersByTimeAsync(4_000))
        expect((await second).status).toBe(200)
        await act(async () => undefined)
        expect(notices()).toBe(0)
        unmount()
    })

    test('a request answered within 3 seconds never shows it', async () => {
        vi.useFakeTimers()
        const { container, unmount } = await mountNotice()
        answering(unavailable('1'), json(200, {}))
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        const done = kitFetch('/api/items', undefined, { locale: 'en', sleep: timerSleep, navigate })
        await act(async () => vi.advanceTimersByTimeAsync(5_000))
        expect((await done).status).toBe(200)
        expect(container.querySelector('[data-testid="waking-notice"]')).toBeNull()
        unmount()
    })
})
