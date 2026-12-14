import { describe, expect, it } from 'vitest'
import { ticketOfTeam } from './ticket-lookup'
import type { DemoTicket } from './ticket-changes'

/**
 * The demo's ticket page finds a ticket the way the server's page does (safeinsights/sssb#603): only the team's own, and
 * only for a person who may read the team's tickets, with one answer, nothing, for every other case.
 */
const TICKETS: DemoTicket[] = [
    {
        id: 't-1',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        ref: 'NW-1',
        subject: 'Printer',
        body: 'On fire',
        status: 'open',
        assigneeUserId: null,
        createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
        id: 't-2',
        tenantSlug: 'northwind',
        orgSlug: 'platform',
        ref: 'NW-2',
        subject: 'Other team',
        body: '',
        status: 'open',
        assigneeUserId: null,
        createdAt: '2026-12-01T00:00:00.000Z',
    },
]
const TEAM = { orgSlug: 'frontline', tenantSlug: 'northwind', canRead: true }

describe('ticketOfTeam', () => {
    it("finds the team's own ticket, as the queue's row", () => {
        expect(ticketOfTeam(TICKETS, 't-1', TEAM)).toEqual({
            id: 't-1',
            ref: 'NW-1',
            subject: 'Printer',
            body: 'On fire',
            status: 'open',
            assigneeUserId: null,
            createdAt: '2026-12-01T00:00:00.000Z',
        })
    })

    it('finds nothing for a ticket of another team, a missing one, or a person who may not read, alike', () => {
        expect(ticketOfTeam(TICKETS, 't-2', TEAM)).toBeNull()
        expect(ticketOfTeam(TICKETS, 'no-such', TEAM)).toBeNull()
        expect(ticketOfTeam(TICKETS, 't-1', { ...TEAM, canRead: false })).toBeNull()
    })

    it('finds nothing in a tenant of the same team name or for a team the world does not know', () => {
        expect(ticketOfTeam(TICKETS, 't-1', { ...TEAM, tenantSlug: 'pinebrook' })).toBeNull()
        expect(ticketOfTeam(TICKETS, 't-1', { ...TEAM, tenantSlug: undefined })).toBeNull()
    })
})
