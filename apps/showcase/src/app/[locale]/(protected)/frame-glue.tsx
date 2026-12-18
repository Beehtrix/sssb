'use client'

import type { Route } from 'next'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { AppFrame } from '@/components/app-frame'
import { AppMenuItems } from '@/components/app-menu-items'
import { AppNav } from '@/components/app-nav'
import { OrgSwitcher, type SwitcherOrg } from '@sssb/kit/components/auth/org-switcher'
import { FrameControlsProvider } from '@sssb/kit/components/frame-controls'
import { UserMenu, type MenuUser } from '@sssb/kit/components/auth/user-menu'
import {
    NotificationBell,
    type NotificationItem,
    useNotificationFeed,
} from '@sssb/kit/components/notifications/notification-bell'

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
 * The page frame (`src/components/app-frame.tsx`), wired to this app's server: the bell reads the notifications routes
 * (the kit's handlers, mounted under `src/app/api/notifications/`) through `useNotificationFeed`,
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
    const router = useRouter()
    // Read on mount, every 30 seconds and on every navigation; opening the bell marks everything read.
    const feed = useNotificationFeed(usePathname())

    const nav = <AppNav showPersonalData={operator} hrefFor={(target) => `/${locale}/${target}`} />

    // The app's own user-menu entries and the touch size, for SSSB's menu (the real one the server built included) and
    // the bell: given around the frame, since the server writes its menu's props, and cannot write the nav's hrefFor.
    return (
        <FrameControlsProvider
            userMenuItems={<AppMenuItems hrefFor={(target) => `/${locale}/${target}`} />}
            size="touch"
        >
            <AppFrame
                appName={t('appName')}
                homeHref={`/${locale}/dashboard`}
                // The kit hands back the address it was given; typed routes cannot know it is one of the app's.
                onHome={(href) => router.push(href as Route)}
                tenantName={tenantName}
                nav={nav}
                bell={<NotificationBell {...feed} hrefFor={(item) => notificationHref(item, locale)} />}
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
        </FrameControlsProvider>
    )
}
