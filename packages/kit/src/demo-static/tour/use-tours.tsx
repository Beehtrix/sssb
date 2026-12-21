'use client'

import { tours as appTours } from '@sssb/app-config/tours'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { setTourHold, subscribeActorLog } from '../../components/simulator/actor-log-bus'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import type { MailItem } from '../../components/simulator/mail-app'
import type { Person } from '../../components/simulator/people-app'
import type { SimulatorFocus } from '../../components/simulator/simulator-panel'
import type { ToursAppProps } from '../../components/simulator/tours-app'
import type {
    TourAction,
    TourCastMember,
    TourDefinition,
    TourEmailMatch,
    TourMiss,
    TourOutside,
    TourStep,
} from './contracts'
import {
    cancelScript,
    isDriverPaused,
    setDriverPaused,
    claimDriver,
    holdsDriver,
    hideCursor,
    holdCursorFor,
    isDriving,
    nextLook,
    pageAtRest,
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
import {
    completeMove,
    type HeldMove,
    type NavigateEventLike,
    pageNavigation,
    watchNavigation,
} from './navigation-guard'
import {
    motionMs,
    paceOverrides,
    readSpeed,
    setDriverSpeed,
    setTourPace,
    TOUR_SPEEDS,
    type TourSpeed,
    tourPace,
} from './pace'
import { publishRunningTour } from './running-registry'
import type { RunningTour, TourEnd } from './running-tour'
import { registerTourStarter, type TourStarter } from './start-registry'
import { isTourLayer } from './reveal'
import { judgeLooks, lightSettleCapMs, lightSettled, litTarget, useSpotlight } from './spotlight'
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
 * resumed on mount; ending the tour clears it. A host whose world lives in memory (`worldSurvivesReload: false`, the
 * static demo) resumes only a remount on the same page load: a reload there ends the tour with a notice.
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
/** How many times a switch scene waits `PEOPLE_DEADLINE_MS` for a host's people before it calls its pick missing. */
const SCENE_PEOPLE_TRIES = 6
/** How often the derail guard samples the location (there is no event that covers every router). */
const DERAIL_POLL_MS = 400

/**
 * How long after a step's own move to another document starts its page may take to unload and still count as leaving
 * for that move (safeinsights/sssb#714): a slow server's answer, not a move that never unloaded (a download, a 204).
 */
const OWN_MOVE_UNLOAD_MS = 15_000
/**
 * How long after a script's press started a move to another document the page must still be here before the press is
 * the step's miss (`pageStayed`, safeinsights/sssb#1004). Longer than `OWN_MOVE_UNLOAD_MS`, after which the bar is at
 * rest again: no page says whether a move is still loading or will never come (a 204, an attachment), and a cold route on
 * a loaded machine can take more than 15 s, which would fail a walk at once (`walkTour`, `@sssb/kit/testing/tour-walk`).
 * Under the walk's 60-second step timeout, so a press whose page never goes is still named as the step's miss there. A
 * page that goes before it resumes after the press, as the press's own record says.
 */
const PRESS_STAYED_MS = 45_000
/**
 * How long after a click forwarded from a show-only light what the page gains is that click's doing (a menu's dropdown,
 * a dialog, mounted as the app's state changes): long enough for a render and a transition's mount, short enough that
 * an actor's toast or a timer's dialog later in the step is not taken for it (safeinsights/sssb#1133).
 */
const OPENED_WINDOW_MS = 1_000
/** A portal node every layer of a component library renders into, which outlives each of them (Mantine's). */
const SHARED_PORTAL = '[data-mantine-shared-portal-node]'

/** A step's own move to another document, as its `navigate` event flagged it (#714): the step, when, how far its script got. */
interface OwnMove {
    idx: number
    at: number
    done?: number
    /** The move a Next's advance started, landing after its script: the page that loads enters the step afresh (#760). */
    fresh?: boolean
}
const RESUME_KEY = 'app-simulator-tour'
/** The viewer's speed (`slow`, `normal` or `fast`; the old Fast switch's `'true'` reads as Fast). The key keeps its name,
 *  so a viewer who had Fast on still has it. */
const SPEED_KEY = 'app-simulator-tour-fast'
/** The viewer-facing "Show tour problems" switch (#615): off unless an author turned it on. */
const PROBLEMS_KEY = 'app-simulator-tour-problems'
/**
 * Replay speed (Back across an advance, safeinsights/sssb#614): every scaled wait near nothing, under the veil. The
 * real-time waits for the world (an `expect`, a card's row, a switch) still apply, as they must.
 */
const REPLAY_SPEED = 0.001
/**
 * How long a tour's start may take to build its world before the tour gives up on it and goes on with the miss
 * (safeinsights/sssb#580): long enough for a cold server's reset and reload, which take tens of seconds; the bar's Exit
 * is the way out sooner.
 */
const START_DEADLINE_MS = 90_000
/**
 * On a host whose world outlives a reload (a server host), how long a replay waits after each advance it replays before
 * it goes on: a click there can make a request whose answer reloads the page (a feature flag, a person's row), and the
 * replay must not run the next step on the document being replaced. If the page starts to unload meanwhile, the replay
 * stops where it is; the resume marker already points past that advance.
 */
const REPLAY_RELOAD_GRACE_MS = 1_500
/** How long a switch waits for a host that has just reloaded to have its people. */
const PEOPLE_DEADLINE_MS = 5_000
/**
 * This page load (safeinsights/sssb#619): the resume marker carries it, so an engine can tell a remount within the same
 * page (which resumes) from a reload (which, on a host whose world lives in memory, must not) and so a step's progress
 * through its script counts only on the page that made it.
 */
const PAGE_LOAD_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
/** How often a job card (`showJob`, `showActor` with a job) reads its job again while it is up. */
const JOB_CARD_POLL_MS = 500

/**
 * The frames the tours made inert, and how many mounted engines hold each (safeinsights/sssb#582): an engine that lets
 * go of a frame another still guards leaves it inert, and a frame the app made inert itself is never the tours' to
 * clear.
 */
const inertHolds = new Map<Element, number>()

/** Hold a frame inert for one engine. Answers whether this engine holds it (false for a frame the app made inert). */
function holdInert(frame: Element): boolean {
    const held = inertHolds.get(frame)
    if (held === undefined) {
        if (frame.hasAttribute('inert')) return false
        frame.setAttribute('inert', '')
        inertHolds.set(frame, 1)
    } else inertHolds.set(frame, held + 1)
    return true
}

/** One engine lets go of a frame: the last to let go clears the `inert` the tours set. */
function releaseInert(frame: Element) {
    const held = inertHolds.get(frame)
    if (held === undefined) return
    if (held > 1) {
        inertHolds.set(frame, held - 1)
        return
    }
    inertHolds.delete(frame)
    frame.removeAttribute('inert')
}
/** How many of an actor's entries its card keeps, as the actor's own shell does. */
const ACTOR_CARD_ENTRIES = 50

function readStoredSpeed(): TourSpeed {
    try {
        return readSpeed(window.localStorage.getItem(SPEED_KEY))
    } catch {
        return 'normal'
    }
}

/**
 * What an actor card keeps as each entry arrives (safeinsights/sssb#624), bounded and never losing its piece of work
 * however long the card stays up: with a job, only the entries about it; without one, nothing more once the work is done
 * (`actorWork` ends on its idle entry), the entries from the work's first one while it runs, and only the latest before
 * it begins (an actor that tags nothing keeps its latest, its notes among them).
 */
export function heardNext(kept: readonly ActorLogEntry[], entry: ActorLogEntry, job: string | null): ActorLogEntry[] {
    if (job !== null) return forJob(entry, job) ? [...kept, entry].slice(-ACTOR_CARD_ENTRIES) : [...kept]
    if (actorWork(kept, null).at(-1)?.idle === true) return [...kept]
    const heard = [...kept, entry]
    const start = heard.findIndex((each) => each.job !== undefined)
    return (start < 0 ? heard : heard.slice(start)).slice(-ACTOR_CARD_ENTRIES)
}

/**
 * The page's actor hold and tour pace are one each, as the driver is (safeinsights/sssb#516): the engine that last set
 * one owns it, and an engine another mount idled clears neither, so its "no tour now" never undoes the driving engine's.
 */
const pageSettings: { hold: object | null; pace: object | null } = { hold: null, pace: null }

function ownedHold(owner: object, actors: string[]) {
    if (actors.length > 0) {
        pageSettings.hold = owner
        setTourHold(actors)
    } else if (pageSettings.hold === owner) {
        pageSettings.hold = null
        setTourHold([])
    }
}

function ownedPace(owner: object, own: ReturnType<typeof paceOverrides>) {
    if (own) {
        pageSettings.pace = owner
        setTourPace(own)
    } else if (pageSettings.pace === owner) {
        pageSettings.pace = null
        setTourPace()
    }
}

/**
 * The actors a tour holds from a step on (safeinsights/sssb#624): every actor a `showActor` names in that step or a later
 * one, less those whose card that step has already put up (`shown`). Held, an actor skips its autonomous ticks, so a card
 * that opens later sees the work from its start.
 */
export function heldActors(tour: TourDefinition, from: number, shown: ReadonlySet<string>): string[] {
    const named = new Set<string>()
    tour.steps.slice(Math.max(from, 0)).forEach((step) => {
        for (const action of [...(step.script ?? []), ...(step.advance ?? [])])
            if (action[0] === 'showActor') named.add(action[1].actor)
    })
    return [...named].filter((actor) => !shown.has(actor))
}

/**
 * Whether a card with a job shows an entry: one about that job, or a noted one about no job in particular (an error the
 * shell logs, or anything an actor that tags nothing notes). A poll, an idle tick and another job's hop are left out.
 */
function forJob(entry: ActorLogEntry, job: string): boolean {
    if (entry.job !== undefined) return entry.job === job
    return entry.idle === undefined && entry.note !== undefined
}

/**
 * One piece of an actor's work, from the entries its card heard (safeinsights/sssb#624). With a job, the entries about it
 * (and the noted ones about no job: `forJob`). Without one, for an actor that tags its entries: from its first entry about
 * a job until the next that says it found nothing to do, that one included (which is how the card knows the work is
 * done). An actor that tags nothing shows its noted entries, with a job or without.
 */
export function actorWork(heard: readonly ActorLogEntry[], job: string | null): ActorLogEntry[] {
    if (job !== null) return heard.filter((entry) => forJob(entry, job))
    if (!heard.some((entry) => entry.job !== undefined || entry.idle !== undefined))
        return heard.filter((entry) => entry.note !== undefined)
    const start = heard.findIndex((entry) => entry.job !== undefined)
    if (start < 0) return []
    const work: ActorLogEntry[] = []
    for (const entry of heard.slice(start)) {
        if (entry.idle) return [...work, entry]
        if (entry.job !== undefined) work.push(entry)
    }
    return work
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
    /** The page load that wrote it (`PAGE_LOAD_ID`). */
    pageLoad?: string
    /** Back is replaying the tour to step `to` (safeinsights/sssb#614); `idx` is the step it replays next. */
    replay?: { to: number }
    /**
     * How far the step's entry script got (safeinsights/sssb#567): `done` actions had run, the last leaving the page at
     * `at`; `pressed` when the last of them is a press that had just landed (its own navigation may remount the engine
     * before the action finishes), and `navigated` when that press loaded another document. A remount on the page that
     * wrote it (`pageLoad`) carries on after them while the page is where they left it, or after such a press wherever it
     * went; a new page load carries on after them only after a `navigated` press. Running the script again instead would
     * press again, and loop.
     */
    ran?: ScriptProgress
    /** Where each step began, by step index: what Back restores when it returns to a step without replaying. */
    entries?: Record<string, string>
    /**
     * Where the step's entry script left the page, once it has (safeinsights/sssb#665). An engine that mounts somewhere
     * else (a server host's page the browser's Back loaded) comes up derailed rather than run the step there.
     */
    place?: string
}

/** How far a step's entry script has got (`ResumeMarker.ran`). */
interface ScriptProgress {
    idx: number
    done: number
    at: string
    pressed?: boolean
    /** The last press loaded another document (a link the app did not take over): the page that opens resumes after it. */
    navigated?: boolean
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

/**
 * Whether a place read back from the marker is one of this page's own: Back navigates to it, so a value written by
 * anything else on the origin (a `javascript:` URL, another site) is never followed.
 */
export function isOwnPlace(at: string): boolean {
    try {
        const url = new URL(at)
        const here = window.location
        return (
            ['http:', 'https:', 'file:'].includes(url.protocol) &&
            url.protocol === here.protocol &&
            url.origin === here.origin
        )
    } catch {
        return false
    }
}

function readEntries(value: unknown): Record<string, string> {
    const entries: Record<string, string> = {}
    if (typeof value !== 'object' || value === null) return entries
    for (const [step, at] of Object.entries(value))
        if (/^\d+$/.test(step) && typeof at === 'string' && isOwnPlace(at)) entries[step] = at
    return entries
}

/** A URL without its fragment: two that match differ only in their hash route, which moves without a reload. */
function documentOf(href: string): string {
    try {
        const url = new URL(href)
        url.hash = ''
        return url.href
    } catch {
        return href
    }
}

/** A real-time wait, whatever the driver's speed. */
const sleepReal = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Wait until `done` answers true, looking again at each of the driver's looks (`nextLook`), for `ms` at most (real time). */
async function waitUntil(done: () => boolean, ms: number): Promise<void> {
    const until = Date.now() + ms
    while (!done() && Date.now() < until) await nextLook()
}

/**
 * Whether this page load began under a tour that another page load left, which a host whose world lives in the page
 * (`worldSurvivesReload: false`) ends rather than resumes. Read it before the engine's first effect, which clears the
 * marker: `DemoShell` lands on its welcome page then (safeinsights/sssb#1139).
 */
export function reloadEndedATour(): boolean {
    const marker = readResumeMarker()
    // As the engine reads it: a marker of a tour the app no longer registers is no tour to end.
    if (marker === null || !appTours.some((candidate) => candidate.id === marker.tourId)) return false
    return marker.pageLoad !== PAGE_LOAD_ID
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
            pageLoad?: unknown
            replay?: { to?: unknown } | null
            ran?: {
                idx?: unknown
                done?: unknown
                at?: unknown
                pressed?: unknown
                navigated?: unknown
            } | null
            entries?: unknown
            place?: unknown
        }
        if (typeof parsed.tourId !== 'string' || typeof parsed.idx !== 'number') return null
        const misses = Array.isArray(parsed.misses) ? parsed.misses.filter(isMiss).map(withStep) : []
        const { replay, ran } = parsed
        return {
            tourId: parsed.tourId,
            idx: parsed.idx,
            misses,
            baselines: readBaselines(parsed.baselines),
            entries: readEntries(parsed.entries),
            ...(typeof parsed.place === 'string' && isOwnPlace(parsed.place) ? { place: parsed.place } : {}),
            ...(parsed.intro === true ? { intro: true } : {}),
            ...(typeof parsed.pageLoad === 'string' ? { pageLoad: parsed.pageLoad } : {}),
            ...(typeof replay?.to === 'number' ? { replay: { to: replay.to } } : {}),
            ...(typeof ran?.idx === 'number' && typeof ran.done === 'number' && typeof ran.at === 'string'
                ? {
                      ran: {
                          idx: ran.idx,
                          done: ran.done,
                          at: ran.at,
                          ...(ran.pressed === true ? { pressed: true } : {}),
                          ...(ran.navigated === true ? { navigated: true } : {}),
                      },
                  }
                : {}),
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
 * Whether a job could be the viewer's own (safeinsights/sssb#579): in their tenant and, where it belongs to a team, one of
 * theirs. A job of the kind that another tenant, or a team the viewer is not in, made inside the step's window is not the
 * step's. No host says which of the viewer's teams is active, so a job of another of their own teams still matches. With
 * no viewer (signed out), every row may be.
 */
export function viewersJob(row: WorldJobLike, viewer: Person | null): boolean {
    if (!viewer) return true
    if (row.tenantSlug !== viewer.tenantSlug) return false
    if (row.orgSlug === null || !viewer.orgs) return true
    return viewer.orgs.some((membership) => membership.orgSlug === row.orgSlug)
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

/**
 * The light of a SHOW-ONLY step (safeinsights/sssb#1133): one that lights a target and gives Next nothing to do (no
 * `advance`, no `switchTo`), so a click in the light can only mean Next. Null for any other step.
 */
export function showOnlyLight(step: TourStep | undefined): string | null {
    if (!step?.spotlight || (stepAdvance(step)?.length ?? 0) > 0) return null
    return step.spotlight
}

/**
 * What a click inside a light presses itself (safeinsights/sssb#1133): the controls a click activates. A press on one
 * inside the light is handed to it, as the ghost presses (`el.click()`), rather than taken for Next.
 */
const CLICK_CONTROL = [
    'a[href]',
    'button',
    'summary',
    'input[type="checkbox"]',
    'input[type="radio"]',
    'input[type="button"]',
    'input[type="submit"]',
    'input[type="reset"]',
    'input[type="image"]',
    'input[type="file"]',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
].join(', ')

/**
 * A field inside a light: the keyboard guard holds what the viewer would type into it while the tour runs, so a click on
 * one is neither Next nor its own; it asks, as a click off the light does.
 */
const FIELD =
    'input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"], [role="slider"]'

/**
 * Where a click lands in `root` (the light, or a layer a click forwarded from it opened): on a control in it (the
 * control, which gets the click), on a label (its control's: forwarded where that is a click control, a field where it
 * is one, `rest` where it is neither or has none), on a field (`'field'`), or elsewhere in it (`rest`). The light
 * (`rest` `'light'`) counts as `rest` even where it is a control itself, since the tour points at it whole; an opened
 * layer that is a control itself is that control.
 */
function judgeIn<Rest extends 'light' | null>(root: Element, top: Element, rest: Rest): HTMLElement | 'field' | Rest {
    const inside = (element: Element | null): element is Element =>
        element !== null && (element !== root || rest === null) && root.contains(element)
    const control = top.closest(CLICK_CONTROL)
    if (inside(control) && control instanceof HTMLElement) return control
    const label = top.closest('label')
    if (inside(label) && label instanceof HTMLLabelElement) {
        const target = label.control
        if (target?.matches(CLICK_CONTROL)) return label
        return target?.matches(FIELD) ? 'field' : rest
    }
    if (inside(top.closest(FIELD))) return 'field'
    return rest
}

/**
 * Where a click at a point lands, judged on the app's topmost element there, under the tour's own layers (the shield
 * the click landed on). In the light (the element the spotlight is on, else the first `selector` matches): what
 * `judgeIn` says, anything not a control or a field being `'light'`, Next. In a layer `opened` names (a menu or a dialog
 * a forwarded click opened, which the app renders outside the light): a control or a field as in the light, and
 * anything else null. Anywhere else, an app layer over the light included (the Simulator panel, a toast): null.
 */
export function lightHit(
    x: number,
    y: number,
    selector: string,
    opened?: (element: Element) => Element | null,
): HTMLElement | 'field' | 'light' | null {
    if (typeof document.elementsFromPoint !== 'function') return null
    try {
        const shown = litTarget()
        const lit = shown?.matches(selector) ? shown : queryNow(selector)
        if (!lit) return null
        const top = document.elementsFromPoint(x, y).find((element) => !isTourLayer(element))
        if (!top) return null
        if (lit.contains(top)) return judgeIn(lit, top, 'light')
        const layer = opened?.(top) ?? null
        return layer ? judgeIn(layer, top, null) : null
    } catch {
        return null // a selector the browser refuses is a miss the light reports, never a crash here
    }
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

/** Whether this document was loaded by the browser's Back or Forward, where the Navigation API says how it was loaded. */
function loadedByTraverse(): boolean {
    if (typeof window === 'undefined') return false
    const navigation = (window as unknown as { navigation?: { activation?: { navigationType?: string } | null } })
        .navigation
    return navigation?.activation?.navigationType === 'traverse'
}

/** The tour itself has just put the page where it is: the derail guard measures from here, and from now (#527). */
function settleDerailGuard(base: { current: string | null }, quietSince: { current: number }) {
    base.current = window.location.href
    quietSince.current = Date.now()
}

/**
 * The `accesskey`s set aside while a tour runs, counted across engines as frames' `inert` is: the browser activates an
 * access key's element itself, which the key guard's `preventDefault` is not relied on to stop (safeinsights/sssb#581).
 */
const accessKeyHolds = new Map<Element, { count: number; key: string }>()

function holdAccessKey(node: Element) {
    const held = accessKeyHolds.get(node)
    if (held) {
        held.count += 1
        return
    }
    takeAccessKey(node)
}

/** A key on a node already held (the page set it again mid-tour) is taken too: the one given back is the latest. */
function takeAccessKey(node: Element) {
    const held = accessKeyHolds.get(node)
    const key = node.getAttribute('accesskey')
    if (held) {
        if (key === null) return
        held.key = key
        node.removeAttribute('accesskey')
        return
    }
    if (key === null) return
    accessKeyHolds.set(node, { count: 1, key })
    node.removeAttribute('accesskey')
}

function releaseAccessKey(node: Element) {
    const held = accessKeyHolds.get(node)
    if (!held) return
    held.count -= 1
    if (held.count > 0) return
    accessKeyHolds.delete(node)
    // A key the page has set again meanwhile is the page's.
    if (!node.hasAttribute('accesskey')) node.setAttribute('accesskey', held.key)
}

/** What Tab may reach while a tour runs: a focusable, enabled control of the tour's own, outside anything hidden. */
const FOCUSABLE = 'button, [href], input:not([type="hidden"]), select, textarea, [tabindex]'

/** Whether a control is drawn: neither it nor anything above it is hidden. */
function drawn(node: HTMLElement): boolean {
    // `hidden` is checked itself: not every engine styles it `display: none` by default.
    if (node.closest('[hidden]')) return false
    if (typeof node.checkVisibility === 'function') return node.checkVisibility({ visibilityProperty: true })
    // `visibility` is inherited, so the node's own says it; `display: none` anywhere above hides it.
    if (getComputedStyle(node).visibility === 'hidden') return false
    for (let at: HTMLElement | null = node; at; at = at.parentElement)
        if (getComputedStyle(at).display === 'none') return false
    return true
}

/** Whether Tab would stop on a control, among `candidates`: in tab order, enabled, drawn, and one stop per radio group. */
function tabStop(node: HTMLElement, candidates: readonly HTMLElement[]): boolean {
    if (node.getAttribute('tabindex') === '-1' || node.hasAttribute('disabled')) return false
    if (node.closest('[aria-hidden="true"], [inert]') || !drawn(node)) return false
    if (node instanceof HTMLInputElement && node.type === 'radio' && node.name) {
        // The group's stop is its checked radio, else its first that Tab could reach, as the browser does.
        const group = candidates.filter(
            (radio): radio is HTMLInputElement =>
                radio instanceof HTMLInputElement &&
                radio.type === 'radio' &&
                radio.name === node.name &&
                radio.form === node.form &&
                !radio.hasAttribute('disabled') &&
                drawn(radio),
        )
        const checked = group.find((radio) => radio.checked)
        return checked ? checked === node : group[0] === node
    }
    return true
}

/**
 * Tab while a tour runs (safeinsights/sssb#581): the app is hidden from assistive technology, so focus must not walk into
 * it. Tab moves among the tour's own controls instead, wrapping at the ends: the bar's, and a stage card's scroll regions
 * (safeinsights/sssb#664: a stage card is no modal), or the guard's prompt's alone while it is up.
 * Inside the prompt its own focus trap already does this, so the guard leaves it be. Answers whether it moved the focus.
 */
export function cycleTourFocus(backwards: boolean): boolean {
    const active = document.activeElement
    const tourDialog = `[${TOUR_CONTROL_ATTR}] [role="dialog"][aria-modal="true"]`
    if (active instanceof Element && active.closest(tourDialog)) return false
    // A prompt fading out is inert: the one to reach is the one arriving, or the bar.
    const dialog = [...document.querySelectorAll<HTMLElement>(tourDialog)]
        .filter((node) => !node.closest('[inert]'))
        .pop()
    const scope = dialog
        ? [dialog]
        : [...document.querySelectorAll<HTMLElement>(`[${TOUR_CONTROL_ATTR}]`)].filter(
              (control) => !control.parentElement?.closest(`[${TOUR_CONTROL_ATTR}]`),
          )
    const candidates = scope.flatMap((root) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)])
    const reachable = candidates.filter((node) => tabStop(node, candidates))
    if (reachable.length === 0) return false
    const at = active instanceof HTMLElement ? reachable.indexOf(active) : -1
    const next =
        at < 0
            ? backwards
                ? reachable.length - 1
                : 0
            : (at + (backwards ? -1 : 1) + reachable.length) % reachable.length
    reachable[next]?.focus({ preventScroll: true })
    return true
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
    /** A switch scene's own heading (`TourSwitchScene.titleKey`), given the pick's name. */
    titleKey?: string
    /** The scene is the tour's first step's: the kit's heading says "You start as", not "Next". */
    first?: boolean
    /** A scene before the viewer's Next: the switcher waits for it. */
    waiting?: boolean
}

/**
 * What the backdrop holds for when Next takes a step's card down (safeinsights/sssb#674): `now`, as the advance begins,
 * and `afterCast`, once a switcher the advance opens has gone. An advance that opens with a switch shows the switcher, a
 * card of its own, first; after it, or with no advance at all, the next step's first card if nothing else moves the page
 * before it (`upcomingStage`). An advance that does anything else first holds nothing: the viewer watches it.
 */
export function holdOnNext(
    advance: readonly TourAction[] | undefined,
    after: TourStep | undefined,
): { now: 'scene' | 'card' | null; afterCast: 'scene' | 'card' | null } {
    const quiet = !advance || advance.every((action) => action[0] === 'switchTo')
    const afterCast = quiet && after ? upcomingStage(after, 0) : null
    return { now: advance?.[0]?.[0] === 'switchTo' ? 'scene' : afterCast, afterCast }
}

/** A card is going: the cursor sets off only once it has faded (./driver.ts `holdCursorFor`, safeinsights/sssb#674). */
function leaveStage() {
    holdCursorFor(motionMs(tourPace().cardFadeOutMs))
}

/**
 * The card a step opens with when nothing runs before it (safeinsights/sssb#674), from its action at `from` on: a show
 * action there (`'card'`), or, once its script has no action left, a switch scene (`'scene'`). Null when anything else
 * comes first, or no card at all: the backdrop then has nothing to hold for.
 */
export function upcomingStage(step: TourStep, from: number): 'scene' | 'card' | null {
    const script = step.script ?? []
    if (from < script.length) {
        const kind = script[from]?.[0]
        return kind === 'showEmail' || kind === 'showJob' || kind === 'showActor' ? 'card' : null
    }
    return step.switchTo ? 'scene' : null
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
        /**
         * Whether this host's world outlives a reload of the page (safeinsights/sssb#619). A server host's does (it is in
         * the database), and a reload there, which a snapshot restore, a person switch or a flag flip makes, resumes the
         * tour on its step. A host whose world lives in the page (the static demo) passes `false`: a reload while a tour
         * runs is asked about first, and one made anyway ends the tour, with a notice, rather than resuming its step in a
         * fresh world; a remount within the same page still resumes. Default `true`.
         */
        worldSurvivesReload?: boolean
        /**
         * Told once a tour this engine was running ends (safeinsights/sssb#1133): its id, and whether the viewer finished
         * it. Called after the commit that ends it, so a tour it starts (`startTour`) takes the page over cleanly.
         */
        onTourEnd?: ((end: TourEnd) => void) | undefined
    } = {},
): ToursHandle {
    const { onSnapshot, stage: source, worldSurvivesReload = true, onTourEnd } = options
    const t = useTranslations()
    const tKit = useTranslations('simulator')
    const [activeId, setActiveId] = useState<string | null>(null)
    // The tour's opening page is up (`TourDefinition.intro`): `idx` is 0, and its step has not begun.
    const [introUp, setIntroUp] = useState(false)
    const [idx, setIdx] = useState(-1)
    const [advancing, setAdvancing] = useState(false)
    // The run token of the step whose entry (its wait for a light, then its script) is under way, or null: the bar's
    // `data-driving` (safeinsights/sssb#711), with `advancing` and a replay.
    const [entering, setEntering] = useState<number | null>(null)
    /**
     * The step (0-based) that has SETTLED (safeinsights/sssb#920), or -1: its entry is over (the wait for a light that goes
     * first, its script, every card the script put up), its light has reached a verdict (lit and checked, or missed), and
     * a switch scene's cast switcher is up or missed. Nothing more is recorded against the step until Next, so this is when
     * the bar's miss count is the step's own. The bar says so as `data-step-settled`, which a walk waits for before it
     * reads `data-step-misses` (`@sssb/kit/testing/e2e`).
     */
    const [settledStep, setSettledStep] = useState(-1)
    /**
     * The entry whose press is loading another document: its unwinding leaves `entering` set until the page has had
     * `OWN_MOVE_UNLOAD_MS` to go, so the bar is not at rest on the page that is leaving.
     */
    const leavingRef = useRef<number | null>(null)
    /**
     * The Next whose `advance` is running, by its run token, and whether a press in it has started a move to another
     * document (`moved`, set by the own-move record's `navigate`): the next step then waits for the page to go rather than
     * enter on the document that is leaving (safeinsights/sssb#760).
     */
    const advanceMoveRef = useRef<{ token: number; moved: boolean } | null>(null)
    /**
     * The step a Next has just entered after its advance: until that step's script first presses something, and for
     * `OWN_MOVE_UNLOAD_MS` at most, a move to another document that its page starts is the advance's, landing late (a
     * handler that awaits a request, then assigns), and the page that loads enters the step afresh
     * (safeinsights/sssb#760).
     */
    const lateAdvanceRef = useRef<{ idx: number } | null>(null)
    /**
     * Whether the engine is mounted: what ends after it is gone (an entry cut short, a wait for an unload) sets no state
     * (safeinsights/sssb#785).
     */
    const engineMountedRef = useRef(false)
    /** The waits for a page to unload (`afterUnloadWait`): let go when the engine unmounts (safeinsights/sssb#785). */
    const unloadWaitsRef = useRef(new Set<number>())
    const [spotlight, setSpotlight] = useState<string | null>(null)
    const [misses, setMisses] = useState<StepMiss[]>([])
    const [showProblems, setShowProblems] = useState(false)
    const [derailed, setDerailed] = useState(false)
    /** `derailed` as of the last commit, for a wait that outlives the render it began in (`pageStayed`). */
    const derailedRef = useRef(false)
    useEffect(() => {
        derailedRef.current = derailed
    })
    /**
     * The step whose script press was taken to have never left its page (`pageStayed`), the miss it recorded and the run
     * it was in: if that page goes after all, later than the wait for it (a cold server's answer), and no other move has
     * replaced the press's in the meantime, the new page carries on after the press, without the miss (`onPageHide`).
     */
    const stayedRef = useRef<{ tourId: string; idx: number; miss: TourMiss; token: number } | null>(null)
    const [report, setReport] = useState<{ steps: number; misses: StepMiss[] } | null>(null)
    const [speed, setSpeed] = useState<TourSpeed>('normal')
    // The click guard's prompt (safeinsights/sssb#520): up after a stray click or Esc, until Continue or Leave.
    const [guardPrompt, setGuardPrompt] = useState(false)
    // What raised it: a stray click or Esc, or the browser's own Back, Forward or address bar (safeinsights/sssb#665).
    const [guardReason, setGuardReason] = useState<'click' | 'browser'>('click')
    // The browser's move the prompt is holding, which "Leave the tour" makes once the tour has ended.
    const heldMoveRef = useRef<HeldMove | null>(null)
    // Stops the navigation guard from watching (`watchNavigation`): Leave stops it before it makes the held move.
    const stopNavigationRef = useRef<(() => void) | null>(null)
    // A start is building its world (a reset, a preset): the shield is already up, so a click cannot change the world
    // the tour is about to describe, but there is no step to prompt about yet.
    const [starting, setStarting] = useState(false)
    // The tour stage's card (the cast switcher), and the pick it waits for.
    const [castStage, setCastStage] = useState<CastStage | null>(null)
    // The kind of card the story shows next with nothing between (`upcomingStage`): the backdrop that is up waits for it.
    const [stageHold, setStageHold] = useState<'scene' | 'card' | null>(null)
    // Read by the driver's stage actions, which run after the render that put the stage up.
    const castStageRef = useRef<CastStage | null>(null)
    useEffect(() => {
        castStageRef.current = castStage
    }, [castStage])
    // A switch under way answers `cancelled` through this when the stage comes down first.
    const cancelSwitchRef = useRef<(() => void) | null>(null)
    // Set when a switch in the step's advance did not happen: the story must not move on as someone it is not.
    const holdStepRef = useRef(false)
    // A show action's card (`showEmail`, `showJob`, `showActor`), and the actor-log subscription an actor card holds.
    const [card, setCard] = useState<StageCard | null>(null)
    // Whether a show action's card is up, as the engine last put it: only a card that was up has a fade to wait out.
    const cardUpRef = useRef(false)
    // What the backdrop holds for once the switcher an advance opened has gone (`holdOnNext`).
    const afterCastHoldRef = useRef<'scene' | 'card' | null>(null)
    const actorLogOffRef = useRef<(() => void) | null>(null)
    // Each step's baseline (see StageBaseline), and the first step's read while its script waits on it.
    const baselinesRef = useRef<StageBaselines>({})
    const baselinePendingRef = useRef<Promise<void> | null>(null)
    /**
     * A light-first step's script waiting for its light (`goto`, safeinsights/sssb#668): the step's run token, a way to
     * cut the wait short, and `ready`, after which the script has begun (a step waits only when it has a script to run). Next awaits it, so the script it fast-forwards is
     * never one that has not started yet (and would then never run).
     */
    const entryWaitRef = useRef<{ token: number; hurry: () => void; ready: Promise<void> } | null>(null)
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
    // Back is replaying the tour to this step under the veil (safeinsights/sssb#614), or null.
    const [replayTo, setReplayTo] = useState<number | null>(null)
    // The step a replay is running now: the hold is the one that step would have.
    const [replayStep, setReplayStep] = useState(-1)
    const replayToRef = useRef<number | null>(null)
    useEffect(() => {
        replayToRef.current = replayTo
    }, [replayTo])
    // Bumped to make a commit the replay can wait for (`nextCommit`).
    const [, setCommitTick] = useState(0)
    // A tour ended because the page reloaded on a host whose world does not outlive it (safeinsights/sssb#619).
    const [reloadNotice, setReloadNotice] = useState(false)
    // Where each step began (Back restores it), and how far the current step's script got (`ResumeMarker.ran`).
    const entriesRef = useRef<Record<string, string>>({})
    const ranRef = useRef<ScriptProgress | null>(null)
    // Mirrors the viewer's speed, so the speed a replay borrows goes back to theirs.
    const speedRef = useRef<TourSpeed>('normal')
    // The actors whose card the current step has put up (`heldActors`), and the step it is.
    const shownActorsRef = useRef<{ idx: number; actors: Set<string> }>({ idx: -1, actors: new Set() })
    // Bumped when a card lets its actor go, so the hold is set again.
    const [holdTick, setHoldTick] = useState(0)
    // This engine, as the owner of the page's hold and pace (`pageSettings`).
    const [settingsOwner] = useState(() => ({}))
    // Counts the viewer's Next presses: a switch scene that opens late does not open once Next has been pressed.
    const nextPressesRef = useRef(0)

    // Read by the scroll listener, which is registered once and must not be re-registered per step.
    // Synced in an effect rather than written during render: a ref write during render is banned
    // (react-hooks/refs), and this is the same "mirror state for a listener" shape world.ts uses.
    const idxRef = useRef(idx)
    useEffect(() => {
        idxRef.current = idx
    }, [idx])
    // Read by the keyboard guard, registered once per tour (Enter is not Next while the prompt is asking), and by a Next
    // that waits for its advance's page to unload.
    const guardPromptRef = useRef(guardPrompt)
    useEffect(() => {
        guardPromptRef.current = guardPrompt
    }, [guardPrompt])
    // Where the step's script left the page, captured when its entry script finishes: the derail guard's reference,
    // the source of the resume marker's `place`, and `recover`'s fallback when it cannot replay.
    const stepLocationRef = useRef<string | null>(null)
    // The step whose entry script has finished, and where it left the page: the resume marker's `place` (#665).
    const settledRef = useRef<{ idx: number; at: string } | null>(null)
    // The derail guard's baseline, and when the tour last moved the page itself (a script ended, the opening page
    // went up): a location change that may have landed within one poll of that is the tour's own (#527).
    const derailBaseRef = useRef<string | null>(null)
    const quietSinceRef = useRef(0)
    /** The tour itself has just put the page where it is: that is where the derail guard measures from. */
    const settleDerail = () => settleDerailGuard(derailBaseRef, quietSinceRef)
    /** This step's entry script is still waiting for its light (`goto`): the tour has the page, as when it drives. */
    const awaitingLight = () => entryWaitRef.current !== null && entryWaitRef.current.token === runTokenRef.current
    /** The tour moved the page itself within the last poll: a move that lands now is its own, late (#527). */
    const justMoved = () => Date.now() - quietSinceRef.current <= DERAIL_POLL_MS
    /**
     * Run `then` once a page that has started to leave has had `ms` (`OWN_MOVE_UNLOAD_MS` unless said) to go: it is still
     * here, so the move never unloaded it (a 204, a download, a declined `beforeunload`), or is slow. Never after the
     * engine unmounts, whose state is gone by then (safeinsights/sssb#785).
     */
    const afterUnloadWait = (then: () => void, ms = OWN_MOVE_UNLOAD_MS) => {
        if (!engineMountedRef.current) return
        const wait = window.setTimeout(() => {
            unloadWaitsRef.current.delete(wait)
            then()
        }, ms)
        unloadWaitsRef.current.add(wait)
    }
    // Bumped on every goto and end, so a script that finishes AFTER the viewer pressed Back cannot light that
    // abandoned step's spotlight on the screen they are now looking at, and a Next whose advance script was
    // running when the viewer pressed Exit cannot re-open the tour they just closed.
    const runTokenRef = useRef(0)
    // A `beforeunload` came on a host that reloads on a world change, and no Next has been pressed since: the page may be
    // on its way out, and what misses there (the next step's script on the document being replaced) is not the tour's.
    const unloadingRef = useRef(false)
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
    // The tour as its bar shows it (safeinsights/sssb#1133): what an app reads through `useRunningTour`.
    const running: RunningTour | null =
        touring && tour ? { id: tour.id, step: introUp ? 0 : idx + 1, total: tour.steps.length } : null
    // The id of the tour this engine runs, as of the last commit, until an end is noted for it (`noteEnd`), so one run
    // reports one end.
    const runningIdRef = useRef<string | null>(null)
    // Ends noted since the last commit, told to `onTourEnd` after the next one.
    const endsRef = useRef<TourEnd[]>([])
    /**
     * What clicks forwarded from a show-only light opened on this step (its run token): the elements the page gained
     * within `OPENED_WINDOW_MS` of one (a menu's dropdown, a dialog, which the app portals outside the light, into a
     * portal node of its own or one shared with the rest of the page), whose controls the viewer can still use.
     */
    const openedRef = useRef<{
        token: number
        roots: Set<Element>
        observer: MutationObserver | null
        timer: number | undefined
    } | null>(null)
    /** Stop watching for what forwarded clicks open, and forget what they opened. */
    function forgetOpened() {
        const opened = openedRef.current
        if (!opened) return
        opened.observer?.disconnect()
        window.clearTimeout(opened.timer)
        openedRef.current = null
    }
    /** A click is about to be forwarded: watch what the page gains for `OPENED_WINDOW_MS`, as this step's. */
    function watchOpened() {
        const token = runTokenRef.current
        if (openedRef.current?.token !== token) {
            forgetOpened()
            openedRef.current = { token, roots: new Set(), observer: null, timer: undefined }
        }
        const opened = openedRef.current!
        if (typeof MutationObserver === 'undefined') return
        if (!opened.observer) {
            opened.observer = new MutationObserver((records) => {
                for (const record of records)
                    for (const node of record.addedNodes) {
                        if (!(node instanceof Element) || isTourLayer(node)) continue
                        // A portal node the page's layers share (Mantine's): what it holds now is the click's, and what
                        // it gains after the window is not, so it is never a root itself.
                        if (node.matches(SHARED_PORTAL)) for (const child of node.children) opened.roots.add(child)
                        else opened.roots.add(node)
                    }
            })
            opened.observer.observe(document.body, { childList: true, subtree: true })
        }
        window.clearTimeout(opened.timer)
        opened.timer = window.setTimeout(() => {
            opened.observer?.disconnect()
            opened.observer = null
        }, OPENED_WINDOW_MS)
    }
    const onTourEndRef = useRef(onTourEnd)
    useEffect(() => {
        onTourEndRef.current = onTourEnd
    })

    // Mirrors the misses state for end(): next()'s closure predates any miss its own advance script
    // records, so the run report must read the CURRENT list, not the render-time one — a final-step
    // advance miss would otherwise vanish from the report (and from the CI gate that asserts on it).
    const missesRef = useRef<StepMiss[]>([])
    const addMiss = useCallback((miss: TourMiss, step: number) => {
        // An engine that has unmounted records nothing: its state is gone, and the engine that mounts next (if any) runs the
        // step again from the resume marker, which a late miss of this one's must not change.
        if (!engineMountedRef.current) return
        // On a page that may be on its way out, a miss is the outgoing document's, not the tour's.
        if (unloadingRef.current) return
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
    const spotlightMissFor = useCallback(() => {
        const step = idxRef.current
        return (miss: TourMiss) => addMiss(miss, step)
    }, [addMiss])
    const spotlit = useSpotlight({ spotlight, touring, missFor: spotlightMissFor })

    /** Restore the misses and the baselines a reload or a remount carried over in the resume marker. */
    function carryMarker(marker: ResumeMarker) {
        missesRef.current = marker.misses ?? []
        setMisses(missesRef.current)
        baselinesRef.current = marker.baselines ?? {}
        entriesRef.current = marker.entries ?? {}
    }

    /**
     * The resume marker for a step of a tour: where it stands, the misses so far, the baselines, where each step began,
     * this page load, and how far the step's script has got on it.
     */
    function markerFor(tourId: string, stepIndex: number): ResumeMarker {
        const ran = ranRef.current
        return {
            tourId,
            idx: stepIndex,
            misses: missesRef.current,
            baselines: baselinesRef.current,
            entries: entriesRef.current,
            pageLoad: PAGE_LOAD_ID,
            ...(ran?.idx === stepIndex ? { ran } : {}),
            ...(settledRef.current?.idx === stepIndex ? { place: settledRef.current.at } : {}),
        }
    }

    /** Raise the guard's prompt: for a stray click or Esc, or for the browser's own move, which Leave then makes. */
    function raisePrompt(reason: 'click' | 'browser', move: HeldMove | null = null) {
        heldMoveRef.current = move
        setGuardReason(reason)
        setGuardPrompt(true)
    }

    /** Take the prompt down: Continue, Esc, Leave or a derail (`derailNow`). A move it held is dropped. */
    function closePrompt() {
        heldMoveRef.current = null
        setGuardPrompt(false)
    }

    /** Wait for the next commit, making one: the world a host has just changed is then the one the engine reads. */
    async function nextCommit(): Promise<void> {
        const committed = new Promise<void>((resolve) => commitWaitersRef.current.push(resolve))
        setCommitTick((tick) => tick + 1)
        await withinDeadline(committed)
    }

    /**
     * What a step's entry script reports as it goes (`runScript`'s `onProgress` and `onPress`), kept in the resume marker
     * `marker()` writes: how far it has got, so a remount it causes carries on after it (#567).
     */
    function progressInto(token: number, stepIndex: number, marker: () => ResumeMarker) {
        const keep = (progress: ScriptProgress) => {
            if (runTokenRef.current !== token) return
            ranRef.current = progress
            writeResumeMarker(marker())
        }
        return {
            onProgress: (done: number) => keep({ idx: stepIndex, done, at: window.location.href }),
            onPress: (index: number, navigates: boolean) => {
                // From the step's first press on, a move its page starts may be the step's own.
                if (lateAdvanceRef.current?.idx === stepIndex) lateAdvanceRef.current = null
                keep({
                    idx: stepIndex,
                    done: index + 1,
                    at: window.location.href,
                    pressed: true,
                    ...(navigates ? { navigated: true } : {}),
                })
                // The page is leaving for the document the press opened: nothing more runs here (a replay included).
                if (navigates && runTokenRef.current === token) {
                    // Still driving while the document goes: a spec that waits for `data-driving` to clear must not
                    // read this page as at rest (the next one sets it again as it resumes the step).
                    leavingRef.current = token
                    runTokenRef.current += 1
                    cancelScript()
                }
            },
        }
    }

    /**
     * Wait, `PEOPLE_DEADLINE_MS` at most, for the host's people (a server host's arrive with its first summary after a
     * reload): a switch made before then would find no one and miss.
     */
    async function peopleLoaded(): Promise<void> {
        await waitUntil(() => (sourceRef.current?.people().length ?? 1) > 0, PEOPLE_DEADLINE_MS)
    }

    /** The driver's speed back to the viewer's own, after a replay borrowed it. */
    function restoreSpeed() {
        setDriverSpeed(TOUR_SPEEDS[speedRef.current])
    }

    /**
     * Build a tour's start world through the host (`onSnapshot`), racing a deadline (safeinsights/sssb#580): the miss it
     * left, or null. A host that could not produce it answers false; one whose request failed outright (a network error,
     * a throw) is the same miss, never an unhandled rejection; one that never answers is a miss of its own.
     */
    function buildWorld(snapshot: string): Promise<TourMiss | null> {
        const produce = onSnapshot
        if (!produce) return Promise.resolve(null)
        return trackStart(
            withinDeadline(
                Promise.resolve()
                    .then(() => produce(snapshot))
                    .catch(() => false as const),
                START_DEADLINE_MS,
            ).then((outcome) =>
                outcome === null
                    ? { action: 'snapshot', target: `${snapshot} (no answer)` }
                    : outcome.value === false
                      ? { action: 'snapshot', target: snapshot }
                      : null,
            ),
        )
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

    /**
     * Start a step's record of the cards it has put up (`heldActors`): none yet, but for the `showActor` actions among the
     * first `ran` actions of its script, which a remount that carries on mid-script will not run again.
     */
    function markShown(stepIndex: number, script: readonly TourAction[] | undefined, ran: number) {
        const actors = new Set<string>()
        for (const action of (script ?? []).slice(0, ran)) if (action[0] === 'showActor') actors.add(action[1].actor)
        shownActorsRef.current = { idx: stepIndex, actors }
        setHoldTick((count) => count + 1)
    }

    /** Take a show action's card down, and stop hearing its actor. */
    function closeCard() {
        actorLogOffRef.current?.()
        actorLogOffRef.current = null
        setCard(null)
        if (cardUpRef.current) leaveStage()
        cardUpRef.current = false
    }

    /**
     * Put a show action's card up; an actor card hears its actor's log from this moment on (./actor-log-bus.ts), and then
     * lets the actor go, which the tour held until now (`heldActors`).
     */
    function openCard(next: StageCard, stepIndex: number) {
        closeCard()
        // One card at a time: the cast switcher gives way.
        setCastStage(null)
        setStageHold(null)
        if (next.variant === 'actor') {
            actorLogOffRef.current = subscribeActorLog((actor, entry) => {
                if (actor !== next.actor) return
                setCard((current) =>
                    current?.variant === 'actor' && current.actor === actor
                        ? { ...current, entries: heardNext(current.entries, entry, current.job?.id ?? null) }
                        : current,
                )
            })
            // Its step's card is up: that step lets the actor go (`heldActors`).
            const shown = shownActorsRef.current
            if (shown.idx !== stepIndex) shownActorsRef.current = { idx: stepIndex, actors: new Set() }
            shownActorsRef.current.actors.add(next.actor)
            setHoldTick((count) => count + 1)
        }
        cardUpRef.current = true
        setCard(next)
    }

    /** Take the stage down; a switch still under way is answered `cancelled`, so no script waits on it for ever. */
    function clearStage() {
        cancelSwitchRef.current?.()
        cancelSwitchRef.current = null
        setCastStage(null)
        setStageHold(null)
        afterCastHoldRef.current = null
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

    /**
     * The job a step's own Next started: the OLDEST of the kind in the step's window (a retry or a later run is newer),
     * in the viewer's tenant and, if it belongs to a team, one of theirs (safeinsights/sssb#579), or why the tour can never
     * show one.
     */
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
        const viewer = world.people().find((row) => row.key === world.viewpoint()) ?? null
        return [...rows].reverse().find((row) => row.kind === kind && viewersJob(row, viewer)) ?? null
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
            return email ? { open: () => openCard({ variant: 'email', email, match: request.match }, stepIndex) } : null
        }
        if (request.variant === 'job') {
            const job = await findJob(request.kind, stepIndex, phase)
            if (job === null || 'miss' in job) return job
            return { open: () => openCard({ variant: 'job', job }, stepIndex) }
        }
        const { actor, titleKey, job: kind, outside } = request.card
        if (kind === undefined)
            return {
                open: () => openCard({ variant: 'actor', actor, titleKey, entries: [], job: null, outside }, stepIndex),
            }
        const job = await findJob(kind, stepIndex, phase)
        if (job === null || 'miss' in job) return job
        return { open: () => openCard({ variant: 'actor', actor, titleKey, entries: [], job, outside }, stepIndex) }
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
            // A switch scene's pick keeps its reason up while the cursor makes it (no longer waiting: Next was pressed).
            const scene = castStageRef.current
            const staged = scene?.target === person && scene.reasonKey !== undefined
            setCastStage((current) =>
                current?.target === person && current.reasonKey !== undefined
                    ? { ...current, waiting: false }
                    : { target: person },
            )
            // The switcher is up: what the backdrop holds for now is what comes after it.
            setStageHold(afterCastHoldRef.current)
            return { tile: `[data-testid="tour-cast-${person}"]`, ...(staged ? { staged } : {}) }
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
            leaveStage()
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
            setStageHold(null)
            return
        }
        closeCard()
        setStageHold(null)
        setCastStage({
            target: scene.person,
            reasonKey: scene.reasonKey,
            ...(scene.titleKey === undefined ? {} : { titleKey: scene.titleKey }),
            first: stepIndex === 0,
            waiting: true,
        })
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
        setReplayTo(null)
        setReplayStep(-1)
        restoreSpeed()
        ranRef.current = null
        setAdvancing(false)
        // An entry script still unwinding from a sleep is not driving the opening page.
        setEntering(null)
        setSettledStep(-1)
        setActiveId(tourId)
        setIdx(0)
        setIntroUp(true)
        // The opening page: the first step's cards are all to come, so its actors are held.
        markShown(-1, undefined, 0)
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

    /**
     * Enter a step: its narration, its entry script, then its light. `from` resumes the script after the actions a remount
     * on the same page found already run (`ResumeMarker.ran`).
     */
    function goto(tourId: string, next: number, from = 0) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        const step = target?.steps[next]
        if (!target || !step) return
        // An engine another mount idled drives again only once it holds the driver, which stops that other one.
        holdDriver()
        cancelScript()
        const token = (runTokenRef.current += 1)
        setEntering(token)
        setSettledStep(-1)
        stayedRef.current = null
        // A replay that was under way has handed over (or was abandoned): the veil lifts and the viewer's speed is back.
        setReplayTo(null)
        setReplayStep(-1)
        restoreSpeed()
        // The step's script has not finished here yet: no place for a remount to measure from.
        settledRef.current = null
        // Where the step begins (Back returns here without replaying), unless a remount carries on its script mid-way.
        if (from === 0) entriesRef.current = { ...entriesRef.current, [String(next)]: window.location.href }
        // The step's own cards are yet to come, but for those a script carried on mid-way has already put up.
        markShown(next, step.script, from)
        ranRef.current = { idx: next, done: from, at: window.location.href }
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
        // A step that opens with a card, nothing before it: the backdrop up from the card before waits for it.
        setStageHold(upcomingStage(step, from))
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
        // The tour has just put the page here (an advance, a recovery's return, a resume): the derail guard measures from
        // here, so the step's own route change landing within one poll is not taken for the viewer's.
        settleDerail()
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
        // A step that lights first: its script waits for the light to SETTLE (safeinsights/sssb#668). The light's reveal
        // scrolls smoothly at Slow and Normal, and the script's first action reveals a control inside the target: started
        // together, the later smooth scroll cancels the earlier one, and the light's target can end under the bar. Once
        // the light has settled, the control inside it is in view, so one reveal serves both. Capped
        // (`lightSettleCapMs`), and cut short by a Next pressed meanwhile (`entryWaitRef`), which then fast-forwards the
        // script as it would one under way rather than skipping it. A step with nothing left to run has no race: it does
        // not wait.
        if (litFirst && lit !== null && (step.script?.length ?? 0) > from) {
            let hurry: () => void = () => undefined
            const hurried = new Promise<void>((resolve) => {
                hurry = resolve
            })
            ready = Promise.all([ready, Promise.race([lightSettled(lit, lightSettleCapMs()), hurried])]).then(
                () => undefined,
            )
            entryWaitRef.current = { token, hurry, ready }
        }
        void ready
            .then(() => {
                if (runTokenRef.current !== token) return undefined
                // The wait is over and the script drives from here (`runScript` counts it as driving at once).
                if (entryWaitRef.current?.token === token) entryWaitRef.current = null
                const progress = progressInto(token, next, () => markerFor(tourId, next))
                return runScript(step.script, (miss) => addMiss(miss, next), {
                    phase: 'script',
                    stage: bridgeFor(target, next, 'script'),
                    from,
                    ...progress,
                    onProgress: (done: number) => {
                        // The first action has run: whatever card it was, it is up or it missed, and holds nothing more.
                        if (done > from && runTokenRef.current === token) setStageHold(null)
                        progress.onProgress(done)
                    },
                })
            })
            .then(() => {
                if (runTokenRef.current !== token) return
                finishEntry(token, target, step, next, lit)
            })
            // The entry is over, run or abandoned; a later step's own entry is not this one's to clear.
            .finally(() => {
                const clear = () => {
                    if (engineMountedRef.current) setEntering((current) => (current === token ? null : current))
                }
                // A press's document that never comes (a declined `beforeunload`, a 204, a download) leaves this one
                // in place: it is at rest after all, once the wait for an unload has run out, and the press is the step's
                // miss once the longer wait for a slow page has too.
                if (leavingRef.current === token) {
                    // What the story is when the wait begins: a Next pressed or a derail meanwhile has moved it on, though
                    // neither moves the run token until it lands.
                    const presses = nextPressesRef.current
                    afterUnloadWait(clear)
                    afterUnloadWait(() => {
                        if (nextPressesRef.current === presses && !derailedRef.current)
                            pageStayed(token + 1, target, step, next, lit)
                    }, PRESS_STAYED_MS)
                } else clear()
            })
    }

    /**
     * The rest of a step's entry once its script has ended (or was cut, `pageStayed`): where the step left the viewer, its
     * light or its switch scene, then settled. `token` is the run the step is in now.
     */
    function finishEntry(token: number, target: TourDefinition, step: TourStep, next: number, lit: string | null) {
        const tourId = target.id
        // The baseline for the derail guard is where the STEP left the viewer, not where it
        // started — a step whose script navigates has moved the story on purpose.
        stepLocationRef.current = window.location.href
        settleDerail()
        // And the resume marker keeps it: an engine that mounts somewhere else comes up derailed (#665). Only while
        // the marker still names this step: a Next pressed as the script ended has already moved it on.
        settledRef.current = { idx: next, at: window.location.href }
        const current = readResumeMarker()
        if (current?.tourId === tourId && current.idx === next && !current.intro && !current.replay)
            writeResumeMarker({ ...current, place: window.location.href })
        // A lit target the script replaced is found again by the light itself (./spotlight.tsx).
        setSpotlight(lit)
        // The script is over: only a switch scene still to open holds the backdrop now.
        if (!step.switchTo) setStageHold(null)
        if (step.switchTo) {
            // A host that has just reloaded may not have its people yet: the scene waits for them a moment.
            const presses = nextPressesRef.current
            const open = (tries: number): void => {
                void peopleLoaded().then(() => {
                    // Not once the viewer has pressed Next: the switch is then under way, and its own stage is up.
                    if (runTokenRef.current !== token || nextPressesRef.current !== presses) return
                    // People still to come (a slow first summary): wait a while longer, then call the pick missing.
                    if ((sourceRef.current?.people().length ?? 1) === 0 && tries > 1) open(tries - 1)
                    else {
                        openScene(target, step, next)
                        // The scene is up, or its pick is the step's miss: nothing more comes before Next.
                        settleStep(token, next)
                    }
                })
            }
            open(SCENE_PEOPLE_TRIES)
        } else if (lit === null) settleStep(token, next)
        else settleOnLight(token, next, lit)
        // The ghost leaves focus where it typed. Take it back to the page, so a key the viewer presses next
        // scrolls rather than reaching the app's field (the guard holds it either way); the value stays.
        releaseAppFocus()
    }

    /**
     * A press in the step's script started a move to another document, and the page is still here `PRESS_STAYED_MS`
     * later (a 204, an attachment, a declined `beforeunload`; safeinsights/sssb#1004). The press ended the
     * script and moved the run on (`onPress`), so `token` is the run after it: if it is still the run (no Back, Exit or
     * remount since; the caller has checked that no Next was pressed and nothing derailed, which move no token), the press
     * is the step's miss, naming it and how many actions after it did not run, and the step finishes as one whose script
     * ended, so it settles with that miss.
     */
    function pageStayed(token: number, target: TourDefinition, step: TourStep, next: number, lit: string | null) {
        if (!engineMountedRef.current || runTokenRef.current !== token) return
        // The page did not go: a `beforeunload` it sent on the way is not a page leaving, and the miss is the tour's.
        unloadingRef.current = false
        const ran = ranRef.current
        const at = ran?.idx === next ? ran.done - 1 : -1
        const press = at >= 0 ? step.script?.[at] : undefined
        const cut = (step.script?.length ?? 0) - (at + 1)
        const what = typeof press?.[1] === 'string' ? press[1] : (press?.[0] ?? 'a press')
        const miss: TourMiss = {
            action: press?.[0] ?? 'click',
            target: `${what} (its page never left${at >= 0 && cut > 0 ? `; ${cut} later action(s) not run` : ''})`,
        }
        addMiss(miss, next)
        stayedRef.current = { tourId: target.id, idx: next, miss, token }
        finishEntry(token, target, step, next, lit)
    }

    /** The step entered under `token` has settled (`settledStep`), unless the story has moved on since. */
    function settleStep(token: number, stepIndex: number) {
        if (runTokenRef.current === token && engineMountedRef.current) setSettledStep(stepIndex)
    }

    /**
     * Settle the step entered under `token` once its light, asked for in the render this one commits, has a verdict (lit
     * and checked, or given up as a miss), `lightSettleCapMs` at most.
     */
    function settleOnLight(token: number, stepIndex: number, lit: string) {
        const committed = new Promise<void>((resolve) => commitWaitersRef.current.push(resolve))
        void committed.then(() => lightSettled(lit, lightSettleCapMs())).then(() => settleStep(token, stepIndex))
    }

    /**
     * The tour this engine was running has ended (`finished`: Next on its last step): `onTourEnd` hears it after the next
     * commit. Nothing is noted where no tour was running (a start's world still being built), or where its end was
     * already noted.
     */
    function noteEnd(finished: boolean) {
        const tourId = runningIdRef.current
        if (tourId === null) return
        runningIdRef.current = null
        endsRef.current.push({ tourId, finished })
    }

    /**
     * End the run: its report (unless it never began, as an Exit while its world was being built), and the marker cleared.
     * `finished`: the viewer's Next on the last step ended it, for `onTourEnd`.
     */
    function end(stepsRun: number, withReport = true, finished = false) {
        noteEnd(finished)
        // A light still looking at a covered target is judged now, so its miss is in the report the run ends with.
        judgeLooks()
        runTokenRef.current += 1
        unloadingRef.current = false
        // The tour's actors work again: a start still building (Exit while preparing) never comes back to let them go.
        ownedHold(settingsOwner, [])
        baselinePendingRef.current = null
        cancelScript()
        hideCursor()
        writeResumeMarker(null)
        setReplayTo(null)
        setReplayStep(-1)
        restoreSpeed()
        ranRef.current = null
        settledRef.current = null
        heldMoveRef.current = null
        setReport(withReport ? { steps: stepsRun, misses: missesRef.current } : null)
        setActiveId(null)
        setIdx(-1)
        setIntroUp(false)
        setAdvancing(false)
        setEntering(null)
        setSettledStep(-1)
        setSpotlight(null)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
    }

    /** Where a resume marker stands: the tour's opening page, or a step. */
    function resumeAt(marker: ResumeMarker, { traversed = false }: { traversed?: boolean } = {}) {
        // A marker naming a step its tour no longer has (the tour was edited since) resumes nothing, and is cleared, so a
        // later mount does not stop on it too.
        const steps = appTours.find((candidate) => candidate.id === marker.tourId)?.steps.length ?? 0
        if (marker.idx < 0 || marker.idx >= steps || (marker.replay && marker.replay.to >= steps)) {
            writeResumeMarker(null)
            return
        }
        // A marker from a tour that has since lost its opening page resumes on its first step.
        const hasIntro = appTours.some((candidate) => candidate.id === marker.tourId && candidate.intro)
        if (marker.intro && marker.idx === 0 && hasIntro) {
            showIntro(marker.tourId)
            return
        }
        // A replay a reload or a remount interrupted carries on from the step it had reached, on the world it had built.
        // Carry on after the actions the step's script had run (#567), never run them again: on the page that ran them, while
        // it is still where they left it or right after a press (which may be what remounted it); and on a new page load,
        // only after a press that loaded that page (`navigated`).
        const ran = marker.ran
        const from =
            ran &&
            ran.idx === marker.idx &&
            (ran.navigated === true ||
                (marker.pageLoad === PAGE_LOAD_ID && (ran.pressed === true || ran.at === window.location.href)))
                ? ran.done
                : 0
        if (marker.replay && marker.replay.to > marker.idx) {
            void replay(marker.tourId, marker.replay.to, marker.idx, false, from)
            return
        }
        // The step had finished its script, and the page is not where it left it (safeinsights/sssb#665): the browser's
        // Back loaded another page on a host that reloads. Running the step here would run it on the wrong page.
        if (marker.place !== undefined && !marker.replay && marker.place !== window.location.href) {
            resumeDerailed(marker, marker.place)
            return
        }
        // The step's script had not finished (no place yet), the page is not where the step began, and the browser's Back or
        // Forward brought it here: this page came back from the back-forward cache, or loaded by a traverse (the Navigation
        // API says so), or, where nothing says, it is where an earlier step began. Running the step's script from the top
        // here would run it on the wrong page. (A page that has moved for any other reason is #567's case: the script runs
        // from the top again, as it always has.)
        const here = window.location.href
        const began = marker.entries?.[String(marker.idx)]
        const browserMoved =
            traversed ||
            (marker.pageLoad !== PAGE_LOAD_ID && loadedByTraverse()) ||
            Object.entries(marker.entries ?? {}).some(([step, at]) => Number(step) < marker.idx && at === here)
        // Never a replay's own marker, whose reloads are the replay's: none reaches here with an entry for its step today (a
        // replay records the steps before its target, and `goto` writes the target's marker without `replay`), so this is
        // a guard against a later change, not a path anything takes.
        if (
            !marker.replay &&
            marker.place === undefined &&
            from === 0 &&
            began !== undefined &&
            began !== here &&
            browserMoved
        ) {
            resumeDerailed(marker, began)
            return
        }
        goto(marker.tourId, marker.idx, from)
    }

    /**
     * Resume a step derailed (safeinsights/sssb#665): on its bar, its script not run on this page, and the derail hint up,
     * so Next and "Back to the tour" bring the story back (`recover`).
     */
    function resumeDerailed(marker: ResumeMarker, place: string) {
        const step = appTours.find((candidate) => candidate.id === marker.tourId)?.steps[marker.idx]
        if (!step) return
        holdDriver()
        cancelScript()
        hideCursor()
        runTokenRef.current += 1
        setEntering(null)
        setSettledStep(-1)
        settledRef.current = { idx: marker.idx, at: place }
        ranRef.current = marker.ran?.idx === marker.idx ? marker.ran : null
        stepLocationRef.current = place
        markShown(marker.idx, step.script, step.script?.length ?? 0)
        // A replay this engine was running (a page back from the back-forward cache) is over: the veil lifts.
        setReplayTo(null)
        setReplayStep(-1)
        restoreSpeed()
        setActiveId(marker.tourId)
        setIdx(marker.idx)
        setIntroUp(false)
        setAdvancing(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
        setReport(null)
        setSpotlight(null)
        setDerailed(true)
    }

    async function start(tourId: string) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        if (!target) return
        // The latest start wins: a start, or a mount's resume, still waiting on an earlier world drives nothing more. An
        // engine another mount idled takes the driver back before it touches the world.
        const token = (runTokenRef.current += 1)
        unloadingRef.current = false
        holdDriver()
        // A tour already running (an app's `startTour` takes it over) has ended, unfinished.
        noteEnd(false)
        // A tour already running (an app's `startTour` takes it over) stops here: its script, its stage, its bar and its
        // Next, so nothing of it acts on the world this start is about to build.
        cancelScript()
        hideCursor()
        clearStage()
        restoreSpeed()
        setActiveId(null)
        setIdx(-1)
        setIntroUp(false)
        setAdvancing(false)
        setSpotlight(null)
        setDerailed(false)
        setGuardPrompt(false)
        setReplayTo(null)
        setReplayStep(-1)
        // The run before's light, still looking at a covered target, is judged now, into the misses about to be cleared:
        // it never reports into this run's.
        judgeLooks()
        missesRef.current = []
        setMisses([])
        setReport(null)
        setReloadNotice(false)
        // A new run keeps its own baselines, the first taken when its first step begins, and its own places.
        baselinesRef.current = {}
        baselinePendingRef.current = null
        entriesRef.current = {}
        ranRef.current = null
        settledRef.current = null
        // Snapshot first: a tour begins from a world it can describe, not from wherever the last person
        // clicked. On a server host this reloads, and the resume marker takes over.
        writeResumeMarker({ ...markerFor(tourId, 0), ...(target.intro ? { intro: true } : {}) })
        // The actors this tour shows at work are held from now on, before the world is built.
        shownActorsRef.current = { idx: -1, actors: new Set() }
        ownedHold(settingsOwner, heldActors(target, 0, new Set()))
        if (target.snapshot && onSnapshot) {
            // The bar says "Preparing…", with Exit (safeinsights/sssb#580), while the host builds the world.
            setStarting(true)
            const miss = await buildWorld(target.snapshot)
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
        lateAdvanceRef.current = null
        // The viewer pressed Next, so the page stayed: what misses from here on is the tour's again.
        unloadingRef.current = false
        // The page moved under the tour (safeinsights/sssb#665): Next brings the story back to its step first, and never
        // runs the step's advance on a page the step did not set.
        if (derailed) {
            recover()
            return
        }
        // The opening page's Start: the first step begins.
        if (introUp) {
            goto(tour.id, 0)
            return
        }
        const step = tour.steps[idx]
        const advance = stepAdvance(step)
        const token = runTokenRef.current
        nextPressesRef.current += 1
        setAdvancing(true)
        // The first step's script is waiting on its baseline: let it begin, so the wait below sees it driving.
        if (baselinePendingRef.current) await baselinePendingRef.current
        // A light-first step's script is waiting for its light: cut that short and let the script begin, so the wait below
        // sees it driving and fast-forwards it. Otherwise the step would move on and the script would never run.
        const entryWait = entryWaitRef.current
        if (entryWait?.token === token) {
            entryWait.hurry()
            await entryWait.ready
        }
        // Next DURING an entry script fast-forwards it to completion rather than cancelling it: a
        // cancelled script leaves a half-typed form on screen, which reads as a bug.
        if (isDriving()) {
            requestFastForward()
            while (isDriving()) await nextLook()
        }
        if (runTokenRef.current !== token) return
        // The step's card comes down on Next, before the advance changes the world under it. A switch scene stays up, no
        // longer waiting: the cursor picks its tile next.
        closeCard()
        setCastStage((current) => (current?.waiting ? { ...current, waiting: false } : current))
        // The backdrop stays up for the next card when nothing on the page moves first (`holdOnNext`, safeinsights/sssb#674):
        // the switcher an advance opens with, and after it, or with no advance, the next step's first card.
        const hold = holdOnNext(advance, tour.steps[idx + 1])
        afterCastHoldRef.current = hold.afterCast
        setStageHold(hold.now)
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
        // The steps after it lose theirs, though (safeinsights/sssb#578): a later step's window then starts after whatever
        // this press makes, and never takes a row this step's second press made as its own.
        if (keepsBaseline(tour) && !(String(idx + 1) in baselinesRef.current)) {
            const baseline = await readStageBaseline()
            if (runTokenRef.current !== token) return
            keepBaseline(idx + 1, baseline)
        } else if (keepsBaseline(tour)) {
            keepBaseline(idx + 1, baselinesRef.current[String(idx + 1)] ?? {})
        }
        // Move the resume marker BEFORE the advance script runs. Every submission lives in `advance`,
        // and on a server host some of them reload the page (a feature flag, a person switch) — writing
        // the marker first is the difference between coming back on the next beat and replaying the
        // action that caused the reload.
        writeResumeMarker(idx + 1 < tour.steps.length ? markerFor(tour.id, idx + 1) : null)
        holdStepRef.current = false
        // A switch needs the host's people, which a host that has just reloaded may not have yet.
        if (advance?.some((action) => action[0] === 'switchTo')) {
            await peopleLoaded()
            if (runTokenRef.current !== token) return
        }
        let moved = false
        if (advance) {
            setSpotlight(null) // the vignette lifts before the cursor clicks through it
            const watch = { token, moved: false }
            advanceMoveRef.current = watch
            try {
                await runScript(advance, (miss) => addMiss(miss, idx), {
                    phase: 'advance',
                    stage: bridgeFor(tour, idx, 'advance'),
                })
            } finally {
                if (advanceMoveRef.current === watch) advanceMoveRef.current = null
            }
            moved = watch.moved
        }
        // Exit (or anything else that moved the tour) while this awaited: that already settled the tour.
        if (runTokenRef.current !== token) return
        // A card the advance put up lasts as long as the advance.
        closeCard()
        // The step's switch did not happen: the next step's story is about someone the viewer has not become, so stay
        // here (the miss says why) and put the resume marker back, so Next tries again.
        if (holdStepRef.current) {
            // The advance may have moved the page before its switch failed: the step stands here now. Where a press in it
            // is loading another document, the step stands there instead, with no place on this page that is going.
            stepLocationRef.current = window.location.href
            if (moved) settledRef.current = null
            else if (settledRef.current?.idx === idx) settledRef.current = { idx, at: window.location.href }
            writeResumeMarker(markerFor(tour.id, idx))
            setAdvancing(false)
            setStageHold(null)
            hideCursor()
            settleDerail()
            // The step settles again once its scene is back up, or its light has a verdict again.
            setSettledStep(-1)
            if (step?.switchTo) {
                openScene(tour, step, idx)
                settleStep(token, idx)
            } else if (step?.spotlight) {
                setSpotlight(step.spotlight)
                settleOnLight(token, idx, step.spotlight)
            } else {
                setSpotlight(null)
                settleStep(token, idx)
            }
            return
        }
        // The advance may have moved the page (a switch's route lands a render later): that is the tour's doing.
        settleDerail()
        // A press in the advance started loading another document (safeinsights/sssb#760): the next step is entered on that
        // page (the marker already names it, with no place), not on this one as it leaves. Entered here, its script would
        // press on a page that is going, and once it ended the marker's `place` would be this page, so the one that loads
        // would come up derailed. Still driving meanwhile; a page that never goes enters the step once the wait is out.
        if (moved) {
            await new Promise<void>((resolve) => afterUnloadWait(resolve))
            // The guard's prompt went up meanwhile (a stray click, the browser's Back): the step waits for its answer.
            while (runTokenRef.current === token && guardPromptRef.current) await nextLook()
            if (runTokenRef.current !== token) return
        }
        setAdvancing(false)
        if (idx >= tour.steps.length - 1) end(tour.steps.length, true, true)
        else {
            goto(tour.id, idx + 1)
            if (advance) {
                const late = { idx: idx + 1 }
                lateAdvanceRef.current = late
                afterUnloadWait(() => {
                    if (lateAdvanceRef.current === late) lateAdvanceRef.current = null
                })
            }
        }
    }

    function back() {
        if (advancing || !tour || introUp || replayTo !== null) return
        const kind = backKind(tour, idx, missesRef.current)
        // Back from the first step returns to the opening page.
        if (kind === 'intro') void backToIntro(tour.id)
        else if (kind === 'light') lightBack(tour.id, idx - 1)
        else if (kind === 'replay') void replay(tour.id, idx - 1, 0, true)
    }

    /**
     * How Back returns from step `at` (safeinsights/sssb#614): to the opening page from the first step (on the start
     * world built again where the tour can replay, `backToIntro`); otherwise a
     * `replay`, building the tour's start world again and replaying to the step, wherever the tour can. A script can leave
     * the page in a state the step before it never had (a panel closed, a row toggled), so only a replay brings the step
     * back as it was. A tour that cannot replay (no start world to build again, or one this run already failed to build)
     * goes back `light`ly to a step whose Next changes nothing (no `advance`, no switch), since nothing has changed the
     * world since that step began; across any other Next, Back is off. Back is off into a step that shows an actor at
     * work, too: the work it showed is done, and its card would open on an actor with nothing left to do.
     */
    function backKind(target: TourDefinition, at: number, runMisses: StepMiss[]): 'intro' | 'light' | 'replay' | null {
        if (at <= 0) return target.intro ? 'intro' : null
        if (replayable(target, runMisses)) return 'replay'
        const into = target.steps[at - 1]
        if (stepAdvance(into) || into?.script?.some((action) => action[0] === 'showActor')) return null
        return 'light'
    }

    /** Whether the tour can build its start world again, and so replay: it has one, and this run has not failed to build it. */
    function replayable(target: TourDefinition, runMisses: StepMiss[]): boolean {
        if (!target.snapshot || !onSnapshot) return false
        return !runMisses.some((miss) => miss.step === 0 && miss.action === 'snapshot')
    }

    /**
     * Back from the first step to the opening page: on the tour's start world, built again where the tour can replay (the
     * first step's script may have left the page in a state its opening never had), under the veil while it builds.
     */
    async function backToIntro(tourId: string) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        if (!target) return
        if (!target.snapshot || !replayable(target, missesRef.current)) {
            showIntro(tourId)
            return
        }
        holdDriver()
        cancelScript()
        hideCursor()
        const token = (runTokenRef.current += 1)
        clearStage()
        setSpotlight(null)
        setAdvancing(true)
        setReplayTo(0)
        // The first step's actors are held again from here, through the build and the opening page, as at a start.
        setReplayStep(-1)
        markShown(-1, undefined, 0)
        ranRef.current = null
        baselinesRef.current = {}
        baselinePendingRef.current = null
        entriesRef.current = {}
        // The marker says the opening page, so a host whose build reloads comes back to it.
        writeResumeMarker({ ...markerFor(tourId, 0), intro: true })
        const miss = await buildWorld(target.snapshot)
        if (runTokenRef.current !== token) return
        if (miss) addMiss(miss, 0)
        showIntro(tourId)
    }

    /**
     * Light Back: the step's own place again (where it began), then its script. A place in another document is a
     * navigation, which reloads the page: the resume marker then enters the step on the other side.
     */
    function lightBack(tourId: string, to: number) {
        returnTo(
            entriesRef.current[String(to)],
            () => markerFor(tourId, to),
            () => goto(tourId, to),
        )
    }

    /**
     * Go to `home`, then `enter` there. A place in another document is a navigation, which reloads the page: the resume
     * marker (`marker`, with no script progress and no place, since the step begins again) enters it on the other side.
     */
    function returnTo(home: string | null | undefined, marker: () => ResumeMarker, enter: () => void) {
        const here = window.location.href
        if (home && home !== here) {
            if (documentOf(home) !== documentOf(here)) {
                ranRef.current = null
                settledRef.current = null
                writeResumeMarker(marker())
                runTokenRef.current += 1
                cancelScript()
                setAdvancing(true)
                window.location.assign(home)
                return
            }
            // The same document, another hash route: it moves without a reload.
            window.location.assign(home)
        }
        enter()
    }

    /**
     * Replay Back (safeinsights/sssb#614): build the tour's start world again, then run its steps from `from` up to (not
     * including) `to`, each script and then each Next's advance, at replay speed with the cursor hidden, under the "Going
     * back…" veil; then enter step `to` as usual. Each step's baseline is taken again on the way, as the first pass took
     * it. The resume marker says how far it has got, so a reload or a remount on the way (a server host's restore or
     * switch) carries on from there (`build` is then false: the world is taken as built, as a start's reload takes it). A start that fails, or a switch that does
     * not happen, ends the replay on that step, with its miss.
     */
    async function replay(tourId: string, to: number, from: number, build: boolean, scriptFrom = 0) {
        const target = appTours.find((candidate) => candidate.id === tourId)
        if (!target || !target.steps[to]) return
        holdDriver()
        cancelScript()
        hideCursor()
        const token = (runTokenRef.current += 1)
        const alive = () => runTokenRef.current === token
        setActiveId(tourId)
        setIdx(to)
        setIntroUp(false)
        setDerailed(false)
        setGuardPrompt(false)
        setStarting(false)
        clearStage()
        setReport(null)
        setSpotlight(null)
        setAdvancing(true)
        setReplayTo(to)
        // The hold is the first replayed step's from now on, through the world's build, as a start's is.
        setReplayStep(from)
        markShown(from, target.steps[from]?.script, scriptFrom)
        setDriverSpeed(REPLAY_SPEED)
        ranRef.current = null
        // Every step it replays begins again: none has a place for a remount to measure from until it is entered.
        settledRef.current = null
        const replayMarker = (at: number): ResumeMarker => ({ ...markerFor(tourId, at), replay: { to } })
        if (build) {
            // The run's baselines and places are taken again, from the world about to be built.
            baselinesRef.current = {}
            baselinePendingRef.current = null
            entriesRef.current = {}
            writeResumeMarker(replayMarker(0))
            if (target.snapshot && onSnapshot) {
                const miss = await buildWorld(target.snapshot)
                if (!alive()) return
                if (miss) {
                    addMiss(miss, 0)
                    goto(tourId, 0)
                    return
                }
            }
        }
        // The build's own navigation (a reset lands on the home route) is the tour's, never the viewer wandering off.
        settleDerail()
        for (let at = from; at < to; at += 1) {
            const step = target.steps[at]
            if (!step) return
            // The world a host has just rebuilt or changed is the one read: a commit first, then the step's first look,
            // once the app's own motion from the Next before (a dialog's exit) has ended, or half a second has passed.
            await nextCommit()
            if (!alive()) return
            await pageAtRest()
            if (!alive()) return
            settleDerail()
            if (at === 0 && baselinesRef.current['0'] === undefined && keepsBaseline(target)) {
                const baseline = await readStageBaseline()
                if (!alive()) return
                keepBaseline(0, baseline)
            }
            // The first step a resumed replay runs may carry on mid-script, after the actions it had already run (#567).
            const first = at === from ? scriptFrom : 0
            // The hold is this step's now (a card it puts up lets its actor go: `openCard` records it under this step).
            setReplayStep(at)
            if (first === 0) entriesRef.current = { ...entriesRef.current, [String(at)]: window.location.href }
            // A step carried on mid-script keeps its progress in the marker, so a second remount does not start it over.
            ranRef.current = first > 0 ? { idx: at, done: first, at: window.location.href } : null
            writeResumeMarker(replayMarker(at))
            await runScript(step.script, (miss) => addMiss(miss, at), {
                phase: 'script',
                stage: bridgeFor(target, at, 'script'),
                from: first,
                ...progressInto(token, at, () => replayMarker(at)),
            })
            if (!alive()) return
            ranRef.current = null
            // What the step's script put up comes down, as its Next takes it down.
            closeCard()
            setCastStage(null)
            if (keepsBaseline(target)) {
                await nextCommit()
                if (!alive()) return
                const baseline = await readStageBaseline()
                if (!alive()) return
                keepBaseline(at + 1, baseline)
            }
            // As Next does: the marker moves on before the advance, which may reload the page.
            writeResumeMarker(replayMarker(at + 1))
            holdStepRef.current = false
            const advance = stepAdvance(step)
            // A switch on the way needs the host's people, which a host that has just reloaded may not have yet.
            if (advance?.some((action) => action[0] === 'switchTo')) {
                await peopleLoaded()
                if (!alive()) return
            }
            if (advance) {
                await runScript(advance, (miss) => addMiss(miss, at), {
                    phase: 'advance',
                    stage: bridgeFor(target, at, 'advance'),
                })
            }
            if (!alive()) return
            closeCard()
            // A switch on the way did not happen: the replay stops on its step, which the viewer can Next again. Its script
            // has run already, on this world: the step is entered after it.
            if (holdStepRef.current) {
                goto(tourId, at, step.script?.length ?? 0)
                return
            }
            // On a host that reloads on a world change, give a click's request the time to start its reload before the
            // next step runs on a document that may be on its way out.
            if (advance && worldSurvivesReload) {
                await sleepReal(REPLAY_RELOAD_GRACE_MS)
                if (!alive()) return
            }
            settleDerail()
        }
        // The step Back returns to is entered, and lit, once the motion of the last replayed Next has ended (or half a
        // second has passed).
        await pageAtRest()
        if (!alive()) return
        goto(tourId, to)
    }

    /**
     * A viewer clicked the page while the tour runs: the click landed on the shield, never on the app. On the step's
     * own advance target it is Next (the ghost then makes the click). On a show-only step's light, at rest, it is Next
     * too, but on a control inside the light, which gets the click itself (safeinsights/sssb#1133). Anywhere else it
     * raises the prompt.
     */
    function onShieldPoint(x: number, y: number) {
        if (!touring) return
        const step = steps[idx]
        const target = advanceTarget(step)
        // Under the opening page the first step's target is not the step's yet: a click there is stray.
        const ready = !introUp && !advancing && !guardPrompt
        if (target && ready && pointIsOn(x, y, target)) {
            void next()
            return
        }
        // A show-only step (`showOnlyLight`), its light up and its entry over: the viewer is looking where the tour
        // points, and a click there means Next, or the control they clicked.
        const light = showOnlyLight(step)
        if (light && ready && spotlit && !derailed && entering === null && replayTo === null) {
            const forwarded = openedRef.current?.token === runTokenRef.current ? openedRef.current : null
            // The layer a forwarded click on this step opened that `element` is in, if any.
            const opened = (element: Element): Element | null => {
                for (const root of forwarded?.roots ?? []) if (root.isConnected && root.contains(element)) return root
                return null
            }
            const hit = lightHit(x, y, light, opened)
            if (hit === 'light') {
                void next()
                return
            }
            if (hit instanceof HTMLElement) {
                // A move the control makes is the viewer's, however soon after the tour last moved the page: the derail
                // guard must not take it for the tour's own late move, and write it into the step's place.
                quietSinceRef.current = 0
                watchOpened()
                hit.click()
                return
            }
        }
        raisePrompt('click')
    }

    /**
     * Back on the tour's path after the page moved under it (safeinsights/sssb#665), for Next and "Back to the tour" alike.
     * Where the tour can replay, a replay to the current step: the in-page state its steps built went with the page, and
     * only a replay builds it again. Otherwise the step's place (where it began) and the step entered again; the opening
     * page's, its own place. Never the step's advance.
     */
    function recover() {
        setDerailed(false)
        if (!tour || replayTo !== null) return
        // The viewer is bringing the story back on this page: what misses from here on is the tour's.
        unloadingRef.current = false
        const tourId = tour.id
        if (introUp) {
            if (replayable(tour, missesRef.current)) void backToIntro(tourId)
            else
                returnTo(
                    stepLocationRef.current,
                    () => ({ ...markerFor(tourId, 0), intro: true }),
                    () => showIntro(tourId),
                )
            return
        }
        if (replayable(tour, missesRef.current)) {
            void replay(tourId, idx, 0, true)
            return
        }
        const at = idx
        returnTo(
            entriesRef.current[String(at)] ?? stepLocationRef.current,
            () => markerFor(tourId, at),
            () => goto(tourId, at),
        )
    }

    /**
     * The browser brought this page back from its back-forward cache (safeinsights/sssb#665): this engine is as it was when
     * the page was left, and the tour may have gone on since on the pages after it. The resume marker says where it got
     * to, so the engine takes it up from there with `resumeAt`, as a mount does: derailed, if the step's script left the
     * page somewhere else. A tour that has ended since ends here too, with no report (the page that ended it gave one),
     * and so does one whose marker another page load wrote on a host whose world lives in the page, with the reload
     * notice, as the mount effect does.
     */
    function restoreFromCache() {
        runTokenRef.current += 1
        cancelScript()
        hideCursor()
        // The `beforeunload` that left this page marked it on its way out: it is back, and what misses now is the tour's.
        unloadingRef.current = false
        const stored = readResumeMarker()
        if (!stored || !appTours.some((candidate) => candidate.id === stored.tourId)) {
            // The page that ended it told its own `onTourEnd`, which knew how it ended: this one cannot say.
            runningIdRef.current = null
            end(0, false)
            return
        }
        // Another page load's marker, on a host whose world lives in the page: this page's world is not the one that
        // marker's steps were built on, as after a reload (safeinsights/sssb#619).
        if (!worldSurvivesReload && stored.pageLoad !== PAGE_LOAD_ID) {
            // The page load that wrote it ended this page's tour already, and told its `onTourEnd` (the mount's reload
            // branch): not told twice.
            runningIdRef.current = null
            end(0, false)
            writeResumeMarker(null)
            setReloadNotice(true)
            return
        }
        carryMarker(stored)
        resumeAt(stored, { traversed: true })
    }

    /**
     * The browser moved the page within the document and the guard could not hold the move (safeinsights/sssb#665): whatever the tour was doing
     * stops here (a script, a Next's advance, a replay), so nothing it would go on to do on the wrong page is a miss, and
     * the bar offers the way back. The marker keeps the step's place, so a remount from here where the page is not at that
     * place comes up derailed too.
     */
    function derailNow() {
        if (!tour || idx < 0) return
        runTokenRef.current += 1
        cancelScript()
        hideCursor()
        setReplayTo(null)
        setReplayStep(-1)
        restoreSpeed()
        setAdvancing(false)
        setEntering(null)
        closePrompt()
        clearStage()
        setSpotlight(null)
        setDerailed(true)
        // The move that lands now is the viewer's, however soon after the tour last moved the page: the poll must not take it
        // for the tour's own late move, and write it into the step's place.
        quietSinceRef.current = 0
        if (introUp) return
        const place = stepLocationRef.current
        settledRef.current = place ? { idx, at: place } : null
        writeResumeMarker(markerFor(tour.id, idx))
    }

    // This render's start, for the starter an app's `startTour` reaches.
    useEffect(() => {
        startRef.current = start
    })

    // After each commit: what the bar shows, for an app's `useRunningTour`, then each end noted since, for `onTourEnd`.
    // The running id is this commit's before an end is told, so a tour the app starts from `onTourEnd` is no run of the
    // one that ended.
    const runningId = running?.id ?? null
    const runningStep = running?.step ?? 0
    const runningTotal = running?.total ?? 0
    useEffect(() => {
        publishRunningTour(
            settingsOwner,
            runningId === null ? null : { id: runningId, step: runningStep, total: runningTotal },
        )
        runningIdRef.current = runningId
        for (const ended of endsRef.current.splice(0)) onTourEndRef.current?.(ended)
    })

    useEffect(() => {
        // Mounted from here, before the resume below, whose step may record a miss as it begins (`addMiss` records none
        // from an engine that is not mounted).
        engineMountedRef.current = true
        // One engine per page: this mount takes the driver over, and an engine still mounted is idled, so its
        // pending scripts and continuations (each checks the run token) drive nothing more.
        const claim = claimDriver(() => {
            runTokenRef.current += 1
            // The script it is running stops too: it would go on driving the page under the engine that took it over.
            cancelScript()
            setReplayTo(null)
            setReplayStep(-1)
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
        // Mount-only external-system reads: the persisted speed, and a tour interrupted by a
        // reload (a snapshot restore, a person switch, a flag flip — all of which reload a server host).
        const storedSpeed = readStoredSpeed()
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setShowProblems(readStoredProblems())
        setSpeed(storedSpeed)
        speedRef.current = storedSpeed
        setDriverSpeed(TOUR_SPEEDS[storedSpeed])
        const marker = readResumeMarker()
        const resumable = marker && appTours.some((candidate) => candidate.id === marker.tourId)
        const starting = pendingStart()
        if (marker && resumable && !worldSurvivesReload && marker.pageLoad !== PAGE_LOAD_ID) {
            // The page reloaded under a tour, and this host's world did not survive it (safeinsights/sssb#619): the step's
            // targets are gone with it. The tour ends here, and the viewer is told why, rather than resumed into nothing.
            writeResumeMarker(null)
            setReloadNotice(true)
            // The tour has ended with the world it ran in, unfinished: the app hears it as it hears any other end.
            endsRef.current.push({ tourId: marker.tourId, finished: false })
        } else if (marker && resumable && starting) {
            // A start was in flight when this engine mounted: resume once its world is built, with its miss. Meanwhile the
            // page is guarded and says "Preparing…", and the tour's actors stay held, as under the engine that began it.
            const token = runTokenRef.current
            const building = appTours.find((candidate) => candidate.id === marker.tourId)
            setStarting(true)
            if (building) ownedHold(settingsOwner, heldActors(building, Math.max(marker.idx, 0), new Set()))
            void starting.then((miss) => {
                if (runTokenRef.current !== token) return
                setStarting(false)
                const current = readResumeMarker()
                if (current) carryMarker(current)
                if (miss) addMiss(miss, 0)
                // A replay whose build failed stops on the first step, as it would have in the engine that began it.
                if (miss && current?.replay && current.tourId === marker.tourId) goto(current.tourId, 0)
                else if (current?.tourId === marker.tourId) resumeAt(current)
            })
        } else if (marker && resumable) {
            carryMarker(marker)
            resumeAt(marker)
        }
        const unloadWaits = unloadWaitsRef.current
        // The queue of ends is one array for the engine's life (taken from with `splice`, never replaced).
        const ends = endsRef.current
        return () => {
            // Unmounted: nothing this engine started may drive again. The resume marker stays, so the engine that
            // mounts next (a remounted host) resumes the step.
            runTokenRef.current += 1
            unregisterStarter()
            const held = releaseDriver(claim)
            // An engine that drove lets go of the prompt's hold on the page's scripts too (its pause effect's own cleanup
            // runs after this one, when it no longer holds the driver).
            if (held) setDriverPaused(false)
            actorLogOffRef.current?.()
            actorLogOffRef.current = null
            // A switch still under way is answered `cancelled` (safeinsights/sssb#582): a host whose switch never settles
            // without unloading the page must not leave the script awaiting it for ever.
            cancelSwitchRef.current?.()
            cancelSwitchRef.current = null
            // A replay this engine borrowed the speed for gives it back, if it still drives the page (an engine another mount
            // idled must not take the speed from the one driving now).
            if (held) restoreSpeed()
            // An app reads no tour from an engine that is gone (an engine mounted after it publishes its own).
            publishRunningTour(settingsOwner, null)
            // An end noted in the commit that unmounts the engine has no later commit to be told after: it is told here.
            // Taken from the queue as it is told, so the effect that tells the rest never tells it again.
            for (const ended of ends.splice(0)) onTourEndRef.current?.(ended)
            forgetOpened()
            // A wait for this page to unload sets state when it ends: it ends with the engine instead.
            engineMountedRef.current = false
            for (const wait of unloadWaits) window.clearTimeout(wait)
            unloadWaits.clear()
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
        // A step's wait for its light is part of its run (safeinsights/sssb#711): a move then is the app's own, landing
        // late after the step before, as one while the driver drives is. Only where the navigation guard is there to hold
        // the viewer's Back and Forward meanwhile: without it, this poll is the only guard, and a move then still derails.
        const guarded = pageNavigation() !== undefined
        let polledAt = Date.now()
        const id = setInterval(() => {
            const previous = polledAt
            polledAt = Date.now()
            // A script held by the prompt is not driving: a navigation then is the viewer's (the Back button).
            // A replay moves the page itself between its scripts too (a reset, a switch's route).
            if ((isDriving() && !isDriverPaused()) || replayToRef.current !== null || (guarded && awaitingLight())) {
                settleDerail()
                return
            }
            const here = window.location.href
            if (here === derailBaseRef.current) return
            derailBaseRef.current = here
            if (previous - quietSinceRef.current <= DERAIL_POLL_MS) {
                // The tour's own move, landed after its script ended: that is where the step stands now, and the place
                // a remount measures from (safeinsights/sssb#665), while the marker still names the step.
                stepLocationRef.current = here
                const settled = settledRef.current
                if (settled && settled.idx === idxRef.current) {
                    settledRef.current = { idx: settled.idx, at: here }
                    const current = readResumeMarker()
                    if (current?.idx === settled.idx && current.place !== undefined && !current.replay)
                        writeResumeMarker({ ...current, place: here })
                }
                return
            }
            // A script still waiting for its light (where there is no navigation guard) would start on the page the viewer
            // moved to: it does not start, and a Next waiting on it is let go, as a derail lets it go.
            if (awaitingLight()) {
                runTokenRef.current += 1
                setAdvancing(false)
                setEntering(null)
            }
            // At once, not at the commit: a wait that ends before it (`pageStayed`) must not finish a step on this page.
            derailedRef.current = true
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

    // The prompt's own controls, for the listeners registered once per tour (the keyboard and navigation guards).
    const promptRef = useRef({ raise: () => raisePrompt('click'), close: closePrompt })
    const navigationRef = useRef({
        hold: (move: HeldMove) => raisePrompt('browser', move),
        moved: derailNow,
        restored: restoreFromCache,
    })
    useEffect(() => {
        promptRef.current = { raise: () => raisePrompt('click'), close: closePrompt }
        navigationRef.current = {
            hold: (move) => raisePrompt('browser', move),
            moved: derailNow,
            restored: restoreFromCache,
        }
    })

    useEffect(() => {
        // A page the browser's Back or Forward brings back from its back-forward cache, left before the tour began here
        // (safeinsights/sssb#714): the tour went on on later pages, and its marker says where. While a tour runs, the
        // navigation guard's effect below hears this itself; an idle page takes it up here. Only on a host whose world
        // outlives a reload: on one whose world lives in the page, that marker is another page load's, which this page's
        // world never built, and the page must not end that tour over it.
        if (touring || !worldSurvivesReload) return
        const onIdlePageShow = (event: PageTransitionEvent) => {
            if (!event.persisted) return
            const stored = readResumeMarker()
            if (stored && appTours.some((candidate) => candidate.id === stored.tourId)) navigationRef.current.restored()
        }
        window.addEventListener('pageshow', onIdlePageShow)
        return () => window.removeEventListener('pageshow', onIdlePageShow)
    }, [touring, worldSurvivesReload])

    useEffect(() => {
        // The NAVIGATION GUARD (safeinsights/sssb#665, ./navigation-guard.ts): the browser's Back, Forward and address bar,
        // which the shield cannot reach. A move it can hold raises the prompt; one within the document that it cannot hold
        // stops the tour where it is; one to another document passes, and the page that loads takes the tour up.
        if (!touring) return
        const stop = watchNavigation(pageNavigation(), {
            // The app's own traverse may land a render after a script or a goto. Not during a step's wait for its light: a
            // traverse then is held and asked about, as before, while the location poll counts the app's other moves then
            // as the tour's (#711). So the two still agree on traverses.
            ownMoves: () => isDriving() || replayToRef.current !== null || justMoved(),
            onHold: (move) => navigationRef.current.hold(move),
            onMoved: () => navigationRef.current.moved(),
        })
        stopNavigationRef.current = stop
        // A page the browser's Back or Forward brings back from its back-forward cache comes back with this engine as it
        // was when the page was left, which is not where the story has got to since (`restoreFromCache`).
        const onPageShow = (event: PageTransitionEvent) => {
            if (event.persisted) navigationRef.current.restored()
        }
        window.addEventListener('pageshow', onPageShow)
        return () => {
            stop()
            window.removeEventListener('pageshow', onPageShow)
            if (stopNavigationRef.current === stop) stopNavigationRef.current = null
        }
    }, [touring])

    useEffect(() => {
        // The KEYBOARD half of the click guard (the shield is the pointer half). Capture phase on the window, so a
        // key aimed at the page is decided before the app's own handlers see it.
        if (!guarding) return
        const onKeyDown = (event: KeyboardEvent) => {
            // Tab stays among the tour's own controls: the app under the shield is hidden from assistive technology.
            if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                if (cycleTourFocus(event.shiftKey)) {
                    event.preventDefault()
                    event.stopPropagation()
                }
                return
            }
            const verdict = guardKey(event)
            if (verdict === 'pass') return
            event.preventDefault()
            event.stopPropagation()
            // With the prompt up, Esc from anywhere is Continue (inside the dialog, its own handler says so), and
            // nothing else moves the tour.
            if (guardPromptRef.current) {
                if (verdict === 'prompt') promptRef.current.close()
                return
            }
            if (verdict === 'next') void nextRef.current()
            if (verdict === 'prompt') promptRef.current.raise()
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
        // Only the engine that drives holds the page's scripts: an idled one leaves the live one's prompt alone.
        if (!holdsDriver(claimRef.current)) return
        setDriverPaused(touring && guardPrompt)
        return () => {
            if (holdsDriver(claimRef.current)) setDriverPaused(false)
        }
    }, [touring, guardPrompt])

    useEffect(() => {
        // An `accesskey` is set aside while the guard is up, and given back after: the browser activates its element
        // itself, which the key guard is not relied on to stop. The tour's own controls declare none.
        if (!guarding) return
        const held = new Set<Element>()
        const settle = () => {
            for (const node of document.querySelectorAll('[accesskey]')) {
                if (node.closest(`[${TOUR_CONTROL_ATTR}]`)) continue
                if (held.has(node)) {
                    takeAccessKey(node)
                    continue
                }
                holdAccessKey(node)
                held.add(node)
            }
        }
        settle()
        const observer = new MutationObserver(settle)
        observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['accesskey'] })
        return () => {
            observer.disconnect()
            for (const node of held) releaseAccessKey(node)
        }
    }, [guarding])

    useEffect(() => {
        // Frames are out of the guard's reach: a key inside one never reaches this window, and Tab can walk into it
        // (an actor's frame has buttons that act on the world). While a tour runs every frame on the page is inert,
        // which the driver never needs (it cannot reach into a frame either); the ones this made inert are restored.
        //
        // Each engine holds the frames it guards, counted per frame (safeinsights/sssb#582): an engine that lets go (an
        // idled one's late cleanup) never clears what another still guards. The driver keeps pressing the app's own
        // controls around a frame; only the frame itself is inert.
        if (!guarding) return
        const held = new Set<Element>()
        const settle = () => {
            for (const frame of document.querySelectorAll('iframe')) {
                if (held.has(frame) || frame.closest(`[${TOUR_CONTROL_ATTR}]`)) continue
                if (holdInert(frame)) held.add(frame)
            }
        }
        settle()
        const observer = new MutationObserver(settle)
        observer.observe(document.body, { childList: true, subtree: true })
        return () => {
            observer.disconnect()
            for (const frame of held) releaseInert(frame)
        }
    }, [guarding])

    useEffect(() => {
        // A replay on a host that reloads on a world change (a server host) stops dead once the page starts to unload: what
        // it would do next would land on the document being replaced, and its marker already says where to carry on. (A
        // `beforeunload` that then does not unload, a replayed link answered with a download, leaves the veil up; Exit ends
        // the tour.)
        // The stop waits for a microtask (safeinsights/sssb#723): a press on a link to another document starts the unload
        // inside the press, before the press returns, and the driver records the press (the marker's `ran`, `navigated`)
        // right after it, in the same task. Stopped at once, the replay lost that record, and every page the link loaded
        // pressed it again. The microtask is queued inside the press, so it runs before anything the press's return queues.
        if (!worldSurvivesReload || replayTo === null) return
        const stop = () => {
            queueMicrotask(() => {
                runTokenRef.current += 1
                cancelScript()
            })
        }
        window.addEventListener('beforeunload', stop)
        window.addEventListener('pagehide', stop)
        return () => {
            window.removeEventListener('beforeunload', stop)
            window.removeEventListener('pagehide', stop)
        }
    }, [replayTo, worldSurvivesReload])

    useEffect(() => {
        // A step's own move to another document (safeinsights/sssb#714): its script ended, and a moment later the page
        // that its press started loading arrives (a redirect after a form's submit, an app's assign after a click). The
        // marker's `place` is where the script ended, so that page would come up derailed. A move that a press in Next's
        // `advance` starts is not the step's: the marker already names the next step, with no place, and that Next holds
        // the next step back until the page has gone (`advanceMoveRef`, safeinsights/sssb#760), so the page that loads
        // enters it. One that starts after the advance's script has returned, before the next step's script has pressed
        // anything, is the advance's too (`lateAdvanceRef`): its page drops the next step's place and progress, and the
        // page that loads enters that step afresh.
        //
        // A move counts as the step's own when the page starts it (its `navigate` event) while the driver drives, or
        // within the late-move window after (`justMoved`, #527, as the location poll counts one within the document).
        // It must not be the viewer's (`userInitiated`), a traverse (the browser's Back or Forward, whose page comes up
        // derailed as before), a reload (whose page runs the step again, as before), or within the document.
        //
        // The next `pagehide`, on the same step and within `OWN_MOVE_UNLOAD_MS`, then drops `place` and records the
        // script as run through to the page it loaded (`ran.navigated`), so that page enters the step rather than press
        // again. Each `navigate` judges afresh. Only where the Navigation API says which kind of move it is.
        const navigation = pageNavigation()
        if (!touring || !navigation) return
        // `done`: a move started mid-script (a press that is no link: a form's submit, a handler's assign) records how far
        // the script had got with that press, as a link's press does (#567), and the page that loads runs the rest.
        let own: OwnMove | null = null
        const onNavigate = (event: NavigateEventLike) => {
            const driving = isDriving() && !isDriverPaused()
            // A download leaves the page where it is.
            const crossDocument =
                !event.userInitiated &&
                event.navigationType !== 'traverse' &&
                event.navigationType !== 'reload' &&
                event.destination.sameDocument !== true &&
                typeof event.downloadRequest !== 'string'
            const leaves = crossDocument && (driving || justMoved())
            // A move an advance's press starts is that Next's to wait out, not the step's own: nothing to record here.
            const advanceWatch = advanceMoveRef.current
            if (leaves && advanceWatch && driving && advanceWatch.token === runTokenRef.current) {
                advanceWatch.moved = true
                own = null
                return
            }
            // The advance's move, landing after its script, before the step it entered has pressed anything: the page that
            // loads enters that step afresh. A press of the step's own that starts it is told apart once the press has
            // recorded itself (below), and is the step's own move after all.
            const late = lateAdvanceRef.current
            const marker = late ? readResumeMarker() : null
            if (crossDocument && late && marker?.idx === late.idx && !marker.replay) {
                const fresh: OwnMove = { idx: late.idx, at: Date.now(), fresh: true }
                own = fresh
                queueMicrotask(() => {
                    const ran = ranRef.current
                    if (ran?.idx !== fresh.idx || !ran.pressed) return
                    fresh.fresh = false
                    fresh.done = ran.done
                })
                return
            }
            const flagged: OwnMove | null = leaves ? { idx: idxRef.current, at: Date.now() } : null
            own = flagged
            // The press's own record lands right after the press returns, in the same task: read it after that.
            if (flagged && driving)
                queueMicrotask(() => {
                    const ran = ranRef.current
                    flagged.done = ran?.idx === flagged.idx ? ran.done : 0
                })
        }
        const onPageHide = () => {
            const flagged = own
            own = null
            // The press whose page was taken to have stayed (`pageStayed`, safeinsights/sssb#1004), its document come after
            // all: no other move has replaced its record since, and the run is still the one it was in. The new page
            // carries on after the press (the marker's `ran` says how far), with no place on this page and without the miss.
            const stayed = stayedRef.current
            stayedRef.current = null
            if (flagged && stayed && stayed.idx === flagged.idx && stayed.token === runTokenRef.current) {
                const current = readResumeMarker()
                if (current && !current.replay && current.tourId === stayed.tourId && current.idx === stayed.idx) {
                    const rest: ResumeMarker = { ...current }
                    delete rest.place
                    rest.misses = (current.misses ?? []).filter(
                        (miss) =>
                            !(
                                miss.step === stayed.idx &&
                                miss.action === stayed.miss.action &&
                                miss.target === stayed.miss.target
                            ),
                    )
                    writeResumeMarker(rest)
                }
                return
            }
            if (!flagged || Date.now() - flagged.at > OWN_MOVE_UNLOAD_MS) return
            const current = readResumeMarker()
            if (!current || current.replay || current.idx !== flagged.idx) return
            if (flagged.fresh) {
                // Neither where the step's script ended on this page nor how far it got here: it begins again there.
                const rest: ResumeMarker = { ...current }
                delete rest.place
                delete rest.ran
                writeResumeMarker(rest)
                return
            }
            if (current.place === undefined) return
            const step = appTours.find((candidate) => candidate.id === current.tourId)?.steps[current.idx]
            if (!step) return
            const { place, ...rest } = current
            writeResumeMarker({
                ...rest,
                ran: { idx: current.idx, done: flagged.done ?? step.script?.length ?? 0, at: place, navigated: true },
            })
        }
        navigation.addEventListener('navigate', onNavigate)
        window.addEventListener('pagehide', onPageHide)
        return () => {
            navigation.removeEventListener('navigate', onNavigate)
            window.removeEventListener('pagehide', onPageHide)
        }
    }, [touring])

    useEffect(() => {
        // On a host that reloads on a world change, a `beforeunload` marks the page as maybe on its way out: an advance's
        // click that reloads the page lets the engine go on to the next step on the outgoing document, whose misses are not
        // the tour's (the new page runs the step again), so they are dropped until the viewer next presses Next.
        if (!worldSurvivesReload || !guarding) return
        const leaving = () => {
            unloadingRef.current = true
        }
        window.addEventListener('beforeunload', leaving)
        return () => window.removeEventListener('beforeunload', leaving)
    }, [guarding, worldSurvivesReload])

    useEffect(() => {
        // On a host whose world does not outlive a reload (safeinsights/sssb#619), the browser asks before a reload or a
        // close while a tour runs. A server host reloads itself on a restore or a switch, so it never asks there.
        if (worldSurvivesReload || !guarding) return
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault()
            // Older browsers ask only when a value is set.
            event.returnValue = ''
        }
        window.addEventListener('beforeunload', onBeforeUnload)
        return () => window.removeEventListener('beforeunload', onBeforeUnload)
    }, [guarding, worldSurvivesReload])

    // The hold (safeinsights/sssb#624): the actors this tour shows later, held until their card is up. Set as the step
    // changes and as a card lets its actor go; cleared when no tour runs. A start sets it before its world is built.
    useEffect(() => {
        if (!tour || idx < 0) {
            // A start building its world keeps the hold it took (this engine's, or one a remount carries on for).
            if (!starting && !pendingStart()) ownedHold(settingsOwner, [])
            return
        }
        // While Back replays, the step being replayed is the one whose hold applies: its actor must work, as it did.
        const at = replayTo !== null && replayStep >= 0 ? replayStep : idx
        const shown = shownActorsRef.current
        ownedHold(settingsOwner, heldActors(tour, at, shown.idx === at ? shown.actors : new Set()))
    }, [tour, idx, replayTo, replayStep, starting, holdTick, settingsOwner])

    // The tour's own pace (`TourDefinition.pace`) while it runs; the kit's once it ends.
    useEffect(() => {
        ownedPace(settingsOwner, tour ? paceOverrides(tour.pace) : undefined)
    }, [tour, settingsOwner])

    // Unmounted: what this engine set goes with it.
    useEffect(
        () => () => {
            ownedHold(settingsOwner, [])
            ownedPace(settingsOwner, undefined)
        },
        [settingsOwner],
    )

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

    const onSpeedChange = useCallback((value: TourSpeed) => {
        setSpeed(value)
        speedRef.current = value
        // A replay keeps its own speed until it hands over; the choice then takes effect.
        if (replayToRef.current === null && holdsDriver(claimRef.current)) setDriverSpeed(TOUR_SPEEDS[value])
        try {
            window.localStorage.setItem(SPEED_KEY, value)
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
                  speed,
                  onSpeedChange,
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
    // Each cast member as the world has them (name, address) with their part in this tour; one the world lacks is left out.
    const castRows = (members: readonly TourCastMember[]) =>
        members.flatMap((member) => {
            const row = source?.people().find((candidate) => candidate.key === `person:${member.person}`)
            return row
                ? [
                      {
                          person: member.person,
                          name: row.name ?? row.email,
                          // The address only where the tour asks for it (safeinsights/sssb#679).
                          ...(member.showEmail ? { email: row.email } : {}),
                          role: t(member.roleKey),
                          key: row.key,
                      },
                  ]
                : []
        })
    const castTiles =
        castStage && tour?.cast && source
            ? castRows(tour.cast).map(({ key, ...tile }) => ({ ...tile, current: viewpoint === key }))
            : null
    // The heading names the pick once (safeinsights/sssb#679), by the name on their tile: a scene's own words, else the
    // kit's ("You start as" on the tour's first step, "Next, you are" after); a quick switch says it is switching.
    const pickName = castTiles?.find((tile) => tile.person === castStage?.target)?.name ?? castStage?.target ?? ''
    const castHeading = !castStage
        ? ''
        : castStage.reasonKey === undefined
          ? tKit('tourCastSwitching', { name: pickName })
          : castStage.titleKey
            ? t(castStage.titleKey, { name: pickName })
            : tKit(castStage.first ? 'tourSceneFirst' : 'tourSceneNext', { name: pickName })
    const castView: CastStageView | null =
        castTiles && castStage
            ? {
                  tiles: castTiles,
                  target: castStage.target,
                  heading: castHeading,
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
                  cast: castRows(tour.cast ?? []).map(({ person, name, email, role }) => ({
                      person,
                      name,
                      email,
                      role,
                  })),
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

    // What the bar's Next says (safeinsights/sssb#664): the opening page's Start (the tour's own word, else the kit's), a
    // step's own label, Finish on the last step, else Next. A step's own label wins over Finish: the app said what its
    // last Next does.
    const labelAt = (at: number | 'intro'): string => {
        if (at === 'intro') return tour?.intro?.nextKey ? t(tour.intro.nextKey) : tKit('tourIntroStart')
        const key = steps[at]?.nextKey
        if (key) return t(key)
        return at >= steps.length - 1 ? tKit('tourFinish') : tKit('tourNext')
    }
    // While derailed, Next brings the story back (`recover`) rather than doing the step: it says Next.
    const nextLabel = !touring
        ? undefined
        : derailed
          ? tKit('tourNext')
          : introUp
            ? labelAt('intro')
            : labelAt(Math.max(idx, 0))
    // Every label the tour can show, for the bar to hold Next at the widest.
    const nextLabels =
        touring && tour
            ? [...(tour.intro ? [labelAt('intro')] : []), ...steps.map((_, at) => labelAt(at)), tKit('tourNext')]
            : undefined

    // The card as the overlay shows it, every string resolved: the cards translate nothing of the tour's.
    const cardView: StageCardView | null =
        card === null
            ? null
            : card.variant === 'actor'
              ? {
                    variant: 'actor',
                    title: t(card.titleKey),
                    entries: actorWork(card.entries, card.job?.id ?? null),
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
                // Under the opening page no step has begun: the bar counts 0 / N, and its Next is never "Finish".
                stepIndex={introUp ? -1 : Math.max(idx, 0)}
                total={steps.length}
                // The opening page speaks for itself: the bar names the tour while it is up.
                narration={introUp && tour ? t(tour.titleKey) : step ? rich(step.textKey) : null}
                advancing={advancing}
                driving={touring && (advancing || replayTo !== null || entering !== null)}
                // At rest on the step, with its verdict in: no Next under way, no replay, the entry over (not waiting on
                // a press's page to unload), the light judged and a scene up.
                settled={
                    touring && !introUp && settledStep === idx && !advancing && replayTo === null && entering === null
                }
                nextLabel={nextLabel}
                nextLabels={nextLabels}
                spotlit={spotlit}
                tourId={running?.id}
                misses={stepMisses}
                showProblems={showProblems}
                // A replay's own navigation is the tour's: no derail hint, and no way out of the veil through it.
                derailed={derailed && replayTo === null}
                report={report}
                onNext={() => void next()}
                canBack={
                    touring && !introUp && replayTo === null && tour !== null && backKind(tour, idx, misses) !== null
                }
                onBack={back}
                onExit={() => end(introUp ? 0 : idx + 1)}
                replaying={touring && replayTo !== null}
                preparing={starting && !touring}
                onCancelStart={() => end(0, false)}
                reloadNotice={reloadNotice && !touring && !starting}
                onDismissReloadNotice={() => setReloadNotice(false)}
                onResume={recover}
                onDismissReport={() => setReport(null)}
                onShieldPoint={onShieldPoint}
                guardPrompt={guardPrompt}
                guardReason={guardReason}
                onGuardContinue={closePrompt}
                onGuardLeave={() => {
                    const move = heldMoveRef.current
                    closePrompt()
                    // Leaving while the world is still being built is no run to report.
                    if (touring) end(introUp ? 0 : idx + 1)
                    else end(0, false)
                    // The browser's move the prompt held, now the tour is over: the guard stops watching first, so it
                    // is not held again.
                    if (move) {
                        stopNavigationRef.current?.()
                        completeMove(pageNavigation(), move)
                    }
                }}
                speed={speed}
                onSpeedChange={onSpeedChange}
                cast={castView}
                intro={introView}
                card={cardView}
                onStageEscape={() => raisePrompt('click')}
                stageHold={stageHold}
                onToggleSimulator={
                    touring && tour?.hideSimulator ? () => setExpandRequest((count) => count + 1) : undefined
                }
            />
        ),
    }
}
