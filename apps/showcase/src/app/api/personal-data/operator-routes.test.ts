// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { GET as getRequests } from './requests/route'
import { GET as getHeldNotice } from './requests/[id]/route'
import { POST as postApprove } from './requests/[id]/approve/route'
import { POST as postPause } from './requests/[id]/pause/route'
import { POST as postResume } from './requests/[id]/resume/route'
import { POST as postFind } from './find/route'
import { POST as postPeopleErase } from './people/erase/route'
import { POST as postPeopleExport } from './people/export/route'
import { POST as postAcceptances } from './acceptances/route'

// The routes re-export SSSB's operator handlers, whose rules the kit's own tests prove. These cases prove this app
// mounted each one at its place and verb, and run them against this app's real abilities and staff org
// (`staffOrgSlug`, src/app-config/abilities.ts). Only the adapters, the lookups, the data modules and the service are
// faked.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    listMembers: vi.fn(),
    findAccount: vi.fn(),
    getPersonalDataRequest: vi.fn(),
    approveRequest: vi.fn(),
    resumeRequest: vi.fn(),
    pauseRequest: vi.fn(),
    requestExport: vi.fn(),
    requestErasure: vi.fn(),
    listOpenPersonalDataRequests: vi.fn(),
    findErasedPseudonyms: vi.fn(),
    covers: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: {
        requireUser: h.requireUser,
        listMembers: h.listMembers,
        findAccount: h.findAccount,
        secondFactorCoversPerson: h.covers,
    },
    db: {},
    storageInUse: null,
    erasureLog: {},
    isSimulated: false,
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: async () => 'tenant-northwind' }))
vi.mock('@sssb/kit/db/org-lookup', () => ({
    orgIdForSlug: async (_db: unknown, _tenantId: string, slug: string) =>
        ({ frontline: 'org-frontline', 'desk-ops': 'org-desk-ops' })[slug] ?? null,
}))
vi.mock('@sssb/kit/db/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/db/personal-data')>()),
    getPersonalDataRequest: h.getPersonalDataRequest,
    listOpenPersonalDataRequests: h.listOpenPersonalDataRequests,
    listPersonalDataRequestsOfPerson: async () => [],
}))
vi.mock('@sssb/kit/db/agreements', () => ({ listUserAcceptanceRecords: async () => [] }))
vi.mock('@sssb/kit/server-lib/personal-data', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/server-lib/personal-data')>()),
    approveRequest: h.approveRequest,
    resumeRequest: h.resumeRequest,
    pauseRequest: h.pauseRequest,
    requestExport: h.requestExport,
    requestErasure: h.requestErasure,
    findErasedPseudonyms: h.findErasedPseudonyms,
}))

const ID = '11111111-1111-4111-8111-111111111111'
const user: AuthUser = {
    id: 'user-lead',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    restricted: false,
}
const OPERATOR: AuthUser = { ...user, id: 'user-ops', orgSlug: 'desk-ops' }
const TEAM_ADMIN = user

const params = { params: Promise.resolve({ id: ID }) }
const get = (path: string) => new Request(`http://localhost${path}`)
const post = (path: string, body: unknown = {}) =>
    new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })

/** What a route's handler does and no other's: the one service call it makes, or the body only it answers. */
const SERVICES = [
    'listOpenPersonalDataRequests',
    'findAccount',
    'approveRequest',
    'pauseRequest',
    'resumeRequest',
    'requestExport',
    'requestErasure',
    'findErasedPseudonyms',
] as const

/**
 * Each route as it is mounted: `calls`, the service only its handler reaches (none for the held notice, which answers a
 * `notice`), and `team`, whether a team admin may use it too.
 */
const ROUTES: [string, () => Promise<Response>, { team: boolean; calls?: (typeof SERVICES)[number] }][] = [
    [
        'requests',
        () => getRequests(get('/api/personal-data/requests')),
        { team: false, calls: 'listOpenPersonalDataRequests' },
    ],
    ['requests/[id]', () => getHeldNotice(get(`/api/personal-data/requests/${ID}`), params), { team: true }],
    [
        'requests/[id]/approve',
        () => postApprove(post('/api/x/approve'), params),
        { team: false, calls: 'approveRequest' },
    ],
    [
        'requests/[id]/pause',
        () => postPause(post('/api/x/pause', { reason: 'handover' }), params),
        { team: true, calls: 'pauseRequest' },
    ],
    ['requests/[id]/resume', () => postResume(post('/api/x/resume'), params), { team: false, calls: 'resumeRequest' }],
    ['find', () => postFind(post('/api/x/find', { email: 'bea@example.test' })), { team: false, calls: 'findAccount' }],
    [
        'people/export',
        () => postPeopleExport(post('/api/x/export', { userId: 'user-bea' })),
        { team: false, calls: 'requestExport' },
    ],
    [
        'people/erase',
        () => postPeopleErase(post('/api/x/erase', { userId: 'user-bea' })),
        { team: false, calls: 'requestErasure' },
    ],
    [
        'acceptances',
        () => postAcceptances(post('/api/x/acceptances', { email: 'bea@example.test' })),
        { team: false, calls: 'findErasedPseudonyms' },
    ],
]

beforeEach(() => {
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    noteSessionOrg({
        tenantSlug: 'northwind',
        tenantId: 'tenant-northwind',
        orgSlug: 'desk-ops',
        orgId: 'org-desk-ops',
    })
    for (const fn of Object.values(h)) fn.mockReset()
    h.listMembers.mockResolvedValue([
        { id: 'user-bea', name: 'Bea', email: 'bea.team@example.test', role: 'member', status: 'active' },
    ])
    h.findAccount.mockResolvedValue({ id: 'user-bea', name: 'Bea', emails: ['bea@example.test'] })
    h.getPersonalDataRequest.mockResolvedValue({
        id: ID,
        kind: 'erase',
        state: 'held',
        subjectUserId: 'user-bea',
        subjectEmails: ['bea@example.test'],
        requestedBy: 'user-ops',
        holdUntil: '2026-12-09T00:00:00.000Z',
    })
    h.approveRequest.mockResolvedValue({ id: ID, state: 'held' })
    h.resumeRequest.mockResolvedValue({ id: ID, state: 'held' })
    h.pauseRequest.mockResolvedValue({ id: ID, state: 'paused' })
    h.requestExport.mockResolvedValue({ request: { id: ID, state: 'requested' }, created: true })
    h.requestErasure.mockResolvedValue({ request: { id: ID, state: 'held' }, created: true })
    h.listOpenPersonalDataRequests.mockResolvedValue([])
    h.findErasedPseudonyms.mockResolvedValue([])
    h.covers.mockResolvedValue(false)
})

describe('the operators’ routes, as this app mounts them', () => {
    test.each(ROUTES)('%s: this app’s operator is let through, to its own handler', async (_name, run, { calls }) => {
        h.requireUser.mockResolvedValue(OPERATOR)
        const response = await run()
        expect(response.status).toBe(200)
        for (const service of SERVICES) {
            expect(h[service].mock.calls.length > 0, service).toBe(service === calls)
        }
        if (calls === undefined) expect(await response.json()).toHaveProperty('notice')
    })

    test.each(ROUTES)(
        '%s: a team admin is let through only to pause from a held notice',
        async (_name, run, { team }) => {
            h.requireUser.mockResolvedValue(TEAM_ADMIN)
            const status = (await run()).status
            expect(status).toBe(team ? 200 : 403)
        },
    )

    test('an operator whose second factor is stale is asked for a step-up before an approval', async () => {
        h.covers.mockResolvedValue(true)
        h.requireUser.mockResolvedValue({
            ...OPERATOR,
            secondFactor: { factors: ['authenticator'], backupCodes: true },
            sessionSecondFactor: { ageMinutes: 30 },
        })
        const response = await postApprove(post('/api/x/approve'), params)
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: 'second-factor-step-up' })
        expect(h.approveRequest).not.toHaveBeenCalled()
    })
})
