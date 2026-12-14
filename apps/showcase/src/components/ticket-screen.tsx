'use client'

import { Anchor, Container, Stack, Text, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { STATUS_KEY, type TicketItem } from './tickets-card'

/**
 * One ticket of the active team on a page of its own: the page a link in the queue opens (`TicketsCard`'s `hrefFor`).
 * Router-agnostic like every screen of the app, so the server's page (`src/app/[locale]/(protected)/tickets/[id]`) and the
 * static demo's `appRoute` render this one component, and each host gives it the address of the queue (`backHref`).
 * It shows what the queue's row holds and nothing a row does not: reading the ticket's team is the host's, and so is
 * the answer for a ticket that is not this team's, `TicketNotFoundScreen`.
 */
export function TicketScreen({ ticket, backHref }: { ticket: TicketItem; backHref: string }) {
    const t = useTranslations('ticketPage')
    const tTickets = useTranslations('tickets')
    return (
        <Container component="main" size="sm" py="xl" data-testid="ticket-page">
            <Stack gap="md">
                <Anchor href={backHref} data-testid="ticket-back" style={{ alignSelf: 'flex-start' }}>
                    {t('back')}
                </Anchor>
                <Title order={1} data-testid="ticket-page-title">
                    <Text span inherit fw={700} c="gray.8" data-testid="ticket-page-ref">
                        {ticket.ref}
                    </Text>{' '}
                    {ticket.subject}
                </Title>
                <Text size="sm" data-testid="ticket-page-status">
                    {t('statusLine', { status: tTickets(STATUS_KEY[ticket.status]) })}
                </Text>
                <Text size="sm" data-testid="ticket-page-assignee">
                    {t('assigneeLine', {
                        who: ticket.assigneeUserId === null ? tTickets('unassigned') : t('assigned'),
                    })}
                </Text>
                <Text style={{ whiteSpace: 'pre-wrap' }} data-testid="ticket-page-body">
                    {ticket.body}
                </Text>
            </Stack>
        </Container>
    )
}

/**
 * The one answer for a ticket this team does not have: a ticket that is missing and another team's read the same, so no
 * address can be used to find out which. The server's page shows it as its not-found page, and the static demo's
 * `appRoute` as its answer.
 */
export function TicketNotFoundScreen({ backHref }: { backHref: string }) {
    const t = useTranslations('ticketPage')
    return (
        <Container component="main" size="sm" py="xl" data-testid="ticket-not-found">
            <Stack gap="md">
                <Title order={1}>{t('notFoundTitle')}</Title>
                <Text>{t('notFoundBody')}</Text>
                <Anchor href={backHref} data-testid="ticket-back" style={{ alignSelf: 'flex-start' }}>
                    {t('back')}
                </Anchor>
            </Stack>
        </Container>
    )
}
