'use client'

import { Button, Card, Select, Stack, Text, TextInput, Title } from '@mantine/core'
import { useForm } from '@mantine/form'
import { useTranslations } from 'next-intl'
import { type ReactNode, useState } from 'react'
import { hasSecondFactor, type SecondFactorState } from '../core/second-factor'
import { ScreenRoot, useScreenParts, type ScreenLayoutProps } from './parts'
import { TIME_ZONE_UNSET, TimeZoneSelect } from './time-zone'

export interface ProfileValues {
    name: string
    locale: string
    /**
     * The person's display time zone (safeinsights/sssb#454): an IANA name, `browser`, or `''` for none of their own
     * (their team's then applies). Leave it out and the screen shows no time zone field, as before it had one.
     */
    timeZone?: string
}

/** The longest display name SSSB's auth adapters accept; a blank one is refused too. */
const PROFILE_NAME_MAX_LENGTH = 256

/** `ProfileScreen`'s props: its own, and the layout keys (`ScreenLayout`) with `headingId`. */
export interface ProfileScreenProps extends ScreenLayoutProps {
    initial: ProfileValues
    email: string
    /** The locales a person may choose (`LOCALES`): with fewer than two there is no choice, and no language field. */
    locales: string[]
    /** Rejects when the profile was not saved: the screen then keeps the form and says so. */
    onSave: (values: ProfileValues) => Promise<void>
    extraSection?: ReactNode
    /** What the person has set up, for the Security card's status line; without it the card says nothing of it. */
    secondFactor?: SecondFactorState
    /** Opens the security screen. Omit in an app that mounts none: the Security card is then not rendered at all. */
    onSecurity?: () => void
}

/**
 * Lean take on Clerk's UserProfile (ADR-0003): a sectioned account page. The Profile section is live;
 * the Security section is a status line and a way into the security screen (`SecurityScreen`), shown
 * only to an app that mounts one (`onSecurity`). `extraSection` is
 * a generic slot for further account cards (the notification-preferences grid lands here)
 * without coupling this screen to any one feature.
 */
export function ProfileScreen({
    initial,
    email,
    locales,
    onSave,
    extraSection,
    secondFactor,
    onSecurity,
    headingId,
    ...layout
}: ProfileScreenProps) {
    const t = useTranslations('profile')
    const parts = useScreenParts(layout)
    const [saved, setSaved] = useState(false)
    const [busy, setBusy] = useState(false)
    const [saveFailed, setSaveFailed] = useState(false)
    const form = useForm({
        initialValues: initial,
        validate: {
            name: (value) =>
                !value.trim()
                    ? t('nameRequired')
                    : value.length > PROFILE_NAME_MAX_LENGTH
                      ? t('nameTooLong', { max: PROFILE_NAME_MAX_LENGTH })
                      : null,
        },
    })

    return (
        <ScreenRoot parts={parts} size="sm">
            <Stack gap="lg">
                {headingId === undefined ? (
                    <Title order={1} {...parts.part('heading')}>
                        {t('title')}
                    </Title>
                ) : null}

                <Card {...parts.card()}>
                    <Title order={2} size="h3" mb="md">
                        {t('profileSection')}
                    </Title>
                    <form
                        onSubmit={form.onSubmit((values) => {
                            setBusy(true)
                            setSaved(false)
                            setSaveFailed(false)
                            onSave(values)
                                .then(
                                    () => setSaved(true),
                                    () => setSaveFailed(true),
                                )
                                .finally(() => setBusy(false))
                        })}
                    >
                        <Stack>
                            <TextInput label={t('emailLabel')} value={email} disabled />
                            <TextInput
                                label={t('nameLabel')}
                                data-testid="profile-name"
                                withAsterisk
                                {...form.getInputProps('name')}
                            />
                            {locales.length < 2 ? null : (
                                <Select
                                    label={t('localeLabel')}
                                    data={locales}
                                    allowDeselect={false}
                                    data-testid="profile-locale"
                                    {...form.getInputProps('locale')}
                                />
                            )}
                            {initial.timeZone === undefined ? null : (
                                <TimeZoneSelect
                                    value={form.values.timeZone ?? TIME_ZONE_UNSET}
                                    onChange={(next) => form.setFieldValue('timeZone', next)}
                                    label={t('timeZoneLabel')}
                                    unsetLabel={t('timeZoneUnset')}
                                    withBrowser
                                    testId="profile-time-zone"
                                />
                            )}
                            <Button
                                type="submit"
                                loading={busy}
                                data-testid="profile-save"
                                {...parts.button('primary', { alignSelf: 'start' })}
                            >
                                {t('saveButton')}
                            </Button>
                            {saveFailed ? (
                                <Text c="red.8" size="sm" role="alert" data-testid="profile-save-error">
                                    {t('saveError')}
                                </Text>
                            ) : null}
                            {saved ? (
                                <Text c="green" size="sm" data-testid="profile-saved">
                                    {t('saved')}
                                </Text>
                            ) : null}
                        </Stack>
                    </form>
                </Card>

                {extraSection}

                {onSecurity ? (
                    <Card {...parts.card()}>
                        <Title order={2} size="h3" mb="xs">
                            {t('securitySection')}
                        </Title>
                        <Stack gap="sm">
                            {secondFactor ? (
                                <Text c="gray.7" size="sm" data-testid="security-status">
                                    {t(hasSecondFactor({ secondFactor }) ? 'securityStatusOn' : 'securityStatusOff')}
                                </Text>
                            ) : null}
                            <Button
                                variant="default"
                                onClick={onSecurity}
                                data-testid="profile-security"
                                {...parts.button('secondary', { alignSelf: 'start' })}
                            >
                                {t('securityManage')}
                            </Button>
                        </Stack>
                    </Card>
                ) : null}
            </Stack>
        </ScreenRoot>
    )
}
