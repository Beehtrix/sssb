'use client'

import { Box, Button, Group, Stack, Text, UnstyledButton } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { TourSpeedControl } from '../../components/simulator/tours-app'
import type { TourMiss } from './contracts'
import { cancellable, CURSOR_ID, CURSOR_RING_ID } from './driver'
import { motionMs, type TourSpeed, tourPace } from './pace'
import { TourActorCard } from './actor-card'
import { TourEmailCard } from './email-card'
import { SpotlightScrim } from './spotlight'
import { colorAlpha, tourToken } from './tokens'
import {
    type CastStageView,
    PROMPT_Z,
    StageBackdrop,
    StageCardContext,
    type StageCardRole,
    type StageCardView,
    type StageKind,
    STAGE_Z,
    stopPress,
    stopPressKeepFocus,
    TOUR_CONTROL_ATTR,
    TourCastStage,
    TourDialog,
    TourIntroCard,
    type TourIntroView,
    TourJobCard,
    TourShield,
    useMediaMatch,
    usePrefersReducedMotion,
} from './tour-stage'

/**
 * Everything a running tour puts ON TOP of the app: the ghost cursor the driver moves, the vignette
 * backdrop a spotlight dims the page with, the shield that keeps a viewer's clicks off the app (./tour-stage.tsx) and
 * the prompt it raises, the opening page, the cast switcher and the stage cards, the narration bar, and the end-of-run
 * report.
 *
 * Deliberately one component: all of them are the same overlay layer, they share a z-index budget, and a
 * host should mount ONE node beside the Simulator panel rather than remember each.
 *
 * Z-INDEX BUDGET (the panel's pill sits at 1000): the spotlight's dim and halo 1100 (./spotlight.tsx: the target is
 * never lifted, the dim has a hole where it is), shield 1190, bar 1200, guard prompt 1250, cursor 1300. The cursor stays
 * above the bar so it can visibly travel over it.
 *
 * THE BAR ALONE MOVES A TOUR (safeinsights/sssb#664): no stage card has a button. The bar's Next says what comes next
 * (`nextLabel`), held at the width of the tour's longest label so Back never moves; it takes the focus when a card
 * comes up (unless the focus is on another of the bar's controls), and is described by that card's heading and text. A stray press on a card asks (./tour-stage.tsx,
 * `StageCardContext`), and Esc on the bar asks while a card is up. The guard's prompt is the one modal.
 *
 * THE CARDS FADE (safeinsights/sssb#632, #674): the cast switcher, the opening page, a stage card and the guard's prompt
 * fade in and out (`cardFadeInMs`, `cardFadeOutMs` in ./pace.ts), kept on screen (inert) while they go (`Presence`).
 * ONE BACKDROP dims the page behind them all (`StageBackdrop`, ./tour-stage.tsx), coloured by the kind of card on top
 * (#678), and held from one card to the next while the engine says one is coming (`stageHold`), so the page never comes
 * back up between two cards in a row; with no card to come it fades out. Under the guard's prompt it rises over the card
 * and the bar and takes the prompt's colour, so the page is dimmed once, never twice.
 *
 * THE FOOT CLEARANCE (safeinsights/sssb#634): while a tour runs, the bar's measured height is published on `:root` as
 * `--sssb-tour-clearance`, and removed when it ends, so an app's own sticky footer can sit above the bar
 * (`bottom: var(--sssb-tour-clearance, 0px)`).
 *
 * THE BAR HAS ONE HEIGHT (safeinsights/sssb#626), `--sssb-tour-bar-height` (./tokens.ts), whatever the step says (on a
 * screen narrower than 720px it takes two rows, the narration's and the buttons', and grows to hold them): the buttons
 * never move under a longer narration (it scrolls inside the bar) or a hint (it sits in a strip above the
 * bar, never in it), and the page keeps that much clear under it. The colours that make up its look are tokens (#625).
 */

/** A miss as the engine keeps it: the step it happened on (0-based), where it knows it. */
type ListedMiss = TourMiss & { step?: number }

/**
 * Every miss in one line each, `step 6: spotlight [data-testid="row"] (covered)` (safeinsights/sssb#767): an attribute
 * beside the count, so a spec whose count check fails can name the step and the action without "Show tour problems",
 * which a viewer's run leaves off. Inert: no viewer sees an attribute, and no assistive technology reads it.
 */
function missList(misses: readonly ListedMiss[]): string {
    return misses
        .map((miss) => `${miss.step === undefined ? '' : `step ${miss.step + 1}: `}${miss.action} ${miss.target}`)
        .join('\n')
}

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
    /**
     * What Next says (safeinsights/sssb#664): the engine's Start, a step's own label, Finish, or Next (and Next while the
     * tour is derailed). Without it, Next, or Finish on the last step.
     */
    nextLabel?: string | undefined
    /** Every label Next can say in this tour: Next is held at the width of the longest, so the buttons never move. */
    nextLabels?: readonly string[] | undefined
    /** Whether a spotlight is asked for and its target exists (the light itself, and its motion, is ./spotlight.tsx's). */
    spotlit: boolean
    /** The running tour's id: the bar carries it as `data-tour-id` (safeinsights/sssb#1133), for an app's specs and styles. */
    tourId?: string | undefined
    /** Targets the CURRENT step has asked for and not found. The bar always counts them (`data-step-misses`, which the
     *  CI walkthrough reads) and names them in `data-miss-list` (`missList`); it shows them in its strip only while
     *  `showProblems` is on. */
    misses: ListedMiss[]
    /**
     * The step has settled (safeinsights/sssb#920): its entry is over, its light has a verdict and a switch scene is up,
     * so its misses are all in. The bar says so as `data-step-settled`, the step's number (1-based), absent otherwise:
     * a walk waits for it before it reads `data-step-misses`, which is 0 when a step arrives and stays 0 until a miss.
     */
    settled?: boolean
    /** Name the misses to the viewer: the bar's strip, and the report's list. Off, the viewer sees none of it. */
    showProblems: boolean
    /** The viewer navigated away from the tour's storyline under their own steam. */
    derailed: boolean
    /** Set when the run ends (finished or exited) — the strip CI reads to decide whether the tour is
     *  still true. Cleared by the viewer. */
    report: { steps: number; misses: ListedMiss[] } | null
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
    /**
     * What raised the prompt (safeinsights/sssb#665): a stray click or Esc (the default), or the browser's own Back,
     * Forward or address bar, whose copy names them and points to the bar's Back and Next.
     */
    guardReason?: 'click' | 'browser'
    onGuardContinue: () => void
    onGuardLeave: () => void
    /** The viewer's speed (Slow, Normal, Fast), here as well as on the Tours tab: the shield covers the panel while a tour
     *  runs. */
    speed: TourSpeed
    onSpeedChange: (value: TourSpeed) => void
    /** The cast switcher, while a `switchTo` is on stage: its tiles, the pick, and a switch scene's reason. */
    cast: CastStageView | null
    /** The tour's opening page, while it is up. */
    intro: TourIntroView | null
    /** A show action's card (`showEmail`, `showJob`, `showActor`), while it is on stage. */
    card: StageCardView | null
    /** Esc on a stage card or on the bar while one is up, and a stray press on a card: the guard's prompt. */
    onStageEscape: () => void
    /**
     * The engine's word that a card of this kind comes next, with nothing else on stage before it (safeinsights/sssb#674):
     * the backdrop that is up stays up for it. It never brings one up by itself.
     */
    stageHold?: Exclude<StageKind, 'dialog'> | null
    /** The bar's Simulator button, for a tour that hides the pill: opens or closes the panel. */
    onToggleSimulator?: (() => void) | undefined
    /** Back is replaying the tour to an earlier step (safeinsights/sssb#614): the "Going back…" veil covers the page. */
    replaying?: boolean
    /**
     * The tour is moving the page (safeinsights/sssb#711): a step's wait for its light, its script, Next's advance, or a
     * replay. The bar carries `data-driving` meanwhile, so an app's specs can wait for the tour to come to rest.
     */
    driving?: boolean
    /** A start is building the tour's world, before its first step (safeinsights/sssb#580): the bar says so, with Exit. */
    preparing?: boolean
    /** The bar's Exit while preparing: the start is abandoned. */
    onCancelStart?: () => void
    /** A tour ended because the page reloaded on a host whose world does not outlive it (safeinsights/sssb#619). */
    reloadNotice?: boolean
    onDismissReloadNotice?: () => void
}

/**
 * The veil a replay runs under (safeinsights/sssb#614): over the app, the shield and the stage, under the bar and the
 * guard's prompt, so the viewer sees "Going back…" rather than the tour racing through its steps again. A tour control
 * (`data-tour-control`), so a press on it is no stray click, and the tour's own checks never take it for a cover.
 */
const VEIL_Z = 1195

/**
 * A show action's card, on the shield's layer like the cast switcher: the email, job or actor card, with no button
 * (the bar's Next moves on, safeinsights/sssb#664) and Esc as the guard's prompt.
 */
function TourStageCard({ card, onEscape }: { card: StageCardView; onEscape: () => void }) {
    // The whole view, so a card can show every string the engine resolved for it.
    if (card.variant === 'email') return <TourEmailCard {...card} onEscape={onEscape} />
    if (card.variant === 'job') return <TourJobCard job={card.job} onEscape={onEscape} />
    return <TourActorCard {...card} onEscape={onEscape} />
}

/** Whether the focus is nowhere a viewer can see or use: on the page itself, or in something fading out (inert). */
function focusLost(): boolean {
    const focused = document.activeElement
    return focused === null || focused === document.body || focused.closest('[inert]') !== null
}

/** Which stage card is up, as a key that changes when another one comes up: the cast scene's pick, a card's row. */
function stageKey(intro: TourIntroView | null, cast: CastStageView | null, card: StageCardView | null): string | null {
    // The one on top: a card is drawn after the opening page, which is drawn after the cast switcher.
    if (card)
        return `card:${card.variant}:${card.variant === 'email' ? card.email.id : card.variant === 'job' ? card.job.id : ''}`
    if (intro) return 'intro'
    if (cast) return `cast:${cast.target}`
    return null
}

/** The narrowest viewport the bar has room for its speed control in, beside its buttons. */
const SPEED_ON_BAR = '(min-width: 480px)'

/**
 * The narrowest viewport the bar fits its narration beside its buttons in; below it the narration takes a row of its own
 * above them, and the bar grows to hold both (its published clearance follows).
 */
const ONE_ROW_BAR = '(min-width: 720px)'

/** What a reader is told without being moved there: in the page, out of sight. */
const visuallyHidden = {
    position: 'absolute',
    width: 1,
    height: 1,
    margin: -1,
    padding: 0,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
    border: 0,
} as const

/**
 * The ghost cursor's drawing. The driver puts the cursor box's origin on the point it presses; the arrow's tip (the first
 * point of its path, in a 24-unit box) and the ring's middle are on that origin. The ring's two edges are literals, like
 * the arrow's own fill and stroke, and not a token: one edge colour fails on a button of its own colour, and two always
 * leave one with at least 4 to 1 against any ground (the worst case, a mid-tone of relative luminance 0.21, is 4.0; the test
 * holds the 3 to 1 that WCAG 1.4.11 asks of a control's edge).
 */
const CURSOR_SIZE = 33
const CURSOR_TIP = { x: 5, y: 3 } as const
const RING_SIZE = 50
/** The ring's outer edge, and the arrow's outline. */
export const RING_EDGE_OUTER = '#fff'
/** The ring's inner edge, and the arrow's fill. */
export const RING_EDGE_INNER = '#14232f'

/** The custom property the bar's height is published as while a tour runs. */
export const CLEARANCE_PROPERTY = '--sssb-tour-clearance'

/**
 * Keep what `value` shows on screen while it fades out, and fade it in when it comes, over the card's fade
 * (`cardFadeInMs`, `cardFadeOutMs`): a card (or the prompt) is a `TourDialog`, whose layer is the one element under this
 * wrapper, so the fade is that layer's opacity, and the stage backdrop is one too. A card has no entrance besides the
 * fade (safeinsights/sssb#749): the backdrop held under it is the motion between cards. While it goes the copy is inert:
 * no focus, no press, nothing for a reader. A new value while one goes replaces it at once. Where the fade would not be
 * seen (reduced motion, Fast), it goes at once.
 */
export function Presence<T>({ value, children }: { value: T | null; children: (value: T) => ReactNode }) {
    // The last value shown, and whether it is on its way out.
    const [last, setLast] = useState<T | null>(value)
    const [leaving, setLeaving] = useState(false)
    // Adjusting state to a prop during render (React's documented pattern): the same instance stays mounted as it goes,
    // so the dialog neither re-enters nor hands its focus back early.
    if (value !== null && (value !== last || leaving)) {
        setLast(value)
        setLeaving(false)
    } else if (value === null && last !== null && !leaving) {
        if (motionMs(tourPace().cardFadeOutMs) > 0) setLeaving(true)
        else setLast(null)
    }
    const wrapRef = useRef<HTMLDivElement | null>(null)
    const keepFocusRef = useRef<HTMLElement | null>(null)
    const shown = value ?? (leaving ? last : null)
    const present = shown !== null

    // After the going dialog's own unmount (a passive cleanup, which runs before this passive effect), give the focus back
    // to the dialog that held it.
    useEffect(() => {
        const keep = keepFocusRef.current
        keepFocusRef.current = null
        if (!present && keep?.isConnected && document.activeElement !== keep) keep.focus({ preventScroll: true })
    }, [present])

    // In: the backdrop from clear, as it mounts and before it paints.
    useLayoutEffect(() => {
        if (!present) return
        const ms = motionMs(tourPace().cardFadeInMs)
        const backdrop = wrapRef.current?.firstElementChild
        if (ms > 0)
            cancellable(backdrop?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'ease-out' }))
    }, [present])

    // Back before it went (a value came while it faded): it was inert, which sent the focus to the page, and the dialog's
    // own focus is taken only as it mounts. Give it back, unless the viewer has put the focus somewhere since.
    const wasLeavingRef = useRef(false)
    useEffect(() => {
        const was = wasLeavingRef.current
        wasLeavingRef.current = leaving
        if (!was || leaving || !present) return
        // Only a modal's: a stage card leaves the focus to the bar (safeinsights/sssb#664), whose Next the overlay gives
        // it. A modal takes it from wherever it is outside (the overlay gave it to Next as the modal faded), or the
        // viewer's keys would act behind it.
        const wrap = wrapRef.current
        const modal = '[role="dialog"][aria-modal="true"]'
        const focused = document.activeElement
        if (!wrap?.querySelector(modal) || (focused && wrap.contains(focused))) return
        // The dialog's own first choice (its `data-autofocus` button), else the dialog itself.
        const target =
            wrap?.querySelector<HTMLElement>(`${modal} [data-autofocus]`) ?? wrap?.querySelector<HTMLElement>(modal)
        target?.focus({ preventScroll: true })
    }, [leaving, present])

    // Out: to clear, then gone. A value that comes back meanwhile cancels it.
    useEffect(() => {
        if (!leaving) return
        const ms = motionMs(tourPace().cardFadeOutMs)
        const backdrop = wrapRef.current?.firstElementChild
        const fade = cancellable(
            backdrop?.animate?.([{ opacity: 1 }, { opacity: 0 }], {
                duration: ms,
                easing: 'ease-in',
                fill: 'forwards',
            }),
        )
        const done = setTimeout(() => {
            // Another tour dialog that opened while this one went holds the focus now: the going dialog hands focus back to
            // where it was before it opened as it unmounts, and must not take it from the one that is up.
            const focused = document.activeElement
            keepFocusRef.current =
                focused instanceof HTMLElement &&
                !wrapRef.current?.contains(focused) &&
                focused.closest('[role="dialog"]') !== null
                    ? focused
                    : null
            setLeaving(false)
            setLast(null)
        }, ms)
        return () => {
            clearTimeout(done)
            fade?.cancel()
        }
    }, [leaving])

    if (shown === null) return null
    return (
        <div ref={wrapRef} style={{ display: 'contents' }} inert={leaving} data-leaving={leaving ? 'true' : undefined}>
            {children(shown)}
        </div>
    )
}

/**
 * Publish the bar's height as `--sssb-tour-clearance` on `:root` while `bar` is mounted, following it as it changes, and
 * take it away after.
 */
function usePublishedClearance(bar: { current: HTMLElement | null }, active: boolean) {
    useEffect(() => {
        const node = bar.current
        if (!active || !node) return
        const root = document.documentElement
        const publish = () => root.style.setProperty(CLEARANCE_PROPERTY, `${node.getBoundingClientRect().height}px`)
        publish()
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(publish) : null
        observer?.observe(node)
        window.addEventListener('resize', publish)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', publish)
            root.style.removeProperty(CLEARANCE_PROPERTY)
        }
    }, [bar, active])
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

/** The bar: one height (on a wide screen; `stackedBarStyle` below it). */
const barStyle = { ...barBase, height: tourToken('bar-height') } as const
/** On a narrow screen: two rows, the narration's and the buttons', so the bar is as tall as they need. */
const stackedBarStyle = { ...barBase, minHeight: tourToken('bar-height') } as const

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
    nextLabel,
    nextLabels,
    spotlit,
    tourId,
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
    guardReason = 'click',
    onGuardContinue,
    onGuardLeave,
    speed,
    onSpeedChange,
    cast,
    intro,
    card,
    onStageEscape,
    stageHold = null,
    onToggleSimulator,
    replaying = false,
    driving = false,
    settled = false,
    preparing = false,
    onCancelStart,
    reloadNotice = false,
    onDismissReloadNotice,
}: TourOverlayProps) {
    const t = useTranslations('simulator')
    const barRef = useRef<HTMLDivElement | null>(null)
    const guardBodyId = useId()
    // A derail, and a recovery, can take away the control the focus was on (the prompt a derail closes, "Back to the
    // tour" once pressed): the focus then falls to the page. Give it the bar's way on instead, the button now there.
    const wasDerailed = useRef(derailed)
    useEffect(() => {
        const before = wasDerailed.current
        wasDerailed.current = derailed
        if (before === derailed || !active || !focusLost()) return
        barRef.current
            ?.querySelector<HTMLElement>(`[data-testid="${derailed ? 'tour-resume' : 'tour-next'}"]`)
            ?.focus({ preventScroll: true })
    }, [derailed, active])
    usePublishedClearance(barRef, active)
    // Not on a phone-sized screen, where the speed control would push Next off the bar (the Tours tab keeps it, for a
    // choice made before the tour starts).
    const speedOnBar = useMediaMatch(SPEED_ON_BAR)
    const oneRow = useMediaMatch(ONE_ROW_BAR)
    // The report's Dismiss takes the focus when a tour ends with nothing else holding it.
    const dismissRef = useRef<HTMLButtonElement | null>(null)
    const reported = report !== null
    // Nothing else holds it when it is on the page or in something fading out: "Leave the tour" pressed by keyboard is
    // still the focused element, inert, while the prompt fades at Slow and Normal.
    useEffect(() => {
        if (reported && focusLost()) dismissRef.current?.focus({ preventScroll: true })
    }, [reported])
    const reducedMotion = usePrefersReducedMotion()
    const preparingBarRef = useRef<HTMLDivElement | null>(null)
    usePublishedClearance(preparingBarRef, preparing && !active)

    // The stage cards' part (./tour-stage.tsx, `StageCardContext`): each kind its own ids, so a card fading out and the
    // next coming up never share one.
    const stageId = useId()
    const upKey = active ? stageKey(intro, cast, card) : null
    // Where the story is, for a card's press that asks late (`StageCardRole.story`): each Next the bar or a card takes
    // counts, and so do the step and the card.
    const [nexts, setNexts] = useState(0)
    const pressNext = () => {
        setNexts((count) => count + 1)
        onNext()
    }
    const stageRole = (kind: string): StageCardRole => ({
        headingId: `${stageId}${kind}-heading`,
        bodyId: `${stageId}${kind}-body`,
        onAsk: onStageEscape,
        // Enter on a card is Next, and moves nothing while an advance runs or the prompt is up, as Next itself does not.
        onNext: () => {
            if (!advancing && !guardPrompt) pressNext()
        },
        story: `${upKey}|${stepIndex}|${nexts}`,
        busy: advancing || guardPrompt,
    })
    const upKind = upKey?.split(':')[0] ?? null
    const upRole = upKind === null ? null : stageRole(upKind)

    // The one backdrop's kind (safeinsights/sssb#674, #678): the prompt's while it is up, else the card's on top, else, while
    // a backdrop is already up and the engine holds the stage for a card to come, that card's. None otherwise: it fades.
    const prompting = (active || preparing) && guardPrompt
    const onTop: StageKind | null = prompting
        ? 'dialog'
        : !active
          ? null
          : card
            ? 'card'
            : intro || cast
              ? 'scene'
              : null
    const [backdrop, setBackdrop] = useState<StageKind | null>(onTop)
    // A hold keeps a card's or a scene's backdrop; the prompt's is not one a hold may take over, since no card was under it.
    const wantBackdrop = onTop ?? (active && (backdrop === 'scene' || backdrop === 'card') ? stageHold : null)
    if (wantBackdrop !== backdrop) setBackdrop(wantBackdrop)

    // The focus is the bar's while a stage card is up (safeinsights/sssb#664): Next takes it when a card comes up, and
    // again when it fell to the page meanwhile (Next was busy) or is left in the prompt as it fades (inert) after a press
    // on the card took it to the page. The prompt holds its own while it is up.
    const nextRef = useRef<HTMLButtonElement | null>(null)
    // The bar's control the viewer was on (`onFocus` on the bar), kept while the focus goes nowhere the viewer can use: a
    // button its press disabled (Next while it advances, Back while it replays) lets go of it, and the ghost's typing takes
    // it into the app under the shield, then drops it on the page. Given back once the tour is at rest, Back included,
    // so a keyboard user can press Back again; Next if it is gone or still disabled.
    const barFocusRef = useRef<HTMLElement | null>(null)
    const barControl = () => {
        const was = barFocusRef.current
        const usable = was !== null && was.isConnected && !(was instanceof HTMLButtonElement && was.disabled)
        return usable ? was : nextRef.current
    }
    const focusedKey = useRef<string | null>(null)
    useEffect(() => {
        const cameUp = upKey !== focusedKey.current
        focusedKey.current = upKey
        // A replay's cards are not where it ends: the focus is given back once it has.
        if (upKey === null || guardPrompt || replaying) return
        const focused = document.activeElement
        // A control of the bar the viewer is on keeps it: their Enter there must not become Next.
        if (focused && barRef.current?.contains(focused)) return
        if (!cameUp && !focusLost()) return
        ;(focusLost() ? barControl() : nextRef.current)?.focus({ preventScroll: true })
    }, [upKey, guardPrompt, advancing, replaying])

    useEffect(() => {
        // While a card is up, a focus that falls to the page (a press on a card that is no Tab stop, a field the ghost
        // typed in and let go) goes back to Next, once any press is over: a selection the viewer is dragging is theirs.
        if (upKey === null || guardPrompt) return
        let pressing = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const reclaim = () => {
            clearTimeout(timer)
            timer = setTimeout(() => {
                if (!pressing && focusLost()) nextRef.current?.focus({ preventScroll: true })
            }, 0)
        }
        const down = () => {
            pressing = true
        }
        const up = () => {
            pressing = false
            reclaim()
        }
        // Capture on the document: the shield and the cards stop a press before it bubbles that far. A press can end
        // with no release the page hears (a context menu took it, a drag left, the window lost the focus).
        const ends = ['pointerup', 'pointercancel', 'contextmenu', 'dragend'] as const
        document.addEventListener('focusout', reclaim, true)
        document.addEventListener('pointerdown', down, true)
        for (const kind of ends) document.addEventListener(kind, up, true)
        window.addEventListener('blur', up)
        return () => {
            clearTimeout(timer)
            document.removeEventListener('focusout', reclaim, true)
            document.removeEventListener('pointerdown', down, true)
            for (const kind of ends) document.removeEventListener(kind, up, true)
            window.removeEventListener('blur', up)
        }
    }, [upKey, guardPrompt])

    // With no card up, the same once the tour is at rest (the step's script has let go of the focus it typed with too).
    useEffect(() => {
        if (!active || guardPrompt || driving || replaying) return
        if (!barFocusRef.current || !focusLost()) return
        barControl()?.focus({ preventScroll: true })
    }, [active, guardPrompt, driving, replaying, canBack, stepIndex])

    function onBarKeyDown(event: KeyboardEvent<HTMLElement>) {
        // A held Enter's repeats press nothing: the focus stays on Next after the first press (or comes back to it), and
        // each repeat would click it again, running the tour on step after step.
        if (event.key === 'Enter' && event.repeat) {
            event.preventDefault()
            return
        }
        // Esc on the bar asks, as it does on a card and on the page; a held Esc's repeats do not ask again.
        if (event.key !== 'Escape' || guardPrompt) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) onStageEscape()
    }

    const shownLabel = nextLabel ?? (stepIndex >= total - 1 ? t('tourFinish') : t('tourNext'))
    const sizerLabels = [...new Set([shownLabel, ...(nextLabels ?? [])])]

    return (
        <>
            {/* The light: one dim with a hole, mounted for the whole tour and hidden while nothing is lit, so it can fade
                and glide between steps. Pointer-events off: it dims, it never intercepts. */}
            {active ? <SpotlightScrim lit={spotlit} /> : null}

            {/* The ghost cursor. Positioned only by the driver (transform), so React never re-renders
                on movement; the transition is what makes it glide rather than teleport. A replay runs without it: the
                driver then has no cursor to move, and the veil says what is happening. */}
            {active && !replaying ? (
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
                        // Under reduced motion the cursor jumps to each target instead of gliding to it.
                        transition: reducedMotion
                            ? 'opacity .3s'
                            : 'transform .68s cubic-bezier(.3,.75,.3,1), opacity .3s',
                        filter: 'drop-shadow(0 2px 7px rgba(16,30,42,.45))',
                    }}
                >
                    {/* The arrow's tip is drawn at (5, 3) of its 24-unit box, so the svg is shifted that far up and left:
                        the tip, and the ring's middle, are the cursor box's origin, which the driver puts on the point it
                        presses (./driver.ts, `place`). */}
                    <svg
                        width={CURSOR_SIZE}
                        height={CURSOR_SIZE}
                        viewBox="0 0 24 24"
                        style={{
                            position: 'absolute',
                            // Above the ring, which is centred on the tip: the tip stays in view as the ring opens.
                            zIndex: 1,
                            left: (-CURSOR_TIP.x * CURSOR_SIZE) / 24,
                            top: (-CURSOR_TIP.y * CURSOR_SIZE) / 24,
                        }}
                    >
                        <path
                            d={`M${CURSOR_TIP.x} ${CURSOR_TIP.y}l14 8-6.5 1.5L9 19z`}
                            fill={RING_EDGE_INNER}
                            stroke={RING_EDGE_OUTER}
                            strokeWidth="1.6"
                        />
                    </svg>
                    <Box
                        id={CURSOR_RING_ID}
                        style={{
                            position: 'absolute',
                            top: -RING_SIZE / 2,
                            left: -RING_SIZE / 2,
                            width: RING_SIZE,
                            height: RING_SIZE,
                            borderRadius: '50%',
                            border: `3.5px solid ${tourToken('cursor-ring')}`,
                            // The app's colour has an edge on each side, one light and one dark, so the ring shows on a
                            // button of its own colour (one edge always has the contrast the colour lacks).
                            boxShadow: `0 0 0 1.5px ${RING_EDGE_OUTER}, inset 0 0 0 1.5px ${RING_EDGE_INNER}`,
                            background: colorAlpha(tourToken('cursor-ring'), 18),
                            opacity: 0,
                        }}
                    />
                </Box>
            ) : null}

            {/* What a reader is told while Back replays or a start builds: one region that is always there, so what is
                written into it is announced (a status that mounts with its text often is not). */}
            <Box
                aria-live="polite"
                aria-atomic="true"
                data-testid="tour-announce"
                {...{ [TOUR_CONTROL_ATTR]: '' }}
                style={visuallyHidden}
            >
                {active && replaying
                    ? t('tourGoingBack')
                    : active && derailed
                      ? t('tourDerailedHint')
                      : preparing && !active
                        ? t('tourPreparing')
                        : ''}
            </Box>

            {/* The click guard (safeinsights/sssb#520): over the app and the Simulator panel, under the bar. */}
            {shielded ? <TourShield onPoint={onShieldPoint} /> : null}

            {/* The one backdrop, over the shield and under the cards; under the prompt, over the card and the bar. */}
            <Presence value={backdrop}>
                {(kind) => <StageBackdrop kind={kind} zIndex={kind === 'dialog' ? PROMPT_Z - 1 : STAGE_Z} />}
            </Presence>

            {/* The stage (safeinsights/sssb#522): a card on the shield's layer. Esc there is the guard's prompt. */}
            <Presence value={active ? cast : null}>
                {(shown) => (
                    <StageCardContext.Provider value={stageRole('cast')}>
                        <TourCastStage {...shown} onEscape={onStageEscape} />
                    </StageCardContext.Provider>
                )}
            </Presence>
            <Presence value={active ? intro : null}>
                {(shown) => (
                    <StageCardContext.Provider value={stageRole('intro')}>
                        <TourIntroCard {...shown} onEscape={onStageEscape} />
                    </StageCardContext.Provider>
                )}
            </Presence>
            <Presence value={active ? card : null}>
                {(shown) => (
                    <StageCardContext.Provider value={stageRole('card')}>
                        <TourStageCard card={shown} onEscape={onStageEscape} />
                    </StageCardContext.Provider>
                )}
            </Presence>

            {active && replaying ? (
                <Box
                    data-testid="tour-replay-veil"
                    {...{ [TOUR_CONTROL_ATTR]: '' }}
                    onPointerDown={stopPress}
                    onMouseDown={stopPress}
                    onTouchStart={stopPress}
                    style={{
                        position: 'fixed',
                        inset: 0,
                        zIndex: VEIL_Z,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: tourToken('dialog-backdrop'),
                    }}
                >
                    <Text
                        size="sm"
                        fw={700}
                        style={{
                            color: tourToken('dialog-fg'),
                            background: tourToken('dialog-bg'),
                            border: `1px solid ${tourToken('dialog-border')}`,
                            borderRadius: 8,
                            padding: '10px 16px',
                        }}
                    >
                        {t('tourGoingBack')}
                    </Text>
                </Box>
            ) : null}

            <Presence value={(active || preparing) && guardPrompt ? true : null}>
                {() => (
                    <TourDialog
                        testId="tour-guard"
                        heading={t('tourGuardTitle')}
                        describedBy={guardBodyId}
                        zIndex={PROMPT_Z}
                        onEscape={onGuardContinue}
                        actions={
                            <>
                                <Button
                                    size="xs"
                                    variant="default"
                                    data-testid="tour-guard-leave"
                                    onClick={onGuardLeave}
                                >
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
                        <Text
                            id={guardBodyId}
                            size="sm"
                            data-testid="tour-guard-body"
                            data-reason={guardReason}
                            style={{ color: tourToken('dialog-fg') }}
                        >
                            {guardReason === 'browser' ? t('tourGuardBrowserBody') : t('tourGuardBody')}
                        </Text>
                    </TourDialog>
                )}
            </Presence>

            {active ? (
                <Box
                    ref={barRef}
                    component="aside"
                    aria-label={t('tourBarLabel')}
                    data-testid="tour-bar"
                    data-tour-id={tourId}
                    data-step-misses={misses.length}
                    data-miss-list={missList(misses)}
                    data-driving={driving ? 'true' : undefined}
                    data-step-settled={settled && stepIndex >= 0 ? stepIndex + 1 : undefined}
                    {...{ [TOUR_CONTROL_ATTR]: '' }}
                    onPointerDown={stopPress}
                    onMouseDown={stopPressKeepFocus}
                    onTouchStart={stopPress}
                    onKeyDown={onBarKeyDown}
                    onFocus={(event) => {
                        barFocusRef.current = event.target
                    }}
                    onBlur={(event) => {
                        // Gone to another of the tour's controls (a card's log, the prompt), or into the app while the
                        // tour is off its path and the app is the viewer's: not the bar's to take back. The app under
                        // the shield is not the viewer's, so a field the ghost types in keeps it.
                        const to = event.relatedTarget
                        if (!(to instanceof Element) || barRef.current?.contains(to)) return
                        if (derailed || to.closest(`[${TOUR_CONTROL_ATTR}]`)) barFocusRef.current = null
                    }}
                    style={oneRow ? barStyle : stackedBarStyle}
                >
                    {/* What the step says besides its narration, above the bar rather than in it: the bar does not grow for it. */}
                    {derailed || (showProblems && misses.length > 0) ? (
                        <Stack gap={2} data-testid="tour-strip" style={stripStyle}>
                            {derailed ? (
                                <Text size="xs" data-testid="tour-derailed" style={{ color: tourToken('status-warn') }}>
                                    {t('tourDerailedHint')}
                                </Text>
                            ) : null}
                            {showProblems
                                ? misses.map((miss) => (
                                      <Text
                                          key={`${miss.action}:${miss.target}`}
                                          size="xs"
                                          data-testid="tour-miss"
                                          style={{ color: tourToken('status-bad') }}
                                      >
                                          {t('tourMiss', { action: miss.action, target: miss.target })}
                                      </Text>
                                  ))
                                : null}
                        </Stack>
                    ) : null}
                    <Group
                        gap="md"
                        wrap={oneRow ? 'nowrap' : 'wrap'}
                        align="center"
                        style={{ height: oneRow ? '100%' : undefined, rowGap: 6 }}
                    >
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
                        {/* On a narrow screen the narration takes a row of its own, above the buttons. It is a named,
                            focusable region, so a keyboard can scroll what does not fit, and a reader hears each step's. */}
                        <Stack
                            gap={4}
                            tabIndex={0}
                            role="group"
                            aria-label={t('tourNarrationLabel')}
                            style={{
                                flex: oneRow ? 1 : '1 1 100%',
                                order: oneRow ? 0 : -1,
                                minWidth: 0,
                                maxHeight: `calc(${tourToken('bar-height')} - 20px)`,
                                overflowY: 'auto',
                            }}
                        >
                            <Text
                                size="sm"
                                data-testid="tour-narration"
                                aria-live="polite"
                                aria-atomic="true"
                                style={{ color: tourToken('bar-fg') }}
                            >
                                {narration}
                            </Text>
                        </Stack>
                        <Group
                            gap="xs"
                            wrap={oneRow ? 'nowrap' : 'wrap'}
                            justify="flex-end"
                            style={{ flexShrink: oneRow ? 0 : 1, marginLeft: 'auto' }}
                        >
                            {speedOnBar ? (
                                <TourSpeedControl
                                    value={speed}
                                    onChange={onSpeedChange}
                                    testIdPrefix="tour-bar-speed"
                                    fastTestId="tour-bar-fast"
                                    label={t('toursSpeedLabel')}
                                    colors={{
                                        root: tourToken('bar-border'),
                                        indicator: tourToken('bar-bg'),
                                        label: tourToken('bar-fg'),
                                    }}
                                />
                            ) : null}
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
                            {/* Next and, in the same grid cell, every label it can say, out of sight: the cell is as wide
                                as the widest, so the bar's buttons never move as the label changes (safeinsights/sssb#664). */}
                            <Box style={{ display: 'inline-grid', flexShrink: 0 }}>
                                <Box
                                    aria-hidden="true"
                                    inert
                                    data-testid="tour-next-sizer"
                                    style={{ gridArea: '1 / 1', display: 'grid', visibility: 'hidden' }}
                                >
                                    {sizerLabels.map((label) => (
                                        <Button key={label} component="span" size="xs" style={{ gridArea: '1 / 1' }}>
                                            {label}
                                        </Button>
                                    ))}
                                </Box>
                                <Button
                                    ref={nextRef}
                                    size="xs"
                                    data-testid="tour-next"
                                    loading={advancing}
                                    // Behind the prompt it moves nothing: the focus can be left on it there for a moment
                                    // (a prompt raised again as it faded), and Enter would press it.
                                    onClick={() => {
                                        if (!guardPrompt) pressNext()
                                    }}
                                    aria-describedby={upRole ? `${upRole.headingId} ${upRole.bodyId}` : undefined}
                                    style={{ gridArea: '1 / 1' }}
                                >
                                    {shownLabel}
                                </Button>
                            </Box>
                        </Group>
                    </Group>
                </Box>
            ) : null}

            {/* While a start builds the tour's world (safeinsights/sssb#580): the bar says so, and Exit abandons it. */}
            {preparing && !active ? (
                <Box
                    ref={preparingBarRef}
                    component="aside"
                    aria-label={t('tourBarLabel')}
                    data-testid="tour-preparing"
                    {...{ [TOUR_CONTROL_ATTR]: '' }}
                    onPointerDown={stopPress}
                    onMouseDown={stopPress}
                    onTouchStart={stopPress}
                    style={barStyle}
                >
                    <Group gap="md" wrap="nowrap" align="center" style={{ height: '100%' }}>
                        <Text size="sm" style={{ flex: 1, minWidth: 0, color: tourToken('bar-fg') }}>
                            {t('tourPreparing')}
                        </Text>
                        <UnstyledButton
                            data-testid="tour-preparing-exit"
                            onClick={onCancelStart}
                            style={{ fontSize: 12, color: tourToken('bar-muted'), textDecoration: 'underline' }}
                        >
                            {t('tourExit')}
                        </UnstyledButton>
                    </Group>
                </Box>
            ) : null}

            {/* A tour the page's reload ended, on a host whose world starts again on every load (safeinsights/sssb#619). */}
            {reloadNotice && !active && !report ? (
                <Box
                    role="status"
                    data-testid="tour-reload-notice"
                    {...{ [TOUR_CONTROL_ATTR]: '' }}
                    onPointerDown={stopPress}
                    onMouseDown={stopPress}
                    onTouchStart={stopPress}
                    style={reportStyle}
                >
                    <Group gap="md" wrap="nowrap" align="center">
                        <Text size="sm" style={{ flex: 1, minWidth: 0, color: tourToken('bar-fg') }}>
                            {t('tourReloadedNotice')}
                        </Text>
                        <Button
                            size="xs"
                            variant="default"
                            data-testid="tour-reload-notice-dismiss"
                            onClick={onDismissReloadNotice}
                        >
                            {t('tourReportDismiss')}
                        </Button>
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
                    data-miss-list={missList(report.misses)}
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
                                style={{
                                    color: tourToken(
                                        !showProblems || report.misses.length === 0 ? 'status-ok' : 'status-bad',
                                    ),
                                }}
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
                                          data-testid="tour-report-miss"
                                          style={{ color: tourToken('status-bad') }}
                                      >
                                          {t('tourMiss', { action: miss.action, target: miss.target })}
                                      </Text>
                                  ))
                                : null}
                        </Stack>
                        <Button
                            ref={dismissRef}
                            size="xs"
                            variant="default"
                            data-testid="tour-report-dismiss"
                            onClick={onDismissReport}
                        >
                            {t('tourReportDismiss')}
                        </Button>
                    </Group>
                </Box>
            ) : null}
        </>
    )
}
