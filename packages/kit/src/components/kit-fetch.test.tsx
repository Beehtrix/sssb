import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { kitFetch, WakingNotice } from './kit-fetch'

/**
 * `kitFetch` (safeinsights/sssb#947, #449, #989): a read (a GET or HEAD, or a write the caller says is repeatable) that
 * answers a 503 `database-unavailable`, a 502, 504 or 408, whose connection drops, or whose attempt takes over 20 s, is
 * asked again after `Retry-After` (a back-off without one) for up to 70 s in all, with a notice once it has taken 3 s;
 * a 401 sends the person to the security page or to sign in, with `returnTo`, except from those pages.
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

/** A fetch that never answers until its signal aborts, and records the signals it was given. */
function hanging() {
    const signals: (AbortSignal | undefined)[] = []
    const fetchMock = vi.fn(
        (_input: string, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                signals.push(init?.signal ?? undefined)
                init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error), { once: true })
            }),
    )
    vi.stubGlobal('fetch', fetchMock)
    return { fetchMock, signals }
}

describe('a gateway error, a timeout or a dropped connection (#989)', () => {
    test.each([502, 504, 408])('a GET that answers %i is asked again', async (status) => {
        const fetchMock = answering(json(status, { error: 'gateway' }), json(200, { items: [] }))
        expect((await kitFetch('/api/items', undefined, options)).status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(waits).toEqual([1_000])
    })

    test('a 502 with Retry-After waits what it says', async () => {
        answering(json(502, {}, { 'retry-after': '3' }), json(200, {}))
        expect((await kitFetch('/api/items', undefined, options)).status).toBe(200)
        expect(waits).toEqual([3_000])
    })

    test('a write that answers 502, or whose connection drops, is not asked again unless repeatable', async () => {
        const post = { method: 'POST', body: '{}' }
        let fetchMock = answering(json(502, {}), json(201, {}))
        expect((await kitFetch('/api/items', post, options)).status).toBe(502)
        expect(fetchMock).toHaveBeenCalledTimes(1)

        fetchMock = vi.fn(async () => {
            throw new TypeError('network')
        })
        vi.stubGlobal('fetch', fetchMock)
        await expect(kitFetch('/api/items', post, options)).rejects.toThrow('network')
        expect(fetchMock).toHaveBeenCalledTimes(1)

        fetchMock = answering(json(504, {}), json(201, {}))
        expect((await kitFetch('/api/items', post, { ...options, repeatable: true })).status).toBe(201)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    test('a GET whose connection drops is asked again, and the last failure is thrown once the cap is reached', async () => {
        let calls = 0
        const fetchMock = vi.fn(async () => {
            calls++
            if (calls < 3) throw new TypeError('network')
            return json(200, {})
        })
        vi.stubGlobal('fetch', fetchMock)
        expect((await kitFetch('/api/items', undefined, options)).status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(3)

        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new TypeError('still down')
            }),
        )
        await expect(kitFetch('/api/items', undefined, { ...options, maxWaitMs: 3_000 })).rejects.toThrow('still down')
    })

    test('an attempt that takes longer than attemptTimeoutMs is aborted and asked again', async () => {
        vi.useFakeTimers()
        const { fetchMock, signals } = hanging()
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        const done = kitFetch('/api/items', undefined, {
            locale: 'en',
            sleep: timerSleep,
            navigate,
            attemptTimeoutMs: 20_000,
        })
        await act(async () => vi.advanceTimersByTimeAsync(19_900))
        expect(fetchMock).toHaveBeenCalledTimes(1)
        await act(async () => vi.advanceTimersByTimeAsync(200))
        expect(signals[0]?.aborted).toBe(true)
        expect((signals[0]?.reason as DOMException).name).toBe('TimeoutError')
        // asked again after the back-off
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => json(200, {})),
        )
        await act(async () => vi.advanceTimersByTimeAsync(1_100))
        expect((await done).status).toBe(200)
    })

    // `Math.max(500, NaN)` is NaN, a timer of 0 ms: an attemptTimeoutMs that is no time would cut every attempt at once.
    test.each([Number.NaN, -1, 0, Number.NEGATIVE_INFINITY])(
        'refuses an attemptTimeoutMs of %s before it asks anything',
        async (attemptTimeoutMs) => {
            const fetchMock = answering(json(200, {}))
            await expect(kitFetch('/api/items', undefined, { ...options, attemptTimeoutMs })).rejects.toThrow(
                RangeError,
            )
            expect(fetchMock).not.toHaveBeenCalled()
        },
    )

    // A write sent once has no attempt to cut, so the option is unused there and nothing to refuse.
    test.each([Number.NaN, 0])(
        'sends a write that is not repeatable whatever attemptTimeoutMs says (%s)',
        async (attemptTimeoutMs) => {
            const fetchMock = answering(json(200, {}))
            const response = await kitFetch(
                '/api/items',
                { method: 'POST', body: '{}' },
                { ...options, attemptTimeoutMs },
            )
            expect(response.status).toBe(200)
            expect(fetchMock).toHaveBeenCalledTimes(1)
        },
    )

    test('by default an attempt is cut only past the 30 s a server function may run', async () => {
        vi.useFakeTimers()
        const { signals } = hanging()
        const done = kitFetch('/api/items', undefined, { locale: 'en', navigate, maxWaitMs: 31_000 }).catch(
            (error: unknown) => error,
        )
        await act(async () => vi.advanceTimersByTimeAsync(30_500))
        expect(signals[0]?.aborted).toBe(false)
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
        expect(((await done) as DOMException).name).toBe('TimeoutError')
    })

    test('a sleep that wakes too near the cap answers the last outcome instead of a cut attempt', async () => {
        let clock = 0
        const fetchMock = answering(json(502, { last: true }), json(200, {}))
        const lateSleep = async (ms: number) => {
            waits.push(ms)
            // The tab slept: the wait ran far past what was asked.
            clock += 69_800
        }
        const response = await kitFetch('/api/items', undefined, { ...options, sleep: lateSleep, now: () => clock })
        expect(response.status).toBe(502)
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('a response asked again is let go once a newer one replaces it, or the call ends otherwise', async () => {
        const first = unavailable('1')
        const firstCancelled = vi.spyOn(first.body!, 'cancel')
        answering(first, json(200, { ok: true }))
        const answered = await kitFetch('/api/items', undefined, options)
        expect(await answered.json()).toEqual({ ok: true })
        expect(firstCancelled).toHaveBeenCalledTimes(1)
        // Aborted during the wait: the response it held is let go too.
        const held = unavailable('1')
        const heldCancelled = vi.spyOn(held.body!, 'cancel')
        answering(held)
        const controller = new AbortController()
        const abortingSleep = async () => {
            controller.abort(new DOMException('stop', 'AbortError'))
            throw controller.signal.reason as Error
        }
        await expect(
            kitFetch('/api/items', { signal: controller.signal }, { ...options, sleep: abortingSleep }),
        ).rejects.toThrow('stop')
        expect(heldCancelled).toHaveBeenCalledTimes(1)
    })

    test('a HEAD that answers 502 is asked again', async () => {
        const fetchMock = answering(new Response(null, { status: 502 }), new Response(null, { status: 200 }))
        expect((await kitFetch('/api/items', { method: 'HEAD' }, options)).status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    test('an already-aborted signal ends the call at once, sending nothing', async () => {
        const fetchMock = answering(json(200, {}))
        const controller = new AbortController()
        controller.abort(new Error('gone already'))
        await expect(kitFetch('/api/items', { signal: controller.signal }, { locale: 'en', navigate })).rejects.toThrow(
            'gone already',
        )
        expect(fetchMock).not.toHaveBeenCalled()
    })

    test('the caller’s abort during an attempt is never ridden out, even with a wait that ignores the signal', async () => {
        const { fetchMock } = hanging()
        const controller = new AbortController()
        const done = kitFetch('/api/items', { signal: controller.signal }, options)
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
        controller.abort(new Error('left the page'))
        await expect(done).rejects.toThrow('left the page')
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(waits).toEqual([])
    })

    test('a repeatable write whose body is a stream is sent once: a stream cannot be sent again', async () => {
        const fetchMock = answering(unavailable('1'), json(201, {}))
        const body = new ReadableStream({ start: (c) => c.close() })
        const init = { method: 'POST', body, duplex: 'half' } as RequestInit
        expect((await kitFetch('/api/items', init, { ...options, repeatable: true })).status).toBe(503)
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('a header no retry can mend fails at once, before anything is sent', async () => {
        const fetchMock = answering(json(200, {}))
        // jsdom's Headers accepts anything; a browser's refuses a name with a space, as this stand-in does.
        vi.stubGlobal(
            'Headers',
            class {
                constructor() {
                    throw new TypeError('invalid header name')
                }
            },
        )
        await expect(kitFetch('/api/items', { headers: { 'bad header': 'x' } }, options)).rejects.toThrow(
            'invalid header name',
        )
        expect(fetchMock).not.toHaveBeenCalled()
    })

    test('no attempt runs past the cap: the last gets what is left', async () => {
        vi.useFakeTimers()
        const { fetchMock } = hanging()
        const done = kitFetch('/api/items', undefined, { locale: 'en', navigate, maxWaitMs: 5_000 }).catch(
            (error: unknown) => error,
        )
        await act(async () => vi.advanceTimersByTimeAsync(5_100))
        expect(((await done) as DOMException).name).toBe('TimeoutError')
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('the caller’s abort ends an attempt at once, with no retry', async () => {
        const { fetchMock } = hanging()
        const controller = new AbortController()
        const done = kitFetch('/api/items', { signal: controller.signal }, { locale: 'en', navigate })
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
        controller.abort(new Error('left the page'))
        await expect(done).rejects.toThrow('left the page')
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('a write that is not repeatable is sent as it is: no cut, no signal of the kit’s', async () => {
        const fetchMock = answering(json(201, {}))
        const init = { method: 'POST', body: '{}' }
        await kitFetch('/api/items', init, options)
        expect(fetchMock).toHaveBeenCalledWith('/api/items', init)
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

    test('goes when the request ends with an error while it shows, and is one notice for two waiting requests', async () => {
        vi.useFakeTimers()
        const { container, unmount } = await mountNotice()
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        let calls = 0
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                calls++
                // The first request's third try ends with a 500, which is not asked again; the second's third is answered.
                if (calls === 5) return json(500, { error: 'internal' })
                return calls >= 8 ? json(200, {}) : unavailable('2')
            }),
        )
        const notices = () => container.querySelectorAll('[data-testid="waking-notice"]').length
        const first = kitFetch('/api/items', undefined, { locale: 'en', sleep: timerSleep, navigate })
        const second = kitFetch('/api/personal-data', undefined, { locale: 'en', sleep: timerSleep, navigate })
        await act(async () => vi.advanceTimersByTimeAsync(3_100))
        expect(notices()).toBe(1)
        await act(async () => vi.advanceTimersByTimeAsync(1_000))
        expect((await first).status).toBe(500)
        // The second still waits: the notice stays for it.
        expect(notices()).toBe(1)
        await act(async () => vi.advanceTimersByTimeAsync(4_000))
        expect((await second).status).toBe(200)
        await act(async () => undefined)
        expect(notices()).toBe(0)
        unmount()
    })

    test('shows for a read that is simply slow, with no 503, and goes when it is answered (#989)', async () => {
        vi.useFakeTimers()
        const { container, unmount } = await mountNotice()
        vi.stubGlobal(
            'fetch',
            vi.fn(() => new Promise<Response>((resolve) => setTimeout(() => resolve(json(200, {})), 15_000))),
        )
        const done = kitFetch('/api/items', undefined, { locale: 'en', navigate })
        const notice = () => container.querySelector('[data-testid="waking-notice"]')
        await act(async () => vi.advanceTimersByTimeAsync(3_100))
        expect(notice()).not.toBeNull()
        await act(async () => vi.advanceTimersByTimeAsync(12_000))
        expect((await done).status).toBe(200)
        await act(async () => undefined)
        expect(notice()).toBeNull()
        unmount()
    })

    test('shows nothing for a write that is not repeatable, however long it takes', async () => {
        vi.useFakeTimers()
        const { container, unmount } = await mountNotice()
        vi.stubGlobal(
            'fetch',
            vi.fn(() => new Promise<Response>((resolve) => setTimeout(() => resolve(json(201, {})), 10_000))),
        )
        const done = kitFetch('/api/items', { method: 'POST', body: '{}' }, { locale: 'en', navigate })
        await act(async () => vi.advanceTimersByTimeAsync(5_000))
        expect(container.querySelector('[data-testid="waking-notice"]')).toBeNull()
        await act(async () => vi.advanceTimersByTimeAsync(5_100))
        expect((await done).status).toBe(201)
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

describe('an offline read, a slow read and the abort listeners (#1014)', () => {
    afterEach(() => {
        vi.restoreAllMocks()
    })

    const networkDown = () =>
        vi.fn(async () => {
            throw new TypeError('Failed to fetch')
        })

    test('while the browser says it is offline, a network failure is thrown at once, with no wait', async () => {
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
        const fetchMock = networkDown()
        vi.stubGlobal('fetch', fetchMock)
        await expect(kitFetch('/api/items', undefined, options)).rejects.toThrow('Failed to fetch')
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(waits).toEqual([])
    })

    test('online, a network failure is asked again twice in a row at most, after 1 and 2 seconds, then thrown', async () => {
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
        const fetchMock = networkDown()
        vi.stubGlobal('fetch', fetchMock)
        await expect(kitFetch('/api/items', undefined, options)).rejects.toThrow('Failed to fetch')
        expect(fetchMock).toHaveBeenCalledTimes(3)
        expect(waits).toEqual([1_000, 2_000])
    })

    test('an answer between network failures starts the count again: a waking database is still ridden out', async () => {
        const outcomes: (Response | Error)[] = [
            new TypeError('Failed to fetch'),
            new TypeError('Failed to fetch'),
            unavailable('1'),
            new TypeError('Failed to fetch'),
            new TypeError('Failed to fetch'),
            json(200, { items: [] }),
        ]
        const fetchMock = vi.fn(async () => {
            const next = outcomes.shift()!
            if (next instanceof Error) throw next
            return next
        })
        vi.stubGlobal('fetch', fetchMock)
        expect((await kitFetch('/api/items', undefined, options)).status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(6)
    })

    test('a cut between network failures starts their count again too', async () => {
        vi.useFakeTimers()
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
        const outcomes = ['fail', 'fail', 'hang', 'fail', 'fail', 'answer']
        const fetchMock = vi.fn(
            (_input: string, init?: RequestInit) =>
                new Promise<Response>((resolve, reject) => {
                    const next = outcomes.shift()
                    if (next === 'fail') return reject(new TypeError('Failed to fetch'))
                    if (next === 'answer') return resolve(json(200, { ok: true }))
                    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error), { once: true })
                }),
        )
        vi.stubGlobal('fetch', fetchMock)
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        const done = kitFetch('/api/items', undefined, { ...options, sleep: timerSleep, attemptTimeoutMs: 5_000 })
        await act(async () => vi.advanceTimersByTimeAsync(40_000))
        expect((await done).status).toBe(200)
        expect(fetchMock).toHaveBeenCalledTimes(6)
    })

    test('a cut attempt is asked again with twice the time, so a slow read the server answers is cut only once', async () => {
        vi.useFakeTimers()
        const signals: AbortSignal[] = []
        const fetchMock = vi.fn(
            (_input: string, init?: RequestInit) =>
                new Promise<Response>((resolve, reject) => {
                    signals.push(init!.signal!)
                    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error), { once: true })
                    // Every attempt would be answered after 30 seconds: past the first cut, inside the second.
                    setTimeout(() => resolve(json(200, { slow: true })), 30_000)
                }),
        )
        vi.stubGlobal('fetch', fetchMock)
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        const done = kitFetch('/api/items', undefined, { ...options, sleep: timerSleep, attemptTimeoutMs: 20_000 })
        await act(async () => vi.advanceTimersByTimeAsync(20_100))
        expect((signals[0]?.reason as DOMException).name).toBe('TimeoutError')
        // The back-off's second, then an attempt let run 40 seconds, answered at 30.
        await act(async () => vi.advanceTimersByTimeAsync(31_000))
        expect(await (await done).json()).toEqual({ slow: true })
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(signals[1]?.aborted).toBe(false)
    })

    test('the doubled cut is still held to what is left of the 70 seconds', async () => {
        vi.useFakeTimers()
        const { signals } = hanging()
        const timerSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
        const done = kitFetch('/api/items', undefined, { ...options, sleep: timerSleep }).catch(
            (error: unknown) => error,
        )
        // Cut at 32, a second's wait, then 37 left of the cap, less than the 64 the doubling allows.
        await act(async () => vi.advanceTimersByTimeAsync(69_900))
        expect(signals).toHaveLength(2)
        expect(signals[1]?.aborted).toBe(false)
        await act(async () => vi.advanceTimersByTimeAsync(200))
        expect(((await done) as DOMException).name).toBe('TimeoutError')
        expect(signals[1]?.aborted).toBe(true)
    })

    describe.each([
        ['with AbortSignal.any', true],
        ['without it, through a listener', false],
    ])('%s', (_name, withAny) => {
        const original = AbortSignal.any
        beforeEach(() => {
            if (!withAny) (AbortSignal as { any?: unknown }).any = undefined
        })
        afterEach(() => {
            ;(AbortSignal as { any?: unknown }).any = original
        })

        test("the caller's abort still ends the answered response's download, and no attempt asked again keeps a listener", async () => {
            const signals: AbortSignal[] = []
            const answers = [unavailable('1'), json(502, {}), json(200, { ok: true })]
            vi.stubGlobal(
                'fetch',
                vi.fn(async (_input: string, init?: RequestInit) => {
                    signals.push(init!.signal!)
                    return answers.shift()!
                }),
            )
            const controller = new AbortController()
            const added = vi.spyOn(controller.signal, 'addEventListener')
            const removed = vi.spyOn(controller.signal, 'removeEventListener')
            const response = await kitFetch('/api/items', { signal: controller.signal }, options)
            expect(response.status).toBe(200)
            if (!withAny) {
                // One listener an attempt, each let go when a newer attempt replaced it; the answer's stays.
                expect(added).toHaveBeenCalledTimes(3)
                expect(removed).toHaveBeenCalledTimes(2)
            }
            controller.abort(new DOMException('left the page', 'AbortError'))
            expect(signals[2]?.aborted).toBe(true)
            expect((signals[2]?.reason as DOMException).message).toBe('left the page')
            expect(signals[0]?.aborted, 'an attempt asked again is no longer tied to the caller').toBe(withAny)
        })

        test('a call whose wait ends in an error of its own keeps no listener for the response it held', async () => {
            // An abort during the wait fires the listener, which then goes by itself (`once`); a wait that fails another
            // way, with the caller's signal still live, leaves it to the call.
            answering(unavailable('1'))
            const controller = new AbortController()
            const added = vi.spyOn(controller.signal, 'addEventListener')
            const removed = vi.spyOn(controller.signal, 'removeEventListener')
            const failingSleep = async () => {
                throw new Error('the wait broke')
            }
            await expect(
                kitFetch('/api/items', { signal: controller.signal }, { ...options, sleep: failingSleep }),
            ).rejects.toThrow('the wait broke')
            if (!withAny) {
                expect(added).toHaveBeenCalledTimes(1)
                expect(removed).toHaveBeenCalledTimes(1)
            }
        })

        test('a call that throws keeps no listener on the caller’s signal', async () => {
            vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
            vi.stubGlobal(
                'fetch',
                vi.fn(async () => {
                    throw new TypeError('Failed to fetch')
                }),
            )
            const controller = new AbortController()
            const added = vi.spyOn(controller.signal, 'addEventListener')
            const removed = vi.spyOn(controller.signal, 'removeEventListener')
            await expect(kitFetch('/api/items', { signal: controller.signal }, options)).rejects.toThrow()
            if (!withAny) {
                expect(added).toHaveBeenCalledTimes(3)
                expect(removed).toHaveBeenCalledTimes(3)
            }
        })
    })
})
