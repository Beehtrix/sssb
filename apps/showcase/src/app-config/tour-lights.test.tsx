import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import en from '../../messages/en.json'
import { TicketsCard } from '../components/tickets-card'
import { tours } from './tours'

/**
 * A click in a show-only step's light is Next, or the control under it (safeinsights/sssb#1133): the engine hands a
 * press on a button or a link inside the light to that control. So a show-only step that lights part of the queue lights
 * nothing a viewer could press: no Delete, no picker, no create form, no link off the tour's path.
 */

// Mantine's autosizing Textarea (in the card's create form) listens on `document.fonts`, which happy-dom does not provide.
if (!('fonts' in document)) Object.defineProperty(document, 'fonts', { value: new EventTarget(), configurable: true })

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const PRESSABLE = 'a[href], button, input, textarea, select, [role="button"], [role="combobox"], [role="link"]'

async function renderQueue(): Promise<HTMLElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={en}>
                <MantineProvider>
                    <TicketsCard
                        tickets={[
                            {
                                id: 'seed-ticket-0',
                                ref: 'NW-1',
                                subject: 'Printer on fire',
                                body: 'Smoke.',
                                status: 'pending',
                                assigneeUserId: null,
                                createdAt: '2026-12-01T00:00:00.000Z',
                            },
                        ]}
                        assignees={[]}
                        hrefFor={(ticket) => `#/tickets/${ticket.id}`}
                        onCreate={async () => undefined}
                        onUpdate={async () => undefined}
                        onDelete={async () => undefined}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return container
}

describe("the showcase's show-only lights on the queue", () => {
    it('light nothing a viewer could press', async () => {
        const queue = await renderQueue()
        const lit = tours.flatMap((tour) =>
            tour.steps.flatMap((step, index) =>
                step.spotlight && !step.advance?.length ? [{ where: `${tour.id} step ${index + 1}`, step }] : [],
            ),
        )
        const onQueue = lit.filter(({ step }) => queue.querySelector(step.spotlight!))
        // Both tours open on the queue: the check is about something.
        expect(onQueue.map(({ where }) => where)).toEqual(['ticket-end-to-end step 2', 'invite-from-preset step 1'])
        for (const { where, step } of onQueue) {
            const target = queue.querySelector(step.spotlight!)!
            const pressable = [...target.querySelectorAll(PRESSABLE)].map(
                (element) => element.getAttribute('data-testid') ?? element.tagName,
            )
            expect(pressable, `${where} lights ${step.spotlight}`).toEqual([])
            expect(target.matches(PRESSABLE), `${where} lights a control`).toBe(false)
        }
    })
})
