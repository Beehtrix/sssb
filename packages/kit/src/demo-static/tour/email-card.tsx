'use client'

import { Stack, Text } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useMemo } from 'react'
import { formatWhen } from '../../components/simulator/format-when'
import type { MailItem } from '../../components/simulator/mail-app'
import { useDisplayTimeZone } from '../../components/time-zone'
import { tourToken } from './tokens'
import { Field, type OutsideView, STAGE_Z, TourDialog } from './tour-stage'

/**
 * The email card (`showEmail`): the email the world sent, as the world has it, over the blurred app, and drawn as a
 * mail client would: who it is from and to, its subject and, unless the action drops them, when it was sent and the
 * "simulated" banner. It has no button (safeinsights/sssb#664): the tour bar's Next moves on from it.
 *
 * Every string beside the email itself arrives resolved in the card view (`StageCardView`, ./tour-stage.tsx): `to` and
 * `from` as `Name <address>` (`from` is the host's `mailFrom`, null when it has none, which leaves the From line out),
 * `show` for the two extras, and `outside` for the frame an email wears because it happens outside the product
 * (./outside-frame.tsx, safeinsights/sssb#677): the card IS that frame, its badge the label and its place ("Email") the
 * heading. With `outside` null the card wears the tour's plain frame, headed "Email" all the same. The body is the caught
 * email itself, in a frame that runs no script and takes no pointer or focus, so the card can be read and never used;
 * it fills the card's panel, which scrolls where the screen leaves too little room.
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
    onEscape,
}: {
    email: MailItem
    to: string
    from: string | null
    show: { sent: boolean; banner: boolean }
    outside: OutsideView | null
    /** None: a stage card has no button (safeinsights/sssb#664). The overlay still says so with a `null`. */
    actions?: null
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const words = useMemo(() => emailText(email.html), [email.html])
    return (
        <TourDialog
            testId="tour-stage-email"
            heading={outside ? outside.place : t('tourOutsidePlaceEmail')}
            outside={outside}
            zIndex={STAGE_Z}
            onEscape={onEscape}
            width="min(720px, 100%)"
            fill
        >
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
                {show.sent ? <Field label={t('tourEmailSent')}>{formatWhen(email.at, locale, timeZone)}</Field> : null}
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
                    // It fills the panel's room (the card takes the room above the bar, ./tour-stage.tsx `fill`), from
                    // a floor of 160 px; past that floor the panel scrolls, inside the frame (safeinsights/sssb#677).
                    flex: '1 0 160px',
                    border: 0,
                    borderRadius: 8,
                    background: '#fff',
                }}
            />
        </TourDialog>
    )
}
