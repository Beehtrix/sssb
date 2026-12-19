// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'
import { SecondFactorStepUpError } from '../ports/errors'

/**
 * The personal API tokens' handlers (safeinsights/sssb#108), as an app mounts them: each acts on the signed-in person's
 * own tokens, through their session, after authorizing the self-only `PersonalToken` subject; minting asks for a recent
 * second factor where the deployment requires one, and answers the token's text once.
 */

const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    issue: vi.fn(),
    list: vi.fn(),
    revoke: vi.fn(),
    stepUp: vi.fn(),
}))
vi.mock('../adapters/index', () => ({
    auth: { requireUser: h.requireUser, secondFactorCoversPerson: h.covers },
    db: {},
}))
vi.mock('../db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('../db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('./second-factor', () => ({ requireRecentSecondFactor: h.stepUp }))
vi.mock('./personal-tokens', async (original) => ({
    ...(await original<typeof import('./personal-tokens')>()),
    issuePersonalToken: h.issue,
    listOwnPersonalTokens: h.list,
    revokeOwnPersonalToken: h.revoke,
}))

const { mintPersonalTokenPOST, personalTokensGET, revokePersonalTokenDELETE } =
    await import('./personal-token-handlers')
const { PersonalTokenRefusedError } = await import('./personal-tokens')
const { noteSessionOrg } = await import('../testing/session-org')
const { setWorldClock } = await import('../db/family')

const TENANT = 'a0000000-0000-4000-8000-000000000001'
const ORG = 'b0000000-0000-4000-8000-000000000002'
const TOKEN_ID = 'c0000000-0000-4000-8000-000000000003'

const person = (over: Partial<AuthUser> = {}): AuthUser => ({
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    role: 'member',
    locale: 'en',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
    ...over,
})

function mint(body: unknown, method = 'POST'): Promise<Response> {
    return mintPersonalTokenPOST(
        new Request('http://localhost/api/personal-tokens', {
            method,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
    )
}

function revoke(id: string, headers: Record<string, string> = {}): Promise<Response> {
    return revokePersonalTokenDELETE(
        new Request(`http://localhost/api/personal-tokens/${id}`, { method: 'DELETE', headers }),
        { params: Promise.resolve({ id }) },
    )
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(person())
    h.covers.mockResolvedValue(false)
    h.tenantIdForSlug.mockResolvedValue(TENANT)
    h.orgIdForSlug.mockResolvedValue(ORG)
    noteSessionOrg({ tenantSlug: 'harbor', tenantId: TENANT, orgSlug: 'depot', orgId: ORG })
    h.issue.mockResolvedValue({ token: 'sssb_pat_x', row: { id: TOKEN_ID } })
    h.list.mockResolvedValue([])
    h.revoke.mockResolvedValue(true)
})

describe('personalTokensGET', () => {
    test("lists the session person's own tokens, by their own id", async () => {
        const response = await personalTokensGET(new Request('http://localhost/api/personal-tokens'))
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ tokens: [] })
        expect(h.list).toHaveBeenCalledWith(TENANT, 'fixture-crew')
    })

    test('another method is a 405', async () => {
        const response = await personalTokensGET(
            new Request('http://localhost/api/personal-tokens', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: '{}',
            }),
        )
        expect(response.status).toBe(405)
    })
})

describe('mintPersonalTokenPOST', () => {
    test('mints in the active team for the session person, answering the token once, uncached', async () => {
        const response = await mint({ label: 'laptop', expiresInDays: 90 })
        expect(response.status).toBe(201)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({ token: 'sssb_pat_x', row: { id: TOKEN_ID } })
        const input = h.issue.mock.calls[0]![0] as { expiresAt: Date }
        expect(h.issue).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: TENANT,
                orgId: ORG,
                userId: 'fixture-crew',
                label: 'laptop',
                credential: { kind: 'session', id: null },
            }),
        )
        expect(Math.round((input.expiresAt.getTime() - Date.now()) / 86_400_000)).toBe(90)
    })

    test('sets the expiry on the world clock in a simulated world, which judges it, so a token minted after an advance is not born expired', async () => {
        const world = new Date(Date.now() + 10 * 86_400_000)
        setWorldClock(() => world)
        try {
            expect((await mint({ label: 'laptop', expiresInDays: 7 })).status).toBe(201)
        } finally {
            setWorldClock(null)
        }
        const input = h.issue.mock.calls[0]![0] as { expiresAt: Date }
        expect(input.expiresAt.getTime() - world.getTime()).toBe(7 * 86_400_000)
    })

    test('null is no expiry; anything but a whole number of days up to 366 is a 400', async () => {
        expect((await mint({ label: 'ci', expiresInDays: null })).status).toBe(201)
        expect(h.issue).toHaveBeenLastCalledWith(expect.objectContaining({ expiresAt: null }))
        for (const expiresInDays of [0, 367, 1.5, '30', undefined]) {
            const response = await mint({ label: 'ci', expiresInDays })
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid-expiry' })
        }
    })

    test('a missing or unusable label is a 400', async () => {
        for (const label of [undefined, '', '  ', 7, 'x'.repeat(101)]) {
            const response = await mint({ label, expiresInDays: 30 })
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid-label' })
        }
        expect(h.issue).not.toHaveBeenCalled()
    })

    test('asks for a recent second factor where the deployment requires one, before minting', async () => {
        h.covers.mockResolvedValue(true)
        h.stepUp.mockImplementation(() => {
            throw new SecondFactorStepUpError(10, false)
        })
        const response = await mint({ label: 'laptop', expiresInDays: 30 })
        expect(response.status).toBe(403)
        expect(h.stepUp).toHaveBeenCalledWith(expect.objectContaining({ id: 'fixture-crew' }), { maxAgeMinutes: 10 })
        expect(h.issue).not.toHaveBeenCalled()
    })

    test('no step-up where the deployment does not require a factor of the person', async () => {
        expect((await mint({ label: 'laptop', expiresInDays: 30 })).status).toBe(201)
        expect(h.stepUp).not.toHaveBeenCalled()
    })

    test('the service refusals: too-many and erasing are 409s', async () => {
        for (const code of ['too-many', 'erasing'] as const) {
            h.issue.mockRejectedValueOnce(new PersonalTokenRefusedError(code))
            const response = await mint({ label: 'laptop', expiresInDays: 30 })
            expect(response.status).toBe(409)
            expect(await response.json()).toEqual({ error: code })
        }
    })

    test('a mint past its deadline is a 503 to ask again', async () => {
        h.issue.mockRejectedValueOnce(new PersonalTokenRefusedError('late'))
        const response = await mint({ label: 'laptop', expiresInDays: 30 })
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({ error: 'late' })
    })

    test('a person in no team is a 404, and nothing is minted', async () => {
        h.requireUser.mockResolvedValue(person({ orgSlug: '' }))
        expect((await mint({ label: 'laptop', expiresInDays: 30 })).status).toBe(404)
        h.requireUser.mockResolvedValue(person())
        h.orgIdForSlug.mockResolvedValue(null)
        expect((await mint({ label: 'laptop', expiresInDays: 30 })).status).toBe(404)
        expect(h.issue).not.toHaveBeenCalled()
    })

    test('the cross-site guard runs first: a form post, or one another site sends, mints nothing', async () => {
        const form = await mintPersonalTokenPOST(
            new Request('http://localhost/api/personal-tokens', {
                method: 'POST',
                headers: { 'content-type': 'text/plain' },
                body: '{"label":"x","expiresInDays":30}',
            }),
        )
        expect(form.status).toBe(415)
        const crossSite = await mintPersonalTokenPOST(
            new Request('http://localhost/api/personal-tokens', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
                body: '{"label":"x","expiresInDays":30}',
            }),
        )
        expect(crossSite.status).toBe(403)
        expect(h.issue).not.toHaveBeenCalled()
    })
})

describe('revokePersonalTokenDELETE', () => {
    test("revokes the session person's own token: 204", async () => {
        expect((await revoke(TOKEN_ID)).status).toBe(204)
        expect(h.revoke).toHaveBeenCalledWith({
            tenantId: TENANT,
            userId: 'fixture-crew',
            id: TOKEN_ID,
            credential: { kind: 'session', id: null },
        })
    })

    test('one answer for a token that is not theirs, gone, or already revoked, and for an id that is none: 404', async () => {
        h.revoke.mockResolvedValue(false)
        expect((await revoke(TOKEN_ID)).status).toBe(404)
        expect((await revoke('not-an-id')).status).toBe(404)
    })

    test('a revocation another site sends is refused', async () => {
        expect((await revoke(TOKEN_ID, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
        expect(h.revoke).not.toHaveBeenCalled()
    })
})
