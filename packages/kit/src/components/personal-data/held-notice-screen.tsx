'use client'

import { Button, Select, Stack, Text, Title } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import type { PersonalDataHeldNotice, PersonalDataPauseReason } from '../../core/personal-data-view'
import { ScreenRoot, useScreenParts, type ScreenLayoutProps } from '../parts'
import { formatDay, pauseReasonOptions } from './shared'
import { useDisplayTimeZone } from '../time-zone'

/** `PersonalDataHeldNoticeScreen`'s props: its own, and the layout keys (`ScreenLayout`) with `headingId`. */
export interface PersonalDataHeldNoticeScreenProps extends ScreenLayoutProps {
    notice: PersonalDataHeldNotice | null
    paused: boolean
    onPause: (reason: PersonalDataPauseReason) => Promise<void>
}

/**
 * Where a team admin lands from a held notice: someone on their team asked to be erased and it is held. The admin
 * may pause it, with a reason, to hand over the person's work first. Router-agnostic: the glue owns the pause call
 * and says through `paused` that it took. `notice: null` means there is nothing here for this admin to act on, and
 * the screen says so in one neutral sentence, the same whatever the reason, so it does not tell who is on a team or
 * which requests exist. A rejected pause is said, and the chosen reason stays.
 */
export function PersonalDataHeldNoticeScreen({
    notice,
    paused,
    onPause,
    headingId,
    ...layout
}: PersonalDataHeldNoticeScreenProps) {
    const t = useTranslations('heldNotice')
    const parts = useScreenParts(layout)
    const tReasons = useTranslations('personalDataRequests')
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const [reason, setReason] = useState<PersonalDataPauseReason | null>(null)
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)

    if (notice === null) {
        return (
            <ScreenRoot parts={parts} size="sm">
                <Text data-testid="held-notice-none">{t('none')}</Text>
            </ScreenRoot>
        )
    }

    async function pause() {
        if (reason === null) return
        setBusy(true)
        setFailed(false)
        try {
            await onPause(reason)
        } catch {
            setFailed(true)
        } finally {
            setBusy(false)
        }
    }

    return (
        <ScreenRoot parts={parts} size="sm">
            <Stack gap="md">
                {headingId === undefined ? (
                    <Title order={1} {...parts.part('heading')}>
                        {t('title', { email: notice.email })}
                    </Title>
                ) : null}
                <Text>{t('willBeErased', { holdUntil: formatDay(notice.holdUntil, locale, timeZone) })}</Text>
                {paused ? (
                    <Text data-testid="held-notice-paused" aria-live="polite">
                        {t('paused')}
                    </Text>
                ) : (
                    <>
                        <Text size="sm">{t('pauseHint')}</Text>
                        <Select
                            label={t('reasonLabel')}
                            placeholder={t('reasonPlaceholder')}
                            data={pauseReasonOptions(tReasons)}
                            value={reason}
                            onChange={(value) => setReason(value as PersonalDataPauseReason | null)}
                            allowDeselect={false}
                            comboboxProps={{ withinPortal: false }}
                            data-testid="held-notice-reason"
                        />
                        <div>
                            <Button
                                disabled={busy || reason === null}
                                data-testid="held-notice-pause"
                                {...parts.button('primary')}
                                onClick={() => void pause()}
                            >
                                {t('pause')}
                            </Button>
                        </div>
                        {failed ? (
                            <Text role="alert" c="red.8" size="sm" data-testid="personal-data-error">
                                {t('error')}
                            </Text>
                        ) : null}
                    </>
                )}
            </Stack>
        </ScreenRoot>
    )
}
