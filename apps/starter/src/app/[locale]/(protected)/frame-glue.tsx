'use client'

import type { Route } from 'next'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { OrgSwitcher, type SwitcherOrg } from '@sssb/kit/components/auth/org-switcher'
import { UserMenu, type MenuUser } from '@sssb/kit/components/auth/user-menu'
import { AppFrame } from '@/components/app-frame'
import { AppNav } from '@/components/app-nav'

/**
 * The page frame, wired to this app's server: the nav links to server paths, the org switcher posts to the app's route,
 * and the user menu signs out through it, or, in real mode, through the `RealUserMenu` `frameGlueProps` builds, which signs out through
 * the auth provider's client. The static demo wires the same parts to its simulated world and renders the same
 * `AppFrame`. No bell (nothing here produces notifications yet). `appName` comes from this app's catalog: one shared
 * framework catalog cannot name two products, so SSSB's carries no product name and every app supplies its own.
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
    return (
        <AppFrame
            appName={t('appName')}
            homeHref={`/${locale}/dashboard`}
            // The kit hands back the address it was given; typed routes cannot know it is one of the app's.
            onHome={(href) => router.push(href as Route)}
            tenantName={tenantName}
            nav={<AppNav hrefFor={(target) => `/${locale}/${target}`} />}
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
