'use client'

import { Box, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type ReactNode, useEffect, useId, useRef } from 'react'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import { useFollowEnd } from './follow-end'
import { colorAlpha, tourToken } from './tokens'
import { framePanelStyle, type OutsideView, STAGE_Z, StageJob, TourDialog, TourFrame, useScrolls } from './tour-stage'

/**
 * The log's height, from the card's first moment: the card does not grow as lines arrive (safeinsights/sssb#675). About
 * 200 px, and less on a short screen, where the tour bar's room and the rest of the card come off the screen's height
 * (the rest is 418 px with a job under the log: the log's frame and its panel's heading and label, and the job's own
 * frame; plus the backdrop's 32 px of room, 450 in all: measured at 1280 by 640, 1280 by 720 and 1440 by 900, after
 * safeinsights/sssb#677 drew the card as frames). The 460 is deliberate: 10 px of slack, so a font that renders a little
 * taller does not push the card off a short screen. Past that, the panel scrolls inside its frame.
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

/** Each log entry's key, given the first time a card sees the entry object (`entryKey`). */
const entryKeys = new WeakMap<ActorLogEntry, number>()
let nextEntryKey = 0

/**
 * A key for a log entry that stays with it (safeinsights/sssb#715): a count, given the first time a card sees the entry
 * object, and the same for that object ever after. The engine keeps an actor card's last entries by slicing and filtering
 * the same objects (./use-tours.tsx `heardNext`, `actorWork`), so a row keeps its key, and its node, when the log drops
 * its oldest entry for a new one. Keyed by position instead, every row would remount, and the log's live region might
 * read it all again. A WeakMap, so an entry no card keeps is let go.
 */
function entryKey(entry: ActorLogEntry): number {
    let key = entryKeys.get(entry)
    if (key === undefined) {
        key = nextEntryKey
        nextEntryKey += 1
        entryKeys.set(entry, key)
    }
    return key
}

/**
 * The actor card (`showActor`): one of the app's Simulator actors at work, one piece of its work as its log tells it
 * (the engine picks the entries) and, with a job, the job it works. It carries `data-done="true"` once that work is done
 * (`actorDone`), which a script waits on with an `expect`. It has no button (safeinsights/sssb#664): the tour bar's Next
 * moves on from it. The log is something outside the product (an external system at work), so the card wears the
 * outside frame round it (./outside-frame.tsx, safeinsights/sssb#677), headed by the place, the actor's title unless the
 * action names another; `outside` null gives it the tour's plain frame, headed by its title. The job under the log is the
 * app's own background work, so it sits in a second, plain frame of its own, labelled as the job.
 */
export function TourActorCard({
    title,
    entries,
    job,
    outside,
    onEscape,
}: {
    title: ReactNode
    entries: ActorLogEntry[]
    job: WorldJobLike | null
    outside: OutsideView | null
    /** None: a stage card has no button (safeinsights/sssb#664). The overlay still says so with a `null`. */
    actions?: null
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    const done = actorDone(entries, job)
    const logLabelId = useId()
    const jobLabelId = useId()
    const logRef = useRef<HTMLDivElement | null>(null)
    // The job's panel scrolls on a short screen, as the main one does: a Tab stop while it does, so a keyboard reaches its
    // first lines too.
    const jobPanelRef = useRef<HTMLDivElement | null>(null)
    const jobScrolls = useScrolls(jobPanelRef, job !== null)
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
        <TourDialog
            testId="tour-stage-actor"
            heading={outside ? outside.place : title}
            outside={outside}
            zIndex={STAGE_Z}
            onEscape={onEscape}
            below={
                job ? (
                    <TourFrame label={t('tourActorJob')} labelId={jobLabelId} testId="tour-stage-actor-job-frame">
                        <Box
                            ref={jobPanelRef}
                            data-testid="tour-stage-actor-job-panel"
                            tabIndex={jobScrolls ? 0 : undefined}
                            style={framePanelStyle(false)}
                        >
                            <StageJob job={job} labelledBy={jobLabelId} />
                        </Box>
                    </TourFrame>
                ) : null
            }
        >
            <Box ref={anchorRef} hidden />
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
                    <Text size="sm" data-testid="tour-stage-actor-waiting" style={{ color: tourToken('dialog-muted') }}>
                        {t('tourActorWaiting')}
                    </Text>
                ) : (
                    <Stack gap={2}>
                        {entries.map((entry) => (
                            <Text
                                key={entryKey(entry)}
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
        </TourDialog>
    )
}
