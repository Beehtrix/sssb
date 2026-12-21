// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { seedPeople } from '../../../../tests/people'
import { GET as listEndpoints, POST as registerEndpoint } from './route'
import { DELETE as removeEndpoint } from './[id]/route'
import { GET as listDeliveries } from '../webhook-deliveries/route'

/**
 * Outbound webhooks, from a registered endpoint to a verified delivery, over the simulated world: the real routes, the
 * fake auth port and the fake database, nothing mocked but the cookie jar, the server translator and the registry that hands them over.
 *
 * It proves that a team's admin can register an endpoint and a plain member cannot, that an event queued in the
 * transaction that makes a change is delivered signed (and is never queued when the change rolls back), that another
 * tenant's admin sees none of it, and that removing the endpoint stops it showing. It is the pattern to copy when the
 * app adds an event kind: swap `job.status_changed` for the kind (registered in the webhooks seam) and the payload for
 * the kind's own.
 */
const tmp = makeTestTmpDir('app-webhook-endpoints-')
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    await fakeDb.ready()
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))
vi.mock('@sssb/kit/adapters/index', async () => ({
    isSimulated: true,
    auth: (await import('@sssb/kit/adapters/fake/auth')).fakeAuth,
    db: (await import('@sssb/kit/adapters/fake/db')).fakeDb,
    email: (await import('@sssb/kit/adapters/fake/email')).fakeEmail,
    analytics: (await import('@sssb/kit/adapters/fake/analytics')).fakeAnalytics,
}))
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))

const ORIGIN = 'http://localhost:3000'
const HOOK_URL = 'https://hooks.example.test/in'
// The app registers no event kinds of its own yet; a kind of its own is used the same way.
const KIND = 'job.status_changed'

async function signInAs(personId: string): Promise<void> {
    const { devSignIn } = await import('@sssb/kit/adapters/fake/auth')
    cookieStore.clear()
    await devSignIn(personId)
}

function call(method: string, path: string, body?: unknown): Request {
    return new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
            'sec-fetch-site': 'same-origin',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
}

const register = () => registerEndpoint(call('POST', '/api/webhook-endpoints', { url: HOOK_URL, eventKinds: [KIND] }))
const list = () => listEndpoints(call('GET', '/api/webhook-endpoints'))
const deliveries = () => listDeliveries(call('GET', '/api/webhook-deliveries'))
const remove = (id: string) =>
    removeEndpoint(call('DELETE', `/api/webhook-endpoints/${id}`), { params: Promise.resolve({ id }) })

interface DeliveryRow {
    id: string
    status: string
}
async function deliveryRows(): Promise<DeliveryRow[]> {
    return ((await (await deliveries()).json()) as { deliveries: DeliveryRow[] }).deliveries
}

/** The admin's team, as the ids the database port wants. */
async function adminTeam(): Promise<{ tenantId: string; orgId: string }> {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    const { tenantIdForSlug } = await import('@sssb/kit/db/tenant-lookup')
    const { orgIdForSlug } = await import('@sssb/kit/db/org-lookup')
    await fakeDb.ready()
    const tenantId = await tenantIdForSlug(fakeDb, seedPeople.teamAdmin.tenantSlug)
    const orgId = tenantId ? await orgIdForSlug(fakeDb, tenantId, seedPeople.teamAdmin.orgSlug) : null
    if (!tenantId || !orgId) throw new Error('the admin has no team in the seed')
    return { tenantId, orgId }
}

/** Each test starts with no endpoint in the team (its deliveries go with them). */
beforeEach(async () => {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    const { listEndpointsForOrg, deleteEndpoint } = await import('@sssb/kit/db/webhooks')
    const { tenantId, orgId } = await adminTeam()
    for (const endpoint of await listEndpointsForOrg(fakeDb, tenantId, orgId)) {
        await deleteEndpoint(fakeDb, tenantId, endpoint.id)
    }
})

describe('outbound webhooks, from a registered endpoint to a verified delivery', () => {
    test("the team's admin registers an endpoint: 201 with a whsec_ secret, listed without one", async () => {
        await signInAs(seedPeople.teamAdmin.id)
        const response = await register()
        expect(response.status).toBe(201)
        const created = (await response.json()) as { id: string; secret: string }
        expect(created.secret).toMatch(/^whsec_/)

        const body = (await (await list()).json()) as { endpoints: { id: string; url: string; eventKinds: string[] }[] }
        expect(body.endpoints).toHaveLength(1)
        expect(body.endpoints[0]).toMatchObject({ id: created.id, url: HOOK_URL, eventKinds: [KIND] })
        expect(JSON.stringify(body)).not.toContain(created.secret)
    })

    test('an event queued in the change that makes it is delivered, signed with the endpoint secret', async () => {
        await signInAs(seedPeople.teamAdmin.id)
        const { id: endpointId, secret } = (await (await register()).json()) as { id: string; secret: string }

        const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
        const { enqueueWebhookEventIn, runDueDeliveries } = await import('@sssb/kit/db/webhooks')
        const { fakeDispatchWebhook, readCaughtWebhook } = await import('@sssb/kit/adapters/fake/webhooks')
        const { verifyWebhookSignature, WEBHOOK_REPLAY_TOLERANCE_MS, WEBHOOK_SIGNATURE_HEADER } =
            await import('@sssb/kit/core/webhook-signing')
        const { tenantId, orgId } = await adminTeam()
        const now = new Date()

        // A route does this beside its `recordAuditEventIn`, on the same `trx`, so the change, its audit row and its
        // event commit together.
        const queued = await fakeDb.withTenant(tenantId, (trx) =>
            enqueueWebhookEventIn(
                fakeDb,
                trx,
                { orgId, kind: KIND, payload: { jobId: 'job-1', jobKind: 'export', status: 'completed', orgId } },
                now,
            ),
        )
        expect(queued).toBe(1)

        const result = await runDueDeliveries(fakeDb, now, fakeDispatchWebhook)
        expect(result.delivered).toBe(1)

        const rows = await deliveryRows()
        expect(rows).toHaveLength(1)
        expect(rows[0]!.status).toBe('delivered')

        const caught = readCaughtWebhook(rows[0]!.id)
        expect(caught).not.toBeNull()
        expect(
            verifyWebhookSignature(caught!.body, caught!.headers[WEBHOOK_SIGNATURE_HEADER], secret, {
                toleranceMs: WEBHOOK_REPLAY_TOLERANCE_MS,
                now,
            }),
        ).toEqual({ ok: true })
        expect(endpointId).toBeTruthy()
    })

    test('an event queued in a change that fails is never queued: it rolls back with the change', async () => {
        await signInAs(seedPeople.teamAdmin.id)
        expect((await register()).status).toBe(201)

        const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
        const { enqueueWebhookEventIn } = await import('@sssb/kit/db/webhooks')
        const { tenantId, orgId } = await adminTeam()

        await expect(
            fakeDb.withTenant(tenantId, async (trx) => {
                await enqueueWebhookEventIn(fakeDb, trx, {
                    orgId,
                    kind: KIND,
                    payload: { jobId: 'job-2', jobKind: 'export', status: 'completed', orgId },
                })
                throw new Error('the change failed')
            }),
        ).rejects.toThrow('the change failed')

        expect(await deliveryRows()).toEqual([])
    })

    test("another tenant's admin sees none of the team's endpoints or deliveries", async () => {
        await signInAs(seedPeople.teamAdmin.id)
        expect((await register()).status).toBe(201)
        const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
        const { enqueueWebhookEventIn } = await import('@sssb/kit/db/webhooks')
        const { tenantId, orgId } = await adminTeam()
        await fakeDb.withTenant(tenantId, (trx) =>
            enqueueWebhookEventIn(fakeDb, trx, {
                orgId,
                kind: KIND,
                payload: { jobId: 'job-3', jobKind: 'export', status: 'completed', orgId },
            }),
        )
        // The team's own admin sees its endpoint and the queued delivery...
        expect(((await (await list()).json()) as { endpoints: unknown[] }).endpoints).toHaveLength(1)
        expect(await deliveryRows()).toHaveLength(1)

        // ...and the other tenant's admin, a stranger to this team, sees neither.
        await signInAs(seedPeople.otherTenantAdmin.id)
        expect(((await (await list()).json()) as { endpoints: unknown[] }).endpoints).toEqual([])
        expect(await deliveryRows()).toEqual([])
    })

    test('a plain member of the team is refused the endpoints, a registration and the deliveries', async () => {
        await signInAs(seedPeople.member.id)
        expect((await list()).status).toBe(403)
        expect((await register()).status).toBe(403)
        expect((await deliveries()).status).toBe(403)
        // Nothing was registered by the refused attempt.
        await signInAs(seedPeople.teamAdmin.id)
        expect(((await (await list()).json()) as { endpoints: unknown[] }).endpoints).toEqual([])
    })

    test('the admin removes the endpoint, and the list no longer shows it', async () => {
        await signInAs(seedPeople.teamAdmin.id)
        const { id } = (await (await register()).json()) as { id: string }
        const removed = await remove(id)
        expect(removed.status).toBeLessThan(300)
        const body = (await (await list()).json()) as { endpoints: unknown[] }
        expect(body.endpoints).toEqual([])
    })
})
