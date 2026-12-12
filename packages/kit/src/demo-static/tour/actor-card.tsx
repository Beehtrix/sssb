'use client'

import { Box, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import { STAGE_Z, StageJob, TourDialog } from './tour-stage'

/**
 * The actor card (`showActor`): one of the app's Simulator actors at work, its log as it writes it and, with a job,
 * the job it works. Moved out of ./tour-stage.tsx as it was; `actions` is the stage's Continue button, which the
 * overlay builds for every card.
 */
export function TourActorCard({
    title,
    entries,
    job,
    actions,
    onEscape,
}: {
    title: ReactNode
    entries: ActorLogEntry[]
    job: WorldJobLike | null
    actions: ReactNode
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    return (
        <TourDialog testId="tour-stage-actor" heading={title} zIndex={STAGE_Z} onEscape={onEscape} actions={actions}>
            <Text size="xs" fw={700} c="gray.4" tt="uppercase" style={{ letterSpacing: 0.4 }}>
                {t('tourActorLog')}
            </Text>
            {/* One live region from the start, so the first entry is announced as it arrives. */}
            <Box aria-live="polite">
                {entries.length === 0 ? (
                    <Text size="sm" c="gray.5" data-testid="tour-stage-actor-waiting">
                        {t('tourActorWaiting')}
                    </Text>
                ) : (
                    <Stack gap={2} style={{ maxHeight: 200, overflowY: 'auto' }}>
                        {entries.map((entry, index) => (
                            <Text
                                // Entries only ever append, so the index is a stable key.
                                key={`${entry.at}-${index}`}
                                size="xs"
                                c="gray.2"
                                data-testid="tour-stage-actor-entry"
                                style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', padding: '4px 0' }}
                            >
                                {entry.note ?? entry.line}
                            </Text>
                        ))}
                    </Stack>
                )}
            </Box>
            {job ? (
                <Stack gap={6}>
                    <Text size="xs" fw={700} c="gray.4" tt="uppercase" style={{ letterSpacing: 0.4 }}>
                        {t('tourActorJob')}
                    </Text>
                    <StageJob job={job} />
                </Stack>
            ) : null}
        </TourDialog>
    )
}
