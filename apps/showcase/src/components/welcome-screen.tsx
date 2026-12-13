'use client'

import { Anchor, Badge, Button, Card, Container, Group, Stack, Text, TextInput, Title } from '@mantine/core'
import { useForm } from '@mantine/form'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { normalizeDisplayName } from '@sssb/kit/core/greeting'
import { startTour, useCanStartTour } from '@sssb/kit/demo-static/tour/start-tour'

/** The tour the welcome screen offers: the desk's whole story. */
const WELCOME_TOUR = 'ticket-end-to-end'

/** Router-agnostic screen: no Next imports, usable from app routes, Ladle, and the static demo shell. */
export function WelcomeScreen({ dashboardHref }: { dashboardHref?: string }) {
    const t = useTranslations('welcome')
    const [greeted, setGreeted] = useState<string | null>(null)
    // Only where a simulated host's tour engine is mounted (the static demo, the server's Simulator); never in a real
    // deployment, where nothing could run it.
    const canTour = useCanStartTour(WELCOME_TOUR)
    const form = useForm({
        initialValues: { name: '' },
        validate: {
            name: (value) => (value.trim() ? null : t('nameRequired')),
        },
    })

    return (
        <Container component="main" size="sm" py="xl">
            <Stack gap="lg">
                <Group justify="space-between" align="center">
                    <Title order={1}>{t('title')}</Title>
                    {/* variant="default" keeps WCAG AA contrast regardless of tenant primary color */}
                    <Badge variant="default">{t('badge')}</Badge>
                </Group>
                <Text c="gray.7">{t('subtitle')}</Text>
                {canTour ? (
                    <Group>
                        <Button variant="light" data-testid="welcome-take-tour" onClick={() => startTour(WELCOME_TOUR)}>
                            {t('takeTour')}
                        </Button>
                    </Group>
                ) : null}
                <Card withBorder padding="lg" radius="md">
                    <form onSubmit={form.onSubmit(({ name }) => setGreeted(normalizeDisplayName(name)))}>
                        <Stack>
                            <TextInput
                                label={t('nameLabel')}
                                placeholder={t('namePlaceholder')}
                                {...form.getInputProps('name')}
                            />
                            <Button type="submit">{t('greetButton')}</Button>
                            {greeted ? <Text data-testid="greeting">{t('greeting', { name: greeted })}</Text> : null}
                        </Stack>
                    </form>
                </Card>
                {dashboardHref ? (
                    <Anchor href={dashboardHref} data-testid="dashboard-link">
                        {t('dashboardLink')}
                    </Anchor>
                ) : null}
            </Stack>
        </Container>
    )
}
