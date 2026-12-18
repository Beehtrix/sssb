import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { InvalidTransitionError } from '../core/state-machine'
import { DatabaseUnavailableError, ForbiddenError } from '../ports/errors'
import { SERVICE_JWT_AUDIENCE, SERVICE_TOKEN_HEADER, type ServiceCallerOptions } from '../service-auth/verify'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { type ServiceCallerContext, withServiceCaller } from './service-caller'

// The real verifier over the simulated database, so every check is seen to run, not only to be handed on. Only the
// registry is replaced: a real import of it trips server-only.
vi.mock('../adapters/index', async () => ({ db: (await import('../adapters/fake/db')).fakeDb }))

const tmp = makeTestTmpDir('app-service-caller-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

/** A key of the fixture's `depot` (tenant `harbor`), named by an operator for a caller that sends no audience. */
let sign: (claims?: { aud?: string; iat?: number }) => Promise<string>
let depot: { orgId: string; tenantId: string }
beforeAll(async () => {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const db = fakeDb.getDb()
    const org = await db
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select(['organizations.id as orgId', 'organizations.tenant_id as tenantId'])
        .where('organizations.slug', '=', 'depot')
        .where('tenants.slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    depot = org
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true })
    await db
        .insertInto('service_keys')
        .values({
            tenant_id: org.tenantId,
            org_id: org.orgId,
            public_key_pem: await exportSPKI(publicKey),
            no_audience_reason: 'a counterparty that cannot be changed',
        })
        .execute()
    sign = async (claims = {}) => {
        const jwt = new SignJWT({})
            .setProtectedHeader({ alg: 'RS256' })
            .setIssuer('depot')
            .setIssuedAt(claims.iat)
            .setExpirationTime('5m')
        if (claims.aud !== undefined) jwt.setAudience(claims.aud)
        return jwt.sign(privateKey)
    }
}, 60_000)

type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

const call = (route: Route, token?: string, params: Record<string, string> = {}) =>
    route(
        new Request('http://localhost/api/service/dockets', {
            headers: token === undefined ? {} : { [SERVICE_TOKEN_HEADER]: token },
        }),
        { params: Promise.resolve(params) },
    )

const now = () => Math.floor(Date.now() / 1000)
const UNAUTHORIZED = { error: 'unauthorized' }

describe('withServiceCaller', () => {
    test("hands the handler the verified identity, the machine actor built from it, and the route's params", async () => {
        let handed: ServiceCallerContext<Record<string, string>> | undefined
        const route = withServiceCaller(async (ctx) => {
            handed = ctx
            return Response.json({ ok: true })
        })
        const answer = await call(route, await sign({ aud: SERVICE_JWT_AUDIENCE }), { id: 'docket-1' })
        expect(answer.status).toBe(200)
        expect(handed?.identity).toMatchObject({ orgId: depot.orgId, tenantId: depot.tenantId, orgSlug: 'depot' })
        expect(handed?.actor).toMatchObject({ kind: 'machine', activeOrgId: depot.orgId })
        expect(handed?.params).toEqual({ id: 'docket-1' })
    })

    test('answers every failure of verification with the same opaque 401, and never runs the handler', async () => {
        const handler = vi.fn(async () => Response.json({ ok: true }))
        const route = withServiceCaller(handler)
        for (const token of [undefined, '', 'not.a.token', `${await sign({ aud: SERVICE_JWT_AUDIENCE })}x`]) {
            const answer = await call(route, token)
            expect(answer.status).toBe(401)
            expect(await answer.json()).toEqual(UNAUTHORIZED)
        }
        // Another audience is refused alike, and an unsigned token whose `iss` can be no slug (a NUL, which the database
        // would refuse as a query parameter) never reaches the database.
        expect((await call(route, await sign({ aud: 'another-app' }))).status).toBe(401)
        const unsigned = (iss: string) =>
            `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ iss })).toString('base64url')}.`
        for (const iss of ['a\u0000b', 'depot\n', 'x'.repeat(256)]) {
            const answer = await call(route, unsigned(iss))
            expect(answer.status, JSON.stringify(iss)).toBe(401)
            expect(await answer.json()).toEqual(UNAUTHORIZED)
        }
        expect(handler).not.toHaveBeenCalled()
    })

    test('answers the database unavailable while the key is read with a 503, never the handler', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const handler = vi.fn(async () => Response.json({ ok: true }))
        const token = await sign({ aud: SERVICE_JWT_AUDIENCE })
        const read = vi.spyOn(fakeDb, 'ready').mockRejectedValueOnce(new DatabaseUnavailableError('resuming'))
        try {
            const answer = await call(withServiceCaller(handler), token)
            expect(answer.status).toBe(503)
            expect(answer.headers.get('retry-after')).not.toBeNull()
            expect(await answer.json()).toMatchObject({ error: 'database-unavailable' })
        } finally {
            read.mockRestore()
        }
        expect(handler).not.toHaveBeenCalled()
    })

    test("refuses a named key's token with no audience unless the route admits it", async () => {
        const route = (options?: ServiceCallerOptions): Route =>
            withServiceCaller(
                async ({ identity }) => Response.json({ noAudience: identity.noAudience ?? false }),
                options,
            )
        const token = await sign()
        for (const options of [undefined, {}, { allowNoAudience: false }]) {
            const refused = await call(route(options), token)
            expect(refused.status).toBe(401)
            expect(await refused.json()).toEqual(UNAUTHORIZED)
        }
        expect(await (await call(route({ allowNoAudience: true }), token)).json()).toEqual({ noAudience: true })
    })

    test("holds the route's callers to its maxTokenAge, with the same 401", async () => {
        const route = (options?: ServiceCallerOptions): Route =>
            withServiceCaller(async () => Response.json({ ok: true }), options)
        const aged = await sign({ aud: SERVICE_JWT_AUDIENCE, iat: now() - 3 * 60 })
        expect((await call(route(), aged)).status).toBe(200)
        const refused = await call(route({ maxTokenAge: 60 }), aged)
        expect(refused.status).toBe(401)
        expect(await refused.json()).toEqual(UNAUTHORIZED)
    })

    test('fails loudly, never with a 401, for a maxTokenAge that cannot be a limit', async () => {
        const route = withServiceCaller(async () => Response.json({ ok: true }), { maxTokenAge: Number.NaN })
        await expect(call(route, await sign({ aud: SERVICE_JWT_AUDIENCE }))).rejects.toThrow(TypeError)
    })

    test('answers what the handler throws: a refused hop as 409, a port error as the kit maps it, anything else rethrown', async () => {
        const token = await sign({ aud: SERVICE_JWT_AUDIENCE })
        const throwing = (error: Error): Route =>
            withServiceCaller(async () => {
                throw error
            })
        const hop = await call(throwing(new InvalidTransitionError('completed', 'running')), token)
        expect(hop.status).toBe(409)
        expect(await hop.json()).toEqual({ error: 'invalid-transition', from: 'completed', to: 'running' })
        expect((await call(throwing(new ForbiddenError('no')), token)).status).toBe(403)
        const unavailable = await call(throwing(new DatabaseUnavailableError('resuming')), token)
        expect(unavailable.status).toBe(503)
        await expect(call(throwing(new Error('a bug')), token)).rejects.toThrow('a bug')
    })
})
