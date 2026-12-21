import type { TourAction, TourActorCard, TourEmailMatch, TourMiss } from './contracts'
import { driverSpeed, prefersReducedMotion, tourPace } from './pace'
import { coveredMiss, isTourLayer, pointUnderBar, reveal } from './reveal'

/**
 * The tour DRIVER: a ghost cursor that works on any screen. Scripts (./contracts.ts) are declarative;
 * this animates a fake cursor to REAL elements, fires real clicks (React handles them normally), and
 * types into real fields character by character with native setters, so controlled components update.
 *
 * Ported from the tourable-prototype template's `src/tour/driver.js`. What the port keeps, because it
 * is what makes a walkthrough watchable rather than a screen recording:
 *
 * - A click the viewer's Next runs (an `advance`) pauses between the click animation and the actual click (./pace.ts
 *   `clickBeforeMs`, 700 ms at Normal). There is no page-load delay to pace the viewer, so the driver supplies one. A
 *   click in a step's `script` lands a beat after the ring starts instead (`pressEarlyMs`), and `lands` overrides either.
 * - The cursor hides while typing (it would cover the text) and reappears on its next move.
 * - Cancellation is checked INSIDE actions, before every real click and every typed character, so
 *   Back or Exit mid-script can never let a stale click land on the next step's screen.
 * - `isDriving()` is true while a script runs. The engine uses it to tell driver-initiated navigation
 *   from the viewer's own (the derail guard) and to hide the cursor when the VIEWER scrolls.
 *
 * What the port CHANGES, and why:
 *
 * - **Selectors are awaited, not sampled.** The source queried the DOM immediately; here every action
 *   polls for its target up to a real-time deadline. A tour is also a CI walkthrough run at ~50x
 *   speed, where the app has not necessarily re-rendered by the time the next action starts.
 * - **A miss is recorded, not swallowed.** The source kept the tour alive by ignoring a missing
 *   element. This keeps the tour alive too (a viewer must never be stranded) but reports every
 *   unresolved target, which is how a screen change that breaks a tour fails the build.
 * - **`emit` is gone.** The source had a bridge to app-level actions; here the world has its own UI —
 *   the Simulator panel — so a tour drives it by clicking real controls (the `panel` action), which
 *   is both better to watch and the reason SSSB needs to learn no app vocabulary.
 * - **Speed is a value, not a window global.** `setDriverSpeed` (./pace.ts, with the table of every deliberate wait)
 *   is wired to the viewer's Slow / Normal / Fast control, whose Fast is also how CI runs a tour in seconds.
 */

/** The ghost cursor's element ids — rendered by ./tour-overlay.tsx, moved from here. */
export const CURSOR_ID = 'sssb-tour-cursor'
export const CURSOR_RING_ID = 'sssb-tour-cursor-ring'

// Bumped by every cancelScript(); an in-flight script whose token is stale stops at its next check.
let token = 0
// Depth rather than a boolean: an `advance` script can start while an entry script is unwinding.
let driving = 0
// Fast-forward: finish the current script near-instantly instead of cancelling it (Next mid-script
// must never leave a form half-filled).
let fastForwarding = false

/**
 * The engine that drives the page's cursor: one per page (safeinsights/sssb#516). The latest `useTours` mount claims
 * it, and `stop` idles the engine that held it before, without touching the resume marker. An engine that was idled
 * but is still mounted claims it back before it drives again (`reclaimDriver`).
 */
interface DriverClaim {
    stop: () => void
}
let engine: DriverClaim | null = null

/** Claim the driver for a mounting engine; the engine that held it is stopped. Returns the claim. */
export function claimDriver(stop: () => void): DriverClaim {
    const claim = { stop }
    reclaimDriver(claim)
    return claim
}

/** Make `claim` the engine that drives, stopping the one that held the driver, if another did. */
export function reclaimDriver(claim: DriverClaim) {
    if (engine === claim) return
    engine?.stop()
    engine = claim
}

/** Whether `claim` is the engine that drives now. */
export function holdsDriver(claim: DriverClaim | null): boolean {
    return claim !== null && engine === claim
}

/** An engine unmounts: if it still holds the driver, its script is cancelled and the cursor hidden. Answers whether it
 *  held it (an engine another mount idled holds nothing to give back). */
export function releaseDriver(claim: DriverClaim): boolean {
    if (engine !== claim) return false
    engine = null
    cancelScript()
    hideCursor()
    return true
}

/**
 * A tour's start in flight: the host is producing its world (`onSnapshot`), and the step has not begun. It settles to
 * the snapshot's miss, or null. An engine that mounts meanwhile (the host remounted, as a preset that signs someone
 * in can make it) waits for it before resuming the step, and carries the miss, so the step never runs in a world the
 * host is still building and the run report still names a world it could not build.
 */
let startInFlight: Promise<TourMiss | null> | null = null

export function trackStart(start: Promise<TourMiss | null>): Promise<TourMiss | null> {
    startInFlight = start
    void start.finally(() => {
        if (startInFlight === start) startInFlight = null
    })
    return start
}

export function pendingStart(): Promise<TourMiss | null> | null {
    return startInFlight
}

export function cancelScript() {
    token += 1
}

export function isDriving(): boolean {
    return driving > 0
}

/** Called when the viewer presses Next mid-script: the script completes instantly, then the tour moves
 *  on. Cancelling instead would strand a half-typed form on screen. */
export function requestFastForward() {
    if (driving > 0) fastForwarding = true
}

// Real-time deadlines (NOT scaled): how long an action waits for its target before calling it a miss.
// Interactive actions want a short leash; `expect`/`expectText` are deliberately "wait for the world to
// catch up" actions, so they wait for an autonomous actor or a job to land.
const FIND_TIMEOUT_MS = 2_500
const EXPECT_TIMEOUT_MS = 8_000
const POLL_MS = 60
// A show action reads the host's world, not the DOM: on a server host every look is a request (the mail one reads
// every caught email), so it looks four times a second rather than at the DOM's pace.
const CARD_POLL_MS = 250

/** A real-time wait, immune to the speed control — used only for polling the DOM. */
const realSleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * One wait between two looks at something the tour waits for: a target, a text, a host's answer (safeinsights/sssb#768).
 * At a viewer's speed it is the `POLL_MS` poll, as it always was. During a replay nothing is paced and a poll is only
 * delay, which Back paid on every look, so the wait ends at the page's next change instead (a mutation anywhere in the
 * document), or once `also` settles (the read being waited for), with `POLL_MS` as the backstop for what no mutation
 * shows. Its observer is let go as it ends, and it always ends: by `POLL_MS` at the latest.
 */
export function nextLook(also?: Promise<unknown>): Promise<void> {
    if (!replaying() || typeof MutationObserver !== 'function') return realSleep(POLL_MS).then(() => undefined)
    return new Promise<void>((resolve) => {
        let done = false
        const finish = (changed = false) => {
            if (done) return
            done = true
            observer.disconnect()
            clearTimeout(timer)
            // A change is seen at the end of the task that made it. Work that task queued for a later one (a render's
            // effects: a listener, a form's registration) is not done yet, so the look ends one task later, after it.
            if (changed) setTimeout(resolve, 0)
            else resolve()
        }
        const observer = new MutationObserver(() => finish(true))
        observer.observe(document.documentElement, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
        })
        const timer = setTimeout(finish, POLL_MS)
        also?.then(
            () => finish(),
            () => finish(),
        )
    })
}

/** How long, in real time, a replay waits for the app's own motion to end at a step's edge (`pageAtRest`). */
export const PAGE_REST_CAP_MS = 500

/**
 * How many looks in a row, a frame apart, must find nothing of the app's moving before the page counts as at rest. A
 * Mantine transition starts two frames after its change (one to set its start state, one to move off it), so a look
 * made at once, or a frame later, can find a dialog that is closing and not yet moving.
 */
export const STILL_LOOKS = 4

/**
 * The app's own motions still running that can end within `PAGE_REST_CAP_MS`: CSS transitions and animations and Web
 * Animations on the app's elements, never one that repeats for ever (a spinner's) or has longer to run (a progress
 * bar's: nothing waits that long for it), and never the tour's own layers (the cursor's ring, the veil).
 */
export function appMotions(): Animation[] {
    if (typeof document.getAnimations !== 'function') return []
    return document.getAnimations().filter((animation) => {
        if (animation.playState !== 'running') return false
        const effect = animation.effect as KeyframeEffect | null
        const target = effect?.target ?? null
        if (!effect || !target || isTourLayer(target)) return false
        const { endTime, localTime } = effect.getComputedTiming()
        return Number(endTime) - Number(localTime ?? 0) <= PAGE_REST_CAP_MS
    })
}

/** The next frame, or a frame's time where there are none. */
export const nextFrame = () =>
    new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
        else setTimeout(resolve, 16)
    })

/**
 * Wait, `capMs` at most, until the app's own motions have ended (safeinsights/sssb#768): a Back replay runs a step's
 * actions within a few ms of the Next before it, inside the app's own transitions, which the replay does not speed up (a
 * dialog the Next closed stays in the page through its exit, a couple of hundred ms). At a viewer's pace the tour's own
 * waits outlast them; a replay waits for them at each step's edge instead: `STILL_LOOKS` looks in a row, a frame apart,
 * that find nothing moving, which is three frames when nothing does.
 */
export async function pageAtRest(capMs: number = PAGE_REST_CAP_MS): Promise<void> {
    const until = Date.now() + capMs
    for (let still = 0; ;) {
        // A page torn down while it waited (an engine's environment at the end of a test file) has no motions to wait for.
        if (typeof document === 'undefined') return
        still = appMotions().length > 0 ? 0 : still + 1
        if (still >= STILL_LOOKS || Date.now() >= until) return
        await nextFrame()
    }
}

// The click guard's prompt is up ("You're in a guided tour"): the script holds where it is, so the ghost neither
// clicks nor pulls focus out of the prompt while the viewer is being asked.
let paused = false

/** Hold every running script at its next wait (true), or let it go on (false). The engine pauses for its prompt. */
export function setDriverPaused(value: boolean) {
    paused = value
}

/**
 * A card leaving the stage: the cursor does not set off until it has gone (safeinsights/sssb#674), so it never glides out
 * from under a card still fading. The engine says how long, as it takes a card down (`holdCursorFor`, its fade at the
 * viewer's speed); a move waits that out, `CARD_EXIT_CAP_MS` in real time at most, whatever it was told.
 */
let cursorHeldUntil = 0
export const CARD_EXIT_CAP_MS = 1_000

/** Hold the cursor for `ms` of real time from now (a card's fade out): its next move waits until then. */
export function holdCursorFor(ms: number) {
    if (ms > 0) cursorHeldUntil = Math.max(cursorHeldUntil, Date.now() + ms)
}

/** Wait out a card's exit before the cursor moves, capped; not while fast-forwarding or replaying, where nothing fades. */
async function untilCardGone() {
    if (typesAtOnce()) return
    const wait = Math.min(cursorHeldUntil - Date.now(), CARD_EXIT_CAP_MS)
    if (wait > 0) await realSleep(wait)
}

/** Whether the prompt holds the scripts: a held script still counts as driving, but moves nothing. */
export function isDriverPaused(): boolean {
    return paused
}

/** Wait out a pause; answers how long it lasted, so a deadline can move by it rather than expire during it. */
async function holdWhilePaused(): Promise<number> {
    const from = Date.now()
    while (paused) await realSleep(POLL_MS)
    return Date.now() - from
}

/** How long one read of the host's world may take (real time, held while the prompt asks) before it counts as unread. */
const SOURCE_TIMEOUT_MS = 5_000

/**
 * Wait for a read of the host's world, but never for ever: a request that never answers must not stop the tour. Answers
 * `{ value }`, or null when it failed or did not answer by the deadline (which moves by any pause the prompt makes).
 */
export async function withinDeadline<T>(
    read: Promise<T>,
    timeoutMs: number = SOURCE_TIMEOUT_MS,
): Promise<{ value: T } | null> {
    let outcome: { value: T } | null | undefined
    read.then(
        (value) => {
            outcome = { value }
        },
        () => {
            outcome = null
        },
    )
    let deadline = Date.now() + timeoutMs
    while (outcome === undefined && Date.now() <= deadline) {
        await nextLook(read)
        deadline += await holdWhilePaused()
    }
    return outcome ?? null
}

const sleep = async (ms: number) => {
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, ms * (fastForwarding ? 0.01 : driverSpeed()))))
    await holdWhilePaused()
}

const query = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector)
const cursor = () => document.getElementById(CURSOR_ID)

/**
 * What the engine lends the driver for the stage's actions, which need more than the page: the tour's cast, the
 * host's world, and the overlay that shows them (./tour-stage.tsx).
 */
export interface StageBridge {
    /**
     * Open the cast switcher with `person` as the pick: the selector of their tile, and whether a switch scene already had
     * it on stage (the viewer has been looking at it, so there is nothing to wait for), or why the tour cannot.
     */
    openCast: (person: string) => { tile: string; staged?: boolean } | { miss: string }
    /**
     * Switch to `person` through the host's own path (the People tab's). `made`, `refused`, or `cancelled` when the
     * stage came down first (Exit, Back, another engine). Never settles while the host reloads the page for it.
     */
    switchPerson: (person: string) => Promise<'made' | 'refused' | 'cancelled'>
    /** Take the stage down. */
    closeStage: () => void
    /** A switch in this step's advance did not happen: the engine keeps the story on the step (Next tries again). */
    holdStep: () => void
    /**
     * Look once for what a show action asks for (`showEmail`, `showJob`, `showActor`) among the rows its step's own Next
     * made: `open` puts its card up, null means it is not there yet (look again), and `miss` says why the tour can never
     * show it (its baseline is unknown, or the list changed under it). The driver races each look against a deadline.
     */
    findCard: (request: StageCardRequest) => Promise<{ open: () => void } | { miss: string } | null>
}

/** What a show action asks the stage for. */
export type StageCardRequest =
    | { variant: 'email'; match: TourEmailMatch }
    | { variant: 'job'; kind: string }
    | { variant: 'actor'; card: TourActorCard }

/** Where a script runs: on a step's entry (`script`), or when the viewer presses Next (`advance`). */
export type ScriptPhase = 'script' | 'advance'

interface ScriptContext {
    alive: () => boolean
    miss: (action: string, target: string) => void
    phase: ScriptPhase
    stage: StageBridge | undefined
    /** Set by an action after which the rest of the script must not run (a switch that did not happen). */
    halted: boolean
    /**
     * Told as a press lands, and whether it loads another document (`leavesDocument`): the press may remount the engine, or
     * end the page, before its action finishes.
     */
    pressed: (navigates: boolean) => void
}

/** Poll for a selector until the deadline. Returns null (and stays silent) — callers decide whether a
 *  missing element is a miss, because `panel` legitimately probes for an element that may not be there. */
async function waitFor(ctx: ScriptContext, selector: string, timeoutMs: number): Promise<HTMLElement | null> {
    let deadline = Date.now() + timeoutMs
    for (;;) {
        // A cancelled script reads the page no more: it may be gone (an engine unmounted, an environment torn down).
        if (!ctx.alive()) return null
        const el = query(selector)
        if (el) return el
        if (Date.now() > deadline) return null
        await nextLook()
        deadline += await holdWhilePaused()
    }
}

/** Resolve a target an action REQUIRES: a failure is recorded as a miss and the action no-ops. */
async function resolve(ctx: ScriptContext, action: string, selector: string): Promise<HTMLElement | null> {
    const el = await waitFor(ctx, selector, FIND_TIMEOUT_MS)
    if (!el && ctx.alive()) ctx.miss(action, selector)
    return el
}

/** Where the cursor aims on an element: its middle, but never more than 140px in — on a full-width row the cursor
 *  should sit where a hand would reach, not in the far distance. */
function aimAt(el: Element): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: rect.left + Math.min(rect.width / 2, 140), y: rect.top + rect.height / 2 }
}

function place(el: Element) {
    const c = cursor()
    if (!c) return
    const { x, y } = aimAt(el)
    c.style.opacity = '1'
    c.style.transform = `translate(${x}px, ${y}px)`
}

/** How many more times, and how far apart in real time, a reveal looks again at a target still covered. */
const COVERED_LOOKS = 4
const COVERED_LOOK_MS = 400

/**
 * Bring a target into view (./reveal.ts: no scroll when it already is, one move otherwise, settled). Answers false, with
 * the miss recorded, when something still covers it: the tour bar (safeinsights/sssb#634), or an app's own fixed header
 * or footer (safeinsights/sssb#667), named in the miss (`coveredMiss`). The viewer cannot see what the tour does there.
 */
async function revealFor(ctx: ScriptContext, action: string, selector: string, el: Element): Promise<boolean> {
    let { scrolled, coveredBy } = await reveal(el, { instant: () => fastForwarding })
    // A page still laying itself out (a server page whose lists are loading) can be too short to scroll the target clear
    // yet: look again, a few times in real time, before calling it a miss. A target stuck under a bar stays there. The
    // looks again jump: the first look's smooth scroll has had its chance, and a smooth one that cannot move its target
    // waits for it to start before it jumps (./reveal.ts), which a target that stays covered would wait out each time.
    for (let look = 0; coveredBy && look < COVERED_LOOKS && ctx.alive(); look += 1) {
        await realSleep(COVERED_LOOK_MS)
        const again = await reveal(el, { instant: () => true })
        scrolled ||= again.scrolled
        coveredBy = again.coveredBy
    }
    if (!ctx.alive()) return false
    if (coveredBy) {
        ctx.miss(action, `${selector} (${coveredMiss(coveredBy)})`)
        return false
    }
    // A scroll that moved the page: a beat for the eye to follow it before the cursor goes.
    if (scrolled) await sleep(tourPace().moveSettleMs)
    return true
}

/** Glide to an element: reveal it, then move the cursor onto it. Null when it is missing or covered. */
async function moveTo(ctx: ScriptContext, action: string, selector: string): Promise<HTMLElement | null> {
    // A card on its way out goes first: the page under it moves, and the cursor sets off, once it has gone.
    await untilCardGone()
    const el = await resolve(ctx, action, selector)
    if (!el || !ctx.alive()) return null
    if (!(await revealFor(ctx, action, selector, el))) return null
    if (!ctx.alive()) return null
    place(el)
    await sleep(tourPace().moveRestMs)
    return ctx.alive() ? el : null
}

/**
 * An animation whose cancellation is expected. Cancelling an animation rejects its `finished` promise with an
 * `AbortError`; the Web Animations spec marks that rejection handled, but not every implementation does (happy-dom
 * leaves it unhandled), so every animation the tour starts says here that the rejection is expected.
 */
export function cancellable(animation: Animation | undefined): Animation | undefined {
    animation?.finished.catch(() => undefined)
    return animation
}

/** The click halo, started and not waited for. Web Animations API rather than a stylesheet: SSSB components ship no global CSS. */
function startRipple() {
    const ring = document.getElementById(CURSOR_RING_ID)
    // Under reduced motion the ring is a flash that fades, not a halo that grows.
    const frames: Keyframe[] = prefersReducedMotion()
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
              { opacity: 1, transform: 'scale(0.35)' },
              { opacity: 0.8, transform: 'scale(1.45)', offset: 0.55 },
              { opacity: 0, transform: 'scale(1.95)' },
          ]
    cancellable(ring?.animate(frames, { duration: 700, easing: 'cubic-bezier(.15,.6,.25,1)' }))
}

/** The click halo, and the pace's `rippleMs` after it starts. */
async function ripple() {
    startRipple()
    await sleep(tourPace().rippleMs)
}

/** Set a value the way a user would, so React's onChange sees it: the native setter bypasses React's
 *  value tracker, which would otherwise swallow the input event as a no-op. */
function setNativeValue(el: HTMLElement, value: string) {
    const proto =
        el.tagName === 'SELECT'
            ? window.HTMLSelectElement
            : el.tagName === 'TEXTAREA'
              ? window.HTMLTextAreaElement
              : window.HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set
    if (setter) setter.call(el, value)
    else (el as HTMLInputElement).value = value
}

/**
 * THE dispatch seam: every click the ghost makes goes through here, after `resolve` (the one place a selector becomes
 * an element). A target the page cannot reach directly (a frame's, safeinsights/sssb#536) slots in at these two.
 */
function press(el: HTMLElement): boolean {
    // The click's own event, to read once it has been dispatched: whether the app took the click over (a router's link
    // navigates within the page and prevents the browser's own navigation).
    let clicked: Event | null = null
    const watch = (event: Event) => {
        clicked ??= event
    }
    window.addEventListener('click', watch, { capture: true })
    try {
        el.click()
    } finally {
        window.removeEventListener('click', watch, { capture: true })
    }
    return leavesDocument(el, clicked)
}

/**
 * Whether a press on `el` loads another document: it is (inside) a link, opened here, to an http(s) or file address that
 * is not this document with another fragment, and nothing prevented the click's default. A link a client-side router
 * takes over, or a hash route, stays in the document.
 */
function leavesDocument(el: HTMLElement, clicked: Event | null): boolean {
    const link = el.closest('a[href]')
    if (!(link instanceof HTMLAnchorElement) || !clicked || clicked.defaultPrevented) return false
    if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return false
    try {
        const to = new URL(link.href, window.location.href)
        if (!['http:', 'https:', 'file:'].includes(to.protocol)) return false
        const here = new URL(window.location.href)
        to.hash = ''
        here.hash = ''
        // The same document with a fragment (`#/dashboard`) is a hash route; the same document without one reloads it.
        return !(to.href === here.href && new URL(link.href, window.location.href).hash !== '')
    } catch {
        return false
    }
}

/** Where in the ring's play a click's press lands: `early` a beat after the ring starts, `late` after the ring and a pause. */
type PressLands = 'early' | 'late'

/**
 * Glide to a target, ripple, and press it. Answers whether the press landed. A press lands `late` (the ring, then a pause,
 * so the viewer registers the click before the page changes) or `early` (a beat after the ring starts, and the ring plays
 * on over the result). Unless the click says, the phase decides: a step's `script` runs while the viewer reads, and the
 * page mostly stays put, so it lands early; an `advance` is the Next the viewer pressed, so it lands late
 * (safeinsights/sssb#672).
 */
async function pressAt(ctx: ScriptContext, action: string, selector: string, lands?: PressLands): Promise<boolean> {
    const el = await moveTo(ctx, action, selector)
    if (!el) return false
    if ((lands ?? (ctx.phase === 'script' ? 'early' : 'late')) === 'early') {
        startRipple()
        await sleep(tourPace().pressEarlyMs)
    } else {
        await ripple()
        await sleep(tourPace().clickBeforeMs) // let the viewer register the click before anything on screen changes
    }
    if (!ctx.alive()) return false // Back/Exit was pressed: this click must not land
    // The page may have moved since the reveal: a press where the bar now is would be one the viewer cannot see, so it
    // is a miss and is never made. The tour's own controls (the bar's Simulator button) are the bar.
    const { x, y } = aimAt(el)
    if (!isTourLayer(el) && pointUnderBar(x, y)) {
        ctx.miss(action, `${selector} (${coveredMiss('bar')})`)
        return false
    }
    const navigates = press(el)
    ctx.pressed(navigates)
    // A press that loads another document is the script's last act on this one: the rest belongs to the page it opens.
    if (navigates) ctx.halted = true
    return true
}

async function clickAction(ctx: ScriptContext, selector: string, lands?: PressLands) {
    if (await pressAt(ctx, 'click', selector, lands)) await sleep(tourPace().clickAfterMs) // breathing room after the change
}

/**
 * The cast switcher (`switchTo`): tiles over the blurred app, the cursor picks one, and the pick switches person
 * through the host's own path. The engine owns the tiles and the switch; this drives the pick and waits for it.
 */
async function switchToAction(ctx: ScriptContext, person: string) {
    if (ctx.phase !== 'advance') {
        ctx.miss('switchTo', `${person} (only in advance)`)
        return
    }
    // From here on, a switch that did not happen stops the script and holds the step: what follows it, and the next
    // step's story, are about someone the viewer has not become.
    const failed = (why: string) => {
        if (!ctx.alive()) return
        ctx.miss('switchTo', `${person} (${why})`)
        ctx.halted = true
        ctx.stage?.holdStep()
    }
    if (!ctx.stage) {
        failed('this host has no stage')
        return
    }
    const opened = ctx.stage.openCast(person)
    if ('miss' in opened) {
        failed(opened.miss)
        return
    }
    try {
        // The viewer sees who is on stage before the cursor arrives; a switch scene has been showing it since its step began.
        if (!opened.staged) await sleep(tourPace().castBeforeMs)
        // The cursor picks the tile (glide and ripple), and the pick is the host's own switch.
        const tile = await moveTo(ctx, 'switchTo', opened.tile)
        if (!tile) {
            if (ctx.alive()) ctx.halted = true
            ctx.stage.holdStep()
            return
        }
        await ripple()
        await sleep(tourPace().castPickRestMs)
        if (!ctx.alive()) return
        const outcome = await ctx.stage.switchPerson(person)
        if (outcome === 'refused') failed('the switch was refused')
        if (outcome === 'made') await sleep(tourPace().castAfterMs) // the new person's world shows behind the stage before it lifts
    } finally {
        ctx.stage.closeStage()
    }
}

/**
 * A stage card (`showEmail`, `showJob`, `showActor`): wait, like `expect`, for the world to hold what the card shows,
 * then put it up. Nothing that arrives by the deadline is a miss, and no card shows.
 */
async function showCardAction(ctx: ScriptContext, action: string, target: string, request: StageCardRequest) {
    if (!ctx.stage) {
        ctx.miss(action, `${target} (this host has no stage)`)
        return
    }
    let deadline = Date.now() + EXPECT_TIMEOUT_MS
    let answered = false
    for (;;) {
        // A look that failed, or did not answer in time, is a look that found nothing yet.
        const look = await withinDeadline(ctx.stage.findCard(request))
        if (!ctx.alive()) return
        answered ||= look !== null
        const found = look?.value ?? null
        if (found && 'miss' in found) {
            ctx.miss(action, `${target} (${found.miss})`)
            return
        }
        if (found) {
            found.open()
            break
        }
        if (Date.now() > deadline) {
            ctx.miss(action, `${target} (${answered ? 'never arrived' : 'the host never answered'})`)
            return
        }
        await realSleep(CARD_POLL_MS)
        deadline += await holdWhilePaused()
    }
    await sleep(tourPace().cardDwellMs) // the viewer sees the card arrive before the script goes on
}

/**
 * Whether typing sets a field's whole value at once (and whether the cursor skips the wait for a leaving card): the driver is fast-forwarding (Next pressed mid-type), or the speed
 * is a replay's (Back runs a step again at a thousandth of its pace, safeinsights/sssb#670). Fast, Normal and Slow type
 * a character at a time, so a viewer sees a field that loads as you type at work.
 */
const REPLAY_BELOW = 0.01
/** Whether the speed is a replay's (Back, safeinsights/sssb#614): nothing is paced, and nobody watches. */
const replaying = () => driverSpeed() < REPLAY_BELOW
const typesAtOnce = () => fastForwarding || replaying()

async function typeAction(ctx: ScriptContext, selector: string, text: string) {
    const el = await moveTo(ctx, 'type', selector)
    if (!el) return
    el.focus()
    const c = cursor()
    if (c) c.style.opacity = '0' // the cursor would cover the text being typed
    for (let i = 1; i <= text.length; i += 1) {
        if (!ctx.alive()) return
        // Looked at before every character, so Next pressed mid-type finishes the field in one step.
        const atOnce = typesAtOnce()
        setNativeValue(el, text.slice(0, atOnce ? text.length : i))
        el.dispatchEvent(new Event('input', { bubbles: true }))
        if (atOnce) break
        await sleep(tourPace().typeCharMs)
    }
    await sleep(tourPace().typeEndMs)
}

async function selectAction(ctx: ScriptContext, selector: string, value: string) {
    const el = await moveTo(ctx, 'select', selector)
    if (!el) return
    await ripple()
    if (!ctx.alive()) return
    setNativeValue(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await sleep(tourPace().selectAfterMs)
}

/**
 * Drive the Simulator panel through its own controls. Expanding is conditional (the panel remembers
 * whether the viewer left it open), so this probes for the panel WITHOUT recording a miss — only the
 * tab itself is required.
 */
async function panelAction(ctx: ScriptContext, tab?: string) {
    // Expanded is shown, not only mounted: a collapsed panel can keep its element in the page, hidden, for a tab that
    // keeps running behind the pill (an actor's frame).
    const expanded = () => {
        const panel = query('[data-testid="simulator-panel"]')
        return panel !== null && panel.style.display !== 'none' && getComputedStyle(panel).display !== 'none'
    }
    if (tab === undefined) {
        if (expanded()) await clickAction(ctx, '[data-testid="simulator-collapse"]')
        return
    }
    if (!expanded()) {
        // A tour that hides the pill opens the panel through the tour bar's Simulator button instead.
        await clickAction(
            ctx,
            query('[data-testid="simulator-pill"]')
                ? '[data-testid="simulator-pill"]'
                : '[data-testid="tour-simulator"]',
        )
        // The panel mounts on click; wait for it rather than racing the render.
        await waitFor(ctx, '[data-testid="simulator-panel"]', FIND_TIMEOUT_MS)
    }
    await clickAction(ctx, `[data-testid="simulator-tab-${tab}"]`)
}

async function expectAction(ctx: ScriptContext, selector: string) {
    const el = await waitFor(ctx, selector, EXPECT_TIMEOUT_MS)
    if (!el) {
        if (ctx.alive()) ctx.miss('expect', selector)
        return
    }
    if (!(await revealFor(ctx, 'expect', selector, el))) return
    await sleep(tourPace().expectMs)
}

async function expectTextAction(ctx: ScriptContext, selector: string, needle: string) {
    let deadline = Date.now() + EXPECT_TIMEOUT_MS
    for (;;) {
        if (!ctx.alive()) return
        const el = query(selector)
        if (el?.textContent?.includes(needle)) {
            if (!(await revealFor(ctx, 'expectText', `${selector} — ${needle}`, el))) return
            await sleep(tourPace().expectMs)
            return
        }
        if (Date.now() > deadline) {
            ctx.miss('expectText', `${selector} — ${needle}`)
            return
        }
        await nextLook()
        deadline += await holdWhilePaused()
    }
}

async function runAction(ctx: ScriptContext, action: TourAction) {
    switch (action[0]) {
        case 'move': {
            await moveTo(ctx, 'move', action[1])
            return
        }
        case 'click':
            return clickAction(ctx, action[1], action[2]?.lands)
        case 'type':
            return typeAction(ctx, action[1], action[2])
        case 'select':
            return selectAction(ctx, action[1], action[2])
        case 'panel':
            return panelAction(ctx, action[1])
        case 'expect':
            return expectAction(ctx, action[1])
        case 'expectText':
            return expectTextAction(ctx, action[1], action[2])
        case 'scrollTo': {
            const el = await resolve(ctx, 'scrollTo', action[1])
            if (!el || !ctx.alive()) return
            if (!(await revealFor(ctx, 'scrollTo', action[1], el))) return
            await sleep(tourPace().scrollToMs)
            if (ctx.alive()) place(el)
            return
        }
        case 'scrollTop': {
            try {
                window.scrollTo({ top: 0, behavior: 'smooth' })
            } catch {
                window.scrollTo(0, 0)
            }
            await sleep(tourPace().scrollTopMs)
            return
        }
        case 'pause':
            await sleep(action[1])
            return
        case 'switchTo':
            return switchToAction(ctx, action[1])
        case 'showEmail': {
            const { to, subject } = action[1]
            const target = subject === undefined ? to : `${to} — ${subject}`
            return showCardAction(ctx, 'showEmail', target, { variant: 'email', match: action[1] })
        }
        case 'showJob':
            return showCardAction(ctx, 'showJob', action[1], { variant: 'job', kind: action[1] })
        case 'showActor': {
            const { actor, job } = action[1]
            const target = job === undefined ? actor : `${actor} — ${job}`
            return showCardAction(ctx, 'showActor', target, { variant: 'actor', card: action[1] })
        }
    }
}

/**
 * Run one script to completion. Never throws: a tour that dies mid-step strands the viewer, so an
 * action that blows up is reported through `onMiss` and the story carries on.
 */
export async function runScript(
    script: readonly TourAction[] | undefined,
    onMiss: (miss: TourMiss) => void,
    options: {
        phase?: ScriptPhase
        stage?: StageBridge | undefined
        /** Begin at this action, the ones before it having run already (a remount resuming a step mid-script). */
        from?: number
        /** Told how many actions have run, after each one finishes (the engine keeps it in its resume marker). */
        onProgress?: ((done: number) => void) | undefined
        /**
         * Told as an action's press lands, with the action's index and whether the press loads another document. A press
         * that remounts the engine, or ends the page, does so before the action finishes and `onProgress` hears of it; this
         * is the record that it was made. After one that loads another document the script stops.
         */
        onPress?: ((index: number, navigates: boolean) => void) | undefined
    } = {},
) {
    const from = Math.max(0, options.from ?? 0)
    if (!script || script.length <= from) {
        hideCursor()
        return
    }
    const mine = (token += 1)
    let current = from
    const ctx: ScriptContext = {
        alive: () => mine === token,
        miss: (action, target) => onMiss({ action, target }),
        phase: options.phase ?? 'script',
        stage: options.stage,
        halted: false,
        pressed: (navigates) => {
            if (mine === token) options.onPress?.(current, navigates)
        },
    }
    driving += 1
    try {
        await sleep(tourPace().runStartMs) // let the step's screen render before the cursor arrives
        for (let index = from; index < script.length; index += 1) {
            current = index
            const action = script[index] as TourAction
            if (!ctx.alive() || ctx.halted) return
            try {
                await runAction(ctx, action)
            } catch (error) {
                // A cancelled script's throw is no miss: its engine has unmounted (or its environment torn down, where every
                // read of the page throws), and reporting it would set the state of an engine that is gone.
                if (ctx.alive()) {
                    ctx.miss(
                        action[0],
                        `${String(action[1] ?? '')} (${error instanceof Error ? error.message : 'failed'})`,
                    )
                }
            }
            // Not after a press that loaded another document: its record is what the page it opens resumes from.
            if (ctx.alive() && !ctx.halted) options.onProgress?.(index + 1)
        }
    } finally {
        driving -= 1
        if (driving === 0) fastForwarding = false
    }
}

export function hideCursor() {
    const c = cursor()
    if (c) c.style.opacity = '0'
}
