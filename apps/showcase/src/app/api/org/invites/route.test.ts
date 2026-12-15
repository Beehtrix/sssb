import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { POST } from './route'

// Real authorize (pure abilities) runs; the adapters, lookups and the invite seam are faked.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    listMembers: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    sendOrgInvite: vi.fn(),
    covers: vi.fn(async () => false),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { requireUser: h.requireUser, listMembers: h.listMembers, secondFactorCoversPerson: h.covers },
    db: {},
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug, orgNameForSlugs: async () => 'Frontline' }))
vi.mock('@sssb/kit/server-lib/invite', () => ({ sendOrgInvite: h.sendOrgInvite }))

const ADMIN: AuthUser = {
    id: 'user-ada',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    restricted: false,
}

function post(body: string): Promise<Response> {
    return POST(
        new Request('http://localhost/api/org/invites', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        }),
    )
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(ADMIN)
    h.listMembers.mockResolvedValue([])
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    h.sendOrgInvite.mockResolvedValue({ id: 'invite-one' })
    h.covers.mockResolvedValue(false)
})

describe('POST /api/org/invites', () => {
    test('200 for one address', async () => {
        const response = await post(JSON.stringify({ email: ' invitee@example.test ', role: 'member' }))
        expect(response.status).toBe(200)
        expect(h.sendOrgInvite).toHaveBeenCalledWith(expect.objectContaining({ email: 'invitee@example.test' }))
    })

    test("builds the accept link on the app's public origin, never on request.url's host", async () => {
        vi.stubEnv('SSSB_EDGE', 'cloudfront')
        vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'showcase-server')
        try {
            // Behind SssbApp, Next's request.url names the server's own bind address.
            const body = JSON.stringify({ email: 'invitee@example.test', role: 'member' })
            const request = new Request('https://localhost:3000/api/org/invites', {
                method: 'POST',
                body,
                headers: {
                    'content-type': 'application/json',
                    'x-forwarded-host': 'app.example.org',
                    'x-sssb-viewer-address': '198.51.100.7',
                },
            })
            expect((await POST(request)).status).toBe(200)
            expect(h.sendOrgInvite).toHaveBeenCalledWith(
                expect.objectContaining({ baseUrl: 'https://app.example.org' }),
            )
        } finally {
            vi.unstubAllEnvs()
        }
    })

    test.each([
        'invitee@example.test, attacker@evil.example',
        'invitee@example.test;attacker@evil.example',
        'invitee@example.test attacker@evil.example',
        'in vitee@example.test',
        'a@b@example.test',
        'no-at-sign.example.test',
        'nobody@localhost',
        'a<b@c.d>',
        'Name <b@c.d>',
        '"b"@c.d',
        'b@c.d(comment)',
    ])('400 for %j, which is not exactly one address', async (email) => {
        const response = await post(JSON.stringify({ email, role: 'member' }))
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid email' })
        expect(h.sendOrgInvite).not.toHaveBeenCalled()
    })

    test.each([['null'], ['{'], ['[]']])('400 for a body %s that is not an object', async (body) => {
        expect((await post(body)).status).toBe(400)
        expect(h.sendOrgInvite).not.toHaveBeenCalled()
    })
})

describe('POST /api/org/invites: an invitation grants a role that outlives the session (safeinsights/sssb#421)', () => {
    const body = JSON.stringify({ email: 'invitee@example.test', role: 'member' })
    const enrolled = (ageMinutes: number): AuthUser => ({
        ...ADMIN,
        secondFactor: { factors: ['authenticator'], backupCodes: true },
        sessionSecondFactor: { ageMinutes },
    })

    test('where the requirement covers the person, a stale second factor invites nobody', async () => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue(enrolled(11))
        const refused = await post(body)
        expect(refused.status).toBe(403)
        expect(await refused.json()).toMatchObject({ error: 'second-factor-step-up', maxAgeMinutes: 10 })
        expect(h.sendOrgInvite).not.toHaveBeenCalled()
    })

    test('a recent one invites', async () => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue(enrolled(10))
        expect((await post(body)).status).toBe(200)
        expect(h.sendOrgInvite).toHaveBeenCalledOnce()
    })
})
