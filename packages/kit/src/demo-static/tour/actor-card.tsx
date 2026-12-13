'use client'

import { Box, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type ReactNode, useEffect, useRef } from 'react'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import { OutsideFrame } from './outside-frame'
import { colorAlpha, tourToken } from './tokens'
import { type OutsideView, STAGE_Z, StageJob, TourDialog } from './tour-stage'

/** A job that has ended: what a card with a job waits for. */
const ENDED = new Set(['completed', 'failed'])

/**
 * Whether the actor's piece of work is done (safeinsights/sssb#624): its job has ended, or, for a card with no job, its
 * work ends on the entry that says it found nothing more to do (the engine's `actorWork` keeps that one last).
 */
export function actorDone(entries: readonly ActorLogEntry[], job: WorldJobLike | null): boolean {
    if (job) return ENDED.has(job.status)
    return entries.at(-1)?.idle === true
}

/**
 * The actor card (`showActor`): one of the app's Simulator actors at work, one piece of its work as its log tells it
 * (the engine picks the entries) and, with a job, the job it works. It carries `data-done="true"` once that work is done
 * (`actorDone`), which a script waits on with an `expect`. `actions` is the stage's Continue button, which the overlay
 * builds for every card. The log is something outside the product (an external system at work), so it wears the
 * outside frame (./outside-frame.tsx; `outside` null drops it); the job under it is the app's own background work, so it
 * stays outside the frame.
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
    const done = actorDone(entries, job)
    // `data-done` goes on the dialog itself (`tour-stage-actor`), which `TourDialog` draws: it is set from inside it.
    const anchorRef = useRef<HTMLDivElement | null>(null)
    useEffect(() => {
        const dialog = anchorRef.current?.closest('[data-testid="tour-stage-actor"]')
        if (!dialog) return
        if (done) dialog.setAttribute('data-done', 'true')
        else dialog.removeAttribute('data-done')
    }, [done])
    return (
        <TourDialog testId="tour-stage-actor" heading={title} zIndex={STAGE_Z} onEscape={onEscape} actions={actions}>
            <Box ref={anchorRef} hidden />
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
