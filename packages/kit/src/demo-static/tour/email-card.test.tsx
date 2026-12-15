import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MailItem } from '../../components/simulator/mail-app'
import enFramework from '../../i18n/messages/en.json'
import { emailFrameDocument, emailText, TourEmailCard } from './email-card'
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
        // An opaque origin: scripts only so the card's own can report the body's size (the frame's policy runs no other).
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
        expect(frame.hasAttribute('inert')).toBe(true)
        expect(frame.style.pointerEvents).toBe('none')
        // Its height (a `clamp` of the screen's height less the tour bar's room) and the card's width (`min(720px, 100%)`) are lengths this DOM cannot parse: the
        // static walkthrough (tour-cards.spec.ts) measures them in a browser.
    })

    it('is the outside frame itself: the badge in its edge, the place as its heading, the email in its panel', async () => {
        await render()
        const card = byTestId('tour-stage-email')!
        expect(card.getAttribute('data-frame')).toBe('outside')
        const frame = byTestId('tour-outside-frame')!
        expect(card.contains(frame)).toBe(true)
        expect(frame.contains(byTestId('tour-stage-email-body'))).toBe(true)
        expect(frame.contains(byTestId('tour-stage-email-banner'))).toBe(true)
        expect(text('tour-outside-place')).toBe('Email')
        // The heading above the frame is gone: the place says what the card shows.
        expect(card.textContent).not.toContain('An email goes out')
        const names = (card.getAttribute('aria-labelledby') ?? '').split(' ')
        expect(names.map((id) => document.getElementById(id)?.textContent)).toEqual(['Outside the app', 'Email'])
    })

    it('wears the plain frame when the action drops the outside one, still headed "Email"', async () => {
        await render({ outside: null })
        expect(byTestId('tour-outside-frame')).toBeNull()
        const card = byTestId('tour-stage-email')!
        expect(card.getAttribute('data-frame')).toBe('plain')
        expect(byTestId('tour-stage-email-frame')!.contains(byTestId('tour-stage-email-body'))).toBe(true)
        const names = (card.getAttribute('aria-labelledby') ?? '').split(' ')
        expect(names.map((id) => document.getElementById(id)?.textContent)).toEqual(['Guided tour', 'Email'])
    })

    it('lets the body fill the panel, which scrolls when the screen leaves too little room', async () => {
        await render()
        const box = byTestId('tour-stage-email-box')!
        // It grows into the panel's room, from a floor of 160 px; the panel, not the card, scrolls past that.
        expect(box.style.flex).toBe('1 0 160px')
        expect(box.contains(byTestId('tour-stage-email-body'))).toBe(true)
        expect(byTestId('tour-stage-email-panel')!.style.overflowY).toBe('auto')
    })

    it("grows to the body's height its own frame reports, and takes no report from anything else (#761)", async () => {
        await render()
        const frame = byTestId('tour-stage-email-body') as HTMLIFrameElement
        const box = byTestId('tour-stage-email-box')!
        expect(frame.contentWindow).not.toBeNull()
        const nonce = /nonce="([0-9a-f]+)"/.exec(frame.getAttribute('srcdoc') ?? '')?.[1]
        expect(nonce).toMatch(/^[0-9a-f]{32}$/)
        const report = (source: MessageEventSource | null, size: Record<string, unknown>) =>
            act(async () => {
                window.dispatchEvent(new MessageEvent('message', { data: { sssbTourEmailSize: size }, source }))
            })
        await report(window, { nonce, width: 300, client: 300, height: 2400 })
        expect(box.style.flex).toBe('1 0 160px')
        await report(frame.contentWindow, { nonce, width: 300, client: 300, height: 'tall' })
        // Another document in the frame (one it navigated to, or the email before) does not know this one's nonce.
        await report(frame.contentWindow, { nonce: 'f'.repeat(32), width: 300, client: 300, height: 2400 })
        await report(frame.contentWindow, { width: 300, client: 300, height: 2400 })
        expect(box.style.flex).toBe('1 0 160px')
        await report(frame.contentWindow, { nonce, width: 300, client: 300, height: 2400 })
        expect(box.style.flex).toBe('1 0 2400px')
        // A body past the largest size is taken at it.
        await report(frame.contentWindow, { nonce, width: 300, client: 300, height: 30_000 })
        expect(box.style.flex).toBe('1 0 20000px')
    })

    it('frames an email it cannot check as it came, with no script at all (#761)', async () => {
        // The check reads the frame's document with a parse of its own; where that parse fails or still finds a refresh or
        // a `<noscript>`, nothing of the card's runs in the frame, and the email's own scripts stay off, as before.
        const parse = vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(() => {
            throw new Error('no parse')
        })
        try {
            await render({ email: { ...EMAIL, html: '<p>Hi there</p>' } })
            const frame = byTestId('tour-stage-email-body') as HTMLIFrameElement
            expect(frame.getAttribute('sandbox')).toBe('')
            expect(frame.getAttribute('srcdoc')).toBe('<p>Hi there</p>')
        } finally {
            parse.mockRestore()
        }
    })
})

describe("the email's frame document (#761)", () => {
    it("leads with its policy and the card's script, after a doctype, before any of the email", () => {
        const html = '<!DOCTYPE html><html><body><p>Hi</p><script>window.x = 1</script></body></html>'
        const framed = emailFrameDocument(html, 'abc123')!
        expect(framed.startsWith('<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy"')).toBe(true)
        expect(framed).toContain(`default-src 'none'; script-src 'nonce-abc123'`)
        expect(framed).toContain(`form-action 'none'`)
        // The card's script carries the nonce and comes before the email, which no unclosed tag of the email can swallow.
        expect(framed.match(/<script nonce="abc123">/g)).toHaveLength(1)
        expect(framed.indexOf('<script nonce="abc123">')).toBeLessThan(framed.indexOf('<body>'))
        // The email's own script is kept, as markup the policy refuses to run.
        expect(framed).toContain('<script>window.x = 1</script>')
        // No doctype: the policy leads.
        expect(emailFrameDocument('<p>Hi</p>', 'n')!.startsWith('<html><head><meta http-equiv=')).toBe(true)
    })

    it('drops a refresh, which a frame that runs scripts would follow, and frames anything else as it came', () => {
        const refreshing =
            '<!DOCTYPE html><html><head><META HTTP-EQUIV=" Refresh " content="0;url=https://elsewhere.example.test/"></head><body><p>Hi</p></body></html>'
        const framed = emailFrameDocument(refreshing, 'n')!
        expect(framed.toLowerCase()).not.toContain('refresh')
        expect(framed.startsWith('<!DOCTYPE html><html><head><meta')).toBe(true)
        expect(framed).toContain('<p>Hi</p>')
        const plain = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Hi</p></body></html>'
        expect(emailFrameDocument(plain, 'n')!.endsWith(plain.slice('<!DOCTYPE html>'.length))).toBe(true)
    })

    it('writes back no text of the doctype the email wrote, only the plain one, when it rewrites the email', () => {
        // A doctype with identifiers of the email's own and a refresh, so the card parses and writes the email out again.
        const odd =
            '<!DOCTYPE html PUBLIC \'-//x" onload="y\' "about:legacy"><meta http-equiv="refresh" content="0"><p>Hi</p>'
        const framed = emailFrameDocument(odd, 'n')!
        expect(framed.startsWith('<!DOCTYPE html><html><head><meta')).toBe(true)
        expect(framed).not.toContain('onload')
        expect(framed).not.toContain('legacy')
        expect(framed).toContain('<p>Hi</p>')
    })

    it('keeps its policy at the head of the document whatever leads the email (#761)', () => {
        // A no-break space is whitespace to JavaScript and text to HTML: the doctype after it is no doctype to the parser.
        for (const lead of ['\u00a0', '\u000b', '\u2028', ' \n']) {
            const framed = emailFrameDocument(`${lead}<!doctype html><p>Hi</p>`, 'n')
            expect(framed).not.toBeNull()
            const parsed = new DOMParser().parseFromString(framed!, 'text/html')
            expect(parsed.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
        }
    })

    it('frames an email holding a declarative shadow root with no script, since its content is out of the check', () => {
        for (const html of [
            '<p>hi</p><div><template shadowrootmode="open"><meta http-equiv="refresh" content="0;url=https://example.test"></template></div>',
            '<div><template shadowroot="open"><p>x</p></template></div>',
        ]) {
            expect(emailFrameDocument(html, 'n'), html).toBeNull()
        }
        // an ordinary template stays inert in the frame too, and is framed as it came
        expect(emailFrameDocument('<template><p>x</p></template><p>hi</p>', 'n')).not.toBeNull()
    })

    it("keeps a `<noscript>`'s content and drops the element, so no refresh can hide inside it", () => {
        // Read with scripts off, the refresh is in a comment; read with them on (the frame), `<noscript>` would be text
        // up to its first end tag, and the refresh after it live.
        const hiding =
            '<p>Hi</p><noscript><!--</noscript><meta http-equiv="refresh" content="0;url=https://elsewhere.example.test/">--></noscript><noscript><p>Shown</p></noscript>'
        const framed = emailFrameDocument(hiding, 'n')
        expect(framed).not.toBeNull()
        expect(framed!.toLowerCase()).not.toContain('<noscript')
        expect(framed).toContain('<p>Shown</p>')
        const parsed = new DOMParser().parseFromString(framed!, 'text/html')
        expect(parsed.querySelectorAll('meta[http-equiv="refresh"], noscript')).toHaveLength(0)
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
