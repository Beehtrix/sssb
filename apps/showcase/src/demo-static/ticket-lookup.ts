import type { TicketItem } from '../components/tickets-card'
import type { DemoTicket } from './ticket-changes'

/**
 * Twin of the ticket page's lookup (`src/app/[locale]/(protected)/tickets/[id]/page.tsx`): the ticket named by `id` when
 * it is the team's own (its team and its tenant both) and the person may read the team's tickets, else nothing. A ticket
 * that is missing, one that is another team's and one the person may not read are one answer, as the server's
 * not-found is, so the address says nothing of which it was. The twin has no 403 page, so a person who may not read gets
 * the not-found screen too.
 */
export function ticketOfTeam(
    tickets: readonly DemoTicket[],
    id: string,
    team: { orgSlug: string; tenantSlug: string | undefined; canRead: boolean },
): TicketItem | null {
    if (!team.canRead) return null
    const found = tickets.find((t) => t.id === id && t.orgSlug === team.orgSlug && t.tenantSlug === team.tenantSlug)
    return found
        ? {
              id: found.id,
              ref: found.ref,
              subject: found.subject,
              body: found.body,
              status: found.status,
              assigneeUserId: found.assigneeUserId,
              createdAt: found.createdAt,
          }
        : null
}
