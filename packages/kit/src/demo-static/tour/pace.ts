import type { TourPaceOverrides } from './contracts'

/**
 * The tour's PACE (safeinsights/sssb#621): every wait the ghost cursor makes on purpose, and the speed scale the viewer's
 * control applies to them. A tour may set its own clicking, typing and dwell (`TourDefinition.pace`, laid over the
 * table by `setTourPace` while it runs), and the viewer picks Slow, Normal or Fast (`TOUR_SPEEDS`) on the Tours tab or
 * the bar.
 *
 * The driver reads the table, and the scale, when it uses them (never at import), so a change made while a tour runs
 * is the next wait's. The waits that are real time and not pace (how long an action waits for its target, how often it
 * polls) stay in the driver: the speed control never scales them.
 */

/** The base duration of each deliberate wait, in milliseconds at presentation speed (scale 1). */
export interface TourPace {
    /** Before a script's first action: lets the step's screen render before the cursor arrives. */
    runStartMs: number
    /** Between scrolling a target into view and the cursor going to it. */
    moveSettleMs: number
    /** After the cursor lands on a target: the viewer sees where it is. */
    moveRestMs: number
    /**
     * After the click's ring starts, before the pause (`clickBeforeMs`) of a LATE press: the viewer sees the ring begin
     * before anything changes. An early press (`pressEarlyMs`) does not wait for it.
     */
    rippleMs: number
    /**
     * After the ripple, before a LATE press: the viewer registers the click before anything on screen changes. A press
     * lands late in a step's `advance`, and where a click says `lands: 'late'`.
     */
    clickBeforeMs: number
    /**
     * From the ripple's start to an EARLY press, and the ring plays on over the result. A press lands early in a step's
     * `script`, where the page usually stays put, and where a click says `lands: 'early'` (safeinsights/sssb#672).
     */
    pressEarlyMs: number
    /** After a click, counted from the press: breathing room for the change it made. */
    clickAfterMs: number
    /** Each typed character. */
    typeCharMs: number
    /** After the last typed character. */
    typeEndMs: number
    /** After a native `<select>` changes. */
    selectAfterMs: number
    /** After an `expect` finds its element, and after an `expectText` does. */
    expectMs: number
    /** After `scrollTo` scrolls, before the cursor is placed. */
    scrollToMs: number
    /** After `scrollTop`. */
    scrollTopMs: number
    /** The cast switcher: before the cursor arrives at the tiles, between the pick's ripple and the switch, and after it. */
    castBeforeMs: number
    castPickRestMs: number
    castAfterMs: number
    /** After a stage card arrives, before the script goes on. */
    cardDwellMs: number
    /**
     * A stage card's fade in, and the one backdrop's when it comes up (safeinsights/sssb#674). Scaled by the speed, and none
     * at Fast or under reduced motion (`motionMs`). The light keeps its own, shorter fade (./spotlight.tsx).
     */
    cardFadeInMs: number
    /** A stage card's fade out, and the backdrop's when no card follows; the cursor waits for it before it sets off. */
    cardFadeOutMs: number
    /**
     * The longest, in REAL milliseconds (never scaled), a reveal waits for its scroll to settle before it goes on
     * (./reveal.ts).
     */
    scrollSettle: number
}

/**
 * The pace a tour has unless it says otherwise. Slower than the driver's first waits where a viewer found the clicking
 * too fast to follow: the pause before a click (500 to 700 ms) and after it (720 to 1,100), each typed character (26 to
 * 40), and how long a card, or the switcher's result, stays before the story goes on (600 and 700 to 900).
 */
export const DEFAULT_PACE: Readonly<TourPace> = {
    runStartMs: 350,
    moveSettleMs: 380,
    moveRestMs: 650,
    rippleMs: 380,
    clickBeforeMs: 700,
    pressEarlyMs: 120,
    clickAfterMs: 1_100,
    typeCharMs: 40,
    typeEndMs: 240,
    selectAfterMs: 420,
    expectMs: 300,
    scrollToMs: 600,
    scrollTopMs: 400,
    castBeforeMs: 700,
    castPickRestMs: 500,
    castAfterMs: 900,
    cardDwellMs: 900,
    cardFadeInMs: 320,
    cardFadeOutMs: 240,
    scrollSettle: 1_200,
}

let pace: Readonly<TourPace> = DEFAULT_PACE

/** The pace in force now. */
export function tourPace(): Readonly<TourPace> {
    return pace
}

/**
 * Set the pace: the defaults with `overrides` on top, or the defaults alone when there are none. The engine sets a tour's
 * own as it runs and clears it when the tour ends, so one tour's pace is never the next one's.
 */
export function setTourPace(overrides?: Partial<TourPace>) {
    pace = overrides ? { ...DEFAULT_PACE, ...overrides } : DEFAULT_PACE
}

/** A tour's own pace (`TourDefinition.pace`) as the table's fields: the click's rest, the typing, and the dwell of a card
 *  and of the switcher's result. Undefined when it sets none. */
export function paceOverrides(own: TourPaceOverrides | undefined): Partial<TourPace> | undefined {
    if (!own) return undefined
    const fields: Partial<TourPace> = {
        ...(own.clickRestMs === undefined ? {} : { clickAfterMs: own.clickRestMs }),
        ...(own.typeCharMs === undefined ? {} : { typeCharMs: own.typeCharMs }),
        ...(own.dwellMs === undefined ? {} : { cardDwellMs: own.dwellMs, castAfterMs: own.dwellMs }),
    }
    return Object.keys(fields).length > 0 ? fields : undefined
}

/** The viewer's speed: Slow, Normal or Fast. */
export type TourSpeed = 'slow' | 'normal' | 'fast'

/** Each speed's scale on every deliberate wait. Fast is a preview crawl, and how the CI walkthrough runs a whole tour in
 *  seconds. */
export const TOUR_SPEEDS: Readonly<Record<TourSpeed, number>> = { slow: 1.6, normal: 1, fast: 0.02 }

/** A stored speed, read back: one of the three, or the old Fast switch's `'true'` (Fast) and `'false'` (Normal). */
export function readSpeed(stored: string | null): TourSpeed {
    if (stored === 'slow' || stored === 'normal' || stored === 'fast') return stored
    return stored === 'true' ? 'fast' : 'normal'
}

let speedScale = 1

/** Scale every delay: 1 is presentation pace (Normal), and `TOUR_SPEEDS` has the viewer's three. A replay sets its own. */
export function setDriverSpeed(scale: number) {
    speedScale = scale
}

/** The current speed scale: the tour stage scales its own transitions by it, so Fast is fast everywhere. */
export function driverSpeed(): number {
    return speedScale
}

/**
 * A motion's length as the viewer sees it: `base` scaled by the speed, and none where it would not be seen, under reduced
 * motion or under a frame long (Fast).
 */
export function motionMs(base: number): number {
    if (prefersReducedMotion()) return 0
    const ms = base * driverSpeed()
    return ms < 17 ? 0 : ms
}

/** The media query for a viewer who asked the system for less motion. */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/** Whether the viewer asked for less motion, read when it is needed (safe where there is no window or no `matchMedia`). */
export function prefersReducedMotion(): boolean {
    return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia(REDUCED_MOTION_QUERY).matches
    )
}
