import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { TicketScreen } from '@/components/ticket-screen'
import TicketPage from './page'

/**
 * A ticket's own page (safeinsights/sssb#603): authorized as the queue's route is, read scoped to the active team, and
 * one not-found answer for every address that is not a ticket of that team. The real authorize runs (pure abilities, the
 * showcase's seam); only the adapters and the read are faked.
 */
const h = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    ticketForOrg: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    redirect: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { getCurrentUser: h.getCurrentUser, signInPath: () => '/signin' },
    db: { marker: 'db' },
}))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@/domain/db/tickets', () => ({ ticketForOrg: h.ticketForOrg }))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {} }))

const TENANT = '11111111-1111-4111-8111-111111111111'
const ORG = '22222222-2222-4222-8222-222222222222'
const TICKET = '33333333-3333-4333-8333-333333333333'
const OTHER_TEAMS = '44444444-4444-4444-8444-444444444444'

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'user-dana',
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

const VIEW = {
    id: TICKET,
    ref: 'NW-7',
    subject: 'Printer on fire',
    body: 'Smoke.',
    status: 'open',
    assigneeUserId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
}

async function render(id: string) {
    return (await TicketPage({ params: Promise.resolve({ locale: 'en', id }) })) as {
        type: unknown
        props: { ticket: Record<string, unknown>; backHref: string }
    }
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue(TENANT)
    h.orgIdForSlug.mockResolvedValue(ORG)
    // The mocked lookups read no row, so the test tells the kit which row the session's org is (safeinsights/sssb#377).
    noteSessionOrg({ tenantSlug: 'northwind', tenantId: TENANT, orgSlug: 'frontline', orgId: ORG })
    // The read is scoped to the team: only the team's own ticket comes back, whoever asks for whichever id.
    h.ticketForOrg.mockImplementation(async (_db, _tenant, org: string, id: string) =>
        org === ORG && id === TICKET ? VIEW : null,
    )
})

describe("a ticket's own page", () => {
    test("shows the active team's ticket, read in that team", async () => {
        const shown = await render(TICKET)
        expect(shown.type).toBe(TicketScreen)
        expect(shown.props.ticket).toMatchObject({
            id: TICKET,
            ref: 'NW-7',
            subject: 'Printer on fire',
            status: 'open',
        })
        expect(shown.props.backHref).toBe('/en/dashboard')
        expect(h.ticketForOrg).toHaveBeenCalledWith({ marker: 'db' }, TENANT, ORG, TICKET)
    })

    test('answers a missing ticket, another team’s ticket and an id that is no id the same way, which is not-found', async () => {
        const answers: string[] = []
        for (const id of [OTHER_TEAMS, TICKET, 'seed-ticket-0', '']) {
            // Another team's ticket: the same id, read as a person of another team.
            if (id === TICKET) {
                const otherTeam = '55555555-5555-4555-8555-555555555555'
                h.getCurrentUser.mockResolvedValue(user({ orgSlug: 'platform' }))
                h.orgIdForSlug.mockResolvedValue(otherTeam)
                noteSessionOrg({ tenantSlug: 'northwind', tenantId: TENANT, orgSlug: 'platform', orgId: otherTeam })
            }
            answers.push(
                await render(id).then(
                    () => 'rendered',
                    (error: Error) => error.message,
                ),
            )
        }
        expect(answers).toEqual(['NEXT_NOT_FOUND', 'NEXT_NOT_FOUND', 'NEXT_NOT_FOUND', 'NEXT_NOT_FOUND'])
        // An id that is no uuid never reaches the database, where it would be a cast error.
        expect(h.ticketForOrg).toHaveBeenCalledTimes(2)
    })

    test('answers a person who may not read the team’s tickets (the role none) not-found, whatever the id names, reading nothing', async () => {
        h.getCurrentUser.mockResolvedValue(user({ role: 'none', restricted: true }))
        for (const id of [TICKET, OTHER_TEAMS, 'nope']) {
            await expect(render(id)).rejects.toThrow('NEXT_NOT_FOUND')
        }
        expect(h.ticketForOrg).not.toHaveBeenCalled()
    })

    test('sends a signed-out visitor to sign in, and reads nothing', async () => {
        h.getCurrentUser.mockResolvedValue(null)
        await expect(render(TICKET)).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/signin')
        expect(h.ticketForOrg).not.toHaveBeenCalled()
    })

    test('answers not-found for a person whose tenant or team the database does not know', async () => {
        h.tenantIdForSlug.mockResolvedValueOnce(null)
        await expect(render(TICKET)).rejects.toThrow('NEXT_NOT_FOUND')
        h.orgIdForSlug.mockResolvedValueOnce(null)
        await expect(render(TICKET)).rejects.toThrow('NEXT_NOT_FOUND')
    })
})
