'use client'

import { Box, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type ReactNode, useEffect, useId, useRef } from 'react'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import { useFollowEnd } from './follow-end'
import { OutsideFrame } from './outside-frame'
import { colorAlpha, tourToken } from './tokens'
import { type OutsideView, STAGE_Z, StageJob, TourDialog } from './tour-stage'

/**
 * The log's height, from the card's first moment: the card does not grow as lines arrive (safeinsights/sssb#675). About
 * 200 px, and less on a short screen, where the tour bar's room and the rest of the card come off the screen's height
 * (the rest is about 420 px with a job under the log, plus the card's 32 px of room and 2 of border, 454 in all: measured
 * at 1280 by 720 and 1440 by 900). The 460 is deliberate: 6 px of slack, so a font that renders a little taller does not
 * push the card off a short screen.
 */
const LOG_HEIGHT = 'clamp(96px, calc(100vh - 460px - var(--sssb-tour-clearance, 0px)), 200px)'

/** A job that has ended: what a card with a job waits for. */
const ENDED = new Set(['completed', 'failed'])

/**
 * Whether the actor's piece of work is done (safeinsights/sssb#624): its job has ended, or, for a card with no job, its
 * work ends on the entry that says it found nothing more to do (the engine's `actorWork` keeps that one last).
 */
function actorDone(entries: readonly ActorLogEntry[], job: WorldJobLike | null): boolean {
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
    const logLabelId = useId()
    const jobLabelId = useId()
    const logRef = useRef<HTMLDivElement | null>(null)
    const last = entries.at(-1)
    // The newest line, not the number of them: a long log drops its oldest line as each new one comes.
    useFollowEnd(logRef, last ? `${entries.length}|${last.at}|${last.note ?? last.line}` : '')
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
                    id={logLabelId}
                    size="xs"
                    fw={700}
                    tt="uppercase"
                    style={{ color: tourToken('dialog-muted'), letterSpacing: 0.4 }}
                >
                    {t('tourActorLog')}
                </Text>
                {/* One live region from the start, so the first entry is announced as it arrives. It is a box of its own
                    height whatever it holds, which the viewer can focus and scroll, and which follows its newest line. */}
                <Box
                    ref={logRef}
                    role="log"
                    aria-live="polite"
                    aria-labelledby={logLabelId}
                    tabIndex={0}
                    data-testid="tour-stage-actor-log"
                    // The focus ring sits clear of the text, which has no padding of its own to keep it off the edge.
                    style={{ height: LOG_HEIGHT, overflowY: 'auto', outlineOffset: 2 }}
                >
                    {entries.length === 0 ? (
                        <Text
                            size="sm"
                            data-testid="tour-stage-actor-waiting"
                            style={{ color: tourToken('dialog-muted') }}
                        >
                            {t('tourActorWaiting')}
                        </Text>
                    ) : (
                        <Stack gap={2}>
                            {entries.map((entry, index) => (
                                <Text
                                    // Entries append, and a long log drops its oldest as one comes: the time and the index make the key.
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
                        id={jobLabelId}
                        size="xs"
                        fw={700}
                        tt="uppercase"
                        style={{ color: tourToken('dialog-muted'), letterSpacing: 0.4 }}
                    >
                        {t('tourActorJob')}
                    </Text>
                    <StageJob job={job} labelledBy={jobLabelId} />
                </Stack>
            ) : null}
        </TourDialog>
    )
}
