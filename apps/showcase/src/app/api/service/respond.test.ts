import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { SERVICE_JWT_AUDIENCE, type ServiceCallerOptions } from '@sssb/kit/service-auth/verify'
import { namedServiceKey } from '../../../../tests/named-service-key'
import { withServiceCaller } from './respond'

// The real verifier over the simulated database, so the options are seen to reach it, not only to be passed. Only the
// registry is replaced: a real import of it trips server-only.
vi.mock('@sssb/kit/adapters/index', async () => {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    return { db: fakeDb }
})

const tmp = makeTestTmpDir('app-service-respond-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

const now = () => Math.floor(Date.now() / 1000)
let sign: Awaited<ReturnType<typeof namedServiceKey>>
beforeAll(async () => {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    sign = await namedServiceKey(fakeDb)
}, 30_000)

/** What `withServiceCaller` makes of a route with no dynamic segment. */
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

const call = (route: Route, token: string) =>
    route(new Request('http://localhost/api/service/jobs', { headers: { 'x-sssb-service-token': token } }), {
        params: Promise.resolve({}),
    })

/** A route that answers with what the wrapper handed it of the caller. */
const route = (options?: ServiceCallerOptions): Route =>
    withServiceCaller(async ({ identity }) => Response.json({ noAudience: identity.noAudience ?? false }), options)

describe('withServiceCaller', () => {
    test("refuses a named key's token with no audience on a route that does not admit it, and passes it where one does", async () => {
        const token = await sign({})
        for (const options of [undefined, {}, { allowNoAudience: false }]) {
            const refused = await call(route(options), token)
            expect(refused.status).toBe(401)
            expect(await refused.json()).toEqual({ error: 'unauthorized' })
        }
        const admitted = await call(route({ allowNoAudience: true }), token)
        expect(admitted.status).toBe(200)
        expect(await admitted.json()).toEqual({ noAudience: true })
        // A token that names this app reaches either.
        const named = await sign({ aud: SERVICE_JWT_AUDIENCE })
        for (const options of [undefined, { allowNoAudience: true }]) {
            expect(await (await call(route(options), named)).json()).toEqual({ noAudience: false })
        }
    })

    test("holds the route's callers to its maxTokenAge, the same 401", async () => {
        const aged = await sign({ aud: SERVICE_JWT_AUDIENCE, iat: now() - 3 * 60 })
        expect((await call(route(), aged)).status).toBe(200)
        const refused = await call(route({ maxTokenAge: 60 }), aged)
        expect(refused.status).toBe(401)
        expect(await refused.json()).toEqual({ error: 'unauthorized' })
    })

    test('a maxTokenAge that cannot be a limit fails the route loudly, never a 401', async () => {
        const fresh = await sign({ aud: SERVICE_JWT_AUDIENCE })
        await expect(call(route({ maxTokenAge: Number.NaN }), fresh)).rejects.toThrow(TypeError)
    })
})
