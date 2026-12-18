'use client'

import { Container, Stack, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'

/**
 * The signed-in person's profile page. It holds one card, "Your data" (a copy of their data, erasing themselves), which
 * every app that keeps personal data owes (`@sssb/kit/components/personal-data/your-data-section`); the section is
 * slotted in as a child. Router-agnostic (SSSB's guide, topic `ui`).
 */
export function ProfileScreen({ children }: { children: ReactNode }) {
    const t = useTranslations('profile')
    return (
        <Container component="main" size="sm" py="xl">
            <Stack gap="lg">
                <Title order={1}>{t('title')}</Title>
                {children}
            </Stack>
        </Container>
    )
}
