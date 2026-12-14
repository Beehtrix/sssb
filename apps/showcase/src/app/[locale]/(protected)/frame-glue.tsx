'use client'

import type { Route } from 'next'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { AppFrame } from '@/components/app-frame'
import { AppNav } from '@/components/app-nav'
import { OrgSwitcher, type SwitcherOrg } from '@sssb/kit/components/auth/org-switcher'
import { UserMenu, type MenuUser } from '@sssb/kit/components/auth/user-menu'
import { NotificationBell, type NotificationItem } from '@sssb/kit/components/notifications/notification-bell'

/** Product-side poll cadence for the notification bell (the house polling doctrine; simulator uses a
 *  faster panel cadence — 30s is plenty for a product bell, plus a refetch on navigation). */
const NOTIFICATIONS_POLL_MS = 30_000

/**
 * Where a notification leads: a held erasure to the page that lets a team admin pause it (and an operator see it), a
 * copy that is ready to the profile it is downloaded from. Any other kind has no page.
 */
function notificationHref(item: NotificationItem, locale: string): string | null {
    const requestId = (item.payload as { requestId?: unknown }).requestId
    if (item.kind === 'personal-data.erasure-held' && typeof requestId === 'string') {
        return `/${locale}/personal-data/requests/${requestId}`
    }
    return item.kind === 'personal-data.export-ready' ? `/${locale}/profile` : null
}

/**
 * The page frame (`src/components/app-frame.tsx`), wired to this app's server: the bell polls the notifications route,
 * the nav and the menus load pages, and the org switcher posts to the app's route. `userMenu` is the real-mode
 * menu `frameGlueProps` builds, which signs out through the auth provider's client; without one, the menu here signs out through the app's
 * sign-out route. The static demo wires the same parts to its simulated world and renders the same frame.
 */
export function FrameGlue({
    user,
    userMenu,
    orgs,
    activeSlug,
    tenantName,
    locale,
    operator,
    children,
}: {
    user: MenuUser
    userMenu?: ReactNode
    orgs: SwitcherOrg[]
    activeSlug: string
    tenantName: string
    locale: string
    /** Whether this person acts for the tenant's operators (they see the personal-data page in the nav). */
    operator: boolean
    /** The page, with any banners above it. */
    children: ReactNode
}) {
    // The product's name comes from THIS app's catalog — the framework's has no default (app-header.tsx).
    const t = useTranslations('welcome')
    const [items, setItems] = useState<NotificationItem[]>([])
    const [unread, setUnread] = useState(0)
    const pathname = usePathname()
    const router = useRouter()

    const refresh = useCallback(async () => {
        const response = await fetch('/api/notifications')
        if (!response.ok) return
        const data = (await response.json()) as { items: NotificationItem[]; unread: number }
        setItems(data.items)
        setUnread(data.unread)
    }, [])

    // Fetch on mount and on every SPA navigation (the page-view-tracker usePathname pattern), plus a
    // modest interval poll. Each fires refresh(); the effect cleans up its interval. refresh() sets
    // state only AFTER an awaited fetch — the "sync with an external system" case (dashboard-glue).
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
        const id = setInterval(() => void refresh(), NOTIFICATIONS_POLL_MS)
        return () => clearInterval(id)
    }, [refresh, pathname])

    // Mark-all-read on popover open (the recorded decision): clear the badge immediately for feedback,
    // then persist + re-sync. A failed POST just leaves the next poll to correct the optimistic clear.
    const handleOpen = useCallback(() => {
        setUnread(0)
        void fetch('/api/notifications/read', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        }).then(() => refresh())
    }, [refresh])

    const nav = <AppNav showPersonalData={operator} hrefFor={(target) => `/${locale}/${target}`} />

    return (
        <AppFrame
            appName={t('appName')}
            homeHref={`/${locale}/dashboard`}
            // The kit hands back the address it was given; typed routes cannot know it is one of the app's.
            onHome={(href) => router.push(href as Route)}
            tenantName={tenantName}
            nav={nav}
            bell={
                <NotificationBell
                    items={items}
                    unread={unread}
                    onOpen={handleOpen}
                    hrefFor={(item) => notificationHref(item, locale)}
                />
            }
            orgSwitcher={
                <OrgSwitcher
                    orgs={orgs}
                    activeSlug={activeSlug}
                    onSwitch={(orgSlug) => {
                        void fetch('/api/auth/org', {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ orgSlug }),
                        }).then((response) => {
                            if (response.ok) window.location.reload()
                        })
                    }}
                />
            }
            userMenu={
                userMenu ?? (
                    <UserMenu
                        user={user}
                        onProfile={() => window.location.assign(`/${locale}/profile`)}
                        onSecurity={() => window.location.assign(`/${locale}/security`)}
                        onSignOut={() => {
                            void fetch('/api/auth/signout', {
                                method: 'POST',
                                headers: { 'content-type': 'application/json' },
                            }).then((response) => {
                                if (response.ok) window.location.assign(`/${locale}`)
                            })
                        }}
                    />
                )
            }
        >
            {children}
        </AppFrame>
    )
}
