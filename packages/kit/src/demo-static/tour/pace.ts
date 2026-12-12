/**
 * The tour's PACE: every wait the ghost cursor makes on purpose, and the speed scale the viewer's switch applies to
 * them. They are the driver's (./driver.ts), moved here unchanged so a later slice can vary them per tour
 * (`setTourPace`) without editing the driver.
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
    /** After the click's ripple starts. */
    rippleMs: number
    /** Between the click animation and the click: the viewer registers it before anything changes. */
    clickBeforeMs: number
    /** After a click: breathing room for the change it made. */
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
     * The longest, in REAL milliseconds (never scaled), a script waits for a scroll to settle before it goes on. The
     * driver does not wait for scrolls yet: the slice that does reads this as its cap.
     */
    scrollSettle: number
}

/** The pace a tour has unless it says otherwise: the driver's own waits. */
export const DEFAULT_PACE: Readonly<TourPace> = {
    runStartMs: 350,
    moveSettleMs: 380,
    moveRestMs: 650,
    rippleMs: 380,
    clickBeforeMs: 500,
    clickAfterMs: 720,
    typeCharMs: 26,
    typeEndMs: 240,
    selectAfterMs: 420,
    expectMs: 300,
    scrollToMs: 600,
    scrollTopMs: 400,
    castBeforeMs: 700,
    castPickRestMs: 500,
    castAfterMs: 700,
    cardDwellMs: 600,
    scrollSettle: 1_200,
}

let pace: Readonly<TourPace> = DEFAULT_PACE

/** The pace in force now. */
export function tourPace(): Readonly<TourPace> {
    return pace
}

/**
 * Set the pace: the defaults with `overrides` on top, or the defaults alone when there are none. Whatever sets a pace
 * per tour sets it as the tour begins and clears it when the tour ends, so one tour's pace is never the next one's
 * (nothing in the engine does yet).
 */
export function setTourPace(overrides?: Partial<TourPace>) {
    pace = overrides ? { ...DEFAULT_PACE, ...overrides } : DEFAULT_PACE
}

let speedScale = 1

/** Scale every delay. 1 = presentation pace; the Tours tab's Fast switch drops it to a preview
 *  crawl, which is also how the CI walkthrough runs a whole tour in a few seconds. */
export function setDriverSpeed(scale: number) {
    speedScale = scale
}

/** The current speed scale: the tour stage scales its own transitions by it, so Fast is fast everywhere. */
export function driverSpeed(): number {
    return speedScale
}
