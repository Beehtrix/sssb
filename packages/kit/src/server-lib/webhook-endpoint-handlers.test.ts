// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'

// The webhook endpoints' handlers (safeinsights/sssb#1115) against the simulated world's auth port and the fake
// database, unmocked, with the harness of ./team-handlers.test.ts. The fixture's `depot` team holds `fixture-lead`
// (admin), `fixture-hand` (staff) and `fixture-crew` (member); `annex` is another team of tenant `harbor`.
const tmp = makeTestTmpDir('app-webhook-endpoint-handlers-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    vi.restoreAllMocks()
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))
vi.mock('../adapters/index', async () => ({
    isSimulated: true,
    auth: (await import('../adapters/fake/simulated-auth')).simulatedAuth(),
    db: (await import('../adapters/fake/db')).fakeDb,
    email: (await import('../adapters/fake/email')).fakeEmail,
    analytics: (await import('../adapters/fake/analytics')).fakeAnalytics,
}))
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))

const ORIGIN = 'http://localhost:3000'
const URL_OK = 'https://hooks.example.test/in'
const MISSING_ID = '00000000-0000-4000-8000-000000000000'

async function signInAs(personId: string): Promise<void> {
    const { devSignIn } = await import('../adapters/fake/auth')
    cookieStore.clear()
    await devSignIn(personId)
}

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
            'sec-fetch-site': 'same-origin',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
}

const idParams = (id: string) => ({ params: Promise.resolve({ id }) })

async function handlers() {
    return import('./webhook-endpoint-handlers')
}

async function register(body: unknown = { url: URL_OK, eventKinds: ['docket.filed'] }): Promise<Response> {
    return (await handlers()).createWebhookEndpointPOST(call('POST', '/api/webhook-endpoints', body))
}

async function list(): Promise<Response> {
    return (await handlers()).webhookEndpointsGET(call('GET', '/api/webhook-endpoints'))
}

async function patch(id: string, body: unknown): Promise<Response> {
    return (await handlers()).updateWebhookEndpointPATCH(
        call('PATCH', `/api/webhook-endpoints/${id}`, body),
        idParams(id),
    )
}

async function destroy(id: string): Promise<Response> {
    return (await handlers()).deleteWebhookEndpointDELETE(call('DELETE', `/api/webhook-endpoints/${id}`), idParams(id))
}

async function deliveries(query = ''): Promise<Response> {
    return (await handlers()).webhookDeliveriesGET(call('GET', `/api/webhook-deliveries${query}`))
}

async function listed(): Promise<{ id: string; url: string; enabled: boolean; eventKinds: string[] }[]> {
    return (
        (await (await list()).json()) as {
            endpoints: { id: string; url: string; enabled: boolean; eventKinds: string[] }[]
        }
    ).endpoints
}

async function ids(tenantSlug: string, orgSlug: string): Promise<{ tenantId: string; orgId: string }> {
    const { fakeDb } = await import('../adapters/fake/db')
    const { tenantIdForSlug } = await import('../db/tenant-lookup')
    const { orgIdForSlug } = await import('../db/org-lookup')
    await fakeDb.ready()
    const tenantId = await tenantIdForSlug(fakeDb, tenantSlug)
    const orgId = tenantId ? await orgIdForSlug(fakeDb, tenantId, orgSlug) : null
    if (!tenantId || !orgId) throw new Error(`no team: ${tenantSlug}/${orgSlug}`)
    return { tenantId, orgId }
}

async function auditRows(subjectId: string): Promise<{ action: string; credential_kind: string | null }[]> {
    const { fakeDb } = await import('../adapters/fake/db')
    return fakeDb
        .getDb()
        .selectFrom('audit_events')
        .select(['action', 'credential_kind'])
        .where('subject_id', '=', subjectId)
        .orderBy('at', 'asc')
        .execute()
}

/** An endpoint of `orgSlug` made directly, as another team's admin would have. */
async function seedEndpoint(orgSlug: string, eventKinds: ('docket.filed' | 'job.status_changed')[] = ['docket.filed']) {
    const { fakeDb } = await import('../adapters/fake/db')
    const { createEndpoint } = await import('../db/webhooks')
    const team = await ids('harbor', orgSlug)
    const { id } = await createEndpoint(fakeDb, {
        ...team,
        url: `https://${orgSlug}.example.test/hook`,
        eventKinds,
        secret: 'whsec_fixture',
        createdBy: 'test',
    })
    return { id, ...team }
}

async function enqueue(orgSlug: string, label: string): Promise<void> {
    const { fakeDb } = await import('../adapters/fake/db')
    const { enqueueWebhookEvent } = await import('../db/webhooks')
    const team = await ids('harbor', orgSlug)
    await enqueueWebhookEvent(fakeDb, {
        ...team,
        kind: 'docket.filed',
        payload: { docketId: label, label, orgId: team.orgId },
    })
}

// A fresh simulated world migrates and seeds on its first read: paid once here, with time to do it on a loaded machine.
beforeAll(async () => {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
}, 120_000)

/** Each test starts with no endpoint in either team (their deliveries go with them). */
beforeEach(async () => {
    const { fakeDb } = await import('../adapters/fake/db')
    const { listEndpointsForOrg, deleteEndpoint } = await import('../db/webhooks')
    for (const orgSlug of ['depot', 'annex']) {
        const team = await ids('harbor', orgSlug)
        for (const endpoint of await listEndpointsForOrg(fakeDb, team.tenantId, team.orgId)) {
            await deleteEndpoint(fakeDb, team.tenantId, endpoint.id)
        }
    }
})

describe('createWebhookEndpointPOST and webhookEndpointsGET', () => {
    test('an admin registers an endpoint: 201 with an id and a whsec_ secret, listed without a secret, and audited', async () => {
        await signInAs('fixture-lead')
        const response = await register()
        expect(response.status).toBe(201)
        const created = (await response.json()) as { id: string; secret: string }
        expect(created.id).toBeTruthy()
        expect(created.secret).toMatch(/^whsec_/)

        const endpoints = await listed()
        expect(endpoints).toHaveLength(1)
        expect(endpoints[0]).toMatchObject({ id: created.id, url: URL_OK, eventKinds: ['docket.filed'], enabled: true })
        expect(JSON.stringify(endpoints)).not.toContain('secret')
        expect(JSON.stringify(endpoints)).not.toContain(created.secret)

        expect(await auditRows(created.id)).toEqual([
            expect.objectContaining({ action: 'webhook-endpoint.created', credential_kind: 'session' }),
        ])
    })

    test('staff may register an endpoint too', async () => {
        await signInAs('fixture-hand')
        expect((await register()).status).toBe(201)
        expect(await listed()).toHaveLength(1)
    })

    test('a plain member is refused on every handler, and a missing endpoint id is the same refusal as an existing one', async () => {
        await signInAs('fixture-lead')
        const { id } = (await (await register()).json()) as { id: string }
        await signInAs('fixture-crew')
        expect((await list()).status).toBe(403)
        expect((await register()).status).toBe(403)
        expect((await deliveries()).status).toBe(403)
        const existingPatch = await patch(id, { enabled: false })
        const missingPatch = await patch(MISSING_ID, { enabled: false })
        const existingDelete = await destroy(id)
        const missingDelete = await destroy(MISSING_ID)
        expect(existingPatch.status).toBe(403)
        expect(existingDelete.status).toBe(403)
        expect(missingPatch.status).toBe(existingPatch.status)
        expect(await missingPatch.json()).toEqual(await existingPatch.json())
        expect(missingDelete.status).toBe(existingDelete.status)
        expect(await missingDelete.json()).toEqual(await existingDelete.json())
        await signInAs('fixture-lead')
        expect(await listed()).toHaveLength(1)
    })

    test.each([
        ['an empty list', []],
        ['a kind that is not registered', ['nope.never']],
        ['a non-array', 'docket.filed'],
    ])('400 invalid-event-kinds for %s', async (_name, eventKinds) => {
        await signInAs('fixture-lead')
        const response = await register({ url: URL_OK, eventKinds })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-event-kinds' })
        expect(await listed()).toHaveLength(0)
    })

    test.each([['ftp://x'], [42]])('400 invalid-url for %j', async (url) => {
        await signInAs('fixture-lead')
        const response = await register({ url, eventKinds: ['docket.filed'] })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-url' })
    })

    test.each([['http://127.0.0.1/hook'], ['http://10.0.0.1/x']])('400 no-public-address for %s', async (url) => {
        await signInAs('fixture-lead')
        const response = await register({ url, eventKinds: ['docket.filed'] })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'no-public-address' })
        expect(await listed()).toHaveLength(0)
    })

    test('a URL that is no http(s) URL is refused before a second factor is asked for', async () => {
        await signInAs('fixture-lead')
        const { auth } = await import('../adapters/index')
        vi.spyOn(auth, 'secondFactorCoversPerson').mockResolvedValue(true)
        const response = await register({ url: 'not a url', eventKinds: ['docket.filed'] })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-url' })
    })

    test('a recent second factor is asked for where the deployment requires one, and nothing is created', async () => {
        await signInAs('fixture-lead')
        const { auth } = await import('../adapters/index')
        vi.spyOn(auth, 'secondFactorCoversPerson').mockResolvedValue(true)
        const response = await register()
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: 'second-factor-step-up', maxAgeMinutes: 10 })
        expect(await listed()).toHaveLength(0)
    })

    test('a POST from another site is a 403 and one that is not JSON is a 415, before anything is created', async () => {
        await signInAs('fixture-lead')
        const { createWebhookEndpointPOST } = await handlers()
        const crossSite = await createWebhookEndpointPOST(
            call(
                'POST',
                '/api/webhook-endpoints',
                { url: URL_OK, eventKinds: ['docket.filed'] },
                { 'sec-fetch-site': 'cross-site' },
            ),
        )
        expect(crossSite.status).toBe(403)
        const notJson = await createWebhookEndpointPOST(
            new Request(`${ORIGIN}/api/webhook-endpoints`, {
                method: 'POST',
                headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' },
                body: JSON.stringify({ url: URL_OK, eventKinds: ['docket.filed'] }),
            }),
        )
        expect(notJson.status).toBe(415)
        expect(await listed()).toHaveLength(0)
    })

    test('another method is a 405', async () => {
        await signInAs('fixture-lead')
        const { createWebhookEndpointPOST, webhookEndpointsGET } = await handlers()
        expect((await createWebhookEndpointPOST(call('GET', '/api/webhook-endpoints'))).status).toBe(405)
        expect((await webhookEndpointsGET(call('POST', '/api/webhook-endpoints', {}))).status).toBe(405)
    })
})

describe('updateWebhookEndpointPATCH and deleteWebhookEndpointDELETE', () => {
    test('turning an endpoint off shows in the list and is audited', async () => {
        await signInAs('fixture-lead')
        const { id } = (await (await register()).json()) as { id: string }
        const response = await patch(id, { enabled: false })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ id, enabled: false })
        expect((await listed())[0]).toMatchObject({ id, enabled: false })
        expect((await auditRows(id)).map((r) => r.action)).toContain('webhook-endpoint.disabled')
    })

    test('a non-boolean enabled is a 400 invalid-request', async () => {
        await signInAs('fixture-lead')
        const { id } = (await (await register()).json()) as { id: string }
        const response = await patch(id, { enabled: 'no' })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-request' })
        expect((await listed())[0]).toMatchObject({ enabled: true })
    })

    test("another team's endpoint, a random uuid and a non-uuid id are all a 404, and it is not listed", async () => {
        const foreign = await seedEndpoint('annex')
        await signInAs('fixture-lead')
        expect(await listed()).toHaveLength(0)
        expect((await patch(foreign.id, { enabled: false })).status).toBe(404)
        expect((await destroy(foreign.id)).status).toBe(404)
        expect((await patch(MISSING_ID, { enabled: false })).status).toBe(404)
        expect((await destroy(MISSING_ID)).status).toBe(404)
        expect((await patch('not-a-uuid', { enabled: false })).status).toBe(404)
        expect((await destroy('not-a-uuid')).status).toBe(404)
        // The foreign endpoint stands.
        const { fakeDb } = await import('../adapters/fake/db')
        const { endpointForOrg } = await import('../db/webhooks')
        expect(await endpointForOrg(fakeDb, foreign.tenantId, foreign.orgId, foreign.id)).not.toBeNull()
    })

    test('deleting removes the endpoint from the list and is audited', async () => {
        await signInAs('fixture-lead')
        const { id } = (await (await register()).json()) as { id: string }
        const response = await destroy(id)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ id })
        expect(await listed()).toHaveLength(0)
        expect((await auditRows(id)).map((r) => r.action)).toContain('webhook-endpoint.deleted')
    })
})

describe('webhookDeliveriesGET', () => {
    type Page = { deliveries: Record<string, unknown>[]; nextCursor: string | null }

    test("an admin sees only their team's deliveries, newest first, with no payload", async () => {
        const mine = await seedEndpoint('depot')
        const theirs = await seedEndpoint('annex')
        await enqueue('depot', 'first')
        await enqueue('annex', 'foreign')
        await enqueue('depot', 'second')
        await signInAs('fixture-lead')
        const response = await deliveries()
        expect(response.status).toBe(200)
        const page = (await response.json()) as Page
        expect(page.nextCursor).toBeNull()
        expect(page.deliveries).toHaveLength(2)
        for (const delivery of page.deliveries) {
            expect(Object.keys(delivery).sort()).toEqual(
                [
                    'attemptCount',
                    'createdAt',
                    'deliveredAt',
                    'endpointId',
                    'endpointUrl',
                    'eventKind',
                    'id',
                    'lastError',
                    'nextAttemptAt',
                    'status',
                ].sort(),
            )
            expect(delivery).toMatchObject({
                endpointId: mine.id,
                endpointUrl: 'https://depot.example.test/hook',
                eventKind: 'docket.filed',
                status: 'pending',
                attemptCount: 0,
            })
            expect(delivery['endpointId']).not.toBe(theirs.id)
        }
        const times = page.deliveries.map((d) => String(d['createdAt']))
        expect(times).toEqual([...times].sort().reverse())
    })

    test('pages by cursor and limit', async () => {
        await seedEndpoint('depot')
        for (const label of ['a', 'b', 'c']) await enqueue('depot', label)
        await signInAs('fixture-lead')
        const first = (await (await deliveries('?limit=2')).json()) as Page
        expect(first.deliveries).toHaveLength(2)
        expect(first.nextCursor).toEqual(expect.any(String))
        const second = (await (
            await deliveries(`?cursor=${encodeURIComponent(first.nextCursor as string)}&limit=2`)
        ).json()) as Page
        expect(second.deliveries).toHaveLength(1)
        expect(second.nextCursor).toBeNull()
        const all = [...first.deliveries, ...second.deliveries].map((d) => d['id'])
        expect(new Set(all).size).toBe(3)
    })

    test('a cursor that cannot be read is a 400 invalid-cursor', async () => {
        await signInAs('fixture-lead')
        const response = await deliveries('?cursor=garbage')
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-cursor' })
    })
})
