import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import es from '../../../../../../messages/es.json'
import TicketNotFound from './not-found'

/**
 * The ticket page's one answer for an address that is not a ticket of the active team (safeinsights/sssb#603): the
 * same translated screen the static demo shows, never Next's own untranslated page, with the way back in the page's
 * locale.
 */
const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

describe("the ticket page's not-found answer", () => {
    test("is the translated not-found screen, leading back to the queue in the page's locale", async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="es" messages={es}>
                    <MantineProvider>
                        <TicketNotFound />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        expect(container.querySelector('[data-testid="ticket-not-found"]')).not.toBeNull()
        expect(container.querySelector('h1')?.textContent).toBe(es.ticketPage.notFoundTitle)
        expect(container.querySelector('[data-testid="ticket-back"]')?.getAttribute('href')).toBe('/es/dashboard')
    })
})
