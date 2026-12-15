// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { staffOrgSlug } from '@sssb/app-config/abilities'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { noteSessionOrg } from '../testing/session-org'
import { fixedOrgProblem } from '../adapters/auth-tenancy'
import type { AuthUser } from '../ports/auth'
import {
    AmbiguousAccountError,
    DatabaseUnavailableError,
    ForbiddenError,
    PreconditionFailedError,
} from '../ports/errors'

// The operators' handlers over the fixture seam. The real authorize (pure abilities), the real route helpers and the
// real `withPortErrors` run: only the adapters, the data modules and the service are faked, so what is under test is who
// is let through each handler and what a refusal says.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(async () => false),
    listMembers: vi.fn(),
    findAccount: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    getPersonalDataRequest: vi.fn(),
    listOpenPersonalDataRequests: vi.fn(),
    listPersonalDataRequestsOfPerson: vi.fn(),
    listUserAcceptanceRecords: vi.fn(),
    findErasedPseudonyms: vi.fn(),
    approveRequest: vi.fn(),
    resumeRequest: vi.fn(),
    pauseRequest: vi.fn(),
    requestExport: vi.fn(),
    requestErasure: vi.fn(),
    requestErasureWithoutAccount: vi.fn(),
}))
// The erasure log the deployment keeps, or null where it keeps none (no storage).
const erasureLog = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock('../adapters/index', () => ({
    auth: {
        requireUser: h.requireUser,
        secondFactorCoversPerson: h.covers,
        listMembers: h.listMembers,
        findAccount: h.findAccount,
    },
    db: {},
    storageInUse: null,
    isSimulated: false,
    get erasureLog() {
        return erasureLog.current
    },
}))
vi.mock('../db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/personal-data')>()),
    getPersonalDataRequest: h.getPersonalDataRequest,
    listOpenPersonalDataRequests: h.listOpenPersonalDataRequests,
    listPersonalDataRequestsOfPerson: h.listPersonalDataRequestsOfPerson,
}))
vi.mock('../db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('../db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('../db/agreements', () => ({ listUserAcceptanceRecords: h.listUserAcceptanceRecords }))
vi.mock('./personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./personal-data')>()),
    approveRequest: h.approveRequest,
    resumeRequest: h.resumeRequest,
    pauseRequest: h.pauseRequest,
    requestExport: h.requestExport,
    requestErasure: h.requestErasure,
    requestErasureWithoutAccount: h.requestErasureWithoutAccount,
    findErasedPseudonyms: h.findErasedPseudonyms,
}))
const handlers = await import('./personal-data-operator-handlers')
const {
    approveErasurePOST,
    copyForPersonPOST,
    eraseForPersonPOST,
    eraseWithoutAccountPOST,
    findAcceptancesPOST,
    findPersonPOST,
    heldNoticeGET,
    openRequestsGET,
    pauseErasurePOST,
    resumeErasurePOST,
} = handlers

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'fixture-keeper',
        name: 'Ada Keeper',
        email: 'ada.keeper@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'lakeside',
        restricted: false,
        ...overrides,
    }
}
const MEMBER = user()
const OPERATOR = user({ id: 'fixture-operator', role: 'admin', orgSlug: 'steward' })
const TEAM_ADMIN = user({ id: 'fixture-lead', role: 'admin' })

const params = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (path: string, body: unknown = {}) =>
    new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
const get = (path: string, method = 'GET', headers: Record<string, string> = {}) =>
    new Request(`http://localhost${path}`, { method, headers })
const shape = async (response: Response) => ({ status: response.status, body: await response.text() })

/** A held erasure of `fixture-other`, as `getPersonalDataRequest` reads it. */
const held = (overrides: Record<string, unknown> = {}) => ({
    id: ID,
    kind: 'erase',
    state: 'held',
    subjectUserId: 'fixture-other',
    subjectEmails: ['other@example.test'],
    requestedBy: 'fixture-operator',
    holdUntil: '2026-12-09T00:00:00.000Z',
    pauseReason: null,
    lastError: null,
    createdAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
})

const list = () => openRequestsGET(get('/api/personal-data/requests'))
const notice = (id = ID) => heldNoticeGET(get(`/api/personal-data/requests/${id}`), params(id))
const approve = (id = ID) => approveErasurePOST(post(`/api/x/${id}/approve`), params(id))
const resume = (id = ID) => resumeErasurePOST(post(`/api/x/${id}/resume`), params(id))
const pause = (reason: unknown = 'handover', id = ID) =>
    pauseErasurePOST(post(`/api/x/${id}/pause`, { reason }), params(id))
const find = (email: unknown = 'other@example.test') => findPersonPOST(post('/api/x/find', { email }))
const copyFor = (userId: unknown = 'fixture-other') => copyForPersonPOST(post('/api/x/people/export', { userId }))
const eraseFor = (userId: unknown = 'fixture-other') => eraseForPersonPOST(post('/api/x/people/erase', { userId }))
const eraseWithout = (body: unknown = { email: 'outside@example.test', reason: 'inbound-sender' }) =>
    eraseWithoutAccountPOST(post('/api/x/people/erase-without-account', body))
const acceptances = (email: unknown = 'other@example.test') =>
    findAcceptancesPOST(post('/api/x/acceptances', { email }))

/** Every service call that changes or reveals anything, for the cases that refuse. */
const nothingDone = () => {
    for (const fn of [
        h.listOpenPersonalDataRequests,
        h.findAccount,
        h.approveRequest,
        h.resumeRequest,
        h.pauseRequest,
        h.requestExport,
        h.requestErasure,
        h.requestErasureWithoutAccount,
        h.findErasedPseudonyms,
    ]) {
        expect(fn).not.toHaveBeenCalled()
    }
}

/** The org rows of the test's tenant, by slug. */
const ORG_IDS: Record<string, string> = { lakeside: 'org-lakeside', steward: 'org-steward' }

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    erasureLog.current = null
    h.covers.mockResolvedValue(false)
    h.requireUser.mockResolvedValue(OPERATOR)
    h.tenantIdForSlug.mockResolvedValue('tenant-harbor')
    // Each org its own row, as the real lookup reads them; the mocked lookup reads no row, so the test tells the kit which
    // row the session's org is (safeinsights/sssb#377).
    h.orgIdForSlug.mockImplementation(async (_db: unknown, _tenant: unknown, slug: string) => ORG_IDS[slug] ?? null)
    for (const [orgSlug, orgId] of Object.entries(ORG_IDS)) {
        noteSessionOrg({ tenantSlug: 'harbor', tenantId: 'tenant-harbor', orgSlug, orgId })
    }
    h.getPersonalDataRequest.mockResolvedValue(held())
    h.listOpenPersonalDataRequests.mockResolvedValue([held()])
    h.listPersonalDataRequestsOfPerson.mockResolvedValue([])
    h.listMembers.mockResolvedValue([
        { id: 'fixture-other', name: 'Other', email: 'other.team@example.test', role: 'member', status: 'active' },
    ])
    h.approveRequest.mockResolvedValue({ id: ID, state: 'held' })
    h.resumeRequest.mockResolvedValue({ id: ID, state: 'held' })
    h.pauseRequest.mockResolvedValue({ id: ID, state: 'paused' })
    h.requestExport.mockResolvedValue({ request: { id: ID, state: 'requested' }, created: true })
    h.requestErasure.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
    h.requestErasureWithoutAccount.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
})

describe('openRequestsGET: the operators’ list', () => {
    it('gives an operator the open requests, shaped for the screen', async () => {
        const response = await list()
        expect(response.status).toBe(200)
        const { requests } = (await response.json()) as { requests: { requestId: string; actions: string[] }[] }
        expect(requests).toEqual([expect.objectContaining({ requestId: ID, actions: ['pause', 'cancel'] })])
    })

    it.each([
        ['a member', MEMBER],
        ['a team admin', TEAM_ADMIN],
    ])('refuses %s (403) before the table is read', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        expect((await list()).status).toBe(403)
        expect(h.listOpenPersonalDataRequests).not.toHaveBeenCalled()
    })

    it('answers 404 `unknown org` where the session’s org is gone', async () => {
        h.orgIdForSlug.mockResolvedValue(null)
        const response = await list()
        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({ error: 'unknown org' })
    })

    it('answers HEAD, which Next serves by calling the GET handler', async () => {
        expect((await openRequestsGET(get('/api/x', 'HEAD'))).status).toBe(200)
    })
})

describe('heldNoticeGET: the page a held notice opens', () => {
    it('shows a team admin of a team the person is in the notice, by the address the team’s list shows', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        const response = await notice()
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            notice: { requestId: ID, email: 'other.team@example.test', holdUntil: '2026-12-09T00:00:00.000Z' },
        })
    })

    it('shows an operator too, who needs no membership', async () => {
        h.listMembers.mockResolvedValue([])
        expect((await notice()).status).toBe(200)
    })

    it('tells a team admin whose team the person is not in what a missing request is told', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        h.listMembers.mockResolvedValue([])
        const outside = await shape(await notice())
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(outside).toEqual(await shape(await notice(OTHER_ID)))
        expect(outside.status).toBe(404)
    })

    it.each([
        ['a plain member', MEMBER],
        ['the person themselves', user({ id: 'fixture-other', role: 'admin' })],
    ])('refuses %s as a missing request is', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        const refused = await shape(await notice())
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(refused).toEqual(await shape(await notice(OTHER_ID)))
        expect(refused.status).toBe(404)
    })

    it('answers the same 404 for one not held, not an erasure, or an id that cannot be one', async () => {
        h.getPersonalDataRequest.mockResolvedValue(held({ state: 'paused' }))
        expect((await notice()).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(held({ kind: 'export' }))
        expect((await notice()).status).toBe(404)
        expect((await notice('not-a-uuid')).status).toBe(404)
    })
})

describe.each([
    ['approveErasurePOST', approve, () => h.approveRequest],
    ['resumeErasurePOST', resume, () => h.resumeRequest],
])('%s: the operators’ alone', (_name, act, service) => {
    it('lets an operator move it', async () => {
        expect((await act()).status).toBe(200)
        expect(service()).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ tenantId: 'tenant-harbor', requestId: ID }),
        )
    })

    it.each([
        ['a member', MEMBER],
        ['a team admin', TEAM_ADMIN],
    ])('refuses %s (403), the same whether or not the id names a request', async (_n, someone) => {
        h.requireUser.mockResolvedValue(someone)
        const existing = await shape(await act(ID))
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(existing).toEqual(await shape(await act(OTHER_ID)))
        expect(existing.status).toBe(403)
        expect(service()).not.toHaveBeenCalled()
    })

    it('answers 409 for a request in another state, and 404 for an id that cannot be one', async () => {
        service().mockRejectedValue(new PreconditionFailedError('wrong state'))
        expect((await act()).status).toBe(409)
        expect((await act('not-a-uuid')).status).toBe(404)
    })

    it('asks an operator whose second factor is stale for a step-up, and moves nothing', async () => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue({
            ...OPERATOR,
            secondFactor: { factors: ['authenticator'], backupCodes: true },
            sessionSecondFactor: { ageMinutes: 30 },
        })
        const response = await act()
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: 'second-factor-step-up' })
        expect(service()).not.toHaveBeenCalled()
    })
})

describe('pauseErasurePOST', () => {
    it('lets a team admin pause a held erasure of a member of their team, as that team', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        expect((await pause()).status).toBe(200)
        expect(h.pauseRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'team-admin', orgId: 'org-lakeside', reason: 'handover' }),
        )
    })

    it('pauses as an operator for an operator', async () => {
        expect((await pause('dispute')).status).toBe(200)
        expect(h.pauseRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'operator', reason: 'dispute' }),
        )
    })

    it('tells a team admin whose team the person is not in (the service refuses) what a missing request is told', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        h.pauseRequest.mockRejectedValue(new ForbiddenError('not in your team'))
        const outside = await shape(await pause())
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect(outside).toEqual(await shape(await pause('handover', OTHER_ID)))
        expect(outside.status).toBe(404)
    })

    it('keeps an operator’s refusal from the service a 403', async () => {
        h.pauseRequest.mockRejectedValue(new ForbiddenError('their own erasure'))
        expect((await pause()).status).toBe(403)
    })

    it.each([
        ['a member', MEMBER],
        ['the person themselves, an admin', user({ id: 'fixture-other', role: 'admin' })],
    ])('does not let %s pause (404, as a missing request)', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        expect((await pause()).status).toBe(404)
        expect(h.pauseRequest).not.toHaveBeenCalled()
    })

    it('does not let a team admin pause one that is not held', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        h.getPersonalDataRequest.mockResolvedValue(held({ state: 'requested' }))
        expect((await pause()).status).toBe(404)
        expect(h.pauseRequest).not.toHaveBeenCalled()
    })

    it('judges a reason before looking any request up: the same 400 for an id that names one and one that does not', async () => {
        for (const reason of ['because I said so', null]) {
            expect((await pause(reason)).status).toBe(400)
        }
        h.getPersonalDataRequest.mockResolvedValue(null)
        expect((await pause('because I said so', OTHER_ID)).status).toBe(400)
        expect(h.pauseRequest).not.toHaveBeenCalled()
    })
})

describe('the operators’ lookups and starts', () => {
    it('finds a person by address, and says whether they have open requests', async () => {
        h.findAccount.mockResolvedValue({ id: 'fixture-other', name: 'Other', emails: ['other@example.test'] })
        h.listPersonalDataRequestsOfPerson.mockResolvedValue([held()])
        expect(await (await find()).json()).toEqual({
            found: {
                userId: 'fixture-other',
                name: 'Other',
                emails: ['other@example.test'],
                openErase: true,
                openExport: false,
            },
        })
        h.findAccount.mockResolvedValue(null)
        expect((await find('nobody@example.test')).status).toBe(404)
        expect((await find('not an address')).status).toBe(400)
    })

    it('answers 409 for an address two accounts share, matched by its class, and any other failure its own way', async () => {
        h.findAccount.mockRejectedValue(new AmbiguousAccountError())
        expect((await find('twice@example.test')).status).toBe(409)
        // A plain error that says the same words is not the port's refusal.
        h.findAccount.mockRejectedValue(new Error('more than one account in this tenant holds that address'))
        await expect(find('text@example.test')).rejects.toThrow()
        h.findAccount.mockRejectedValue(new DatabaseUnavailableError('resuming', 'the database is waking'))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        expect((await find('down@example.test')).status).toBe(503)
        vi.restoreAllMocks()
    })

    it('asks for someone’s copy and starts someone’s erasure, as an operator', async () => {
        expect((await copyFor()).status).toBe(200)
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'operator', subjectUserId: 'fixture-other' }),
        )
        expect((await eraseFor()).status).toBe(200)
        expect(h.requestErasure).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'operator', subjectUserId: 'fixture-other' }),
        )
        expect((await copyFor(null)).status).toBe(400)
        expect((await eraseFor('')).status).toBe(400)
    })

    it.each([
        ['copyForPersonPOST', copyFor],
        ['eraseForPersonPOST', eraseFor],
    ])('%s refuses a person naming their OWN id: not a way round the policy', async (_n, run) => {
        for (const someone of [MEMBER, TEAM_ADMIN]) {
            h.requireUser.mockResolvedValue(someone)
            expect((await run(someone.id)).status).toBe(403)
        }
        nothingDone()
    })

    it.each([
        ['findPersonPOST', () => find()],
        ['findAcceptancesPOST', () => acceptances()],
        ['copyForPersonPOST', () => copyFor('fixture-other')],
        ['eraseForPersonPOST', () => eraseFor('fixture-other')],
        ['eraseWithoutAccountPOST', () => eraseWithout()],
    ])('%s is the operators’ alone: a member and a team admin are refused (403)', async (_n, run) => {
        erasureLog.current = { storage: {}, key: async () => 'k' }
        for (const someone of [MEMBER, TEAM_ADMIN]) {
            h.requireUser.mockResolvedValue(someone)
            expect((await run()).status).toBe(403)
        }
        nothingDone()
    })

    it('shows the acceptances kept under the pseudonyms of the erased people who held the address', async () => {
        erasureLog.current = { storage: {}, key: async () => 'k' }
        h.findErasedPseudonyms.mockResolvedValue(['erased:aaaa'])
        h.listUserAcceptanceRecords.mockResolvedValue([
            { agreementId: 'agr-1', title: 'Terms', kind: 'tos', version: 2, acceptedAt: '2026-11-01T00:00:00.000Z' },
        ])
        expect(await (await acceptances()).json()).toEqual({
            hits: [
                {
                    pseudonym: 'erased:aaaa',
                    acceptances: [{ agreementId: 'agr-1', version: 2, acceptedAt: '2026-11-01T00:00:00.000Z' }],
                },
            ],
        })
        erasureLog.current = null
        expect((await acceptances()).status).toBe(501)
    })
})

/** Every operators' handler, run against a request that would be let through for an operator. */
const ALL: [string, () => Promise<Response>, number][] = [
    ['openRequestsGET', () => list(), 403],
    ['heldNoticeGET', () => notice(), 404],
    ['findPersonPOST', () => find(), 403],
    ['approveErasurePOST', () => approve(), 403],
    ['pauseErasurePOST', () => pause(), 404],
    ['resumeErasurePOST', () => resume(), 403],
    ['copyForPersonPOST', () => copyFor(), 403],
    ['eraseForPersonPOST', () => eraseFor(), 403],
    ['eraseWithoutAccountPOST', () => eraseWithout(), 403],
    ['findAcceptancesPOST', () => acceptances(), 403],
]

/**
 * Under a fixed org source everyone holds `none` or `restricted`, and `fixedOrgProblem` lets only `none` into the staff
 * org: neither is ever an operator or a team admin, so every operators' handler refuses them.
 */
describe('nobody a fixed org source signs in passes an operators’ handler', () => {
    const people: [string, AuthUser][] = [
        [
            '`none`, placed in the staff org',
            user({ id: 'fixture-none', role: 'none', restricted: true, orgSlug: 'steward' }),
        ],
        ['`none`, placed in a team', user({ id: 'fixture-none', role: 'none', restricted: true })],
        ['`restricted`, placed in a team', user({ id: 'fixture-restricted', role: 'restricted', restricted: true })],
    ]

    it('refuses the deployment that would put `restricted` in the staff org, since these handlers would let them through', async () => {
        // A `restricted` person in the staff org has standing, so is an operator to every ability: what keeps that out of
        // a fixed org source is the auth port's start-up check, not these handlers.
        expect(fixedOrgProblem({ kind: 'fixed', homeOrgSlug: staffOrgSlug, role: 'restricted' }, staffOrgSlug)).toMatch(
            /AUTH_HOME_ORG_SLUG is the staff org/,
        )
        erasureLog.current = { storage: {}, key: async () => 'k' }
        h.findAccount.mockResolvedValue({ id: 'fixture-other', name: 'Other', emails: ['other@example.test'] })
        h.findErasedPseudonyms.mockResolvedValue([])
        h.requireUser.mockResolvedValue(
            user({ id: 'fixture-restricted', role: 'restricted', restricted: true, orgSlug: staffOrgSlug }),
        )
        for (const [name, run] of ALL) {
            expect((await run()).status, name).toBe(200)
        }
    })

    it('lists every handler the module exports', () => {
        expect(ALL.map(([name]) => name).sort()).toEqual(Object.keys(handlers).sort())
    })

    describe.each(people)('%s', (_who, person) => {
        it.each(ALL)('is refused by %s', async (_name, run, status) => {
            erasureLog.current = { storage: {}, key: async () => 'k' }
            h.requireUser.mockResolvedValue(person)
            expect((await run()).status).toBe(status)
            nothingDone()
        })
    })
})

describe('a handler mounted under another verb refuses with 405', () => {
    const FOREIGN = { 'sec-fetch-site': 'cross-site' }
    it.each([
        ['openRequestsGET', () => openRequestsGET(post('/api/x'))],
        ['heldNoticeGET', () => heldNoticeGET(post('/api/x'), params(ID))],
    ])('%s, handed a POST', async (_name, run) => {
        const response = await run()
        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('GET, HEAD')
        expect(h.requireUser).not.toHaveBeenCalled()
    })

    // A mutation mounted as GET passes the scan as a read, so a cross-site navigation would otherwise run it.
    it.each([
        ['findPersonPOST', (m: string) => findPersonPOST(get('/api/x', m, FOREIGN))],
        ['approveErasurePOST', (m: string) => approveErasurePOST(get('/api/x', m, FOREIGN), params(ID))],
        ['pauseErasurePOST', (m: string) => pauseErasurePOST(get('/api/x', m, FOREIGN), params(ID))],
        ['resumeErasurePOST', (m: string) => resumeErasurePOST(get('/api/x', m, FOREIGN), params(ID))],
        ['copyForPersonPOST', (m: string) => copyForPersonPOST(get('/api/x', m, FOREIGN))],
        ['eraseForPersonPOST', (m: string) => eraseForPersonPOST(get('/api/x', m, FOREIGN))],
        ['eraseWithoutAccountPOST', (m: string) => eraseWithoutAccountPOST(get('/api/x', m, FOREIGN))],
        ['findAcceptancesPOST', (m: string) => findAcceptancesPOST(get('/api/x', m, FOREIGN))],
    ])('%s, handed a GET or a HEAD from another site', async (_name, run) => {
        for (const method of ['GET', 'HEAD']) {
            const response = await run(method)
            expect(response.status, method).toBe(405)
            expect(response.headers.get('allow')).toBe('POST')
        }
        expect(h.requireUser).not.toHaveBeenCalled()
        nothingDone()
    })
})

// An operator erases a person the identity provider does not hold (safeinsights/sssb#400).
describe('eraseWithoutAccountPOST', () => {
    it('opens it for an operator, by address or by id, with the reason', async () => {
        expect((await eraseWithout()).status).toBe(200)
        expect(h.requestErasureWithoutAccount).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                emails: ['outside@example.test'],
                reason: 'inbound-sender',
                actor: expect.objectContaining({ userId: OPERATOR.id }),
                orgId: 'org-steward',
            }),
        )
        expect((await eraseWithout({ userId: ' fixture-gone ', reason: 'account-deleted' })).status).toBe(200)
        expect(h.requestErasureWithoutAccount).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ emails: [], subjectUserId: 'fixture-gone', reason: 'account-deleted' }),
        )
    })

    it.each([
        ['no reason', { email: 'outside@example.test' }],
        ['a reason not on the list', { email: 'outside@example.test', reason: 'because' }],
        ['nothing to erase by', { reason: 'other' }],
        ['an address that is not one', { email: 'outside', reason: 'other' }],
        ['an address with a space in it', { email: 'a@b c', reason: 'other' }],
        ['an id that is not text', { userId: 7, reason: 'other' }],
    ])('answers 400 to %s, and opens nothing', async (_n, body) => {
        expect((await eraseWithout(body)).status).toBe(400)
        expect(h.requestErasureWithoutAccount).not.toHaveBeenCalled()
    })

    it('answers 409 where the provider holds the person, or two accounts share the address', async () => {
        h.requestErasureWithoutAccount.mockRejectedValueOnce(new PreconditionFailedError('held'))
        expect(await shape(await eraseWithout())).toEqual({ status: 409, body: JSON.stringify({ error: 'conflict' }) })
        h.requestErasureWithoutAccount.mockRejectedValueOnce(new AmbiguousAccountError())
        expect(await shape(await eraseWithout())).toEqual({ status: 409, body: JSON.stringify({ error: 'ambiguous' }) })
    })
})
