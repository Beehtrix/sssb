'use client'

import { Stack, Text } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { formatWhen } from '../../components/simulator/format-when'
import type { MailItem } from '../../components/simulator/mail-app'
import { useDisplayTimeZone } from '../../components/time-zone'
import { tourToken } from './tokens'
import { Field, STAGE_Z, TourDialog } from './tour-stage'

/**
 * The email card (`showEmail`): the email the world sent, as the world has it, over the blurred app. Moved out of
 * ./tour-stage.tsx without change (the theme tokens came after); `actions` is the stage's Continue button, which the overlay builds for every card.
 * Everything on it is the world's own data: the body is the caught email itself, in a frame that runs no script and
 * takes no pointer or focus, so the card can be read and never used.
 */
export function TourEmailCard({
    email,
    actions,
    onEscape,
}: {
    email: MailItem
    actions: ReactNode
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    return (
        <TourDialog
            testId="tour-stage-email"
            heading={t('tourEmailTitle')}
            zIndex={STAGE_Z}
            onEscape={onEscape}
            actions={actions}
        >
            <Text
                size="xs"
                fw={700}
                style={{
                    color: tourToken('banner-fg'),
                    background: tourToken('banner-bg'),
                    borderRadius: 6,
                    padding: '4px 8px',
                }}
            >
                {t('tourEmailBanner')}
            </Text>
            <Stack gap={4}>
                <Field label={t('tourEmailTo')}>{email.to}</Field>
                <Field label={t('tourEmailSubject')}>{email.subject}</Field>
                <Field label={t('tourEmailSent')}>{formatWhen(email.at, locale, timeZone)}</Field>
            </Stack>
            <iframe
                srcDoc={email.html}
                sandbox=""
                tabIndex={-1}
                // Out of reach entirely, as every other frame is while a tour runs: no focus, no pointer, no keys.
                inert
                title={t('tourEmailFrameTitle')}
                data-testid="tour-stage-email-body"
                style={{
                    pointerEvents: 'none',
                    width: '100%',
                    height: 280,
                    border: 0,
                    borderRadius: 8,
                    background: '#fff',
                }}
            />
        </TourDialog>
    )
}
