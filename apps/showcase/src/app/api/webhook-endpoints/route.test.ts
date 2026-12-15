import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { GET, POST } from './route'
import { commits, TRX } from '../../../../tests/alongside'

// Real authorize (pure abilities) runs — only the adapters and data modules are faked. Low-entropy
// fixture ids/slugs (gitleaks): no hex, no UUIDs.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(async () => false),
    createEndpoint: vi.fn(),
    recordAuditEventIn: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    listEndpointsForOrg: vi.fn(),
    checkWebhookTarget: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { requireUser: h.requireUser, secondFactorCoversPerson: h.covers },
    db: {},
}))
vi.mock('@sssb/kit/server-lib/webhook-dispatch', () => ({ checkWebhookTarget: h.checkWebhookTarget }))
vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEventIn: h.recordAuditEventIn }))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@sssb/kit/db/webhooks', () => ({
    listEndpointsForOrg: h.listEndpointsForOrg,
    createEndpoint: h.createEndpoint,
}))

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'user-ada',
        name: 'Dana Okoye',
        email: 'dana.okoye@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        restricted: false,
        ...overrides,
    }
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    h.listEndpointsForOrg.mockResolvedValue([])
    h.covers.mockResolvedValue(false)
    h.createEndpoint.mockImplementation(commits({ id: 'endpoint-new' }))
    h.checkWebhookTarget.mockResolvedValue(null)
})

describe('GET /api/webhook-endpoints (list)', () => {
    test('returns the active org endpoints', async () => {
        h.listEndpointsForOrg.mockResolvedValue([{ id: 'endpoint-1', url: 'https://hooks.example.test/a' }])

        const response = await GET(new Request('http://localhost/api/x'))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            endpoints: [{ id: 'endpoint-1', url: 'https://hooks.example.test/a' }],
        })
        expect(h.listEndpointsForOrg).toHaveBeenCalledWith({}, 'tenant-northwind', 'org-frontline')
    })

    // The framework rule: WebhookEndpoint read = sameOrg (any member with standing); only create, update and
    // delete need canManageOrg. So a restricted member reads the list.
    test('a restricted member may still READ (WebhookEndpoint read = sameOrg; only writes are admin-only)', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        const response = await GET(new Request('http://localhost/api/x'))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ endpoints: [] })
    })

    test('403 for a person with the role none: no standing in the org, so no org-scoped read', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))

        expect((await GET(new Request('http://localhost/api/x'))).status).toBe(403)
        expect(h.listEndpointsForOrg).not.toHaveBeenCalled()
    })
})

describe('POST /api/webhook-endpoints (create): a step-up, the worked example (safeinsights/sssb#421)', () => {
    const admin = (sessionSecondFactor?: { ageMinutes: number }) =>
        user({
            role: 'admin',
            secondFactor: { factors: ['authenticator'], backupCodes: true },
            ...(sessionSecondFactor ? { sessionSecondFactor } : {}),
        })
    const create = () =>
        POST(
            new Request('http://localhost/api/webhook-endpoints', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ url: 'https://hooks.example.test/a', eventKinds: ['job.status_changed'] }),
            }),
        )

    test('where the requirement covers the person, a stale or missing second factor creates nothing', async () => {
        h.covers.mockResolvedValue(true)
        for (const stale of [admin({ ageMinutes: 11 }), admin()]) {
            h.requireUser.mockResolvedValue(stale)
            const refused = await create()
            expect(refused.status).toBe(403)
            expect(await refused.json()).toMatchObject({ error: 'second-factor-step-up', maxAgeMinutes: 10 })
        }
        expect(h.createEndpoint).not.toHaveBeenCalled()
    })

    test('a recent one creates it, as does anyone the requirement does not cover', async () => {
        h.requireUser.mockResolvedValue(admin({ ageMinutes: 10 }))
        h.covers.mockResolvedValue(true)
        expect((await create()).status).toBe(201)
        h.covers.mockResolvedValue(false)
        h.requireUser.mockResolvedValue(admin())
        expect((await create()).status).toBe(201)
        expect(h.createEndpoint).toHaveBeenCalledTimes(2)
        expect(h.recordAuditEventIn).toHaveBeenLastCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'webhook-endpoint.created', subjectId: 'endpoint-new' }),
        )
    })

    test('a member who may not create one is refused as before, and asked for no second factor', async () => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue(user({ role: 'member' }))
        const refused = await create()
        expect(refused.status).toBe(403)
        expect(await refused.json()).toEqual({ error: 'forbidden' })
    })
})

describe('POST /api/webhook-endpoints (create): a private target is refused (safeinsights/sssb#330)', () => {
    const create = (url: string) =>
        POST(
            new Request('http://localhost/api/webhook-endpoints', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ url, eventKinds: ['job.status_changed'] }),
            }),
        )

    test('a host that is, or resolves to, a private address is a 400 and creates nothing', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'admin' }))
        h.checkWebhookTarget.mockResolvedValue('private-address')
        const refused = await create('http://169.254.169.254/latest/meta-data')
        expect(refused.status).toBe(400)
        expect(await refused.json()).toEqual({ error: 'private-address' })
        expect(h.checkWebhookTarget).toHaveBeenCalledWith('http://169.254.169.254/latest/meta-data')
        expect(h.createEndpoint).not.toHaveBeenCalled()
    })

    test('the host is resolved only after authorize: a member who may not create one never makes it resolve', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'member' }))
        expect((await create('https://hooks.example.test/a')).status).toBe(403)
        expect(h.checkWebhookTarget).not.toHaveBeenCalled()
    })
})
