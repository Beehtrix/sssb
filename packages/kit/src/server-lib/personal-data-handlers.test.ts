// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { noteSessionOrg } from '../testing/session-org'
import type { PersonalDataPolicy } from '../core/personal-data'
import type { AuthUser } from '../ports/auth'
import { AuthRequiredError, PreconditionFailedError } from '../ports/errors'

// The kit's own handlers over the fixture seam. The real authorize (pure abilities), the real route helpers and the
// real `withPortErrors` run: only the adapter registry, the lookups, the request service and the app's personal-data
// policy are faked, so each policy an app can choose is a case here.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    covers: vi.fn(async () => false),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    tenantOrgs: vi.fn(),
    listPersonalDataRequestsOfPerson: vi.fn(),
    getPersonalDataRequest: vi.fn(),
    requestExport: vi.fn(),
    requestErasure: vi.fn(),
    cancelRequest: vi.fn(),
    downloadExport: vi.fn(),
}))
// The app's storage, or null where it declared storage `none`: read when the view is built.
const storage = vi.hoisted((): { current: object | null } => ({ current: {} }))
// The abilities read `personalData.policy` when they judge, so a test changes it by writing these fields.
const policy = vi.hoisted((): { -readonly [K in keyof PersonalDataPolicy]: PersonalDataPolicy[K] } => ({
    selfErase: 'immediate',
    holdDays: 3,
    notifyDuringHold: 'team-admins',
    selfExport: true,
}))
vi.mock('@sssb/app-config/personal-data', () => ({
    personalData: { policy, tables: [], noPersonalData: [], covers: [] },
}))
vi.mock('../adapters/index', () => ({
    auth: { requireUser: h.requireUser, secondFactorCoversPerson: h.covers },
    // `tenantOrgs` reads the tenant's orgs through `withTenant` and a query builder: answered here from `h.tenantOrgs`.
    db: {
        withTenant: (_tenantId: string, run: (trx: unknown) => unknown) => {
            const query: Record<string, unknown> = {}
            for (const step of ['selectFrom', 'select', 'where', 'orderBy']) query[step] = () => query
            query['execute'] = () => h.tenantOrgs()
            return run(query)
        },
    },
    get storageInUse() {
        return storage.current
    },
    erasureLog: null,
    isSimulated: false,
}))
vi.mock('../db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('../db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('../db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/personal-data')>()),
    getPersonalDataRequest: h.getPersonalDataRequest,
    listPersonalDataRequestsOfPerson: h.listPersonalDataRequestsOfPerson,
}))
vi.mock('./personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./personal-data')>()),
    requestExport: h.requestExport,
    requestErasure: h.requestErasure,
    cancelRequest: h.cancelRequest,
    downloadExport: h.downloadExport,
}))
const { PersonalDataExportUnavailableError } = await import('./personal-data')
const { askForOwnCopyPOST, askToBeErasedPOST, cancelErasurePOST, downloadOwnCopyGET, ownDataGET } =
    await import('./personal-data-handlers')

const JSON_HEADERS = { 'content-type': 'application/json' }
const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const EMAIL = 'ada.keeper@example.test'

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'fixture-keeper',
        name: 'Ada Keeper',
        email: EMAIL,
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'lakeside',
        restricted: false,
        ...overrides,
    }
}
// An operator acts in the app's staff org (`steward`) with standing; a team admin is an admin of an ordinary team.
const OPERATOR = user({ id: 'fixture-operator', role: 'admin', orgSlug: 'steward' })
const TEAM_ADMIN = user({ id: 'fixture-lead', role: 'admin' })

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    new Request(`http://localhost${path}`, { method, headers })
const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, ...headers },
        body: JSON.stringify(body),
    })
const params = (id: string) => ({ params: Promise.resolve({ id }) })

/** A request row as `getPersonalDataRequest` reads it. */
function row(overrides: Record<string, unknown> = {}) {
    return {
        id: ID,
        kind: 'erase',
        state: 'held',
        subjectUserId: 'fixture-keeper',
        requestedBy: 'fixture-keeper',
        ...overrides,
    }
}

const view = () => ownDataGET(get('/api/personal-data'))
const askForCopy = (body: unknown = {}, headers: Record<string, string> = {}) =>
    askForOwnCopyPOST(post('/api/personal-data/export', body, headers))
const askForErasure = (confirm: unknown, extra: Record<string, unknown> = {}) =>
    askToBeErasedPOST(post('/api/personal-data/erase', { confirm, ...extra }))
const download = (id: string, query = '', headers: Record<string, string> = {}) =>
    downloadOwnCopyGET(get(`/api/personal-data/export/${id}/download${query}`, headers), params(id))
const cancel = (id: string) => cancelErasurePOST(post(`/api/personal-data/requests/${id}/cancel`), params(id))

/** A response's status and body, to compare a refusal with a missing row. */
const answer = async (response: Response) => ({ status: response.status, body: await response.text() })

/** The org rows of the test's tenant, by slug. */
const ORG_IDS: Record<string, string> = { lakeside: 'org-lakeside', steward: 'org-steward' }

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    Object.assign(policy, { selfErase: 'immediate', selfExport: true })
    storage.current = {}
    h.covers.mockResolvedValue(false)
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-harbor')
    // Each org its own row, as the real lookup reads them; the mocked lookup reads no row, so the test tells the kit which
    // row the session's org is (safeinsights/sssb#377).
    h.orgIdForSlug.mockImplementation(async (_db: unknown, _tenant: unknown, slug: string) => ORG_IDS[slug] ?? null)
    for (const [orgSlug, orgId] of Object.entries(ORG_IDS)) {
        noteSessionOrg({ tenantSlug: 'harbor', tenantId: 'tenant-harbor', orgSlug, orgId })
    }
    h.tenantOrgs.mockResolvedValue([
        { id: 'org-lakeside', slug: 'lakeside' },
        { id: 'org-steward', slug: 'steward' },
    ])
    h.listPersonalDataRequestsOfPerson.mockResolvedValue([])
    h.getPersonalDataRequest.mockResolvedValue(row())
    h.requestExport.mockResolvedValue({ request: { id: ID, state: 'requested' }, created: true })
    h.requestErasure.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
    h.cancelRequest.mockResolvedValue({ id: ID, state: 'cancelled' })
    h.downloadExport.mockResolvedValue({ url: 'https://files.example.test/copy.zip?sig=x' })
})

describe('ownDataGET: the signed-in person’s own view', () => {
    it('answers the view of the session’s own person, read in the session’s own tenant', async () => {
        const response = await view()
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
            email: EMAIL,
            offers: { export: true, erase: 'immediate' },
            erase: null,
            export: null,
        })
        expect(h.listPersonalDataRequestsOfPerson).toHaveBeenCalledWith(
            expect.anything(),
            'tenant-harbor',
            'fixture-keeper',
        )
    })

    it('offers what the app’s policy says: no copy, and no erase button', async () => {
        Object.assign(policy, { selfExport: false, selfErase: 'none' })
        expect(await (await view()).json()).toMatchObject({ offers: { export: false, erase: 'none' } })
    })

    it('offers no copy where the app keeps no storage, even when the policy allows one', async () => {
        storage.current = null
        expect(await (await view()).json()).toMatchObject({ offers: { export: false } })
    })

    it('answers a person with the role none (no standing): their own account is theirs', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))
        expect((await view()).status).toBe(200)
    })

    it('answers HEAD, which Next serves by calling the GET handler', async () => {
        expect((await ownDataGET(get('/api/personal-data', {}, 'HEAD'))).status).toBe(200)
    })

    it('answers 401 signed out, and 404 when the session’s org is gone', async () => {
        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await view()).status).toBe(401)
        h.requireUser.mockResolvedValue(user())
        h.orgIdForSlug.mockResolvedValue(null)
        expect((await view()).status).toBe(404)
    })
})

describe('a person with no membership (no active org) uses self-service', () => {
    const noOrg = () => h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true, orgSlug: '' }))

    it('reads their own view, and asks to be erased, recorded in the staff org', async () => {
        noOrg()
        expect((await view()).status).toBe(200)
        expect((await askForErasure(EMAIL)).status).toBe(200)
        expect(h.requestErasure).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ by: 'self', subjectUserId: 'fixture-keeper', orgId: 'org-steward' }),
        )
    })

    it('falls back to the tenant’s first org when it has no staff org', async () => {
        noOrg()
        h.tenantOrgs.mockResolvedValue([{ id: 'org-lakeside', slug: 'lakeside' }])
        expect((await askForCopy()).status).toBe(200)
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ orgId: 'org-lakeside' }),
        )
    })

    it('404 when the tenant has no org at all', async () => {
        noOrg()
        h.tenantOrgs.mockResolvedValue([])
        expect((await view()).status).toBe(404)
    })
})

describe('askForOwnCopyPOST: the signed-in person asks for a copy of their data', () => {
    it('asks for the session’s own copy, never one the body names', async () => {
        const response = await askForCopy({ subjectUserId: 'someone-else', userId: 'someone-else' })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true, requestId: ID, state: 'requested' })
        expect(h.requestExport).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                by: 'self',
                subjectUserId: 'fixture-keeper',
                actor: expect.objectContaining({ userId: 'fixture-keeper' }),
                tenantId: 'tenant-harbor',
            }),
        )
    })

    it('403 where the policy offers no copy (`selfExport: false`)', async () => {
        policy.selfExport = false
        expect((await askForCopy()).status).toBe(403)
        expect(h.requestExport).not.toHaveBeenCalled()
    })

    it('501 where the app keeps no storage, 409 while an erasure is open', async () => {
        h.requestExport.mockRejectedValueOnce(new PersonalDataExportUnavailableError())
        expect((await askForCopy()).status).toBe(501)
        h.requestExport.mockRejectedValueOnce(new PreconditionFailedError('an erasure is open'))
        const conflict = await askForCopy()
        expect(conflict.status).toBe(409)
        expect(await conflict.json()).toEqual({ error: 'conflict' })
    })

    it('refuses a cross-site request before anything runs', async () => {
        expect((await askForCopy({}, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
        expect(h.requireUser).not.toHaveBeenCalled()
        expect(h.requestExport).not.toHaveBeenCalled()
    })
})

describe('askToBeErasedPOST: the signed-in person asks to be erased', () => {
    it.each(['immediate', 'request'] as const)(
        'under `selfErase: %s`, erases the session’s own person once their address is typed in full, in any case',
        async (selfErase) => {
            policy.selfErase = selfErase
            const response = await askForErasure(`  ${EMAIL.toUpperCase()} `, { userId: 'someone-else' })
            expect(response.status).toBe(200)
            expect(h.requestErasure).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ by: 'self', subjectUserId: 'fixture-keeper' }),
            )
        },
    )

    it('403 where people do not erase themselves (`selfErase: none`)', async () => {
        policy.selfErase = 'none'
        expect((await askForErasure(EMAIL)).status).toBe(403)
        expect(h.requestErasure).not.toHaveBeenCalled()
    })

    it.each([
        ['another address', 'someone@example.test'],
        ['nothing', undefined],
        ['a number', 7],
        ['a prefix', 'ada'],
    ])('refuses %s as the confirmation (400), asking nobody to be erased', async (_name, confirm) => {
        const response = await askForErasure(confirm)
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'confirmation-mismatch' })
        expect(h.requestErasure).not.toHaveBeenCalled()
    })

    it('400 invalid-payload for a body that is not a JSON object', async () => {
        const response = await askToBeErasedPOST(
            new Request('http://localhost/api/personal-data/erase', {
                method: 'POST',
                headers: JSON_HEADERS,
                body: 'null',
            }),
        )
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-payload' })
    })

    it('401 signed out, and 409 for a request already past asking', async () => {
        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await askForErasure(EMAIL)).status).toBe(401)
        h.requireUser.mockResolvedValue(user())
        h.requestErasure.mockRejectedValue(new PreconditionFailedError('a move was lost'))
        expect((await askForErasure(EMAIL)).status).toBe(409)
    })
})

describe('downloadOwnCopyGET: a copy goes to the person it is about, and to nobody else', () => {
    const exportRow = (overrides: Record<string, unknown> = {}) => row({ kind: 'export', state: 'done', ...overrides })
    beforeEach(() => h.getPersonalDataRequest.mockResolvedValue(exportRow()))

    it('redirects the person to a short-lived link to their own copy, never cached', async () => {
        const response = await download(ID)
        expect(response.status).toBe(303)
        expect(response.headers.get('location')).toBe('https://files.example.test/copy.zip?sig=x')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(h.downloadExport).toHaveBeenCalledOnce()
    })

    it('refuses a download another site sent the person’s browser to, and lets their own through', async () => {
        for (const site of ['cross-site', 'same-site']) {
            expect((await download(ID, '', { 'sec-fetch-site': site })).status, site).toBe(403)
        }
        expect(h.getPersonalDataRequest).not.toHaveBeenCalled()
        expect(h.downloadExport).not.toHaveBeenCalled()
        expect((await download(ID, '', { 'sec-fetch-site': 'same-origin' })).status).toBe(303)
    })

    it.each([
        ['an operator', OPERATOR],
        ['another person', user({ id: 'fixture-other' })],
        ['a team admin', TEAM_ADMIN],
    ])('refuses %s exactly as a missing copy is answered', async (_name, someone) => {
        h.requireUser.mockResolvedValue(someone)
        const refused = await download(ID)
        h.getPersonalDataRequest.mockResolvedValue(null)
        const missing = await download(OTHER_ID)
        expect(refused.status).toBe(404)
        expect(await answer(refused)).toEqual(await answer(missing))
        expect(h.downloadExport).not.toHaveBeenCalled()
    })

    it('answers the same 404 for an erasure’s id, a copy with no subject, and an id that cannot be one', async () => {
        h.getPersonalDataRequest.mockResolvedValue(row({ kind: 'erase' }))
        expect((await download(ID)).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(exportRow({ subjectUserId: null }))
        expect((await download(ID)).status).toBe(404)
        expect((await download('not-a-uuid')).status).toBe(404)
        expect(h.downloadExport).not.toHaveBeenCalled()
    })
})

describe('cancelErasurePOST', () => {
    it('lets the person cancel an erasure they started themselves, while it is held', async () => {
        expect((await cancel(ID)).status).toBe(200)
        // Only from the states a person may cancel from: an operator's pause in between is a lost race (409), not a cancel.
        expect(h.cancelRequest).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ tenantId: 'tenant-harbor', requestId: ID, from: ['requested', 'held'] }),
        )
    })

    it.each([
        ['one an operator started', row({ requestedBy: 'fixture-operator' })],
        ['one that is already running', row({ state: 'running' })],
        ['someone else’s', row({ subjectUserId: 'fixture-other', requestedBy: 'fixture-other' })],
    ])('does not let the person cancel %s (404, as a missing request)', async (_name, found) => {
        h.getPersonalDataRequest.mockResolvedValue(found)
        expect((await cancel(ID)).status).toBe(404)
        expect(h.cancelRequest).not.toHaveBeenCalled()
    })

    it('refuses a team admin exactly as a missing request is answered', async () => {
        h.requireUser.mockResolvedValue(TEAM_ADMIN)
        const refused = await cancel(ID)
        h.getPersonalDataRequest.mockResolvedValue(null)
        const missing = await cancel(OTHER_ID)
        expect(refused.status).toBe(404)
        expect(await answer(refused)).toEqual(await answer(missing))
        expect(h.cancelRequest).not.toHaveBeenCalled()
    })

    it('lets an operator cancel any erasure, even one an operator started', async () => {
        h.requireUser.mockResolvedValue(OPERATOR)
        h.getPersonalDataRequest.mockResolvedValue(row({ requestedBy: 'fixture-operator', state: 'paused' }))
        expect((await cancel(ID)).status).toBe(200)
        // From any state it can still be cancelled from: no narrowing to the one it was read in.
        expect(h.cancelRequest.mock.calls.at(-1)?.[1]).not.toHaveProperty('from')
    })

    it('answers a copy’s id, an id that cannot be one, and a request that moved meanwhile', async () => {
        h.getPersonalDataRequest.mockResolvedValue(row({ kind: 'export' }))
        expect((await cancel(ID)).status).toBe(404)
        expect((await cancel('not-a-uuid')).status).toBe(404)
        h.getPersonalDataRequest.mockResolvedValue(row())
        h.cancelRequest.mockRejectedValue(new PreconditionFailedError('it started erasing'))
        expect((await cancel(ID)).status).toBe(409)
    })
})

describe('a handler mounted under another verb refuses with 405', () => {
    const FOREIGN = { 'sec-fetch-site': 'cross-site' }
    const reads: [string, () => Promise<Response>][] = [
        ['ownDataGET', () => ownDataGET(post('/api/x'))],
        ['downloadOwnCopyGET', () => downloadOwnCopyGET(post('/api/x'), params(ID))],
    ]
    const mutations: [string, (method: string) => Promise<Response>][] = [
        ['askForOwnCopyPOST', (method) => askForOwnCopyPOST(get('/api/x', FOREIGN, method))],
        ['askToBeErasedPOST', (method) => askToBeErasedPOST(get('/api/x', FOREIGN, method))],
        ['cancelErasurePOST', (method) => cancelErasurePOST(get('/api/x', FOREIGN, method), params(ID))],
    ]

    it.each(reads)('%s, handed a POST', async (_name, run) => {
        const response = await run()
        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('GET, HEAD')
        expect(h.requireUser).not.toHaveBeenCalled()
    })

    // The point of the check: the scan judges a mutation mounted as GET as a read, so a cross-site navigation would
    // otherwise run it. HEAD too, since Next serves it with the GET export.
    it.each(mutations)('%s, handed a GET or a HEAD from another site', async (_name, run) => {
        for (const method of ['GET', 'HEAD']) {
            const response = await run(method)
            expect(response.status, method).toBe(405)
            expect(response.headers.get('allow')).toBe('POST')
        }
        expect(h.requireUser).not.toHaveBeenCalled()
        expect(h.requestExport).not.toHaveBeenCalled()
        expect(h.requestErasure).not.toHaveBeenCalled()
        expect(h.cancelRequest).not.toHaveBeenCalled()
    })
})

/**
 * The step-up, where the deployment requires a second factor of the caller and their session has not passed one
 * recently: every personal-data action answers 403 `second-factor-step-up`, which the browser's dialog reads, and never
 * the 404 a refusal of someone else's request gets. A person who is not the subject is still told the request is
 * missing, before anything is asked of them.
 */
describe('a step-up, where the requirement covers the caller and their second factor is stale', () => {
    const stale = () =>
        user({
            secondFactor: { factors: ['authenticator'], backupCodes: true },
            sessionSecondFactor: { ageMinutes: 30 },
        })
    const fresh = () => ({ ...stale(), sessionSecondFactor: { ageMinutes: 0 } })

    beforeEach(() => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue(stale())
        h.getPersonalDataRequest.mockResolvedValue(row({ kind: 'export', state: 'done' }))
    })

    it('answers 403, naming the step-up, to the download, its check and the asks for a copy and an erasure', async () => {
        for (const refused of [
            await download(ID),
            await download(ID, '?check'),
            await askForCopy(),
            await askForErasure(EMAIL),
        ]) {
            expect(refused.status).toBe(403)
            expect(await refused.json()).toEqual({ error: 'second-factor-step-up', maxAgeMinutes: 10, enrol: false })
        }
        expect(h.downloadExport).not.toHaveBeenCalled()
        expect(h.requestExport).not.toHaveBeenCalled()
        expect(h.requestErasure).not.toHaveBeenCalled()
    })

    it('lets a fresh one through: the check answers 204 and reads no copy, and the download follows', async () => {
        h.requireUser.mockResolvedValue(fresh())
        expect((await download(ID, '?check')).status).toBe(204)
        expect(h.downloadExport).not.toHaveBeenCalled()
        expect((await download(ID)).status).toBe(303)
    })

    it('tells a stranger the copy is missing, by the check too, and asks them for nothing', async () => {
        h.requireUser.mockResolvedValue({ ...stale(), id: 'fixture-other' })
        for (const refused of [await download(ID), await download(ID, '?check')]) {
            expect(refused.status).toBe(404)
        }
        expect(h.downloadExport).not.toHaveBeenCalled()
    })
})
