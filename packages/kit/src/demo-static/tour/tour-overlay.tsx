'use client'

import { Box, Button, Group, Stack, Switch, Text, UnstyledButton } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import type { TourMiss } from './contracts'
import { CURSOR_ID, CURSOR_RING_ID } from './driver'
import { TourActorCard } from './actor-card'
import { TourEmailCard } from './email-card'
import { SpotlightScrim } from './spotlight'
import { colorAlpha, tourToken } from './tokens'
import {
    type CastStageView,
    PROMPT_Z,
    type StageCardView,
    stopPress,
    TOUR_CONTROL_ATTR,
    TourCastStage,
    TourDialog,
    TourIntroCard,
    type TourIntroView,
    TourJobCard,
    TourShield,
} from './tour-stage'

/**
 * Everything a running tour puts ON TOP of the app: the ghost cursor the driver moves, the vignette
 * backdrop a spotlight dims the page with, the shield that keeps a viewer's clicks off the app (./tour-stage.tsx) and
 * the prompt it raises, the narration bar, and the end-of-run report.
 *
 * Deliberately one component: all four are the same overlay layer, they share a z-index budget, and a
 * host should mount ONE node beside the Simulator panel rather than remember four.
 *
 * Z-INDEX BUDGET (the panel's pill sits at 1000): backdrop 1100, spotlit target 1150 (set inline by
 * ./spotlight.tsx), shield 1190, bar 1200, guard prompt 1250, cursor 1300. The cursor stays above the bar so it can
 * visibly travel over it.
 *
 * THE BAR HAS ONE HEIGHT (safeinsights/sssb#626), `--sssb-tour-bar-height` (./tokens.ts), whatever the step says:
 * the buttons never move under a longer narration (it scrolls inside the bar) or a hint (it sits in a strip above the
 * bar, never in it), and the page keeps that much clear under it. The colours that make up its look are tokens (#625).
 */

export interface TourOverlayProps {
    /** A tour is running: the bar and the cursor exist. */
    active: boolean
    /** Zero-based index of the step being narrated, and how many there are. */
    stepIndex: number
    total: number
    /** The step's narration, already translated (rich text: the app's catalog may bold a term). */
    narration: ReactNode
    /** An `advance` script is mid-flight — the buttons lock so a double Next cannot skip a beat. */
    advancing: boolean
    /** Whether a spotlight is currently lit (the engine only reports true once its target exists). */
    spotlit: boolean
    /** Targets the CURRENT step has asked for and not found. The bar always counts them (`data-step-misses`, which the
     *  CI walkthrough reads); it names them in its strip only while `showProblems` is on. */
    misses: TourMiss[]
    /** Name the misses to the viewer: the bar's strip, and the report's list. Off, the viewer sees none of it. */
    showProblems: boolean
    /** The viewer navigated away from the tour's storyline under their own steam. */
    derailed: boolean
    /** Set when the run ends (finished or exited) — the strip CI reads to decide whether the tour is
     *  still true. Cleared by the viewer. */
    report: { steps: number; misses: TourMiss[] } | null
    onNext: () => void
    /** Whether there is somewhere to go back to (an earlier step, or the tour's opening page). */
    canBack: boolean
    onBack: () => void
    onExit: () => void
    onResume: () => void
    onDismissReport: () => void
    /** The shield is up: while a tour runs, and while a start builds its world before the first step. */
    shielded: boolean
    /** A viewer's click on the shield, in viewport coordinates: the engine decides whether it is Next or stray. */
    onShieldPoint: (x: number, y: number) => void
    /** The guard's prompt is up ("You're in a guided tour"): Continue closes it, Leave ends the tour. */
    guardPrompt: boolean
    onGuardContinue: () => void
    onGuardLeave: () => void
    /** The Fast switch, here as well as on the Tours tab: the shield covers the panel while a tour runs. */
    fast: boolean
    onFastChange: (value: boolean) => void
    /** The cast switcher, while a `switchTo` is on stage: its tiles, the pick, and a switch scene's reason. A waiting
     *  scene's Continue is `onNext`. */
    cast: CastStageView | null
    /** The tour's opening page, while it is up. Its Start is `onNext`. */
    intro: TourIntroView | null
    /** A show action's card (`showEmail`, `showJob`, `showActor`), while it is on stage. Its Continue is `onNext`. */
    card: StageCardView | null
    /** Esc on a stage card: the guard's prompt, as anywhere else in a tour. */
    onStageEscape: () => void
    /** The bar's Simulator button, for a tour that hides the pill: opens or closes the panel. */
    onToggleSimulator?: (() => void) | undefined
}

/**
 * A show action's card, on the shield's layer like the cast switcher: the email, job or actor card, with the stage's
 * Continue button (the bar's Next) and Esc as the guard's prompt.
 */
function TourStageCard({
    card,
    onContinue,
    continueDisabled,
    onEscape,
}: {
    card: StageCardView
    onContinue: () => void
    continueDisabled: boolean
    onEscape: () => void
}) {
    const t = useTranslations('simulator')
    const actions = (
        <Button
            size="xs"
            data-testid="tour-stage-continue"
            data-autofocus
            disabled={continueDisabled}
            onClick={onContinue}
        >
            {t('tourStageContinue')}
        </Button>
    )
    // The whole view, so a card can show every string the engine resolved for it.
    if (card.variant === 'email') return <TourEmailCard {...card} actions={actions} onEscape={onEscape} />
    if (card.variant === 'job') return <TourJobCard job={card.job} actions={actions} onEscape={onEscape} />
    return <TourActorCard {...card} actions={actions} onEscape={onEscape} />
}

const barBase = {
    position: 'fixed',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1200,
    background: tourToken('bar-bg'),
    color: tourToken('bar-fg'),
    borderTop: `1px solid ${tourToken('bar-border')}`,
    boxShadow: '0 -6px 30px rgba(0,0,0,0.35)',
    padding: '10px 16px',
    boxSizing: 'border-box',
} as const

/** The bar: one height. */
const barStyle = { ...barBase, height: tourToken('bar-height') } as const

/** The report: at least the bar's height, and taller when it lists what was missing. */
const reportStyle = { ...barBase, minHeight: tourToken('bar-height') } as const

/** Above the bar and outside it: what a step says besides its narration (the derail hint, a miss). */
const stripStyle = {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: '100%',
    background: tourToken('bar-bg'),
    borderTop: `1px solid ${tourToken('bar-border')}`,
    padding: '6px 16px',
} as const

export function TourOverlay({
    active,
    stepIndex,
    total,
    narration,
    advancing,
    spotlit,
    misses,
    showProblems,
    derailed,
    report,
    onNext,
    canBack,
    onBack,
    onExit,
    onResume,
    onDismissReport,
    shielded,
    onShieldPoint,
    guardPrompt,
    onGuardContinue,
    onGuardLeave,
    fast,
    onFastChange,
    cast,
    intro,
    card,
    onStageEscape,
    onToggleSimulator,
}: TourOverlayProps) {
    const t = useTranslations('simulator')

    return (
        <>
            {/* The vignette. Pointer-events off: it dims, it never intercepts. The shield above it takes a viewer's
                clicks, and one on the step's advance target counts as Next. */}
            {active && spotlit ? <SpotlightScrim /> : null}

            {/* The ghost cursor. Positioned only by the driver (transform), so React never re-renders
                on movement; the transition is what makes it glide rather than teleport. */}
            {active ? (
                <Box
                    id={CURSOR_ID}
                    aria-hidden
                    style={{
                        position: 'fixed',
                        top: 0,
                        left: 0,
                        zIndex: 1300,
                        opacity: 0,
                        pointerEvents: 'none',
                        transition: 'transform .68s cubic-bezier(.3,.75,.3,1), opacity .3s',
                        filter: 'drop-shadow(0 2px 7px rgba(16,30,42,.45))',
                    }}
                >
                    <svg width="33" height="33" viewBox="0 0 24 24">
                        <path d="M5 3l14 8-6.5 1.5L9 19z" fill="#14232f" stroke="#fff" strokeWidth="1.6" />
                    </svg>
                    <Box
                        id={CURSOR_RING_ID}
                        style={{
                            position: 'absolute',
                            top: -9,
                            left: -9,
                            width: 50,
                            height: 50,
                            borderRadius: '50%',
                            border: `3.5px solid ${tourToken('cursor-ring')}`,
                            background: colorAlpha(tourToken('cursor-ring'), 18),
                            opacity: 0,
                        }}
                    />
                </Box>
            ) : null}

            {/* The click guard (safeinsights/sssb#520): over the app and the Simulator panel, under the bar. */}
            {shielded ? <TourShield onPoint={onShieldPoint} /> : null}

            {/* The stage (safeinsights/sssb#522): a card on the shield's layer. Esc there is the guard's prompt. */}
            {active && cast ? (
                <TourCastStage {...cast} onContinue={onNext} continueDisabled={advancing} onEscape={onStageEscape} />
            ) : null}
            {active && intro ? (
                <TourIntroCard {...intro} onStart={onNext} startDisabled={advancing} onEscape={onStageEscape} />
            ) : null}
            {active && card ? (
                <TourStageCard card={card} onContinue={onNext} continueDisabled={advancing} onEscape={onStageEscape} />
            ) : null}

            {active && guardPrompt ? (
                <TourDialog
                    testId="tour-guard"
                    heading={t('tourGuardTitle')}
                    zIndex={PROMPT_Z}
                    onEscape={onGuardContinue}
                    actions={
                        <>
                            <Button size="xs" variant="default" data-testid="tour-guard-leave" onClick={onGuardLeave}>
                                {t('tourGuardLeave')}
                            </Button>
                            <Button
                                size="xs"
                                data-testid="tour-guard-continue"
                                data-autofocus
                                onClick={onGuardContinue}
                            >
                                {t('tourGuardContinue')}
                            </Button>
                        </>
                    }
                >
                    <Text size="sm" style={{ color: tourToken('dialog-fg') }}>
                        {t('tourGuardBody')}
                    </Text>
                </TourDialog>
            ) : null}

            {active ? (
                <Box
                    component="aside"
                    aria-label={t('tourBarLabel')}
                    data-testid="tour-bar"
                    data-step-misses={misses.length}
                    {...{ [TOUR_CONTROL_ATTR]: '' }}
                    onPointerDown={stopPress}
                    onMouseDown={stopPress}
                    onTouchStart={stopPress}
                    style={barStyle}
                >
                    {/* What the step says besides its narration, above the bar rather than in it: the bar never grows. */}
                    {derailed || (showProblems && misses.length > 0) ? (
                        <Stack gap={2} data-testid="tour-strip" style={stripStyle}>
                            {derailed ? (
                                <Text size="xs" c="yellow.4" data-testid="tour-derailed">
                                    {t('tourDerailedHint')}
                                </Text>
                            ) : null}
                            {showProblems
                                ? misses.map((miss) => (
                                      <Text
                                          key={`${miss.action}:${miss.target}`}
                                          size="xs"
                                          c="red.4"
                                          data-testid="tour-miss"
                                      >
                                          {t('tourMiss', { action: miss.action, target: miss.target })}
                                      </Text>
                                  ))
                                : null}
                        </Stack>
                    ) : null}
                    <Group gap="md" wrap="nowrap" align="center" style={{ height: '100%' }}>
                        <Text
                            size="xs"
                            fw={800}
                            data-testid="tour-progress"
                            data-step={stepIndex + 1}
                            data-total={total}
                            style={{
                                flexShrink: 0,
                                background: tourToken('bar-border'),
                                borderRadius: 8,
                                padding: '4px 8px',
                            }}
                        >
                            {t('tourProgress', { step: stepIndex + 1, total })}
                        </Text>
                        {/* The bar's height is fixed, so a longer narration scrolls inside it: two lines fit, which is as
                            long as narration should be at the narrow end of the layout (panel open on a small laptop). */}
                        <Stack
                            gap={4}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                maxHeight: `calc(${tourToken('bar-height')} - 20px)`,
                                overflowY: 'auto',
                            }}
                        >
                            <Text size="sm" data-testid="tour-narration" style={{ color: tourToken('bar-fg') }}>
                                {narration}
                            </Text>
                        </Stack>
                        <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
                            <Switch
                                size="xs"
                                data-testid="tour-bar-fast"
                                label={t('tourBarFast')}
                                checked={fast}
                                onChange={(event) => onFastChange(event.currentTarget.checked)}
                                styles={{ label: { color: tourToken('bar-fg') } }}
                            />
                            {onToggleSimulator ? (
                                <Button
                                    size="xs"
                                    variant="default"
                                    data-testid="tour-simulator"
                                    onClick={onToggleSimulator}
                                >
                                    {t('tourBarSimulator')}
                                </Button>
                            ) : null}
                            {derailed ? (
                                <Button size="xs" variant="default" data-testid="tour-resume" onClick={onResume}>
                                    {t('tourResume')}
                                </Button>
                            ) : null}
                            <UnstyledButton
                                data-testid="tour-exit"
                                onClick={onExit}
                                style={{ fontSize: 12, color: tourToken('bar-muted'), textDecoration: 'underline' }}
                            >
                                {t('tourExit')}
                            </UnstyledButton>
                            <Button
                                size="xs"
                                variant="default"
                                data-testid="tour-back"
                                disabled={!canBack || advancing}
                                onClick={onBack}
                            >
                                {t('tourBack')}
                            </Button>
                            <Button size="xs" data-testid="tour-next" loading={advancing} onClick={onNext}>
                                {stepIndex >= total - 1 ? t('tourFinish') : t('tourNext')}
                            </Button>
                        </Group>
                    </Group>
                </Box>
            ) : null}

            {/* The run report. It outlives the tour on purpose: a presenter sees "that ran clean", and
                the CI walkthrough asserts data-misses="0" here after clicking the story to its end. */}
            {report ? (
                <Box
                    role="status"
                    data-testid="tour-report"
                    data-misses={report.misses.length}
                    {...{ [TOUR_CONTROL_ATTR]: '' }}
                    onPointerDown={stopPress}
                    onMouseDown={stopPress}
                    onTouchStart={stopPress}
                    style={reportStyle}
                >
                    <Group gap="md" wrap="nowrap" align="center">
                        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
                            {/* Only "finished" for a viewer: what was missing is for the author (`showProblems`) and CI (`data-misses`). */}
                            <Text
                                size="sm"
                                fw={700}
                                c={!showProblems || report.misses.length === 0 ? 'teal.4' : 'red.4'}
                            >
                                {!showProblems
                                    ? t('tourReportFinished', { steps: report.steps })
                                    : report.misses.length === 0
                                      ? t('tourReportClean', { steps: report.steps })
                                      : t('tourReportProblems', {
                                            steps: report.steps,
                                            count: report.misses.length,
                                        })}
                            </Text>
                            {showProblems
                                ? report.misses.map((miss, index) => (
                                      <Text
                                          // The same target can miss on two steps.
                                          key={`${index}:${miss.action}:${miss.target}`}
                                          size="xs"
                                          c="red.4"
                                          data-testid="tour-report-miss"
                                      >
                                          {t('tourMiss', { action: miss.action, target: miss.target })}
                                      </Text>
                                  ))
                                : null}
                        </Stack>
                        <Button size="xs" variant="default" data-testid="tour-report-dismiss" onClick={onDismissReport}>
                            {t('tourReportDismiss')}
                        </Button>
                    </Group>
                </Box>
            ) : null}
        </>
    )
}
