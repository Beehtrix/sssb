import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ acceptInvite: vi.fn(), recordAcceptance: vi.fn() }))
vi.mock('../adapters/index', () => ({ isSimulated: true, db: {} }))
vi.mock('../adapters/fake/auth', () => ({ acceptInvite: h.acceptInvite }))
vi.mock('../db/tenant-lookup', () => ({ tenantIdForSlug: async () => 'tenant-harbor' }))
vi.mock('../db/agreements', () => ({
    listAgreementsForTenant: async () => [{ id: 'agreement-terms', version: 1 }],
    recordAcceptance: h.recordAcceptance,
}))

async function post(body: Record<string, unknown>): Promise<Response> {
    const { acceptInvitePOST: POST } = await import('./simulated-session-handlers')
    return POST(
        new Request('http://localhost/api/auth/accept-invite', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ inviteId: 'invite-one', name: 'Ada Keeper', ...body }),
        }),
    )
}

beforeEach(() => {
    h.acceptInvite.mockReset()
    h.recordAcceptance.mockReset()
})

describe('POST /api/auth/accept-invite: an existing account with a second factor (safeinsights/sssb#194)', () => {
    test('401 with the factors when a code is needed, and nothing is recorded', async () => {
        h.acceptInvite.mockResolvedValue({ status: 'needs-second-factor', factors: ['authenticator', 'backup'] })
        const response = await post({})
        expect(response.status).toBe(401)
        expect(await response.json()).toEqual({ status: 'needs-second-factor', factors: ['authenticator', 'backup'] })
        expect(h.recordAcceptance).not.toHaveBeenCalled()
    })

    test('hands the code and its kind on, 401 for a refused one and 429 for too many', async () => {
        h.acceptInvite.mockResolvedValueOnce({ status: 'refused', reason: 'invalid-code' })
        expect((await post({ code: '000000' })).status).toBe(401)
        expect(h.acceptInvite).toHaveBeenLastCalledWith('invite-one', { name: 'Ada Keeper' }, { code: '000000' })
        h.acceptInvite.mockResolvedValueOnce({ status: 'refused', reason: 'too-many-attempts' })
        expect((await post({ code: 'abcd-efgh', kind: 'backup' })).status).toBe(429)
        expect(h.acceptInvite).toHaveBeenLastCalledWith(
            'invite-one',
            { name: 'Ada Keeper' },
            { code: 'abcd-efgh', kind: 'backup' },
        )
        expect(h.recordAcceptance).not.toHaveBeenCalled()
    })

    test('200 once it completes, and the tenant of the team joined has its agreements recorded', async () => {
        h.acceptInvite.mockResolvedValue({ status: 'complete', id: 'fixture-lead', tenantSlug: 'harbor' })
        expect((await post({ code: '123456' })).status).toBe(200)
        expect(h.recordAcceptance).toHaveBeenCalledWith(
            {},
            expect.objectContaining({
                tenantId: 'tenant-harbor',
                userId: 'fixture-lead',
                agreementId: 'agreement-terms',
            }),
        )
    })

    test('200 and nothing recorded for an account of another tenant, which joined no team it acts in', async () => {
        h.acceptInvite.mockResolvedValue({ status: 'complete', id: 'fixture-limited', tenantSlug: null })
        expect((await post({})).status).toBe(200)
        expect(h.recordAcceptance).not.toHaveBeenCalled()
    })
})
