import { setRequestLocale } from 'next-intl/server'
import { notFound, redirect } from 'next/navigation'
import { auth, db } from '@sssb/kit/adapters/index'
import { authorize, canInActiveOrg } from '@sssb/kit/authz/authorize'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import { isUuid } from '@/app/api/respond'
import { TicketScreen } from '@/components/ticket-screen'
import { ticketForOrg } from '@/domain/db/tickets'

/**
 * One ticket of the active team on a page of its own, the page the queue's links open (safeinsights/sssb#603).
 *
 * Authorized as the queue's route is: the read is authorized against the active org first, so a person who may not read
 * the team's tickets gets the same answer, not-found, whatever the address names. Then the ticket is read in `withTenant`, scoped to
 * that org (`ticketForOrg`), and one answer, the ticket's not-found page (`not-found.tsx`, the screen the static demo
 * shows), covers every address that is not a ticket of this team: one that is no id, one that names no ticket, and one that names another team's. Which of them it is cannot be
 * told from the page (the jobForOrg doctrine; the static demo's `appRoute` answers the same for the same reasons).
 */
export default async function TicketPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
    const { locale, id } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)

    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) notFound()
    const orgId = await orgIdForSlug(db, tenantId, user.orgSlug)
    if (!orgId) notFound()
    // A person placed in the team without standing (the role `none`) reads nothing of it: the same not-found as any other
    // address, rather than the refusal `authorize` throws, which has no page here. The check never throws; `authorize`,
    // on the path every other request takes, is what holds.
    if (!canInActiveOrg(user, 'read', 'Ticket')) notFound()
    authorize(user, orgId, 'read', { type: 'Ticket', orgId })

    // An id that cannot be a row's is bound to a `uuid` column as a cast error, so it is checked first, and answered as
    // a ticket that is not here.
    if (!isUuid(id)) notFound()
    const ticket = await ticketForOrg(db, tenantId, orgId, id)
    if (!ticket) notFound()

    return (
        <TicketScreen
            ticket={{
                id: ticket.id,
                ref: ticket.ref,
                subject: ticket.subject,
                body: ticket.body,
                status: ticket.status,
                assigneeUserId: ticket.assigneeUserId,
                createdAt: ticket.createdAt,
            }}
            backHref={`/${locale}/dashboard`}
        />
    )
}
