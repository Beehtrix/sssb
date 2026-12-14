'use client'

import { Container, Stack, Text, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { ScreenLayout } from '@sssb/kit/components/screen-layout'

/** The id of this page's heading, which the screen inside it takes as its `headingId`. */
export const ACCOUNT_HEADING_ID = 'account-heading'

/**
 * The app's own account page, which holds one of SSSB's screens (the security screen) inside its own `main` and under
 * its own heading, the same on both hosts: the server's security page renders it around the screen, and the static demo's
 * `appRoute` around the shell's (`kit.security`). It proves two things the screens' embedding promises:
 *
 * - One landmark and one heading. `ScreenLayout embedded` takes the screen's own `main`, width and vertical padding
 *   away, and the screen is given `headingId={ACCOUNT_HEADING_ID}`, so it renders no `h1` of its own. The page's heading
 *   has `tabIndex={-1}`, since the screen moves focus there where it would move it to its own heading, after a step and
 *   after Done.
 * - It works under a frame and without one: on the server, a session pending a second factor gets this page bare and a
 *   signed-in person inside the app's frame. (In the demo a pending session gets the shell's own bare page, which holds
 *   no app page.)
 */
export function AccountPage({ children }: { children: ReactNode }) {
    const t = useTranslations('account')
    return (
        <ScreenLayout embedded>
            <Container component="main" size="sm" py="xl" data-testid="account-page">
                <Stack gap="lg">
                    <Stack gap="xs">
                        <Title order={1} id={ACCOUNT_HEADING_ID} tabIndex={-1} data-testid="account-heading">
                            {t('title')}
                        </Title>
                        <Text c="gray.7">{t('lead')}</Text>
                    </Stack>
                    {children}
                </Stack>
            </Container>
        </ScreenLayout>
    )
}
