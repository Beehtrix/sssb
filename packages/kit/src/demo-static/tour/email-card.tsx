'use client'

import { Stack, Text } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { type ReactNode, useMemo } from 'react'
import { formatWhen } from '../../components/simulator/format-when'
import type { MailItem } from '../../components/simulator/mail-app'
import { useDisplayTimeZone } from '../../components/time-zone'
import { OutsideFrame } from './outside-frame'
import { tourToken } from './tokens'
import { Field, type OutsideView, STAGE_Z, TourDialog } from './tour-stage'

/**
 * The email card (`showEmail`): the email the world sent, as the world has it, over the blurred app, and drawn as a
 * mail client would: who it is from and to, its subject and, unless the action drops them, when it was sent and the
 * "simulated" banner. `actions` is the stage's Continue button, which the overlay builds for every card.
 *
 * Every string beside the email itself arrives resolved in the card view (`StageCardView`, ./tour-stage.tsx): `to` and
 * `from` as `Name <address>` (`from` is the host's `mailFrom`, null when it has none, which leaves the From line out),
 * `show` for the two extras, and `outside` for the frame an email wears because it happens outside the product
 * (./outside-frame.tsx; null drops it). The body is the caught email itself, in a frame that runs no script and takes no
 * pointer or focus, so the card can be read and never used.
 */
/**
 * The email's words, for a reader: its frame is inert while a tour runs, which takes the body out of reach of assistive
 * technology too. Parsed into a document that is never shown and runs nothing; only its text is kept.
 */
export function emailText(html: string): string {
    try {
        const parsed = new DOMParser().parseFromString(html, 'text/html')
        const hidden = 'script, style, template, noscript, [hidden], [style*="display:none"], [style*="display: none"]'
        for (const node of parsed.body.querySelectorAll(hidden)) node.remove()
        // Blocks keep apart in the text as they do on screen: minified mail has no space between its tags.
        for (const node of parsed.body.querySelectorAll('p, div, br, li, tr, td, th, h1, h2, h3, h4, h5, h6, table'))
            node.after(' ')
        return (parsed.body.textContent ?? '').replace(/\s+/g, ' ').trim()
    } catch {
        return ''
    }
}

/** In the page for a reader, out of sight. */
const forReaders = {
    position: 'absolute',
    width: 1,
    height: 1,
    margin: -1,
    padding: 0,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'normal',
    border: 0,
} as const

export function TourEmailCard({
    email,
    to,
    from,
    show,
    outside,
    actions,
    onEscape,
}: {
    email: MailItem
    to: string
    from: string | null
    show: { sent: boolean; banner: boolean }
    outside: OutsideView | null
    actions: ReactNode
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const words = useMemo(() => emailText(email.html), [email.html])
    return (
        <TourDialog
            testId="tour-stage-email"
            heading={t('tourEmailTitle')}
            zIndex={STAGE_Z}
            onEscape={onEscape}
            actions={actions}
            width="min(720px, 100%)"
        >
            <OutsideFrame outside={outside}>
                {show.banner ? (
                    <Text
                        size="xs"
                        fw={700}
                        data-testid="tour-stage-email-banner"
                        style={{
                            color: tourToken('banner-fg'),
                            background: tourToken('banner-bg'),
                            borderRadius: 6,
                            padding: '4px 8px',
                        }}
                    >
                        {t('tourEmailBanner')}
                    </Text>
                ) : null}
                <Stack gap={4}>
                    {from === null ? null : <Field label={t('tourEmailFrom')}>{from}</Field>}
                    <Field label={t('tourEmailTo')}>{to}</Field>
                    <Field label={t('tourEmailSubject')}>{email.subject}</Field>
                    {show.sent ? (
                        <Field label={t('tourEmailSent')}>{formatWhen(email.at, locale, timeZone)}</Field>
                    ) : null}
                </Stack>
                <div style={forReaders} data-testid="tour-stage-email-text">
                    {words}
                </div>
                <iframe
                    srcDoc={email.html}
                    sandbox=""
                    tabIndex={-1}
                    aria-hidden
                    // Out of reach entirely, as every other frame is while a tour runs: no focus, no pointer, no keys.
                    inert
                    title={t('tourEmailFrameTitle')}
                    data-testid="tour-stage-email-body"
                    style={{
                        pointerEvents: 'none',
                        width: '100%',
                        // As tall as a desktop screen leaves room for: the rest of the card is about 350 px (measured at 1024
                        // to 1440 wide), the dialog may be as tall as the viewport less 32 px, and the tour bar's room
                        // (`--sssb-tour-clearance`, ./tour-stage.tsx) comes off that too. A narrower or shorter screen
                        // scrolls the card, and its Continue button (stuck to the card's foot, ./tour-stage.tsx) stays in view.
                        height: 'clamp(160px, calc(100vh - 390px - var(--sssb-tour-clearance, 0px)), 520px)',
                        border: 0,
                        borderRadius: 8,
                        background: '#fff',
                    }}
                />
            </OutsideFrame>
        </TourDialog>
    )
}
