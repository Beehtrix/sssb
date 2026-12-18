import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { devWebhookSecret } from '@sssb/kit/adapters/fake/service-auth'
import { POST } from './route'

// The registry is the one thing the tick takes from @sssb/kit/adapters/index (a real import trips server-only in a
// test env): hand it the fake database (or, for one test, a database that cannot be reached) and a jobs port that
// spawns nothing. Everything else is the real route, the real guard and the real tick.
const spawned = vi.hoisted(() => ({ calls: 0, unreachable: false }))
vi.mock('@sssb/kit/adapters/index', async () => {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    const unreachable = {
        ...fakeDb,
        ready: () => Promise.reject(new Error('connect ECONNREFUSED')),
    }
    return {
        get db() {
            return spawned.unreachable ? unreachable : fakeDb
        },
        jobs: {
            async start() {
                spawned.calls += 1
            },
        },
        isSimulated: true,
        // No erasure log here: the tick's replay after a backup restore has its own tests in the kit.
        erasureLog: null,
    }
})

const tmp = makeTestTmpDir('app-cron-route-')
// The simulated database is woken here, before any tick: a tick counts its first wake against its own deadline, and
// on a loaded machine a cold wake (migrations, the seed) can take most of it, so the tick answered 503 for want of time
// and the test failed for a reason that was not the route's.
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    await fakeDb.ready()
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    spawned.unreachable = false
})

function tick(authorization?: string): Promise<Response> {
    const headers: Record<string, string> = {}
    if (authorization !== undefined) headers['authorization'] = authorization
    return POST(new Request('http://localhost/api/webhooks/cron', { method: 'POST', headers }))
}

describe('POST /api/webhooks/cron', () => {
    test('is never open: no secret, a wrong secret and a malformed header are all an opaque 401', async () => {
        const wrong = `Bearer ${'f'.repeat(devWebhookSecret().length)}`
        for (const authorization of [undefined, wrong, `Basic ${devWebhookSecret()}`]) {
            const response = await tick(authorization)
            expect(response.status, String(authorization)).toBe(401)
            expect(await response.json()).toEqual({ error: 'unauthorized' })
        }
        expect(spawned.calls).toBe(0)
    })

    test("with the shared secret it runs SSSB's tick and says what it did", async () => {
        const response = await tick(`Bearer ${devWebhookSecret()}`)

        expect(response.status).toBe(200)
        // What the route says it did, by the fields this app relies on: `toMatchObject`, so a field a later release adds
        // to the tick's answer does not fail this test.
        expect(await response.json()).toMatchObject({
            ok: true,
            spawned: expect.any(Number),
            failed: 0,
            deliveries: { delivered: expect.any(Number), failed: expect.any(Number), dead: expect.any(Number) },
            wakeMs: expect.any(Number),
        })
    })

    test('answers 503 with Retry-After when the database cannot be reached, so the scheduler tries again', async () => {
        spawned.unreachable = true
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        const response = await tick(`Bearer ${devWebhookSecret()}`)

        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toMatchObject({ ok: false, error: 'database-unavailable' })
        expect(spawned.calls).toBe(0)
    })
})
