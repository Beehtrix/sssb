'use client'

import { tours as appTours } from '@sssb/app-config/tours'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeActorLog } from '../../components/simulator/actor-log-bus'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import type { MailItem } from '../../components/simulator/mail-app'
import type { Person } from '../../components/simulator/people-app'
import type { SimulatorFocus } from '../../components/simulator/simulator-panel'
import type { ToursAppProps } from '../../components/simulator/tours-app'
import type { TourAction, TourDefinition, TourEmailMatch, TourMiss, TourOutside, TourStep } from './contracts'
import {
    cancelScript,
    isDriverPaused,
    setDriverPaused,
    claimDriver,
    hideCursor,
    isDriving,
    pendingStart,
    reclaimDriver,
    releaseDriver,
    requestFastForward,
    runScript,
    type StageBridge,
    type ScriptPhase,
    type StageCardRequest,
    trackStart,
    withinDeadline,
} from './driver'
import { setDriverSpeed } from './pace'
import { registerTourStarter, type TourStarter } from './start-registry'
import { useSpotlight } from './spotlight'
import { barClearance } from './tokens'
import { TourOverlay } from './tour-overlay'
import {
    type CastStageView,
    isAccessKeyChord,
    type OutsideView,
    type StageCardView,
    TOUR_CONTROL_ATTR,
    type TourIntroView,
} from './tour-stage'

/**
 * The tour ENGINE — step state, spotlights, advance-on-Next, the derail guard, and the run report —
 * plus the two things a host needs to mount it: the Simulator tab's props and the overlay node.
 *
 * Hosts are the two places the Simulator panel is composed (the static shell and the server glue), and
 * both wire tours in two lines. The registered tours come from the SEAM (`@sssb/app-config/tours`), read
 * here exactly as SnapshotsApp reads `@sssb/app-config/simulator` flags, so SSSB hosts an app's walkthroughs
 * without learning a word of its vocabulary.
 *
 * A tour SURVIVES A RELOAD. That is not a nicety: on a server host, restoring a snapshot, switching
 * person and flipping a feature flag all reload the page, and a walkthrough that died on its own second
 * step would be useless there. The current tour + step is written to sessionStorage on every step and
 * resumed on mount; ending the tour clears it.
 *
 * ONE ENGINE PER PAGE (safeinsights/sssb#516). The driver and its cursor are the page's, one of each, so only one
 * mounted engine may drive them: the latest to mount. A host remounted mid-tour (a provider keyed by person above
 * `DemoShell`) unmounts the old engine, which then drives nothing more, and mounts a new one, which resumes the step
 * from the resume marker as after a reload. A second engine mounted beside a live one takes the page over and stops
 * the first. Every continuation of an engine's scripts checks that it is still the one driving.
 */

/** How many jobs a host lists at most (the server host's world list, newest first). A read that returns this many
 *  says nothing about a job it leaves out. */
const JOB_LIST_CAP = 50
/** How often the derail guard samples the location (there is no event that covers every router). */
const DERAIL_POLL_MS = 400
/** Fast: a preview crawl, and the speed the CI walkthrough runs a whole tour at. */
const FAST_SPEED = 0.02
const RESUME_KEY = 'app-simulator-tour'
const FAST_KEY = 'app-simulator-tour-fast'
/** The viewer-facing "Show tour problems" switch (#615): off unless an author turned it on. */
const PROBLEMS_KEY = 'app-simulator-tour-problems'
/** How often a job card (`showJob`, `showActor` with a job) reads its job again while it is up. */
const JOB_CARD_POLL_MS = 500
/** How many of an actor's entries its card keeps, as the actor's own shell does. */
const ACTOR_CARD_ENTRIES = 50

function readStoredFast(): boolean {
    try {
        return window.localStorage.getItem(FAST_KEY) === 'true'
    } catch {
        return false
    }
}

function readStoredProblems(): boolean {
    try {
        return window.localStorage.getItem(PROBLEMS_KEY) === 'true'
    } catch {
        return false
    }
}

/** A miss and the step it belongs to: the step whose script or spotlight asked for it, or whose Next ran the advance that did. */
type StepMiss = TourMiss & { step: number }

/**
 * Where a tour stands, kept across a reload: the tour, the step, and the misses so far. A server host reloads on a
 * snapshot restore, a person switch and a flag flip, and a miss recorded before one must still reach the run report.
 */
interface ResumeMarker {
    tourId: string
    idx: number
    misses?: StepMiss[]
    /** Each step's baseline, by step index. */
    baselines?: StageBaselines
    /** The tour's opening page is up (`TourDefinition.intro`): `idx` is 0, and its step has not begun. */
    intro?: boolean
}

/**
 * A step's BASELINE: the top row of each list the stage reads (the world's mail and its jobs) when the viewer pressed
 * the Next that led to the step, or, for the first step, when it began on its built world. A show action in the step's
 * script takes only a row above it and, once the step has been left by Next, at or below the next step's baseline (so
 * on Back it shows what the step's own Next made, never what came after). By place in the list, never by time, which
 * the world clock skews. `null` is a list that was empty then (every row is newer); absent, one that could not be read,
 * which makes a show action a miss rather than a guess.
 */
interface StageBaseline {
    mail?: string | null
    jobs?: string | null
}

/** The baselines of a run, by step index. */
type StageBaselines = Record<string, StageBaseline>

function isMiss(value: unknown): value is TourMiss {
    const miss = value as { action?: unknown; target?: unknown } | null
    return typeof miss?.action === 'string' && typeof miss.target === 'string'
}

/** A miss as the marker holds it: the step is theirs to say, and the first step's when it does not (an older marker). */
function withStep(miss: TourMiss): StepMiss {
    const { step } = miss as { step?: unknown }
    return { action: miss.action, target: miss.target, step: typeof step === 'number' ? step : 0 }
}

/** A row id, or `null` for a list that was empty: both are kept across the marker's round trip. */
const isMark = (id: unknown): id is string | null => typeof id === 'string' || id === null

function readBaselines(value: unknown): StageBaselines {
    const baselines: StageBaselines = {}
    if (typeof value !== 'object' || value === null) return baselines
    for (const [step, entry] of Object.entries(value)) {
        if (!/^\d+$/.test(step) || typeof entry !== 'object' || entry === null) continue
        const { mail, jobs } = entry as { mail?: unknown; jobs?: unknown }
        baselines[step] = { ...(isMark(mail) ? { mail } : {}), ...(isMark(jobs) ? { jobs } : {}) }
    }
    return baselines
}

function readResumeMarker(): ResumeMarker | null {
    try {
        const raw = window.sessionStorage.getItem(RESUME_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as {
            tourId?: unknown
            idx?: unknown
            misses?: unknown
            baselines?: unknown
            intro?: unknown
        }
        if (typeof parsed.tourId !== 'string' || typeof parsed.idx !== 'number') return null
        const misses = Array.isArray(parsed.misses) ? parsed.misses.filter(isMiss).map(withStep) : []
        return {
            tourId: parsed.tourId,
            idx: parsed.idx,
            misses,
            baselines: readBaselines(parsed.baselines),
            ...(parsed.intro === true ? { intro: true } : {}),
        }
    } catch {
        return null
    }
}

function writeResumeMarker(marker: ResumeMarker | null) {
    try {
        if (marker) window.sessionStorage.setItem(RESUME_KEY, JSON.stringify(marker))
        else window.sessionStorage.removeItem(RESUME_KEY)
    } catch {
        // A host with storage disabled loses only the resume-after-reload ability.
    }
}

/** The selector of the click a step's `advance` makes first: a viewer's click on it counts as Next (the click guard). */
function advanceTarget(step: TourStep | undefined): string | null {
    const click = step?.advance?.find((action): action is ['click', string] => action[0] === 'click')
    return click ? click[1] : null
}

/**
 * What a step's Next runs: a switch scene's switch first (the `['switchTo', person]` action, the cursor's pick), then
 * the step's own `advance`.
 */
function stepAdvance(step: TourStep | undefined): TourAction[] | undefined {
    if (!step?.switchTo) return step?.advance
    return [['switchTo', step.switchTo.person], ...(step.advance ?? [])]
}

/** The actions that touch the page through a selector, which "light before the script" checks stay inside the target. */
const SELECTOR_ACTIONS = new Set<TourAction[0]>(['move', 'click', 'type', 'select', 'expect', 'expectText', 'scrollTo'])

/** The element a selector resolves to now, or null (none, or a selector the browser refuses: the driver reports it). */
function queryNow(selector: string): Element | null {
    try {
        return document.querySelector(selector)
    } catch {
        return null
    }
}

/**
 * Whether a step may light its spotlight BEFORE its script: the target is on the page already, and every element the
 * script touches is there too, inside it. Then the viewer watches the typing in the light. A script that does anything
 * else (opens the panel, scrolls the page, shows a card, switches person), or touches something not there yet (an
 * `expect` waiting for it), lights after, as every step used to.
 */
function lightsFirst(spotlight: string, script: TourAction[] | undefined): boolean {
    const target = queryNow(spotlight)
    if (!target) return false
    return (script ?? []).every((action) => {
        if (action[0] === 'pause') return true
        if (!SELECTOR_ACTIONS.has(action[0])) return false
        const element = queryNow(action[1] as string)
        return element !== null && target.contains(element)
    })
}

/** Whether a tour shows a row only its own Next made (`showEmail`, `showJob`, `showActor` with a job): it keeps a baseline. */
function keepsBaseline(tour: TourDefinition): boolean {
    return tour.steps.some((step) =>
        [...(step.script ?? []), ...(step.advance ?? [])].some(
            (action) =>
                action[0] === 'showEmail' ||
                action[0] === 'showJob' ||
                (action[0] === 'showActor' && action[1].job !== undefined),
        ),
    )
}

/**
 * The rows a show action may take, newest first: above `from` (the step's baseline) and, unless `until` is `open`, at
 * or below `until` (the baseline the step's own Next took, before its advance). A mark that is unknown, or a row no
 * longer in the list (a reset or a restore since, a cleared mailbox), is a miss with its reason: never a guess.
 */
function rowsWithin<Row extends { id: string }>(
    rows: Row[],
    from: string | null | undefined,
    until: string | null | undefined | 'open',
): Row[] | { miss: string } {
    const unknown = { miss: "the step's baseline is unknown" }
    const changed = { miss: 'the list changed under the step' }
    if (from === undefined || until === undefined) return unknown
    const end = from === null ? rows.length : rows.findIndex((row) => row.id === from)
    if (end < 0) return changed
    if (until === 'open') return rows.slice(0, end)
    // The list was empty before the step's own advance: nothing in it is the step's.
    if (until === null) return []
    const start = rows.findIndex((row) => row.id === until)
    if (start < 0) return changed
    return rows.slice(start, end)
}

/** Whether a point in the viewport lies on an element `selector` matches, through the shield above it. */
function pointIsOn(x: number, y: number, selector: string): boolean {
    if (typeof document.elementsFromPoint !== 'function') return false
    try {
        return document.elementsFromPoint(x, y).some((element) => element.closest(selector) !== null)
    } catch {
        return false // a selector the browser refuses is a miss the driver reports, never a crash here
    }
}

const NAVIGATION_KEYS = new Set([
    'Tab',
    'Shift',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
])

/** The tour itself has just put the page where it is: the derail guard measures from here, and from now (#527). */
function settleDerailGuard(base: { current: string | null }, quietSince: { current: number }) {
    base.current = window.location.href
    quietSince.current = Date.now()
}

/** Blur whatever the ghost left focused in the app or the panel (never the tour's own controls). */
function releaseAppFocus() {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || active === document.body) return
    if (active.closest(`[${TOUR_CONTROL_ATTR}]`)) return
    active.blur()
}

/** Whether an event is aimed at the tour's own controls (the bar, the report, a dialog), which the guard leaves be. */
function atTourControl(event: Event): boolean {
    return event.target instanceof Element && event.target.closest(`[${TOUR_CONTROL_ATTR}]`) !== null
}

/**
 * What the keyboard guard does with a key while a tour runs. A key aimed at the tour's own controls passes, but for an
 * accesskey chord, which is held wherever focus is.
 * - Enter is Next (the ghost may leave focus in an app field, where Enter would submit it), once per press: a held
 *   Enter's repeats are held, so it cannot run every step's submissions in turn.
 * - Esc offers to leave.
 * - Tab passes, and so do the keys that scroll, while focus is on the page itself (on a control they would act: an
 *   arrow moves a tab list or a radio group).
 * - An accesskey chord (Alt, with a key some element declares as its `accesskey`) is held: the browser would press it.
 * - A key held with Ctrl, Meta or Alt passes (a reload, a zoom, a copy), but for the ones that act on a control as
 *   their plain key would: Enter and Space anywhere, an arrow or the like on a control. Whatever a modified key
 *   would write into a field (a paste, a cut, an undo, an AltGr character) is held by the input guard instead.
 * - Everything else, which would type into the app or press its buttons, is held.
 */
function guardKey(
    event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target' | 'repeat' | 'isComposing'>,
): 'next' | 'prompt' | 'pass' | 'hold' {
    const target = event.target instanceof Element ? event.target : null
    // An accesskey chord is the browser's own way past the shield (safeinsights/sssb#581): held, unlike a reload or a
    // zoom, and wherever focus is, the tour's own controls included (the browser presses the app's element, not them).
    if (isAccessKeyChord(event)) return 'hold'
    if (target?.closest(`[${TOUR_CONTROL_ATTR}]`)) return 'pass'
    // An input method's keys are never the page's.
    if (event.isComposing || event.key === 'Process') return 'hold'
    const onPage = target === null || target === document.body || target === document.documentElement
    // A modified key is a browser shortcut (a reload, a zoom, a copy), and passes, unless it is one that acts on the
    // focused control as its plain key would: Enter or Space (Ctrl+Space presses a button) anywhere, or an arrow or
    // the like on a control (Alt+Down opens a select). What a modified key would write is the input guard's.
    if (event.ctrlKey || event.metaKey || event.altKey) {
        if (event.key === 'Enter' || event.key === ' ') return 'hold'
        return NAVIGATION_KEYS.has(event.key) && !onPage ? 'hold' : 'pass'
    }
    if (event.key === 'Enter') return event.repeat ? 'hold' : 'next'
    if (event.key === 'Escape') return 'prompt'
    if (event.key === 'Tab' || event.key === 'Shift') return 'pass'
    if (NAVIGATION_KEYS.has(event.key) || /^F\d{1,2}$/.test(event.key)) return onPage ? 'pass' : 'hold'
    // Space scrolls a page whose focus is nowhere in particular; on a button or a field it would act.
    if (event.key === ' ' && onPage) return 'pass'
    return 'hold'
}

/**
 * The host's world, as the tour stage reads it (safeinsights/sssb#522): the same data and the same paths the host's
 * Simulator panel already uses, so a stage card can only ever show what the world holds and do what the panel does.
 */
export interface TourStageSource {
    /** The People tab's rows. */
    people: () => Person[]
    /** The People tab's current viewpoint (a person key), or null. */
    viewpoint: () => string | null
    /**
     * THE People tab's switch, by person key (`person:<id>`). Answers false when nothing switched (the host refused it,
     * or the request never arrived); a host that reloads the page on a switch answers a promise that never settles, so
     * nothing runs on the page being replaced.
     */
    select: (key: string) => Promise<boolean>
    /** Every caught email, whoever it went to, newest first: what `showEmail` looks in. A host without it misses it. */
    mail?: () => Promise<MailItem[]>
    /** The world's jobs, newest first: what `showJob` and `showActor`'s job look in, and how a job card follows its
     *  job. A host without it misses them. */
    jobs?: () => Promise<WorldJobLike[]>
    /**
     * Who the app's email comes from, as `Name <address>`: the email card's From line (the host's `mailFrom` prop, which
     * the app passes). Without it the card has no From line.
     */
    mailFrom?: string | undefined
}

export interface ToursHandle {
    /** Hand to `<SimulatorPanel tours={…}>`. Undefined when the app registers no tours, which is how
     *  the tab disappears entirely for an adopter who wants none. */
    tab: ToursAppProps | undefined
    /** Render once, beside the panel: cursor, vignette, narration bar, run report. */
    overlay: React.ReactNode
    /** Hand to `<SimulatorPanel focus={…}>`: what the running tour narrows the panel to (its cast, tabs and work). */
    focus: SimulatorFocus | undefined
    /** Hand to `<SimulatorPanel expandRequest={…}>`: bumped by the tour bar's Simulator button. */
    expandRequest: number
}

/** The cast switcher on stage: who the pick is, and for a switch scene, its reason and whether it waits for Next. */
interface CastStage {
    target: string
    /** A switch scene's reason (`TourSwitchScene.reasonKey`). */
    reasonKey?: string
    /** A scene before the viewer's Next: the switcher shows its Continue. */
    waiting?: boolean
}

/** A show action's card, as the engine keeps it: the row it found, followed while it is up. */
type StageCard =
    | { variant: 'email'; email: MailItem; match: TourEmailMatch }
    | { variant: 'job'; job: WorldJobLike }
    | {
          variant: 'actor'
          actor: string
          titleKey: string
          entries: ActorLogEntry[]
          job: WorldJobLike | null
          outside: TourOutside | false | undefined
      }

/** The job a card follows, if it shows one. */
function cardJob(card: StageCard | null): WorldJobLike | null {
    if (card?.variant === 'job') return card.job
    if (card?.variant === 'actor') return card.job
    return null
}

export function useTours(
    options: {
        /**
         * Put the world into the start a tour declares, before its first step — resolved by the host with
         * @sssb/kit/core/presets.ts `resolveWorldStart`: `'reset'` (the seeded world) and every registered demo
         * preset work on every host; a server host may also restore a saved snapshot. On a host where that
         * reloads the page, the tour resumes itself afterwards. Answer `false` when this host cannot
         * produce that world: the tour still runs, but its start is recorded as a miss, which fails the
         * CI walkthrough rather than letting a tour quietly begin in the wrong world.
         */
        onSnapshot?: (snapshot: string) => void | boolean | Promise<void | boolean>
        /** The host's world, for the tour stage's cards (the cast switcher). A host without one records each stage
         *  action as a miss. */
        stage?: TourStageSource | undefined
    } = {},
): ToursHandle {
    const { onSnapshot, stage: source } = options
    const t = useTranslations()
    const tKit = useTranslations('simulator')
    const [activeId, setActiveId] = useState<string | null>(null)
    // The tour's opening page is up (`TourDefinition.intro`): `idx` is 0, and its step has not begun.
    const [introUp, setIntroUp] = useState(false)
    const [idx, setIdx] = useState(-1)
    const [advancing, setAdvancing] = useState(false)
    const [spotlight, setSpotlight] = useState<string | null>(null)
    const [misses, setMisses] = useState<StepMiss[]>([])
    const [showProblems, setShowProblems] = useState(false)
    const [derailed, setDerailed] = useState(false)
    const [report, setReport] = useState<{ steps: number; misses: TourMiss[] } | null>(null)
    const [fast, setFast] = useState(false)
    // The click guard's prompt (safeinsights/sssb#520): up after a stray click or Esc, until Continue or Leave.
    const [guardPrompt, setGuardPrompt] = useState(false)
    // A start is building its world (a reset, a preset): the shield is already up, so a click cannot change the world
    // the tour is about to describe, but there is no step to prompt about yet.
    const [starting, setStarting] = useState(false)
    // The tour stage's card (the cast switcher), and the pick it waits for.
    const [castStage, setCastStage] = useState<CastStage | null>(null)
    // A switch under way answers `cancelled` through this when the stage comes down first.
    const cancelSwitchRef = useRef<(() => void) | null>(null)
    // Set when a switch in the step's advance did not happen: the story must not move on as someone it is not.
    const holdStepRef = useRef(false)
    // A show action's card (`showEmail`, `showJob`, `showActor`), and the actor-log subscription an actor card holds.
    const [card, setCard] = useState<StageCard | null>(null)
    const actorLogOffRef = useRef<(() => void) | null>(null)
    // Each step's baseline (see StageBaseline), and the first step's read while its script waits on it.
    const baselinesRef = useRef<StageBaselines>({})
    const baselinePendingRef = useRef<Promise<void> | null>(null)
    // Read by the driver's stage actions, which run after the render that started them.
    const sourceRef = useRef(source)
    useEffect(() => {
        sourceRef.current = source
    })
    // Resolved after the next commit, once the effect above has handed the engine that render's source: a world a host
    // has just rebuilt (the static host's reset only sets its state) is read as built, never as it was.
    const commitWaitersRef = useRef<Array<() => void>>([])
    useEffect(() => {
        for (const resolve of commitWaitersRef.current.splice(0)) resolve()
    })
    // The tour bar's Simulator button: each press asks the panel to open or close.
    const [expandRequest, setExpandRequest] = useState(0)

    // Read by the scroll listener, which is registered once and must not be re-registered per step.
    // Synced in an effect rather than written during render: a ref write during render is banned
    // (react-hooks/refs), and this is the same "mirror state for a listener" shape world.ts uses.
    const idxRef = useRef(idx)
    useEffect(() => {
        idxRef.current = idx
    }, [idx])
    // Where the story is meant to be standing: captured when a step's entry script finishes, and the
    // place "Back to the tour" returns to.
    const stepLocationRef = useRef<string | null>(null)
    // The derail guard's baseline, and when the tour last moved the page itself (a script ended, the opening page
    // went up): a location change that may have landed within one poll of that is the tour's own (#527).
    const derailBaseRef = useRef<string | null>(null)
    const quietSinceRef = useRef(0)
    /** The tour itself has just put the page where it is: that is where the derail guard measures from. */
    const settleDerail = () => settleDerailGuard(derailBaseRef, quietSinceRef)
    // Bumped on every goto and end, so a script that finishes AFTER the viewer pressed Back cannot light that
    // abandoned step's spotlight on the screen they are now looking at, and a Next whose advance script was
    // running when the viewer pressed Exit cannot re-open the tour they just closed.
    const runTokenRef = useRef(0)
    // This engine's claim on the page's driver (one engine per page, safeinsights/sssb#516), taken when it mounts.
    const claimRef = useRef<ReturnType<typeof claimDriver> | null>(null)
    // What an app's `startTour` (./start-tour.ts) reaches: this engine's tours, and its start (this render's, through
    // `startRef`). One object for the engine's life, registered when it mounts and again whenever it takes the driver
    // (./start-registry.ts), and unregistered when it unmounts.
    const startRef = useRef<(tourId: string) => Promise<void>>(() => Promise.resolve())
    const starterRef = useRef<TourStarter>({
        ids: appTours.map((candidate) => candidate.id),
        start: (tourId) => void startRef.current(tourId),
    })

    const tour = appTours.find((candidate) => candidate.id === activeId) ?? null
    const steps = tour?.steps ?? []
    const touring = idx >= 0 && tour !== null
    // The guard is up while a tour runs, and while a start builds its world before the first step.
    const guarding = touring || starting

    // Mirrors the misses state for end(): next()'s closure predates any miss its own advance script
    // records, so the run report must read the CURRENT list, not the render-time one — a final-step
    // advance miss would otherwise vanish from the report (and from the CI gate that asserts on it).
    const missesRef = useRef<StepMiss[]>([])
    const addMiss = useCallback((miss: TourMiss, step: number) => {
        // The same target missing again on the same step (a Back, a re-run) is the one miss.
        if (
            missesRef.current.some(
                (seen) => seen.step === step && seen.action === miss.action && seen.target === miss.target,
            )
        )
            return
        missesRef.current = [...missesRef.current, { action: miss.action, target: miss.target, step }]
        setMisses(missesRef.current)
        // Into the resume marker too, so a reload (a person switch on a server host) cannot lose it.
        const marker = readResumeMarker()
        if (marker) writeResumeMarker({ ...marker, misses: missesRef.current })
    }, [])

    // The vignette: dims the page and haloes the step's target, once it is on screen (./spotlight.tsx). A spotlight
    // that finds nothing is a miss of the step it was lit for.
    const spotlightMiss = useCallback((miss: TourMiss) => addMiss(miss, idxRef.current), [addMiss])
    const spotlit = useSpotlight({ spotlight, touring, addMiss: spotlightMiss })

    /** Restore the misses and the baselines a reload or a remount carried over in the resume marker. */
    function carryMarker(marker: ResumeMarker) {
        missesRef.current = marker.misses ?? []
        setMisses(missesRef.current)
        baselinesRef.current = marker.baselines ?? {}
    }

    /** The resume marker for a step of a tour: where it stands, the misses so far, and the baselines. */
    function markerFor(tourId: string, stepIndex: number): ResumeMarker {
        return { tourId, idx: stepIndex, misses: missesRef.current, baselines: baselinesRef.current }
    }

    /** Read the top row of each list the stage reads, now (see StageBaseline). A read that fails or never answers is
     *  left out: the step's baseline is then unknown, and its show actions miss rather than guess. */
    async function readStageBaseline(): Promise<StageBaseline> {
        const world = sourceRef.current
        const top = async (list: (() => Promise<Array<{ id: string }>>) | undefined) => {
            if (!list) return undefined
            const read = await withinDeadline(Promise.resolve().then(list))
            return read ? (read.value[0]?.id ?? null) : undefined
        }
        const [mail, jobs] = await Promise.all([top(world?.mail), top(world?.jobs)])
        return { ...(mail === undefined ? {} : { mail }), ...(jobs === undefined ? {} : { jobs }) }
    }

    /** Keep a step's baseline. The steps after it lose theirs: they will be reached again, from this world. */
    function keepBaseline(stepIndex: number, baseline: StageBaseline) {
        const kept: StageBaselines = {}
        for (const [step, entry] of Object.entries(baselinesRef.current))
            if (Number(step) < stepIndex) kept[step] = entry
        kept[String(stepIndex)] = baseline
        baselinesRef.current = kept
    }

    // The controls below are deliberately PLAIN FUNCTIONS, not useCallbacks: they are event handlers,
    // nothing downstream memoizes on their identity, and a useCallback closing over the tour registry
    // is manual memoization the React Compiler cannot verify (it reports the module-level array as
    // "may be modified later"). `addMiss` above stays memoized because an effect depends on it.

    /** Take a show action's card down, and stop hearing its actor. */
    function closeCard() {
        actorLogOffRef.current?.()
        actorLogOffRef.current = null
        setCard(null)
    }

    /** Put a show action's card up; an actor card hears its actor's log from this moment on (./actor-log-bus.ts). */
    function openCard(next: StageCard) {
        closeCard()
        // One card at a time: the cast switcher gives way.
        setCastStage(null)
        if (next.variant === 'actor') {
            actorLogOffRef.current = subscribeActorLog((actor, entry) => {
                if (actor !== next.actor) return
                setCard((current) =>
                    current?.variant === 'actor' && current.actor === actor
                        ? { ...current, entries: [...current.entries, entry].slice(-ACTOR_CARD_ENTRIES) }
                        : current,
                )
            })
        }
        setCard(next)
    }

    /** Take the stage down; a switch still under way is answered `cancelled`, so no script waits on it for ever. */
    function clearStage() {
        cancelSwitchRef.current?.()
        cancelSwitchRef.current = null
        setCastStage(null)
        closeCard()
    }

    /**
     * Where a show action may look in one list: a script's, between its step's baseline and the next step's (once its
     * Next has taken one); an advance's, above the baseline its own Next took, before it ran.
     */
    function marksFor(
        stepIndex: number,
        phase: ScriptPhase,
        list: keyof StageBaseline,
    ): { from: string | null | undefined; until: string | null | undefined | 'open' } {
        const baselines = baselinesRef.current
        if (phase === 'advance') return { from: baselines[String(stepIndex + 1)]?.[list], until: 'open' }
        const after = baselines[String(stepIndex + 1)]
        return { from: baselines[String(stepIndex)]?.[list], until: after ? after[list] : 'open' }
    }

    /** The job a step's own Next started: the OLDEST of the kind in the step's window (a retry or a later run is
     *  newer), or why the tour can never show one. */
    async function findJob(
        kind: string,
        stepIndex: number,
        phase: ScriptPhase,
    ): Promise<WorldJobLike | { miss: string } | null> {
        const world = sourceRef.current
        if (!world?.jobs) return { miss: 'this host lists no jobs' }
        const { from, until } = marksFor(stepIndex, phase, 'jobs')
        if (from === undefined) return { miss: "the step's baseline is unknown" }
        const rows = rowsWithin(await world.jobs(), from, until)
        if ('miss' in rows) return rows
        return [...rows].reverse().find((row) => row.kind === kind) ?? null
    }

    /** One look for what a show action asks for (./driver.ts `StageBridge.findCard`). */
    async function findCard(
        step: TourStep | undefined,
        stepIndex: number,
        phase: ScriptPhase,
        request: StageCardRequest,
    ): Promise<{ open: () => void } | { miss: string } | null> {
        // The card's blur would sit over the halo, which lights after the step's script (Next lifts it before an advance).
        if (phase === 'script' && step?.spotlight) return { miss: 'the step also has a spotlight' }
        // A switch scene's step is the cast switcher's: a card would cover it.
        if (phase === 'script' && step?.switchTo) return { miss: 'the step is a switch' }
        const world = sourceRef.current
        if (!world) return { miss: 'this host has no stage' }
        if (request.variant === 'email') {
            if (!world.mail) return { miss: 'this host lists no mail' }
            const { to, subject } = request.match
            const address = to.includes('@') ? to : world.people().find((row) => row.key === `person:${to}`)?.email
            if (!address) return { miss: 'not in the world' }
            const { from, until } = marksFor(stepIndex, phase, 'mail')
            if (from === undefined) return { miss: "the step's baseline is unknown" }
            const rows = rowsWithin(await world.mail(), from, until)
            if ('miss' in rows) return rows
            const email = rows.find(
                (row) =>
                    row.to.toLowerCase() === address.toLowerCase() &&
                    (subject === undefined || row.subject.includes(subject)),
            )
            return email ? { open: () => openCard({ variant: 'email', email, match: request.match }) } : null
        }
        if (request.variant === 'job') {
            const job = await findJob(request.kind, stepIndex, phase)
            if (job === null || 'miss' in job) return job
            return { open: () => openCard({ variant: 'job', job }) }
        }
        const { actor, titleKey, job: kind, outside } = request.card
        if (kind === undefined)
            return { open: () => openCard({ variant: 'actor', actor, titleKey, entries: [], job: null, outside }) }
        const job = await findJob(kind, stepIndex, phase)
        if (job === null || 'miss' in job) return job
        return { open: () => openCard({ variant: 'actor', actor, titleKey, entries: [], job, outside }) }
    }

    // What the driver's stage actions (./driver.ts `StageBridge`) reach through, for one step of a tour and one of its
    // scripts: the tour's cast, the host's world, and the cards.
    const bridgeFor = (target: TourDefinition, stepIndex: number, phase: ScriptPhase): StageBridge => ({
        openCast: (person) => {
            const world = sourceRef.current
            if (!target.cast?.some((member) => member.person === person)) return { miss: 'not in the cast' }
            if (!world) return { miss: 'this host has no stage' }
            if (!world.people().some((row) => row.key === `person:${person}`)) return { miss: 'not in the world' }
            // One card at a time: a show action's card gives way.
            closeCard()
            // A switch scene's pick keeps its reason up while the cursor makes it (no Continue now: Next was pressed).
            setCastStage((current) =>
                current?.target === person && current.reasonKey !== undefined
                    ? { target: person, reasonKey: current.reasonKey }
                    : { target: person },
            )
            return { tile: `[data-testid="tour-cast-${person}"]` }
        },
        switchPerson: (person) => {
            const world = sourceRef.current
            if (!world) return Promise.resolve('refused')
            const cancelled = new Promise<'cancelled'>((settle) => {
                cancelSwitchRef.current = () => settle('cancelled')
            })
            const switched = Promise.resolve()
                .then(() => world.select(`person:${person}`))
                .catch(() => false)
                .then((made) => (made ? ('made' as const) : ('refused' as const)))
            return Promise.race([switched, cancelled])
        },
        closeStage: () => {
            cancelSwitchRef.current = null
            setCastStage(null)
        },
        holdStep: () => {
            holdStepRef.current = true
        },
        findCard: (request) => findCard(target.steps[stepIndex], stepIndex, phase, request),
    })

    /**
     * Put a switch scene's cast switcher up, waiting for Next: its pick marked, its reason under it. A pick the tour can
     * never make (not in the cast, not in the world) is the step's miss, as the switch itself would record it, and no
     * scene shows; Next then tries the switch, which misses again (the one miss) and keeps the tour on the step.
     */
    function openScene(target: TourDefinition, step: TourStep, stepIndex: number) {
        const scene = step.switchTo
        if (!scene) return
        const world = sourceRef.current
        const why = !target.cast?.some((member) => member.person === scene.person)
            ? 'not in the cast'
            : !world
              ? 'this host has no stage'
              : !world.people().some((row) => row.key === `person:${scene.person}`)
                ? 'not in the world'
                : null
        if (why) {
            addMiss({ action: 'switchTo', target: `${scene.person} (${why})` }, stepIndex)
            return
        }
        closeCard()
        setCastStage({ target: scene.person, reasonKey: scene.reasonKey, waiting: true })
    }

    /** The engine takes the driver (claiming it back if another mount idled it), and is the one an app's start reaches. */
    function holdDriver() {
        if (claimRef.current) reclaimDriver(claimRef.current)
        registerTourStarter(starterRef.current)
    }

    /**
     * The tour's opening page (`TourDefinition.intro`): up on the tour's built world, waiting for Start (Next). Its step,
     * the first, has not begun: no script runs and nothing is lit. The resume marker says so, so a reload or a remount
     * comes back to it, and Back from the first step returns here.
     */
    function showIntro(tourId: string) {
        if (!appTours.some((candidate) => candidate.id === tourId && candidate.intro)) return
        holdDriver()
        cancelScript()
        hideCursor()
        runTokenRef.current += 1
        setAdvancing(false)
        setActiveId(tourId)
        setIdx(0)
        setIntroUp(true)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
        setReport(null)
        setSpotlight(null)
        writeResumeMarker({ ...markerFor(tourId, 0), intro: true })
        stepLocationRef.current = window.location.href
        settleDerail()
    }

    function goto(tourId: string, next: number) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        const step = target?.steps[next]
        if (!target || !step) return
        // An engine another mount idled drives again only once it holds the driver, which stops that other one.
        holdDriver()
        cancelScript()
        const token = (runTokenRef.current += 1)
        // A Next still awaiting something when the story moved (a resume, Back to the tour) returns at its token check:
        // the new step starts with Next free.
        setAdvancing(false)
        setActiveId(tourId)
        setIdx(next)
        setIntroUp(false)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
        setReport(null)
        // The vignette lights AFTER the entry script, not before it: the script is usually what puts
        // the target on screen (it navigates, or opens a panel tab), so lighting first would race it —
        // and did, at presentation speed, where the wait timed out before the cursor had finished
        // walking there. It also paces better: dim, then halo, once the cursor arrives. The exception is a
        // target already on screen with everything the script touches inside it: that lights first, so the
        // typing happens in the light (`lightsFirst`). A switch scene lights nothing: the cast switcher is the step.
        if (step.switchTo && step.spotlight)
            addMiss({ action: 'spotlight', target: `${step.spotlight} (a switch step)` }, next)
        const lit = step.switchTo ? null : (step.spotlight ?? null)
        // The element a first light lit: if the script's work replaced it (a keyed re-render), it lights again after.
        const litFirst = lit !== null && lightsFirst(lit, step.script) ? queryNow(lit) : null
        setSpotlight(litFirst ? lit : null)
        writeResumeMarker(markerFor(tourId, next))
        stepLocationRef.current = window.location.href
        // The first step of a tour that keeps a baseline takes it now, and its script waits for it. It waits a commit first
        // (this goto's own state updates make one): a host that has just rebuilt its world, as the static host's reset
        // does, has only set its state, and the engine reads the world that render hands it.
        let ready: Promise<void> = Promise.resolve()
        if (next === 0 && baselinesRef.current['0'] === undefined && keepsBaseline(target)) {
            const committed = new Promise<void>((resolve) => commitWaitersRef.current.push(resolve))
            const pending = withinDeadline(committed)
                .then(() => (runTokenRef.current === token ? readStageBaseline() : null))
                .then((baseline) => {
                    if (!baseline || runTokenRef.current !== token) return
                    keepBaseline(0, baseline)
                    writeResumeMarker(markerFor(tourId, next))
                })
                .finally(() => {
                    if (baselinePendingRef.current === pending) baselinePendingRef.current = null
                })
            baselinePendingRef.current = pending
            ready = pending
        }
        void ready
            .then(() =>
                runTokenRef.current === token
                    ? runScript(step.script, (miss) => addMiss(miss, next), {
                          phase: 'script',
                          stage: bridgeFor(target, next, 'script'),
                      })
                    : undefined,
            )
            .then(() => {
                if (runTokenRef.current !== token) return
                // The baseline for the derail guard is where the STEP left the viewer, not where it
                // started — a step whose script navigates has moved the story on purpose.
                stepLocationRef.current = window.location.href
                settleDerail()
                if (litFirst && !litFirst.isConnected) {
                    // The spotlight holds the element it found; this one is gone, so it goes dark for one commit and
                    // then finds the new one (two updates in one render would be batched into none).
                    setSpotlight(null)
                    void new Promise<void>((resolve) => commitWaitersRef.current.push(resolve)).then(() => {
                        if (runTokenRef.current === token) setSpotlight(lit)
                    })
                } else setSpotlight(lit)
                if (step.switchTo) openScene(target, step, next)
                // The ghost leaves focus where it typed. Take it back to the page, so a key the viewer presses next
                // scrolls rather than reaching the app's field (the guard holds it either way); the value stays.
                releaseAppFocus()
            })
    }

    function end(stepsRun: number) {
        runTokenRef.current += 1
        baselinePendingRef.current = null
        cancelScript()
        hideCursor()
        writeResumeMarker(null)
        setReport({ steps: stepsRun, misses: missesRef.current })
        setActiveId(null)
        setIdx(-1)
        setIntroUp(false)
        setAdvancing(false)
        setSpotlight(null)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
    }

    /** Where a resume marker stands: the tour's opening page, or a step. */
    function resumeAt(marker: ResumeMarker) {
        // A marker from a tour that has since lost its opening page resumes on its first step.
        const hasIntro = appTours.some((candidate) => candidate.id === marker.tourId && candidate.intro)
        if (marker.intro && marker.idx === 0 && hasIntro) showIntro(marker.tourId)
        else goto(marker.tourId, marker.idx)
    }

    async function start(tourId: string) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        if (!target) return
        // The latest start wins: a start, or a mount's resume, still waiting on an earlier world drives nothing more. An
        // engine another mount idled takes the driver back before it touches the world.
        const token = (runTokenRef.current += 1)
        holdDriver()
        missesRef.current = []
        setMisses([])
        setReport(null)
        // A new run keeps its own baselines, the first taken when its first step begins.
        baselinesRef.current = {}
        baselinePendingRef.current = null
        // Snapshot first: a tour begins from a world it can describe, not from wherever the last person
        // clicked. On a server host this reloads, and the resume marker takes over.
        writeResumeMarker({ tourId, idx: 0, ...(target.intro ? { intro: true } : {}) })
        if (target.snapshot && onSnapshot) {
            setStarting(true)
            // A host that could not produce the world answers false; one whose request failed outright
            // (a network error, a throw) is the same miss, never an unhandled rejection that leaves the
            // resume marker pointing at a tour that never began.
            const snapshot = target.snapshot
            const miss = await trackStart(
                Promise.resolve()
                    .then(() => onSnapshot(snapshot))
                    .catch(() => false as const)
                    .then((produced) => (produced === false ? { action: 'snapshot', target: snapshot } : null)),
            )
            // Unmounted, taken over or started again while the host produced the world: this start drives nothing
            // more (an engine mounted meanwhile carries the miss and resumes the tour).
            if (runTokenRef.current !== token) return
            setStarting(false)
            if (miss) addMiss(miss, 0)
        }
        if (target.intro) showIntro(tourId)
        else goto(tourId, 0)
    }

    async function next() {
        if (advancing || !tour) return
        // The opening page's Start: the first step begins.
        if (introUp) {
            goto(tour.id, 0)
            return
        }
        const step = tour.steps[idx]
        const advance = stepAdvance(step)
        const token = runTokenRef.current
        setAdvancing(true)
        // The first step's script is waiting on its baseline: let it begin, so the wait below sees it driving.
        if (baselinePendingRef.current) await baselinePendingRef.current
        // Next DURING an entry script fast-forwards it to completion rather than cancelling it: a
        // cancelled script leaves a half-typed form on screen, which reads as a bug.
        if (isDriving()) {
            requestFastForward()
            while (isDriving()) await new Promise((resolve) => setTimeout(resolve, 60))
        }
        if (runTokenRef.current !== token) return
        // The step's card comes down on Next, before the advance changes the world under it. A switch scene stays up, its
        // Continue gone: the cursor picks its tile next.
        closeCard()
        setCastStage((current) => (current?.waiting ? { ...current, waiting: false } : current))
        // A step with no advance moves the resume marker on before it reads anything: a host that reloads while the read
        // is in flight (a server host whose navigation remounts the tour) then comes back on the next beat, with the
        // viewer's Next kept, rather than on this one with it lost. One that has an advance must not move it yet: the
        // advance has not run.
        if (!advance) {
            writeResumeMarker(idx + 1 < tour.steps.length ? markerFor(tour.id, idx + 1) : null)
        }
        // The next step's baseline: what the lists hold before this advance changes the world. A Next pressed again on a
        // step (after Back) keeps the one its first Next recorded: the advance already changed the world once, and doing
        // it again may change nothing (re-assigning a ticket to the same person sends no second email), so a fresh
        // baseline would hide the row this step really made.
        if (keepsBaseline(tour) && !(String(idx + 1) in baselinesRef.current)) {
            const baseline = await readStageBaseline()
            if (runTokenRef.current !== token) return
            keepBaseline(idx + 1, baseline)
        }
        // Move the resume marker BEFORE the advance script runs. Every submission lives in `advance`,
        // and on a server host some of them reload the page (a feature flag, a person switch) — writing
        // the marker first is the difference between coming back on the next beat and replaying the
        // action that caused the reload.
        writeResumeMarker(idx + 1 < tour.steps.length ? markerFor(tour.id, idx + 1) : null)
        holdStepRef.current = false
        if (advance) {
            setSpotlight(null) // the vignette lifts before the cursor clicks through it
            await runScript(advance, (miss) => addMiss(miss, idx), {
                phase: 'advance',
                stage: bridgeFor(tour, idx, 'advance'),
            })
        }
        // Exit (or anything else that moved the tour) while this awaited: that already settled the tour.
        if (runTokenRef.current !== token) return
        // A card the advance put up lasts as long as the advance.
        closeCard()
        // The step's switch did not happen: the next step's story is about someone the viewer has not become, so stay
        // here (the miss says why) and put the resume marker back, so Next tries again.
        if (holdStepRef.current) {
            writeResumeMarker(markerFor(tour.id, idx))
            setAdvancing(false)
            hideCursor()
            settleDerail()
            if (step?.switchTo) openScene(tour, step, idx)
            else setSpotlight(step?.spotlight ?? null)
            return
        }
        // The advance may have moved the page (a switch's route lands a render later): that is the tour's doing.
        settleDerail()
        setAdvancing(false)
        if (idx >= tour.steps.length - 1) end(tour.steps.length)
        else goto(tour.id, idx + 1)
    }

    function back() {
        if (advancing || !tour || introUp) return
        if (idx > 0) goto(tour.id, idx - 1)
        // Back from the first step returns to the opening page.
        else if (tour.intro) showIntro(tour.id)
    }

    /**
     * A viewer clicked the page while the tour runs: the click landed on the shield, never on the app. On the step's
     * own advance target it is Next (the ghost then makes the click); anywhere else it raises the prompt.
     */
    function onShieldPoint(x: number, y: number) {
        if (!touring) return
        const target = advanceTarget(steps[idx])
        // Under the opening page the first step's target is not the step's yet: a click there is stray.
        if (target && !introUp && !advancing && !guardPrompt && pointIsOn(x, y, target)) {
            void next()
            return
        }
        setGuardPrompt(true)
    }

    function resume() {
        setDerailed(false)
        if (!tour) return
        const home = stepLocationRef.current
        // Hash routing lands back in place without a reload; a real navigation reloads, and the resume
        // marker restarts the tour on the same step.
        if (home && window.location.href !== home) window.location.assign(home)
        if (introUp) showIntro(tour.id)
        else goto(tour.id, idx)
    }

    // This render's start, for the starter an app's `startTour` reaches.
    useEffect(() => {
        startRef.current = start
    })

    useEffect(() => {
        // One engine per page: this mount takes the driver over, and an engine still mounted is idled, so its
        // pending scripts and continuations (each checks the run token) drive nothing more.
        const claim = claimDriver(() => {
            runTokenRef.current += 1
            setActiveId(null)
            setIdx(-1)
            setIntroUp(false)
            setAdvancing(false)
            setSpotlight(null)
            setDerailed(false)
            setGuardPrompt(false)
            setStarting(false)
            clearStage()
        })
        claimRef.current = claim
        // The page's latest engine is the one an app's `startTour` starts.
        const unregisterStarter = registerTourStarter(starterRef.current)
        // Mount-only external-system reads: the persisted Fast preference, and a tour interrupted by a
        // reload (a snapshot restore, a person switch, a flag flip — all of which reload a server host).
        const storedFast = readStoredFast()
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setShowProblems(readStoredProblems())
        setFast(storedFast)
        setDriverSpeed(storedFast ? FAST_SPEED : 1)
        const marker = readResumeMarker()
        const resumable = marker && appTours.some((candidate) => candidate.id === marker.tourId)
        const starting = pendingStart()
        if (marker && resumable && starting) {
            // A start was in flight when this engine mounted: resume once its world is built, with its miss.
            const token = runTokenRef.current
            void starting.then((miss) => {
                if (runTokenRef.current !== token) return
                const current = readResumeMarker()
                if (current) carryMarker(current)
                if (miss) addMiss(miss, 0)
                if (current?.tourId === marker.tourId) resumeAt(current)
            })
        } else if (marker && resumable) {
            carryMarker(marker)
            resumeAt(marker)
        }
        return () => {
            // Unmounted: nothing this engine started may drive again. The resume marker stays, so the engine that
            // mounts next (a remounted host) resumes the step.
            runTokenRef.current += 1
            unregisterStarter()
            releaseDriver(claim)
            actorLogOffRef.current?.()
            actorLogOffRef.current = null
        }
        // Intentionally mount-only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        // The cursor is position:fixed, so the viewer's own scrolling makes its coordinates a lie —
        // hide it, and let the driver's next move bring it back.
        const onScroll = () => {
            if (idxRef.current >= 0 && !isDriving()) hideCursor()
        }
        window.addEventListener('scroll', onScroll)
        window.addEventListener('wheel', onScroll, { passive: true })
        return () => {
            window.removeEventListener('scroll', onScroll)
            window.removeEventListener('wheel', onScroll)
        }
    }, [])

    useEffect(() => {
        // The DERAIL GUARD. The template this is ported from wrapped the app's one navigation
        // function; this codebase has two hosts with two routers (hash and Next), so the guard watches
        // the LOCATION instead: if it moves while the driver is idle, the viewer went somewhere the
        // story did not, and the bar offers them the way back. The click guard (the shield) now keeps a
        // viewer's clicks off the app, so what is left for this to see is what the shield cannot: the
        // browser's Back button and the address bar.
        //
        // A world change the tour makes (a person switch, a submission) can move the location a render AFTER the driver
        // has stopped (safeinsights/sssb#527). So the baseline also resets whenever a script ends or the opening page goes
        // up (`settleDerail`), and a change that may have landed within one poll of that, because the poll before it was
        // no more than one interval after the tour last moved the page, is the tour's own.
        if (!touring) return
        settleDerail()
        let polledAt = Date.now()
        const id = setInterval(() => {
            const previous = polledAt
            polledAt = Date.now()
            // A script held by the prompt is not driving: a navigation then is the viewer's (the Back button).
            if (isDriving() && !isDriverPaused()) {
                settleDerail()
                return
            }
            const here = window.location.href
            if (here === derailBaseRef.current) return
            derailBaseRef.current = here
            if (previous - quietSinceRef.current <= DERAIL_POLL_MS) return
            setDerailed(true)
        }, DERAIL_POLL_MS)
        return () => clearInterval(id)
    }, [touring])

    useEffect(() => {
        // Keep the bar from covering the bottom of the page while a tour runs — the same trick the
        // template used, minus a stylesheet.
        if (!touring && !report) return
        const previous = document.body.style.paddingBottom
        document.body.style.paddingBottom = barClearance()
        return () => {
            document.body.style.paddingBottom = previous
        }
    }, [touring, report])

    // The keyboard guard's way to Next: the listener is registered once per tour, and Next must be this render's.
    const nextRef = useRef(next)
    useEffect(() => {
        nextRef.current = next
    })

    // Read by the keyboard guard, registered once per tour: Enter is not Next while the prompt is asking.
    const guardPromptRef = useRef(guardPrompt)
    useEffect(() => {
        guardPromptRef.current = guardPrompt
    }, [guardPrompt])

    useEffect(() => {
        // The KEYBOARD half of the click guard (the shield is the pointer half). Capture phase on the window, so a
        // key aimed at the page is decided before the app's own handlers see it.
        if (!guarding) return
        const onKeyDown = (event: KeyboardEvent) => {
            const verdict = guardKey(event)
            if (verdict === 'pass') return
            event.preventDefault()
            event.stopPropagation()
            // With the prompt up, Esc from anywhere is Continue (inside the dialog, its own handler says so), and
            // nothing else moves the tour.
            if (guardPromptRef.current) {
                if (verdict === 'prompt') setGuardPrompt(false)
                return
            }
            if (verdict === 'next') void nextRef.current()
            if (verdict === 'prompt') setGuardPrompt(true)
        }
        // The same key's keyup and keypress, held with it: a browser that clicks a button on Space's keyup, or an
        // app that listens for either, must not act on a key the guard held.
        const onKeyOther = (event: KeyboardEvent) => {
            if (guardKey(event) === 'pass') return
            event.preventDefault()
            event.stopPropagation()
        }
        // The INPUT guard: what a key with a modifier, a paste, a cut or a drop would write into the field the ghost
        // left focused. The ghost's own typing sets the value and fires `input`, never these.
        const onWrite = (event: Event) => {
            if (atTourControl(event)) return
            event.preventDefault()
            event.stopPropagation()
        }
        // An input method's composition cannot be cancelled (its `beforeinput` is not cancelable): end it by taking
        // focus away from the field it began in.
        const onCompose = (event: Event) => {
            if (atTourControl(event)) return
            if (event.target instanceof HTMLElement) event.target.blur()
        }
        const writes = ['beforeinput', 'paste', 'cut', 'drop'] as const
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('keyup', onKeyOther, true)
        window.addEventListener('keypress', onKeyOther, true)
        for (const kind of writes) window.addEventListener(kind, onWrite, true)
        window.addEventListener('compositionstart', onCompose, true)
        return () => {
            window.removeEventListener('compositionstart', onCompose, true)
            window.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('keyup', onKeyOther, true)
            window.removeEventListener('keypress', onKeyOther, true)
            for (const kind of writes) window.removeEventListener(kind, onWrite, true)
        }
    }, [guarding])

    useEffect(() => {
        // The prompt pauses the ghost where it is: a script that went on typing would pull focus out of the dialog,
        // and one that went on clicking would change the world while the viewer is being asked.
        setDriverPaused(touring && guardPrompt)
        return () => setDriverPaused(false)
    }, [touring, guardPrompt])

    useEffect(() => {
        // Frames are out of the guard's reach: a key inside one never reaches this window, and Tab can walk into it
        // (an actor's frame has buttons that act on the world). While a tour runs every frame on the page is inert,
        // which the driver never needs (it cannot reach into a frame either); the ones this made inert are restored.
        if (!guarding) return
        const made = new Set<Element>()
        const settle = () => {
            for (const frame of document.querySelectorAll('iframe')) {
                if (frame.hasAttribute('inert') || frame.closest(`[${TOUR_CONTROL_ATTR}]`)) continue
                frame.setAttribute('inert', '')
                made.add(frame)
            }
        }
        settle()
        const observer = new MutationObserver(settle)
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
            observer.disconnect()
            for (const frame of made) frame.removeAttribute('inert')
        }
    }, [guarding])

    // A job card follows its job: the row it pinned when it opened, read again while the card is up, and taken down
    // once a read no longer finds it.
    const followedJob = cardJob(card)?.id ?? null
    useEffect(() => {
        if (!followedJob) return
        let live = true
        let reading = false
        const id = setInterval(() => {
            const list = sourceRef.current?.jobs
            if (!list || reading) return
            reading = true
            void list()
                .then(
                    (rows) => {
                        if (!live) return
                        const row = rows.find((candidate) => candidate.id === followedJob)
                        // The world no longer has it (a reset, a restore): the card would show a status that is gone.
                        // A full page of rows says nothing (the host lists the newest only): the job may be further on.
                        if (!row && rows.length < JOB_LIST_CAP) {
                            closeCard()
                            return
                        }
                        if (!row) return
                        setCard((current) => {
                            const shown = cardJob(current)
                            if (!current || shown?.id !== followedJob) return current
                            if (JSON.stringify(shown) === JSON.stringify(row)) return current
                            return { ...current, job: row }
                        })
                    },
                    () => undefined, // a read that failed: the card keeps what it showed, and the next read tries again
                )
                .finally(() => {
                    reading = false
                })
        }, JOB_CARD_POLL_MS)
        return () => {
            live = false
            clearInterval(id)
        }
    }, [followedJob])

    const onFastChange = useCallback((value: boolean) => {
        setFast(value)
        setDriverSpeed(value ? FAST_SPEED : 1)
        try {
            window.localStorage.setItem(FAST_KEY, String(value))
        } catch {
            // preference only
        }
    }, [])

    const onShowProblemsChange = useCallback((value: boolean) => {
        setShowProblems(value)
        try {
            window.localStorage.setItem(PROBLEMS_KEY, String(value))
        } catch {
            // preference only
        }
    }, [])

    const tab: ToursAppProps | undefined =
        appTours.length === 0
            ? undefined
            : {
                  tours: appTours.map((candidate) => ({
                      id: candidate.id,
                      title: t(candidate.titleKey),
                      summary: t(candidate.summaryKey),
                  })),
                  activeId,
                  fast,
                  onFastChange,
                  showProblems,
                  onShowProblemsChange,
                  onStart: (tourId: string) => void start(tourId),
              }

    const step = touring ? steps[idx] : undefined
    // The bar speaks of the step it is on: a miss of an earlier or a later step is not its to show.
    const stepMisses = touring ? misses.filter((miss) => miss.step === idx) : []

    // What the running tour narrows the Simulator to (#521): its cast, its tabs, its work, and whether the pill shows.
    const focus: SimulatorFocus | undefined =
        touring && tour
            ? {
                  ...(tour.cast ? { people: tour.cast.map((member) => `person:${member.person}`) } : {}),
                  ...(tour.tabs ? { tabs: tour.tabs } : {}),
                  ...(tour.focus?.jobs ? { jobKinds: tour.focus.jobs } : {}),
                  ...(tour.hideSimulator ? { pill: 'hidden' as const } : {}),
              }
            : undefined

    // The cast switcher's tiles: who each cast member is in the world (name, address), and their part in this tour.
    const viewpoint = source?.viewpoint() ?? null
    const rich = (key: string) => t.rich(key, { b: (chunks) => <b>{chunks}</b> })
    const castTiles =
        castStage && tour?.cast && source
            ? tour.cast.flatMap((member) => {
                  const row = source.people().find((candidate) => candidate.key === `person:${member.person}`)
                  return row
                      ? [
                            {
                                person: member.person,
                                name: row.name ?? row.email,
                                email: row.email,
                                role: t(member.roleKey),
                                current: viewpoint === row.key,
                            },
                        ]
                      : []
              })
            : null
    const castView: CastStageView | null =
        castTiles && castStage
            ? {
                  tiles: castTiles,
                  target: castStage.target,
                  scene:
                      castStage.reasonKey === undefined
                          ? undefined
                          : { reason: rich(castStage.reasonKey), waiting: castStage.waiting === true },
              }
            : null

    // The opening page: the tour's own copy, its cast as the world has them, and its length.
    const introView: TourIntroView | null =
        touring && introUp && tour?.intro
            ? {
                  title: t(tour.titleKey),
                  summary: t(tour.summaryKey),
                  text: rich(tour.intro.textKey),
                  steps: tour.steps.length,
                  cast: (tour.cast ?? []).flatMap((member) => {
                      const row = source?.people().find((candidate) => candidate.key === `person:${member.person}`)
                      return row
                          ? [
                                {
                                    person: member.person,
                                    name: row.name ?? row.email,
                                    email: row.email,
                                    role: t(member.roleKey),
                                },
                            ]
                          : []
                  }),
              }
            : null

    /** Someone the world knows, as a mail client shows them: `Name <address>`, or the address when it has no name. */
    const addressed = (address: string): string => {
        const row = source?.people().find((candidate) => candidate.email.toLowerCase() === address.toLowerCase())
        return row?.name ? `${row.name} <${address}>` : address
    }
    /** A card's outside-the-app frame (`TourOutside`): on unless `false`, each part the app's or the kit's default. */
    const outsideView = (outside: TourOutside | false | undefined, place: string): OutsideView | null =>
        outside === false
            ? null
            : {
                  badge: tKit('tourOutsideBadge'),
                  place: outside?.placeKey ? t(outside.placeKey) : place,
                  playedBy: outside?.playedByKey ? t(outside.playedByKey) : tKit('tourOutsidePlayedBy'),
              }

    // The card as the overlay shows it, every string resolved: the cards translate nothing of the tour's.
    const cardView: StageCardView | null =
        card === null
            ? null
            : card.variant === 'actor'
              ? {
                    variant: 'actor',
                    title: t(card.titleKey),
                    entries: card.entries,
                    job: card.job,
                    outside: outsideView(card.outside, t(card.titleKey)),
                }
              : card.variant === 'email'
                ? {
                      variant: 'email',
                      email: card.email,
                      to: addressed(card.email.to),
                      from: source?.mailFrom ?? null,
                      show: { sent: card.match.show?.sent !== false, banner: card.match.show?.banner !== false },
                      outside: outsideView(card.match.outside, tKit('tourOutsidePlaceEmail')),
                  }
                : card

    return {
        tab,
        focus,
        expandRequest,
        overlay: (
            <TourOverlay
                active={touring}
                shielded={touring || starting}
                // Under the opening page no step has begun: the bar counts 0 of N, and its Next is never "Finish".
                stepIndex={introUp ? -1 : Math.max(idx, 0)}
                total={steps.length}
                // The opening page speaks for itself: the bar names the tour while it is up.
                narration={introUp && tour ? t(tour.titleKey) : step ? rich(step.textKey) : null}
                advancing={advancing}
                spotlit={spotlit}
                misses={stepMisses}
                showProblems={showProblems}
                derailed={derailed}
                report={report}
                onNext={() => void next()}
                canBack={touring && !introUp && (idx > 0 || tour?.intro !== undefined)}
                onBack={back}
                onExit={() => end(introUp ? 0 : idx + 1)}
                onResume={resume}
                onDismissReport={() => setReport(null)}
                onShieldPoint={onShieldPoint}
                guardPrompt={guardPrompt}
                onGuardContinue={() => setGuardPrompt(false)}
                onGuardLeave={() => {
                    setGuardPrompt(false)
                    end(introUp ? 0 : idx + 1)
                }}
                fast={fast}
                onFastChange={onFastChange}
                cast={castView}
                intro={introView}
                card={cardView}
                onStageEscape={() => setGuardPrompt(true)}
                onToggleSimulator={
                    touring && tour?.hideSimulator ? () => setExpandRequest((count) => count + 1) : undefined
                }
            />
        ),
    }
}
