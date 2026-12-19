'use client'

import { Anchor, Box, Popover, ScrollArea, Stack, Text, UnstyledButton } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
    FRAMEWORK_NOTIFICATION_NAMESPACE,
    type NotificationKind,
    type NotificationPayload,
    notificationCopy,
} from '../../core/notifications'
import { BellIcon } from '../auth/auth-icons'
import { touchTarget, type ControlSize } from '../control-size'
import { useFrameControls } from '../frame-controls'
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
 * changes (the glue passes the router's pathname, so a navigation reads it too). Opening the bell clears the badge at once
 * and marks the person's notices read through `markNotificationsReadPOST` (`/api/notifications/read`), then reads the
 * feed again. While the list holds every unread notice it marks those, by id, so one that arrived since the last read
 * stays unread and the badge counts it again; when there are more unread than the newest 20 it lists, it marks them all,
 * since the bell cannot show the rest and the badge would otherwise never clear (safeinsights/sssb#594 tracks paging it). A failed read leaves the bell as it was, a failed mark is corrected
 * by the next read, and a read answered after a later one is dropped, so it never brings back a badge already cleared.
 * The server's page-frame glue spreads it onto the bell: `<NotificationBell {...feed} hrefFor={…} />`.
 */
export function useNotificationFeed(refreshKey?: unknown): NotificationFeed {
    const [items, setItems] = useState<NotificationItem[]>([])
    const [unread, setUnread] = useState(0)
    // The rows the bell lists now, for marking them read; and the number of the latest read, so an older answer that
    // arrives after it is dropped.
    const shown = useRef<{ items: NotificationItem[]; unread: number }>({ items: [], unread: 0 })
    const latest = useRef(0)

    const refresh = useCallback(async () => {
        const mine = ++latest.current
        try {
            const response = await fetch('/api/notifications')
            if (!response.ok || mine !== latest.current) return
            const data = (await response.json()) as { items: NotificationItem[]; unread: number }
            if (mine !== latest.current) return
            shown.current = data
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
        const ids = shown.current.items.filter((item) => item.readAt === null).map((item) => item.id)
        // Every unread notice is listed: mark those. More are unread than the list holds: mark them all.
        const body = ids.length >= shown.current.unread ? { ids } : {}
        setUnread(0)
        // A read already on its way began before the mark: it is dropped, and the one after the mark decides.
        latest.current++
        const marked =
            ids.length === 0 && shown.current.unread === 0
                ? Promise.resolve()
                : fetch('/api/notifications/read', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify(body),
                  }).catch(() => undefined)
        void marked.then(() => refresh())
    }, [refresh])

    return { items, unread, onOpen }
}

/**
 * The header notification bell — router-agnostic (no fetch, no navigation): its host reads the feed and marks it read
 * (the server's glue through `useNotificationFeed`, the static demo from its world) and passes data + callbacks. An
 * unread pill sits on the bell (the simulator-panel count-pill pattern); opening the popover fires `onOpen`, which
 * marks the listed notices read, so the badge clears on open. Copy is rendered from each item's
 * kind + payload via the SHARED core `notificationCopy` mapper, so the list, the emails, and the SMS can
 * never drift. Reused verbatim by the static-demo twin.
 *
 * `hrefFor` lets the glue make an item a link (a notice that points at a screen): when it returns a string the
 * item's text is wrapped in an `<a href>`; the bell itself stays router-agnostic and does not navigate.
 *
 * `size` `'touch'` gives the bell's button a 44 px hit area, from the prop or the nearest `FrameControlsProvider`
 * (`@sssb/kit/components/frame-controls`), the prop winning (safeinsights/sssb#604).
 */
export function NotificationBell({
    items,
    unread,
    onOpen,
    hrefFor,
    size,
}: {
    items: NotificationItem[]
    unread: number
    onOpen: () => void
    hrefFor?: (item: NotificationItem) => string | null
    /** `'touch'` for a 44 px button (`ControlSize`). */
    size?: ControlSize | undefined
}) {
    const t = useTranslations('notifications')
    // Root translator too: an APP-registered kind's copy lives in the app catalog, and the namespace to
    // resolve it in comes from notificationCopy (core/notifications.ts).
    const tRoot = useTranslations()
    const locale = useLocale()
    const timeZone = useDisplayTimeZone()
    const controls = useFrameControls()
    const target = touchTarget(size ?? controls.size)
    const titleId = useId()

    // A popover, not a menu: its rows are a feed to read, not actions to choose, and a `role="menu"` may hold only menu
    // items (axe's aria-required-children, safeinsights/sssb#990). The dropdown is a dialog named by its title.
    return (
        // Focus moves into the dialog on open and back to the bell on close (Escape, a click outside).
        <Popover position="bottom-end" width={360} onOpen={onOpen} shadow="md" trapFocus returnFocus>
            <Popover.Target>
                <UnstyledButton
                    aria-label={t('bellLabel', { count: unread })}
                    data-testid="notification-bell"
                    style={{
                        position: 'relative',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        ...target,
                    }}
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
            </Popover.Target>
            <Popover.Dropdown p={0} aria-labelledby={titleId} data-testid="notification-panel">
                <Text id={titleId} size="xs" fw={500} c="gray.7" px="sm" py="xs">
                    {t('title')}
                </Text>
                {items.length === 0 ? (
                    <Text c="gray.7" size="sm" px="sm" py="xs" data-testid="notification-empty">
                        {t('empty')}
                    </Text>
                ) : (
                    // Focusable and named, so a keyboard can scroll a long feed whose rows hold no link.
                    <ScrollArea.Autosize
                        mah={360}
                        type="auto"
                        viewportProps={{ tabIndex: 0, 'aria-labelledby': titleId }}
                    >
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
            </Popover.Dropdown>
        </Popover>
    )
}
