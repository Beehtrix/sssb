import { beforeEach, describe, expect, test, vi } from 'vitest'
import { InvalidTransitionError } from '@sssb/kit/core/state-machine'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { POST } from './route'
import { commits, TRX } from '../../../../../../tests/alongside'

// Real authorize runs; only adapters + data modules are faked. Sam acts in platform (the responder).
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    escalationForActiveOrg: vi.fn(),
    transitionEscalation: vi.fn(),
    recordAuditEventIn: vi.fn(),
    enqueueWebhookEventIn: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({ auth: { requireUser: h.requireUser }, db: {} }))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEventIn: h.recordAuditEventIn }))
vi.mock('@/domain/db/escalations', () => ({
    escalationForActiveOrg: h.escalationForActiveOrg,
    transitionEscalation: h.transitionEscalation,
}))
vi.mock('@sssb/kit/db/webhooks', () => ({ enqueueWebhookEventIn: h.enqueueWebhookEventIn }))

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'user-sam',
        name: 'Sam Rivera',
        email: 'sam.rivera@example.test',
        emailVerified: true,
        role: 'staff',
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'platform',
        restricted: false,
        ...overrides,
    }
}

const ORG_IDS: Record<string, string> = { frontline: 'org-frontline', platform: 'org-platform' }
// An escalation frontline -> platform: the active org (platform) is the responder side.
const REQUEST = {
    id: 'c0000000-0000-4000-8000-000000000001',
    status: 'open',
    requesterOrgId: 'org-frontline',
    responderOrgId: 'org-platform',
}

function post(body: unknown, id = 'c0000000-0000-4000-8000-000000000001'): Promise<Response> {
    return POST(
        new Request(`http://localhost/api/escalations/${id}/respond`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) },
    )
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
    h.orgIdForSlug.mockImplementation(async (_db: unknown, _tenantId: string, slug: string) => ORG_IDS[slug] ?? null)
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'platform',
        orgId: 'org-platform',
    })
    h.escalationForActiveOrg.mockResolvedValue(REQUEST)
    h.transitionEscalation.mockImplementation(commits(undefined))
})

describe('POST /api/escalations/[id]/respond', () => {
    test('200 accepts an escalation as an org manager on the responder side', async () => {
        const response = await post({ decision: 'accept' })

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ id: 'c0000000-0000-4000-8000-000000000001', status: 'accepted' })
        expect(h.transitionEscalation).toHaveBeenCalledWith(
            {},
            'tenant-northwind',
            'c0000000-0000-4000-8000-000000000001',
            'accepted',
            {
                byUserId: 'user-sam',
            },
            expect.any(Function),
        )
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({
                action: 'escalation.accepted',
                subjectId: 'c0000000-0000-4000-8000-000000000001',
            }),
        )
    })

    test('200 rejects an escalation (decision reject)', async () => {
        const response = await post({ decision: 'reject' })

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ id: 'c0000000-0000-4000-8000-000000000001', status: 'rejected' })
    })

    test('400 on a missing / non-accept-reject decision', async () => {
        expect((await post({})).status).toBe(400)
        expect((await post({ decision: 'maybe' })).status).toBe(400)
        expect(h.transitionEscalation).not.toHaveBeenCalled()
    })

    // safeinsights/sssb#137: a person who may not decide learns nothing about whether the id exists.
    test.each([
        ['a plain member of the responder side (respond needs a manager)', user({ role: 'member' })],
        ['a person with no standing (none)', user({ role: 'none', restricted: true })],
        ['a manager of the requester side', user({ orgSlug: 'frontline' })],
    ])('%s gets the same 404 for an existing id as for a missing one', async (_, who) => {
        h.requireUser.mockResolvedValue(who)
        const existing = await post({ decision: 'accept' })
        h.escalationForActiveOrg.mockResolvedValue(null)
        const missing = await post({ decision: 'accept' })

        expect(existing.status).toBe(404)
        expect([existing.status, await existing.json()]).toEqual([missing.status, await missing.json()])
        expect(h.transitionEscalation).not.toHaveBeenCalled()
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })

    test("404 when the active org is not a party to the escalation (or it's absent)", async () => {
        h.escalationForActiveOrg.mockResolvedValue(null)

        const response = await post({ decision: 'accept' })

        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({ error: 'not found' })
        expect(h.transitionEscalation).not.toHaveBeenCalled()
    })

    test('409 with from/to when the escalation was already decided', async () => {
        h.transitionEscalation.mockRejectedValue(new InvalidTransitionError('accepted', 'rejected'))

        const response = await post({ decision: 'reject' })

        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'invalid-transition', from: 'accepted', to: 'rejected' })
    })
})

describe('a path id that cannot be an escalation, or a malformed body', () => {
    test('a non-uuid id is a 404, a body that does not parse a 400', async () => {
        expect((await post({ decision: 'accept' }, 'nope')).status).toBe(404)
        const id = REQUEST.id
        const response = await POST(
            new Request(`http://localhost/api/escalations/${id}/respond`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{',
            }),
            {
                params: Promise.resolve({ id }),
            },
        )
        expect(response.status).toBe(400)
        expect(h.escalationForActiveOrg).not.toHaveBeenCalled()
    })
})
