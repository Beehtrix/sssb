'use client'

import { Button } from '@mantine/core'
import { useTranslations } from 'next-intl'

/** A page the nav leads to, by the same name in both hosts. */
export type NavTarget = 'dashboard' | 'org'

/**
 * Router-agnostic primary nav (SSSB's guide, topic `ui`): links to the dashboard and the team, and nothing around them. The page frame
 * (`src/components/app-frame.tsx`) puts them in its nav landmark and lays them out, a row in the header or a column in
 * a sidebar. Each host gives a page its address through `hrefFor`, a server path from the frame glue and a hash route
 * from the static demo, which is the one line that differs between them.
 */
export function AppNav({ hrefFor }: { hrefFor: (target: NavTarget) => string }) {
    const t = useTranslations('nav')
    return (
        <>
            <Button component="a" href={hrefFor('dashboard')} variant="subtle" size="xs" data-testid="nav-dashboard">
                {t('dashboard')}
            </Button>
            <Button component="a" href={hrefFor('org')} variant="subtle" size="xs" data-testid="nav-org">
                {t('team')}
            </Button>
        </>
    )
}
