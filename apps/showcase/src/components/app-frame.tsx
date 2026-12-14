'use client'

import { Box, Burger, Drawer, Group, Stack, useMatches } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import type { AppFrameProps } from '@sssb/kit/components/app-frame'
import { AppHeader } from '@sssb/kit/components/app-header'

/**
 * This app's page frame, a sidebar layout: the header across the top, the nav in a column at the side from Mantine's
 * `md` breakpoint up, the page beside it. The server's protected layout renders it through
 * `src/app/[locale]/(protected)/frame-glue.tsx`, and the static demo passes it to `DemoShell` as `frame`
 * (`src/demo-static/app.tsx`), so both show the same layout from this one file (safeinsights/sssb#514; SSSB's recipe on
 * page layouts walks through it).
 *
 * Below `md` the column is hidden and a burger in the header opens the nav in a drawer, so a closed menu leaves no
 * hidden links in the tab order. There is one landmark of each kind: `AppHeader` is the header, the column (or the
 * drawer) is the nav, and the page's screen is the main.
 */
export function AppFrame({
    appName,
    homeHref,
    onHome,
    tenantName,
    nav,
    bell,
    orgSwitcher,
    userMenu,
    children,
}: AppFrameProps) {
    const t = useTranslations('nav')
    const [opened, setOpened] = useState(false)
    // The drawer is the narrow layout's nav: from `md` up the sidebar is, so an open drawer closes there, and stays
    // closed when the window narrows again (React's pattern for adjusting state when a value it reads changes).
    const wide = useMatches({ base: false, md: true })
    if (wide && opened) setOpened(false)
    const drawerOpen = opened && !wide
    return (
        <>
            <AppHeader
                appName={appName}
                {...(homeHref === undefined ? {} : { homeHref })}
                {...(onHome === undefined ? {} : { onHome })}
                tenantName={tenantName}
                nav={
                    <Burger
                        opened={drawerOpen}
                        onClick={() => setOpened(!drawerOpen)}
                        hiddenFrom="md"
                        size="sm"
                        aria-label={t('menu')}
                        aria-expanded={drawerOpen}
                        data-testid="app-menu-burger"
                    />
                }
                bell={bell}
                controls={
                    <>
                        {orgSwitcher}
                        {userMenu}
                    </>
                }
            />
            <Box style={{ display: 'flex', alignItems: 'stretch' }}>
                <Stack
                    component="nav"
                    aria-label={t('label')}
                    visibleFrom="md"
                    w={200}
                    p="xs"
                    gap={4}
                    style={{ flexShrink: 0, borderInlineEnd: '1px solid var(--mantine-color-gray-3)' }}
                    data-testid="app-sidebar"
                >
                    {nav}
                </Stack>
                <Box style={{ flex: 1, minWidth: 0 }}>{children}</Box>
            </Box>
            {/*
              Built from its parts, not `Drawer`'s own header: that header is a `header` element, which would be a second
              banner beside `AppHeader`'s.
            */}
            <Drawer.Root opened={drawerOpen} onClose={() => setOpened(false)} size={260}>
                <Drawer.Overlay />
                <Drawer.Content>
                    <Group justify="space-between" p="md">
                        <Drawer.Title>{t('label')}</Drawer.Title>
                        <Drawer.CloseButton aria-label={t('close')} />
                    </Group>
                    <Drawer.Body>
                        {/* Choosing a page closes the drawer. */}
                        <Stack
                            component="nav"
                            aria-label={t('label')}
                            gap={4}
                            onClick={() => setOpened(false)}
                            data-testid="app-drawer-nav"
                        >
                            {nav}
                        </Stack>
                    </Drawer.Body>
                </Drawer.Content>
            </Drawer.Root>
        </>
    )
}
