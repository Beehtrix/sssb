'use client'

import { Menu } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { NavTarget } from './app-nav'

/**
 * The app's own entries in SSSB's user menu, shown before Sign out: here, the team page. Router-agnostic, as the nav
 * (`./app-nav.tsx`) is: each host gives the page its address through `hrefFor`. Both hosts hand them to SSSB's menu
 * through `FrameControlsProvider` (`@sssb/kit/components/frame-controls`), with the touch size, which also sizes the
 * bell: the frame glue around `AppFrame`, the static demo around `DemoShell`.
 */
export function AppMenuItems({ hrefFor }: { hrefFor: (target: NavTarget) => string }) {
    const t = useTranslations('nav')
    return (
        <Menu.Item component="a" href={hrefFor('org')} data-testid="menu-team">
            {t('org')}
        </Menu.Item>
    )
}
