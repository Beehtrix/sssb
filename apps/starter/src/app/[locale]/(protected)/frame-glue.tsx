'use client'

import type { Route } from 'next'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { OrgSwitcher, type SwitcherOrg } from '@sssb/kit/components/auth/org-switcher'
import { UserMenu, type MenuUser } from '@sssb/kit/components/auth/user-menu'
import { useKitFetch, WakingNotice } from '@sssb/kit/components/kit-fetch'
import {
    NotificationBell,
    type NotificationItem,
    useNotificationFeed,
} from '@sssb/kit/components/notifications/notification-bell'
import { AppFrame } from '@/components/app-frame'
import { AppNav } from '@/components/app-nav'

/**
 * Where a notification leads: a ready copy of a person's data to the profile they download it from. Any other kind,
 * a held erasure included (this app mounts no page to pause one from), has no page.
 */
function notificationHref(notice: NotificationItem, locale: string): string | null {
    return notice.kind === 'personal-data.export-ready' ? `/${locale}/profile` : null
}

/**
 * The page frame, wired to this app's server: the nav links to server paths, the bell reads the notifications routes
 * (`src/app/api/notifications/`, SSSB's handlers) through `useNotificationFeed`, the org switcher posts to the app's
 * route, and the user menu signs out through it, or, in real mode, through the `RealUserMenu` `frameGlueProps` builds,
 * which signs out through the auth provider's client. The static demo wires the same parts to its simulated world and
 * renders the same `AppFrame`. `appName` comes from this app's catalog: one shared framework catalog cannot name two
 * products, so SSSB's carries no product name and every app supplies its own.
 */
export function FrameGlue({
    user,
    userMenu,
    orgs,
    activeSlug,
    tenantName,
    locale,
    children,
}: {
    user: MenuUser
    userMenu?: ReactNode
    orgs: SwitcherOrg[]
    activeSlug: string
    tenantName: string
    locale: string
    children: ReactNode
}) {
    const t = useTranslations('welcome')
    const router = useRouter()
    // Read on mount, every 30 seconds and on every navigation; opening the bell marks everything read.
    const feed = useNotificationFeed(usePathname())
    // `fetch` that rides out a waking database and sends a refused session to sign in; `WakingNotice` below says when a
    // call through it is waiting on the database (`@sssb/kit/components/kit-fetch`).
    const fetchJson = useKitFetch()
    return (
        <AppFrame
            appName={t('appName')}
            homeHref={`/${locale}/dashboard`}
            // The kit hands back the address it was given; typed routes cannot know it is one of the app's.
            onHome={(href) => router.push(href as Route)}
            tenantName={tenantName}
            nav={<AppNav hrefFor={(target) => `/${locale}/${target}`} />}
            bell={<NotificationBell {...feed} hrefFor={(notice) => notificationHref(notice, locale)} />}
            orgSwitcher={
                <OrgSwitcher
                    orgs={orgs}
                    activeSlug={activeSlug}
                    onSwitch={(orgSlug) => {
                        void fetchJson('/api/auth/org', {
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
                            void fetchJson('/api/auth/signout', {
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
            <WakingNotice />
        </AppFrame>
    )
}
