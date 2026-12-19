// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { kitFetch } from './kit-fetch'

/**
 * `kitFetch` answers a response the caller can read, under Node's own `Response`, whose body a cancel really ends
 * (happy-dom's reads its buffer whatever the stream says, so ./kit-fetch.test.tsx cannot see this).
 */

afterEach(() => {
    vi.unstubAllGlobals()
})

test('a call that runs out of time after a retried read answers that response with its body still readable', async () => {
    const answers = [
        Response.json(
            { error: 'database-unavailable', reason: 'resuming' },
            { status: 503, headers: { 'retry-after': '1' } },
        ),
        Response.json({ ok: true }),
    ]
    const fetchMock = vi.fn(async () => answers.shift()!)
    vi.stubGlobal('fetch', fetchMock)
    let clock = 0
    // The tab slept through the wait: too little of the cap is left for another attempt.
    const lateSleep = async () => {
        clock += 69_800
    }
    const response = await kitFetch('/api/items', undefined, {
        locale: 'en',
        sleep: lateSleep,
        now: () => clock,
        navigate: () => undefined,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'database-unavailable', reason: 'resuming' })
})
