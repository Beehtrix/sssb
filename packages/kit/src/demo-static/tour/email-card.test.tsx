import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { MailItem } from '../../components/simulator/mail-app'
import enFramework from '../../i18n/messages/en.json'
import { emailText, TourEmailCard } from './email-card'
import type { OutsideView } from './tour-stage'

/**
 * The email card's look (safeinsights/sssb#622, #633): From and To as the engine resolved them, the Sent time and the
 * banner unless the action drops them, a taller frame for the body, and the outside frame around it all.
 */

const EMAIL: MailItem = {
    id: 'mail-1',
    to: 'sam@example.test',
    subject: 'Ticket T-7 was assigned to you',
    at: '2026-12-12T10:00:00.000Z',
    html: '<p>Hello Sam</p>',
}
const OUTSIDE: OutsideView = { badge: 'Outside the app', place: 'Email', playedBy: "Played by the demo's Simulator" }

type Props = Partial<Parameters<typeof TourEmailCard>[0]>
const CONTINUE = 'Continue'
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const text = (testId: string) => byTestId(testId)?.textContent ?? null

let root: Root | null = null
async function render(props: Props = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <TourEmailCard
                        email={EMAIL}
                        to="Sam Park <sam@example.test>"
                        from="Northwind <support@example.test>"
                        show={{ sent: true, banner: true }}
                        outside={OUTSIDE}
                        actions={<button type="button">{CONTINUE}</button>}
                        onEscape={() => {}}
                        {...props}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
}

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
})

/** The labelled lines of the card, as "From: …" strings, in the order they are drawn. */
const lines = () =>
    [...document.querySelectorAll('[data-testid="tour-stage-email"] p')]
        .map((node) => node.textContent ?? '')
        .filter((value) => /^(From|To|Subject|Sent)$/i.test(value))

describe('TourEmailCard', () => {
    it('shows From, To, Subject and Sent, with the names the engine resolved', async () => {
        await render()
        expect(lines()).toEqual(['From', 'To', 'Subject', 'Sent'])
        const card = byTestId('tour-stage-email')!
        expect(card.textContent).toContain('Northwind <support@example.test>')
        expect(card.textContent).toContain('Sam Park <sam@example.test>')
        expect(card.textContent).toContain('Ticket T-7 was assigned to you')
        expect(text('tour-stage-email-banner')).toBe('Simulated email · demo only')
    })

    it('has no From line when the host sets none', async () => {
        await render({ from: null })
        expect(lines()).toEqual(['To', 'Subject', 'Sent'])
    })

    it('drops the Sent time and the banner when the action says so, each on its own', async () => {
        await render({ show: { sent: false, banner: true } })
        expect(lines()).toEqual(['From', 'To', 'Subject'])
        expect(byTestId('tour-stage-email-banner')).not.toBeNull()
        await act(async () => root?.unmount())
        document.body.replaceChildren()
        await render({ show: { sent: true, banner: false } })
        expect(lines()).toEqual(['From', 'To', 'Subject', 'Sent'])
        expect(byTestId('tour-stage-email-banner')).toBeNull()
    })

    it('draws the body in a sandboxed frame that takes no pointer or focus', async () => {
        await render()
        const frame = byTestId('tour-stage-email-body') as HTMLIFrameElement
        expect(frame.getAttribute('sandbox')).toBe('')
        expect(frame.hasAttribute('inert')).toBe(true)
        expect(frame.style.pointerEvents).toBe('none')
        // Its height (a `clamp` of the screen's height less the tour bar's room) and the card's width (`min(720px, 100%)`) are lengths this DOM cannot parse: the
        // static walkthrough (tour-cards.spec.ts) measures them in a browser.
    })

    it("keeps Continue stuck to the card's foot, in view however tall the card is", async () => {
        await render()
        const actions = byTestId('tour-stage-email-actions')!
        expect(actions.style.position).toBe('sticky')
        expect(actions.style.bottom).toBe('-20px')
        expect(actions.textContent).toBe(CONTINUE)
    })

    it('wears the outside frame around the email, and none when the action drops it', async () => {
        await render()
        const frame = byTestId('tour-outside-frame')!
        expect(frame.contains(byTestId('tour-stage-email-body'))).toBe(true)
        expect(frame.contains(byTestId('tour-stage-email-banner'))).toBe(true)
        expect(text('tour-outside-place')).toBe('Email')
        await act(async () => root?.unmount())
        document.body.replaceChildren()
        await render({ outside: null })
        expect(byTestId('tour-outside-frame')).toBeNull()
        expect(byTestId('tour-stage-email-body')).not.toBeNull()
    })
})

describe('the email card, for a reader', () => {
    it("carries the body's words outside its inert frame, and keeps only text", async () => {
        await render({ email: { ...EMAIL, html: '<p>Hello <b>Sam</b></p><script>window.x = 1</script>' } })
        expect(text('tour-stage-email-text')).toBe('Hello Sam')
        expect(byTestId('tour-stage-email-body')?.getAttribute('aria-hidden')).toBe('true')
        expect((window as { x?: number }).x).toBeUndefined()
        expect(emailText('<p>Hello</p>\n\n<p>there</p>')).toBe('Hello there')
        // Minified mail keeps its blocks apart, and a hidden preheader is not read.
        expect(emailText('<p>Hi Ana,</p><p>Your ticket</p><div style="display:none">preheader</div>')).toBe(
            'Hi Ana, Your ticket',
        )
    })
})
