// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { staffOrgSlug } from '@/app-config/abilities'
import { tenants } from '@/seed'
import { GET as getView } from './route'
import { POST as postErase } from './erase/route'
import { POST as postExport } from './export/route'
import { GET as getDownload } from './export/[id]/download/route'
import { POST as postCancel } from './requests/[id]/cancel/route'

// The routes re-export SSSB's handlers, whose rules the kit's own tests prove. These cases prove this app mounted each
// one at its place and verb, and that this app's policy is the one they read. Only the adapters, the lookups, the data
// module and the service are faked.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    listPersonalDataRequestsOfPerson: vi.fn(),
    getPersonalDataRequest: vi.fn(),
    requestExport: vi.fn(),
    requestErasure: vi.fn(),
    cancelRequest: vi.fn(),
    downloadExport: vi.fn(),
}))
// The staff org is this app's own (`staffOrgSlug`), read here rather than written, so replacing the seed and the staff
// org leaves this file as it is.
vi.mock('@sssb/kit/adapters/index', async () => ({
    auth: { requireUser: h.requireUser },
    // The tenant's orgs, read through `withTenant` and a query builder (a person with no membership uses the staff org).
    db: {
        withTenant: async (_tenantId: string, run: (trx: unknown) => unknown) => {
            const query: Record<string, unknown> = {}
            for (const step of ['selectFrom', 'select', 'where', 'orderBy']) query[step] = () => query
            const staff = (await import('@/app-config/abilities')).staffOrgSlug
            query['execute'] = () => [
                { id: 'org-frontline', slug: 'frontline' },
                { id: 'org-staff', slug: staff },
            ]
            return run(query)
        },
    },
    storageInUse: {},
    erasureLog: null,
    isSimulated: false,
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: async () => 'tenant-1' }))
vi.mock('@sssb/kit/db/org-lookup', async () => {
    const { staffOrgSlug } = await import('@/app-config/abilities')
    return {
        orgIdForSlug: async (_db: unknown, _tenantId: string, slug: string) =>
            ({ frontline: 'org-frontline', [staffOrgSlug]: 'org-staff' })[slug] ?? null,
    }
})
vi.mock('@sssb/kit/db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/db/personal-data')>()),
    getPersonalDataRequest: h.getPersonalDataRequest,
    listPersonalDataRequestsOfPerson: h.listPersonalDataRequestsOfPerson,
}))
vi.mock('@sssb/kit/server-lib/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/server-lib/personal-data')>()),
    requestExport: h.requestExport,
    requestErasure: h.requestErasure,
    cancelRequest: h.cancelRequest,
    downloadExport: h.downloadExport,
}))

const ID = '11111111-1111-4111-8111-111111111111'
const user: AuthUser = {
    id: 'user-ada',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'member',
    locale: 'en',
    tenantSlug: tenants[0]!.slug,
    orgSlug: 'frontline',
    restricted: false,
}
const get = (path: string) => new Request(`http://localhost${path}`)
const post = (path: string, body: unknown = {}) =>
    new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
const params = { params: Promise.resolve({ id: ID }) }
const row = (kind: 'erase' | 'export', subjectUserId = user.id) => ({
    id: ID,
    kind,
    state: kind === 'erase' ? 'held' : 'done',
    subjectUserId,
    requestedBy: subjectUserId,
})

// The mocked lookups read no row, so the test tells the kit which row the session's org is.
beforeEach(() => {
    noteSessionOrg({
        tenantSlug: tenants[0]!.slug,
        tenantId: 'tenant-1',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    noteSessionOrg({ tenantSlug: tenants[0]!.slug, tenantId: 'tenant-1', orgSlug: staffOrgSlug, orgId: 'org-staff' })
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(user)
    h.listPersonalDataRequestsOfPerson.mockResolvedValue([])
    h.requestExport.mockResolvedValue({ request: { id: ID, state: 'requested' }, created: true })
    h.requestErasure.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
    h.cancelRequest.mockResolvedValue({ id: ID, state: 'cancelled' })
    h.downloadExport.mockResolvedValue({ url: 'https://files.example.test/copy.zip?sig=x' })
})

describe('the personal-data routes, as this app mounts them', () => {
    test('the view says what this app offers: erasing at once, held for 14 days', async () => {
        const response = await getView(get('/api/personal-data'))
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
            email: user.email,
            offers: { export: true, erase: 'immediate', holdDays: 14 },
        })
    })

    test('a copy is asked for the session’s own person, and an erasure only once their address is typed', async () => {
        expect((await postExport(post('/api/personal-data/export'))).status).toBe(200)
        const mismatch = await postErase(post('/api/personal-data/erase', { confirm: 'someone@example.test' }))
        expect(mismatch.status).toBe(400)
        expect(await mismatch.json()).toEqual({ error: 'confirmation-mismatch' })
        expect(h.requestErasure).not.toHaveBeenCalled()
        expect((await postErase(post('/api/personal-data/erase', { confirm: user.email }))).status).toBe(200)
    })

    test('a copy goes to the person it is about, and an erasure is cancelled by them, not by a stranger', async () => {
        h.getPersonalDataRequest.mockResolvedValue(row('export'))
        expect((await getDownload(get(`/api/personal-data/export/${ID}/download`), params)).status).toBe(303)
        h.getPersonalDataRequest.mockResolvedValue(row('erase'))
        expect((await postCancel(post(`/api/personal-data/requests/${ID}/cancel`), params)).status).toBe(200)
        h.getPersonalDataRequest.mockResolvedValue(row('erase', 'user-bea'))
        h.cancelRequest.mockClear()
        expect((await postCancel(post(`/api/personal-data/requests/${ID}/cancel`), params)).status).toBe(404)
        expect(h.cancelRequest).not.toHaveBeenCalled()
    })
})

// This app's own operator and team admin, against its real abilities and staff org (`staffOrgSlug`,
// src/app-config/abilities.ts). Who may download a copy is the kit's rule, held here as this app mounts it; an
// operator's cancel rests on this app's staff org.
const OPERATOR: AuthUser = { ...user, id: 'user-ops', role: 'admin', orgSlug: staffOrgSlug }
const TEAM_ADMIN: AuthUser = { ...user, id: 'user-lead', role: 'admin' }
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const download = (id: string) =>
    getDownload(get(`/api/personal-data/export/${id}/download`), { params: Promise.resolve({ id }) })
const cancel = () => postCancel(post(`/api/personal-data/requests/${ID}/cancel`), params)

describe('what this app’s operators and team admins may do with someone else’s requests', () => {
    test.each([
        ['an operator', OPERATOR],
        ['a team admin', TEAM_ADMIN],
    ])('%s is refused another person’s copy exactly as a missing copy is', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        h.getPersonalDataRequest.mockResolvedValue(row('export'))
        const refused = await download(ID)
        h.getPersonalDataRequest.mockResolvedValue(null)
        const missing = await download(OTHER_ID)
        expect(refused.status).toBe(404)
        expect([refused.status, await refused.text()]).toEqual([missing.status, await missing.text()])
        expect(h.downloadExport).not.toHaveBeenCalled()
    })

    test('an operator cancels any erasure, from any state; a team admin cancels none', async () => {
        h.getPersonalDataRequest.mockResolvedValue({ ...row('erase'), state: 'paused', requestedBy: 'user-ops' })
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        expect((await cancel()).status).toBe(404)
        expect(h.cancelRequest).not.toHaveBeenCalled()
        h.requireUser.mockResolvedValue(OPERATOR)
        expect((await cancel()).status).toBe(200)
        expect(h.cancelRequest.mock.calls.at(-1)?.[1]).not.toHaveProperty('from')
    })
})

test('a person with no membership asks to be erased, recorded in this app’s staff org', async () => {
    h.requireUser.mockResolvedValue({ ...user, role: 'none', restricted: true, orgSlug: '' })
    expect((await postErase(post('/api/personal-data/erase', { confirm: user.email }))).status).toBe(200)
    expect(h.requestErasure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orgId: 'org-staff' }))
})
