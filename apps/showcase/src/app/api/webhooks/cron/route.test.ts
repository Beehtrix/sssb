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
// Woken before any tick, which counts its first wake against its own deadline: a cold wake under load could leave the
// tick no time and fail the test for a reason that is not the route's.
beforeAll(async () => {
    process.env.APP_DATA_DIR = tmp
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    await fakeDb.ready()
}, 120_000)
afterAll(() => {
    delete process.env.APP_DATA_DIR
})
afterEach(() => {
    spawned.unreachable = false
})

function tick(authorization?: string): Promise<Response> {
    const headers: Record<string, string> = {}
    if (authorization !== undefined) headers.authorization = authorization
    // The showcase's guard (which also maps port errors) takes Next's route context as a second argument.
    return POST(new Request('http://localhost/api/webhooks/cron', { method: 'POST', headers }), {
        params: Promise.resolve({}),
    })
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
        const body = (await response.json()) as {
            stoppedBy: unknown
            retries: { stoppedBy: unknown }
            deliveries: { stoppedBy: unknown }
            personalData: { stoppedBy: unknown }
            personalDataExports: { stoppedBy: unknown }
        }
        expect(body).toEqual({
            ok: true,
            spawned: expect.any(Number),
            failed: 0,
            deferred: expect.any(Number),
            stoppedBy: body.stoppedBy,
            retries: {
                started: expect.any(Number),
                failed: expect.any(Number),
                deferred: expect.any(Number),
                stoppedBy: body.retries.stoppedBy,
            },
            deliveries: {
                delivered: expect.any(Number),
                failed: expect.any(Number),
                dead: expect.any(Number),
                deferred: expect.any(Number),
                stoppedBy: body.deliveries.stoppedBy,
            },
            personalData: {
                ran: expect.any(Number),
                failed: expect.any(Number),
                deferred: expect.any(Number),
                stoppedBy: body.personalData.stoppedBy,
                overdue: expect.any(Number),
                closedBeforeListing: expect.any(Boolean),
            },
            erasureReplay: null,
            personalDataExports: {
                ran: expect.any(Number),
                failed: expect.any(Number),
                deferred: expect.any(Number),
                stoppedBy: body.personalDataExports.stoppedBy,
                overdue: expect.any(Number),
                closedBeforeListing: expect.any(Boolean),
            },
            exportsLeftForTime: expect.any(Number),
            personalDataShiftMs: expect.any(Number),
            wakeMs: expect.any(Number),
            loginSweep: {
                deleted: {
                    cliLoginCodes: expect.any(Number),
                    deviceLogins: expect.any(Number),
                    deviceLoginRates: expect.any(Number),
                },
                tenantsRead: expect.any(Number),
                tenantsFailed: 0,
                more: expect.any(Boolean),
                stoppedBy: null,
            },
        })
    })

    test('answers 503 with Retry-After when the database cannot be reached, so the scheduler tries again', async () => {
        spawned.unreachable = true
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        const response = await tick(`Bearer ${devWebhookSecret()}`)

        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toEqual({ ok: false, error: 'database-unavailable', reason: 'unavailable' })
        expect(spawned.calls).toBe(0)
    })
})
