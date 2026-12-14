'use client'

import { useLocale } from 'next-intl'
import { TicketNotFoundScreen } from '@/components/ticket-screen'

/**
 * The page's one answer for an address that is not a ticket of the active team (`notFound()` in `page.tsx`): the same
 * translated screen the static demo shows, inside the app's frame, with the way back to the queue. It reads nothing, so
 * the answer says no more than Next's own not-found page would: missing, another team's and no id look alike.
 */
export default function TicketNotFound() {
    return <TicketNotFoundScreen backHref={`/${useLocale()}/dashboard`} />
}
