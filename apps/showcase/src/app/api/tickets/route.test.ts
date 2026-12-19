import { beforeEach, describe, expect, test, vi } from 'vitest'
import { TICKET_PAGE_SIZE } from '@/domain/tickets'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { GET, POST } from './route'
import { commits, TRX } from '../../../../tests/alongside'

// Real authorize (pure abilities) runs — only the adapters and data modules are faked. Low-entropy
// fixture ids/slugs (gitleaks): no hex, no UUIDs.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    createTicket: vi.fn(),
    listTickets: vi.fn(),
    recordAuditEventIn: vi.fn(),
    getMember: vi.fn(),
    verify: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({ auth: { requireUser: h.requireUser, getMember: h.getMember }, db: {} }))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
// The org lookups `requirePersonCaller` makes, answered from the same table as the session's slug.
vi.mock('@sssb/kit/db/org-lookup', () => ({
    orgIdForSlug: h.orgIdForSlug,
    orgIdentityForSlug: async (db: unknown, tenantId: string, slug: string) => {
        const id = (await h.orgIdForSlug(db, tenantId, slug)) as string | null
        return id === null ? null : { id, slug, tenantId }
    },
    orgIdentityForId: async (_db: unknown, tenantId: string, id: string) =>
        id === TOKEN_ORG ? { id, slug: 'platform', tenantId } : null,
}))
// SSSB's token verifier, stood in for: the route's token path is `requirePersonCaller`'s, proved in the kit.
vi.mock('@sssb/kit/server-lib/personal-tokens', () => ({
    personalTokens: { header: 'x-sssb-token', verify: h.verify },
}))
vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEventIn: h.recordAuditEventIn }))
vi.mock('@/domain/db/tickets', () => ({ createTicket: h.createTicket, listTickets: h.listTickets }))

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

const ORG_IDS: Record<string, string> = { frontline: 'org-frontline', platform: 'org-platform' }
// A verifier hands back uuids (`requirePersonCaller` refuses anything else); low-entropy ones, for gitleaks.
const TOKEN_TENANT = '00000000-0000-4000-8000-000000000001'
const TOKEN_ORG = '00000000-0000-4000-8000-000000000002'

function post(body: unknown): Promise<Response> {
    return POST(
        new Request('http://localhost/api/tickets', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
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
    h.createTicket.mockImplementation(commits({ id: 'ticket-1', ref: 'NW-1042' }))
    h.listTickets.mockResolvedValue({ tickets: [], nextCursor: null })
    h.getMember.mockResolvedValue({ role: 'member', restricted: false })
    h.verify.mockImplementation(async (token: string) =>
        token === 'token-good'
            ? {
                  userId: 'user-ben',
                  tenantId: TOKEN_TENANT,
                  orgId: TOKEN_ORG,
                  credential: { kind: 'api-token', id: 'token-row-1' },
              }
            : null,
    )
})

describe('POST /api/tickets (open)', () => {
    test('201 opens a ticket in the active org and records the audit event', async () => {
        const response = await post({ subject: 'Printer prints blank labels', body: 'Both machines.' })

        expect(response.status).toBe(201)
        expect(await response.json()).toEqual({ ticket: { id: 'ticket-1', ref: 'NW-1042' } })
        expect(h.createTicket).toHaveBeenCalledWith(
            {},
            {
                tenantId: 'tenant-northwind',
                fallbackSlug: 'northwind',
                orgId: 'org-frontline',
                subject: 'Printer prints blank labels',
                body: 'Both machines.',
            },
            expect.any(Function),
        )
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'ticket.created', subjectType: 'Ticket', subjectId: 'ticket-1' }),
        )
    })

    test('trims the subject and body, and treats an absent body as empty', async () => {
        await post({ subject: '  spaced  ', body: '  padded  ' })
        expect(h.createTicket).toHaveBeenCalledWith(
            {},
            expect.objectContaining({ subject: 'spaced', body: 'padded' }),
            expect.any(Function),
        )

        h.createTicket.mockClear()
        await post({ subject: 'no body' })
        expect(h.createTicket).toHaveBeenCalledWith({}, expect.objectContaining({ body: '' }), expect.any(Function))
    })

    test('400 on a missing or blank subject', async () => {
        expect((await post({ body: 'orphan' })).status).toBe(400)
        expect((await post({ subject: '   ', body: 'orphan' })).status).toBe(400)
        expect(h.createTicket).not.toHaveBeenCalled()
    })

    test('403 when a restricted member tries to open one — they may read the queue, not add to it', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        const response = await post({ subject: 'x' })

        expect(response.status).toBe(403)
        expect(h.createTicket).not.toHaveBeenCalled()
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })

    test('404 when the tenant or the active org cannot be resolved', async () => {
        h.tenantIdForSlug.mockResolvedValue(null)
        expect((await post({ subject: 'x' })).status).toBe(404)

        h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
        h.requireUser.mockResolvedValue(user({ orgSlug: 'ghost' }))
        expect((await post({ subject: 'x' })).status).toBe(404)

        expect(h.createTicket).not.toHaveBeenCalled()
    })

    test('the audit event is recorded only AFTER the write, never for a refused one', async () => {
        h.createTicket.mockRejectedValue(new Error('db down'))

        await expect(post({ subject: 'x' })).rejects.toThrow('db down')
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })
})

/** The queue endpoint reads its cursor and limit off the URL, so a GET needs a real Request. */
const queueRequest = (query = '') => new Request(`http://localhost/api/tickets${query}`)

describe('GET /api/tickets (queue)', () => {
    test('returns the active org queue, tenant- and org-scoped', async () => {
        h.listTickets.mockResolvedValue({ tickets: [{ id: 'ticket-1', ref: 'NW-1041' }], nextCursor: null })

        const response = await GET(queueRequest())

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ tickets: [{ id: 'ticket-1', ref: 'NW-1041' }], nextCursor: null })
        // The paging options are the route's own: the query string may ASK, it does not decide.
        expect(h.listTickets).toHaveBeenCalledWith({}, 'tenant-northwind', 'org-frontline', {
            after: null,
            limit: TICKET_PAGE_SIZE,
        })
    })

    test('a restricted member may still READ the queue', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        expect((await GET(queueRequest())).status).toBe(200)
    })

    test('403 for a person with the role none: no standing in the org, so no org-scoped read', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))

        expect((await GET(queueRequest())).status).toBe(403)
        expect(h.listTickets).not.toHaveBeenCalled()
    })

    test("a personal API token reads its own team's queue, as its person, without the session", async () => {
        const response = await GET(
            new Request('http://localhost/api/tickets', { headers: { 'x-sssb-token': 'token-good' } }),
        )
        expect(response.status).toBe(200)
        expect(h.requireUser).not.toHaveBeenCalled()
        expect(h.listTickets).toHaveBeenCalledWith({}, TOKEN_TENANT, TOKEN_ORG, expect.anything())
    })

    test('a token that does not verify, or whose person left the team, is a 401 and reads nothing', async () => {
        const bad = await GET(new Request('http://localhost/api/tickets', { headers: { 'x-sssb-token': 'nope' } }))
        expect(bad.status).toBe(401)
        h.getMember.mockResolvedValue(null)
        const gone = await GET(
            new Request('http://localhost/api/tickets', { headers: { 'x-sssb-token': 'token-good' } }),
        )
        expect(gone.status).toBe(401)
        expect(h.listTickets).not.toHaveBeenCalled()
    })
})

describe('POST /api/tickets: a malformed body is a 400, never a 500', () => {
    test.each([['{'], ['null'], ['[]'], ['"text"']])('body %s', async (body) => {
        const response = await POST(
            new Request('http://localhost/api/tickets', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body,
            }),
        )
        expect(response.status).toBe(400)
        expect(h.createTicket).not.toHaveBeenCalled()
    })

    test('a subject or body that is not a string', async () => {
        expect((await post({ subject: 5 })).status).toBe(400)
        expect((await post({ subject: 'Blank labels', body: { a: 1 } })).status).toBe(400)
        expect(h.createTicket).not.toHaveBeenCalled()
    })
})
