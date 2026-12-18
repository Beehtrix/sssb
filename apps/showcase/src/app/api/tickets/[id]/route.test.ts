import { beforeEach, describe, expect, test, vi } from 'vitest'
import { InvalidTransitionError } from '@sssb/kit/core/state-machine'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { DELETE, PATCH } from './route'
import { commits, TRX } from '../../../../../tests/alongside'

// Real authorize (pure abilities) and the real ticket machine's status vocabulary run — only the
// adapters and data modules are faked. Low-entropy fixture ids/slugs (gitleaks); the path id is a low-entropy uuid, the shape the route checks.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    listMembers: vi.fn(),
    getMember: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    ticketForOrg: vi.fn(),
    updateTicket: vi.fn(),
    deleteTicket: vi.fn(),
    recordAuditEventIn: vi.fn(),
    notifyMember: vi.fn(),
    makeNotifyDeps: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { requireUser: h.requireUser, listMembers: h.listMembers, getMember: h.getMember },
    db: {},
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEventIn: h.recordAuditEventIn }))
vi.mock('@/domain/db/tickets', () => ({
    ticketForOrg: h.ticketForOrg,
    updateTicket: h.updateTicket,
    deleteTicket: h.deleteTicket,
}))
// The notification fan-out is mocked away — this test isolates the edit path, not the notify seam.
vi.mock('@sssb/kit/server-lib/notify', () => ({ notifyMember: h.notifyMember }))
vi.mock('@sssb/kit/server-lib/notify-deps', () => ({ makeNotifyDeps: h.makeNotifyDeps }))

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
const TICKET = {
    id: 'b0000000-0000-4000-8000-000000000001',
    ref: 'NW-1041',
    subject: 'Blank labels',
    status: 'open',
    assigneeUserId: null,
}

function patch(body: unknown, id = 'b0000000-0000-4000-8000-000000000001'): Promise<Response> {
    return PATCH(
        new Request(`http://localhost/api/tickets/${id}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) },
    )
}

function del(id = 'b0000000-0000-4000-8000-000000000001'): Promise<Response> {
    return DELETE(new Request(`http://localhost/api/tickets/${id}`, { method: 'DELETE' }), {
        params: Promise.resolve({ id }),
    })
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(user())
    h.listMembers.mockResolvedValue([])
    h.getMember.mockResolvedValue({ role: 'member' })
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
    h.ticketForOrg.mockResolvedValue(TICKET)
    h.updateTicket.mockImplementation(commits({ ...TICKET, status: 'pending' }))
    h.deleteTicket.mockImplementation(commits(1))
    h.notifyMember.mockResolvedValue(true)
    h.makeNotifyDeps.mockResolvedValue({})
})

describe('PATCH /api/tickets/[id] — validation at the boundary', () => {
    test('400 on a status the machine has never heard of, before anything is resolved', async () => {
        const response = await patch({ status: 'closed' })

        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'unknown-status' })
        expect(h.updateTicket).not.toHaveBeenCalled()
    })

    test('400 on an assignee that is neither a string nor null', async () => {
        expect((await patch({ assigneeUserId: 42 })).status).toBe(400)
        expect(h.updateTicket).not.toHaveBeenCalled()
    })

    test('400 when the body asks for nothing at all', async () => {
        const response = await patch({})

        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'nothing-to-change' })
        expect(h.updateTicket).not.toHaveBeenCalled()
    })
})

describe('PATCH /api/tickets/[id] — authorization and scoping', () => {
    test('404 for a ticket that is missing, or belongs to another team — the same answer for both', async () => {
        h.ticketForOrg.mockResolvedValue(null)

        const response = await patch({ status: 'pending' })

        expect(response.status).toBe(404)
        expect(h.updateTicket).not.toHaveBeenCalled()
    })

    test('403 when a restricted member tries to change one', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        const response = await patch({ status: 'pending' })

        expect(response.status).toBe(403)
        expect(h.updateTicket).not.toHaveBeenCalled()
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })

    // safeinsights/sssb#137: authorize comes before the lookup, so a person who may not change a ticket learns
    // nothing about whether the id names one.
    test.each([
        ['a restricted member', user({ role: 'restricted', restricted: true })],
        ['a person with no standing (none)', user({ role: 'none', restricted: true })],
    ])('%s gets the same 403 for an existing id as for a missing one, on PATCH and DELETE', async (_, who) => {
        h.requireUser.mockResolvedValue(who)
        const existing = [await patch({ status: 'pending' }), await del()]
        h.ticketForOrg.mockResolvedValue(null)
        const missing = [await patch({ status: 'pending' }), await del()]

        for (const [i, response] of existing.entries()) {
            expect(response.status).toBe(403)
            expect([response.status, await response.json()]).toEqual([missing[i]!.status, await missing[i]!.json()])
        }
        expect(h.ticketForOrg).not.toHaveBeenCalled()
        expect(h.updateTicket).not.toHaveBeenCalled()
        expect(h.deleteTicket).not.toHaveBeenCalled()
    })

    test('404 when the tenant or the active org cannot be resolved', async () => {
        h.tenantIdForSlug.mockResolvedValue(null)
        expect((await patch({ status: 'pending' })).status).toBe(404)
    })
})

describe('PATCH /api/tickets/[id] — the edit itself', () => {
    test('200 changes the status and audits it as an update', async () => {
        const response = await patch({ status: 'pending' })

        expect(response.status).toBe(200)
        expect(h.updateTicket).toHaveBeenCalledWith(
            {},
            'tenant-northwind',
            'org-frontline',
            'b0000000-0000-4000-8000-000000000001',
            {
                status: 'pending',
            },
            expect.any(Function),
        )
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'ticket.updated' }),
        )
        expect(h.notifyMember).not.toHaveBeenCalled()
    })

    test('409 when the machine forbids the hop, and nothing is audited', async () => {
        h.updateTicket.mockRejectedValue(new InvalidTransitionError('open', 'open'))

        const response = await patch({ status: 'open' })

        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'invalid-transition', from: 'open', to: 'open' })
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })

    test('handing a ticket to someone audits it as an assignment and notifies THEM', async () => {
        h.updateTicket.mockImplementation(commits({ ...TICKET, assigneeUserId: 'person-staff' }))

        const response = await patch({ assigneeUserId: 'person-staff' })

        expect(response.status).toBe(200)
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'ticket.assigned' }),
        )
        expect(h.notifyMember).toHaveBeenCalledWith(
            {},
            expect.objectContaining({
                recipientUserId: 'person-staff',
                // The actor is excluded, so claiming a ticket yourself notifies nobody.
                excludeUserId: 'user-ada',
                kind: 'ticket.assigned',
            }),
        )
    })

    test('unassigning notifies nobody — there is no recipient to tell', async () => {
        h.ticketForOrg.mockResolvedValue({ ...TICKET, assigneeUserId: 'person-staff' })
        h.updateTicket.mockImplementation(commits({ ...TICKET, assigneeUserId: null }))

        const response = await patch({ assigneeUserId: null })

        expect(response.status).toBe(200)
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'ticket.assigned' }),
        )
        expect(h.notifyMember).not.toHaveBeenCalled()
    })

    test('re-sending the assignee it already has is an update, not an assignment, and notifies nobody', async () => {
        h.ticketForOrg.mockResolvedValue({ ...TICKET, assigneeUserId: 'person-staff' })
        h.updateTicket.mockImplementation(commits({ ...TICKET, assigneeUserId: 'person-staff' }))

        await patch({ assigneeUserId: 'person-staff' })

        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'ticket.updated' }),
        )
        expect(h.notifyMember).not.toHaveBeenCalled()
    })

    test('404 when the row vanishes between the read and the write', async () => {
        h.updateTicket.mockResolvedValue(null)

        expect((await patch({ status: 'pending' })).status).toBe(404)
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })
})

describe('DELETE /api/tickets/[id]', () => {
    test('200 removes the ticket and audits an event that outlives the row', async () => {
        const response = await del()

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ deleted: 'b0000000-0000-4000-8000-000000000001' })
        expect(h.deleteTicket).toHaveBeenCalledWith(
            {},
            'tenant-northwind',
            'org-frontline',
            'b0000000-0000-4000-8000-000000000001',
            expect.any(Function),
        )
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(
            {},
            TRX,
            expect.objectContaining({ action: 'ticket.deleted', subjectId: 'b0000000-0000-4000-8000-000000000001' }),
        )
    })

    test("404 for a missing ticket, or another team's", async () => {
        h.ticketForOrg.mockResolvedValue(null)

        expect((await del()).status).toBe(404)
        expect(h.deleteTicket).not.toHaveBeenCalled()
    })

    test('403 when a restricted member tries to delete one', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        expect((await del()).status).toBe(403)
        expect(h.deleteTicket).not.toHaveBeenCalled()
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })

    test('404 when the row is already gone by the time the delete lands', async () => {
        h.deleteTicket.mockResolvedValue(0)

        expect((await del()).status).toBe(404)
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })
})

describe('a path id that cannot be a ticket, or a malformed body', () => {
    test('PATCH and DELETE answer 404 for a non-uuid id, without touching the data module', async () => {
        expect((await patch({ status: 'pending' }, 'not-a-uuid')).status).toBe(404)
        expect((await del('not-a-uuid')).status).toBe(404)
        expect(h.ticketForOrg).not.toHaveBeenCalled()
        expect(h.deleteTicket).not.toHaveBeenCalled()
    })

    test('PATCH answers 400 for a body that does not parse to an object', async () => {
        const id = TICKET.id
        for (const body of ['{', 'null', '[1]']) {
            const response = await PATCH(
                new Request(`http://localhost/api/tickets/${id}`, {
                    method: 'PATCH',
                    headers: { 'content-type': 'application/json' },
                    body,
                }),
                {
                    params: Promise.resolve({ id }),
                },
            )
            expect(response.status).toBe(400)
        }
        expect(h.updateTicket).not.toHaveBeenCalled()
    })
})

describe('PATCH: the assignee must be a member of the active org', () => {
    test('400 for an id that names nobody on the team, and nothing is written', async () => {
        h.getMember.mockResolvedValue(null)
        const response = await patch({ assigneeUserId: 'nobody-at-all-in-any-org' })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-assignee' })
        expect(h.getMember).toHaveBeenCalledWith('frontline', 'nobody-at-all-in-any-org', {
            tenantId: 'tenant-northwind',
        })
        expect(h.updateTicket).not.toHaveBeenCalled()
    })

    test('400 for a member without standing (the role none), who may not read the ticket', async () => {
        h.getMember.mockResolvedValue({ role: 'none', restricted: true })
        const response = await patch({ assigneeUserId: 'person-none' })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'invalid-assignee' })
        expect(h.updateTicket).not.toHaveBeenCalled()
    })

    test('unassigning (null) asks no one', async () => {
        h.updateTicket.mockImplementation(commits({ ...TICKET, assigneeUserId: null }))
        h.ticketForOrg.mockResolvedValue({ ...TICKET, assigneeUserId: 'person-staff' })
        expect((await patch({ assigneeUserId: null })).status).toBe(200)
        expect(h.getMember).not.toHaveBeenCalled()
    })
})
