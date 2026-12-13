'use client'

import { Box, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import { OutsideFrame } from './outside-frame'
import { colorAlpha, tourToken } from './tokens'
import { type OutsideView, STAGE_Z, StageJob, TourDialog } from './tour-stage'

/**
 * The actor card (`showActor`): one of the app's Simulator actors at work, its log as it writes it and, with a job,
 * the job it works. `actions` is the stage's Continue button, which the overlay builds for every card. The log is
 * something outside the product (an external system at work), so it wears the outside frame (./outside-frame.tsx;
 * `outside` null drops it); the job under it is the app's own background work, so it stays outside the frame.
 */
export function TourActorCard({
    title,
    entries,
    job,
    outside,
    actions,
    onEscape,
}: {
    title: ReactNode
    entries: ActorLogEntry[]
    job: WorldJobLike | null
    outside: OutsideView | null
    actions: ReactNode
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    return (
        <TourDialog testId="tour-stage-actor" heading={title} zIndex={STAGE_Z} onEscape={onEscape} actions={actions}>
            <OutsideFrame outside={outside}>
                <Text
                    size="xs"
                    fw={700}
                    tt="uppercase"
                    style={{ color: tourToken('dialog-muted'), letterSpacing: 0.4 }}
                >
                    {t('tourActorLog')}
                </Text>
                {/* One live region from the start, so the first entry is announced as it arrives. */}
                <Box aria-live="polite">
                    {entries.length === 0 ? (
                        <Text
                            size="sm"
                            data-testid="tour-stage-actor-waiting"
                            style={{ color: tourToken('dialog-muted') }}
                        >
                            {t('tourActorWaiting')}
                        </Text>
                    ) : (
                        <Stack gap={2} style={{ maxHeight: 200, overflowY: 'auto' }}>
                            {entries.map((entry, index) => (
                                <Text
                                    // Entries only ever append, so the index is a stable key.
                                    key={`${entry.at}-${index}`}
                                    size="xs"
                                    data-testid="tour-stage-actor-entry"
                                    style={{
                                        color: tourToken('dialog-fg'),
                                        borderBottom: `1px solid ${colorAlpha(tourToken('dialog-fg'), 8)}`,
                                        padding: '4px 0',
                                    }}
                                >
                                    {entry.note ?? entry.line}
                                </Text>
                            ))}
                        </Stack>
                    )}
                </Box>
            </OutsideFrame>
            {job ? (
                <Stack gap={6}>
                    <Text
                        size="xs"
                        fw={700}
                        tt="uppercase"
                        style={{ color: tourToken('dialog-muted'), letterSpacing: 0.4 }}
                    >
                        {t('tourActorJob')}
                    </Text>
                    <StageJob job={job} />
                </Stack>
            ) : null}
        </TourDialog>
    )
}
