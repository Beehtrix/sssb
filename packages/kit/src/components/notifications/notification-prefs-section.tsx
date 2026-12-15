'use client'

import { Card, Switch, Table, Text, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type ReactNode, useState } from 'react'
import {
    NOTIFICATION_CHANNELS_IN_USE,
    NOTIFICATION_KINDS_IN_USE,
    isMandatoryNotificationKind,
    type NotificationChannel,
    type NotificationKind,
    type NotificationPrefRow,
    isChannelEnabled,
    kindLabelPath,
} from '../../core/notifications'

const CHANNEL_LABEL: Record<NotificationChannel, string> = {
    in_app: 'channelInApp',
    email: 'channelEmail',
    sms: 'channelSms',
}

/**
 * The notification-preferences grid — a kind × channel toggle matrix on the profile screen.
 * Router-agnostic: the glue owns the GET/POST; this renders the current prefs and calls `onToggle`.
 * OPT-OUT default: a switch is ON unless the user's stored prefs disable that (kind, channel) — the
 * SHARED core resolver (isChannelEnabled) decides, so the UI and the fan-out agree by construction.
 * Reused verbatim by the static-demo twin.
 *
 * WHAT IT OFFERS (safeinsights/sssb#515): the registered kinds less those the seam shows the app never sends, and the
 * channels the app delivers on (`NOTIFICATION_KINDS_IN_USE`, `NOTIFICATION_CHANNELS_IN_USE`), unless the caller passes
 * its own `kinds` and `channels` (only channels the app delivers on are shown): an app that groups its kinds renders
 * one section per group, each with its own `title` and `hint`.
 */
export function NotificationPrefsSection({
    prefs,
    onToggle,
    kinds = NOTIFICATION_KINDS_IN_USE,
    channels: offered = NOTIFICATION_CHANNELS_IN_USE,
    title,
    hint,
}: {
    prefs: NotificationPrefRow[]
    onToggle: (kind: NotificationKind, channel: NotificationChannel, enabled: boolean) => Promise<void>
    /** The kinds to offer, in this order. Default: `NOTIFICATION_KINDS_IN_USE`. */
    kinds?: readonly NotificationKind[]
    /** The channels to offer, in this order, among those the app delivers on. Default: all of those. */
    channels?: readonly NotificationChannel[]
    /** The section's heading, in place of the framework's. */
    title?: ReactNode
    /** The line under the heading, in place of the framework's. */
    hint?: ReactNode
}) {
    // A kind nobody may turn off (`personal-data.erasure-stuck`) is not offered, even in a caller's own list: its switch
    // could only sit on.
    const shown = kinds.filter((kind) => !isMandatoryNotificationKind(kind))
    // A channel the app does not deliver on is never enabled, so its switch could only sit off: it is not offered.
    const channels = offered.filter((channel) => NOTIFICATION_CHANNELS_IN_USE.includes(channel))
    const t = useTranslations('notifications')
    // Root translator for kind labels: an app-registered kind's label lives in the app's catalog.
    const tRoot = useTranslations()
    const [busy, setBusy] = useState<string | null>(null)

    return (
        <Card withBorder padding="lg" radius="md" data-testid="notification-prefs">
            <Title order={2} size="h3" mb="xs">
                {title ?? t('prefsSection')}
            </Title>
            <Text c="gray.7" size="sm" mb="md">
                {hint ?? t('prefsHint')}
            </Text>
            <Table>
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th>{t('prefsKindColumn')}</Table.Th>
                        {channels.map((channel) => (
                            <Table.Th key={channel} ta="center">
                                {t(CHANNEL_LABEL[channel])}
                            </Table.Th>
                        ))}
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {shown.map((kind) => (
                        <Table.Tr key={kind}>
                            <Table.Td>{tRoot(kindLabelPath(kind))}</Table.Td>
                            {channels.map((channel) => {
                                const key = `${kind}:${channel}`
                                return (
                                    <Table.Td key={channel} ta="center">
                                        <Switch
                                            checked={isChannelEnabled(prefs, kind, channel)}
                                            disabled={busy !== null}
                                            aria-label={t('prefToggleAria', {
                                                kind: tRoot(kindLabelPath(kind)),
                                                channel: t(CHANNEL_LABEL[channel]),
                                            })}
                                            data-testid={`pref-${kind}-${channel}`}
                                            onChange={(event) => {
                                                setBusy(key)
                                                void onToggle(kind, channel, event.currentTarget.checked).finally(() =>
                                                    setBusy(null),
                                                )
                                            }}
                                            style={{ display: 'inline-block' }}
                                        />
                                    </Table.Td>
                                )
                            })}
                        </Table.Tr>
                    ))}
                </Table.Tbody>
            </Table>
        </Card>
    )
}
