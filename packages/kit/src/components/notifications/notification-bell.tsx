'use client'

import { Anchor, Box, Menu, ScrollArea, Stack, Text, UnstyledButton } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useState } from 'react'
import {
    FRAMEWORK_NOTIFICATION_NAMESPACE,
    type NotificationKind,
    type NotificationPayload,
    notificationCopy,
} from '../../core/notifications'
import { BellIcon } from '../auth/auth-icons'
import { formatWhen } from '../simulator/format-when'
import { useDisplayTimeZone } from '../time-zone'

export interface NotificationItem {
    id: string
    kind: NotificationKind
    payload: NotificationPayload
    readAt: string | null
    createdAt: string
}

/** How often the bell's feed is read again while a page is open (a product bell, so not the Simulator's pace). */
const NOTIFICATION_FEED_POLL_MS = 30_000

/** What `useNotificationFeed` hands `NotificationBell`: its rows, its badge, and what opening it does. */
export interface NotificationFeed {
    items: NotificationItem[]
    unread: number
    onOpen: () => void
}

/**
 * The bell's data from the app's server (safeinsights/sssb#565): the signed-in person's feed from the route the kit's
 * `notificationsGET` serves (`/api/notifications`), read on mount, every 30 seconds, and again whenever `refreshKey`
 * changes (the glue passes the router's pathname, so a navigation reads it too); opening the bell clears the badge at once
 * and marks everything read through `markNotificationsReadPOST` (`/api/notifications/read`), then reads the feed again.
 * A failed read leaves the bell as it was, and a failed mark is corrected by the next read. The server's page-frame glue
 * spreads it onto the bell: `<NotificationBell {...feed} hrefFor={…} />`.
 */
export function useNotificationFeed(refreshKey?: unknown): NotificationFeed {
    const [items, setItems] = useState<NotificationItem[]>([])
    const [unread, setUnread] = useState(0)

    const refresh = useCallback(async () => {
        try {
            const response = await fetch('/api/notifications')
            if (!response.ok) return
            const data = (await response.json()) as { items: NotificationItem[]; unread: number }
            setItems(data.items)
            setUnread(data.unread)
        } catch {
            // Offline, or a body that does not parse: the bell keeps what it showed until the next read.
        }
    }, [])

    useEffect(() => {
        // Sets state only after an awaited fetch: the "sync with an external system" case.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
        const id = setInterval(() => void refresh(), NOTIFICATION_FEED_POLL_MS)
        return () => clearInterval(id)
    }, [refresh, refreshKey])

    const onOpen = useCallback(() => {
        setUnread(0)
        void fetch('/api/notifications/read', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        })
            .catch(() => undefined)
            .then(() => refresh())
    }, [refresh])

    return { items, unread, onOpen }
}

/**
 * The header notification bell — router-agnostic (no fetch, no navigation): the glue owns the
 * poll + the mark-read POST and passes data + callbacks. An unread pill sits on the bell (the
 * simulator-panel count-pill pattern); opening the popover fires `onOpen` (the glue marks all read, so
 * the badge clears on open — the recorded mark-all-on-open decision). Copy is rendered from each item's
 * kind + payload via the SHARED core `notificationCopy` mapper, so the list, the emails, and the SMS can
 * never drift. Reused verbatim by the static-demo twin.
 *
 * `hrefFor` lets the glue make an item a link (a notice that points at a screen): when it returns a string the
 * item's text is wrapped in an `<a href>`; the bell itself stays router-agnostic and does not navigate.
 */
export function NotificationBell({
    items,
    unread,
    onOpen,
    hrefFor,
}: {
    items: NotificationItem[]
    unread: number
    onOpen: () => void
    hrefFor?: (item: NotificationItem) => string | null
}) {
    const t = useTranslations('notifications')
    // Root translator too: an APP-registered kind's copy lives in the app catalog, and the namespace to
    // resolve it in comes from notificationCopy (core/notifications.ts).
    const tRoot = useTranslations()
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()

    return (
        <Menu position="bottom-end" width={360} onOpen={onOpen}>
            <Menu.Target>
                <UnstyledButton
                    aria-label={t('bellLabel', { count: unread })}
                    data-testid="notification-bell"
                    style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
                >
                    <BellIcon />
                    {unread > 0 ? (
                        <Text
                            component="span"
                            size="xs"
                            fw={700}
                            data-testid="notification-unread-count"
                            style={{
                                position: 'absolute',
                                top: -6,
                                right: -8,
                                background: 'var(--mantine-color-red-9)',
                                color: 'var(--mantine-color-white)',
                                // The theme's largest radius step, not '50%': a percentage radius turns
                                // a two-digit count into an ellipse, while xl keeps a pill at any width.
                                borderRadius: 'var(--mantine-radius-xl)',
                                padding: '0 6px',
                                lineHeight: '16px',
                            }}
                        >
                            {unread}
                        </Text>
                    ) : null}
                </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
                <Menu.Label>{t('title')}</Menu.Label>
                {items.length === 0 ? (
                    <Text c="gray.7" size="sm" px="sm" py="xs" data-testid="notification-empty">
                        {t('empty')}
                    </Text>
                ) : (
                    <ScrollArea.Autosize mah={360} type="auto">
                        <Stack gap={0}>
                            {items.map((item) => {
                                const copy = notificationCopy(item.kind, item.payload, { locale, timeZone })
                                const ns = copy.namespace ?? FRAMEWORK_NOTIFICATION_NAMESPACE
                                const href = hrefFor?.(item) ?? null
                                const text = (
                                    <>
                                        <Text size="sm" fw={item.readAt === null ? 700 : 500}>
                                            {tRoot(`${ns}.${copy.titleKey}`, copy.values)}
                                        </Text>
                                        <Text size="xs" c="gray.7">
                                            {tRoot(`${ns}.${copy.bodyKey}`, copy.values)}
                                        </Text>
                                    </>
                                )
                                return (
                                    <Box
                                        key={item.id}
                                        data-testid="notification-item"
                                        px="sm"
                                        py="xs"
                                        style={{
                                            borderTop: '1px solid var(--mantine-color-gray-2)',
                                            background:
                                                item.readAt === null ? 'var(--mantine-color-blue-0)' : undefined,
                                        }}
                                    >
                                        {href === null ? (
                                            text
                                        ) : (
                                            <Anchor
                                                href={href}
                                                c="inherit"
                                                underline="hover"
                                                display="block"
                                                data-testid="notification-link"
                                            >
                                                {text}
                                            </Anchor>
                                        )}
                                        <Text size="xs" c="gray.7">
                                            {formatWhen(item.createdAt, locale, timeZone)}
                                        </Text>
                                    </Box>
                                )
                            })}
                        </Stack>
                    </ScrollArea.Autosize>
                )}
            </Menu.Dropdown>
        </Menu>
    )
}
