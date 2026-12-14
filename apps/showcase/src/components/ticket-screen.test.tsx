import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import en from '../../messages/en.json'
import { ACCOUNT_HEADING_ID, AccountPage } from './account-page'
import { TicketNotFoundScreen, TicketScreen } from './ticket-screen'
import { TicketsCard, type TicketItem } from './tickets-card'

/**
 * The app's own pages the showcase proves SSSB's page layout with: a ticket's page and its not-found answer, the queue's
 * link to it, and the account page that holds the security screen under its own heading.
 */
// Mantine's autosizing Textarea (in the queue's card) listens on `document.fonts`, which happy-dom does not provide.
if (!('fonts' in document)) Object.defineProperty(document, 'fonts', { value: new EventTarget(), configurable: true })

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function render(node: ReactNode): Promise<HTMLElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={en}>
                <MantineProvider>{node}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return container
}

const TICKET: TicketItem = {
    id: 'seed-ticket-0',
    ref: 'NW-1',
    subject: 'Printer on fire',
    body: 'Smoke.\nA lot of it.',
    status: 'pending',
    assigneeUserId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
}
const text = (container: HTMLElement, testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null

describe('TicketScreen', () => {
    it('shows the ticket on a page of its own, with a way back to the queue', async () => {
        const page = await render(<TicketScreen ticket={TICKET} backHref="/en/dashboard" />)
        expect(page.querySelectorAll('main')).toHaveLength(1)
        expect(text(page, 'ticket-page-title')).toBe('NW-1 Printer on fire')
        expect(text(page, 'ticket-page-status')).toBe('Status: Waiting')
        expect(text(page, 'ticket-page-assignee')).toBe('Assigned to: Unassigned')
        expect(text(page, 'ticket-page-body')).toBe('Smoke.\nA lot of it.')
        expect(page.querySelector('[data-testid="ticket-back"]')?.getAttribute('href')).toBe('/en/dashboard')
    })

    it('says a ticket is assigned without naming whom, since the page reads nothing but the ticket', async () => {
        const page = await render(
            <TicketScreen ticket={{ ...TICKET, assigneeUserId: 'user-dana' }} backHref="#/dashboard" />,
        )
        expect(text(page, 'ticket-page-assignee')).toBe('Assigned to: A team member')
    })
})

describe('TicketNotFoundScreen', () => {
    it('is a page with one heading and a way back, and names nothing of any ticket', async () => {
        const page = await render(<TicketNotFoundScreen backHref="#/dashboard" />)
        expect(page.querySelectorAll('main')).toHaveLength(1)
        expect(page.querySelector('h1')?.textContent).toBe('No such ticket')
        expect(page.querySelector('[data-testid="ticket-back"]')?.getAttribute('href')).toBe('#/dashboard')
    })
})

describe("TicketsCard's link to a ticket's page", () => {
    const card = (hrefFor?: (ticket: TicketItem) => string) => (
        <TicketsCard
            tickets={[TICKET]}
            assignees={[]}
            {...(hrefFor ? { hrefFor } : {})}
            onCreate={async () => undefined}
            onUpdate={async () => undefined}
            onDelete={async () => undefined}
        />
    )

    it("links each row's reference to the address its host gives", async () => {
        const queue = await render(card((ticket) => `#/tickets/${ticket.id}`))
        const link = queue.querySelector('[data-testid="ticket-link-NW-1"]')
        expect(link?.tagName).toBe('A')
        expect(link?.getAttribute('href')).toBe('#/tickets/seed-ticket-0')
        expect(link?.textContent).toBe('NW-1')
    })

    it('leaves the reference as plain text without one, as it was', async () => {
        const queue = await render(card())
        expect(queue.querySelector('[data-testid="ticket-link-NW-1"]')).toBeNull()
        expect(queue.querySelector('[data-testid="ticket-item"]')?.textContent).toContain('NW-1')
    })
})

describe('AccountPage', () => {
    it("holds the screen under the app's own heading, in one main, and drops the screen's own landmark and heading", async () => {
        const { SecurityScreen } = await import('@sssb/kit/components/auth/security-screen')
        const client = { read: async () => ({ factors: [], backupCodes: false }) } as never
        const page = await render(
            <AccountPage>
                <SecurityScreen client={client} headingId={ACCOUNT_HEADING_ID} />
            </AccountPage>,
        )
        expect(page.querySelectorAll('main')).toHaveLength(1)
        expect(page.querySelectorAll('h1')).toHaveLength(1)
        const heading = page.querySelector('h1')!
        expect(heading.id).toBe(ACCOUNT_HEADING_ID)
        expect(heading.getAttribute('tabindex')).toBe('-1')
        expect(heading.textContent).toBe('Your account')
        expect(page.querySelector('[data-testid="security-screen"]')).not.toBeNull()
        // The screen sits inside the page's one main, not beside it.
        expect(page.querySelector('main [data-testid="security-screen"]')).not.toBeNull()
    })
})
