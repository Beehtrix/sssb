/**
 * Walking a tour in a Playwright spec, step by step, as a viewer does (press Next, read, press Next), and failing the
 * step that misses (safeinsights/sssb#920). Shipped through `@sssb/kit/testing/e2e`, so it is SEAM-FREE and imports
 * nothing (scripts/build-testing-e2e.mjs refuses anything else): the spec hands it the tour, from the app's own tours
 * seam, and the page, which it reaches only through the methods `TourPage` names.
 *
 * THE SETTLED SIGNAL. The bar counts the current step's misses (`data-step-misses`), and that count is 0 when a step
 * arrives and stays 0 until something misses: a script that waits for a target that never comes misses after its own
 * wait, seconds later. So nothing here reads the count until the bar says the step has SETTLED: `data-step-settled` is
 * the step's number once its entry script has run, its light has a verdict and a switch scene is up, and every miss of
 * the step is in by then. A walk waits for that before it reads, and reads once.
 *
 * THE WATCHERS. Three faults a miss count cannot see, each judged in the page as the ghost cursor acts, each on by
 * default with an opt-out of its own (`TourWatchers`):
 * - `hiddenPress`: the ghost pressed an element the viewer cannot see (no box, or hidden by `display`, `visibility` or
 *   `opacity`, an element fading in excepted), unless it is a control one of whose labels they can (a switch's visually
 *   hidden input);
 * - `ringContrast`: the click ring, as drawn (its colour and its two edges), has less than 3:1 against the fill of the
 *   control it lands on;
 * - `typingOutsideLight`: the ghost typed into a field outside the lit target while a light was up.
 * Only the ghost's acts are meant to be judged: a press or an input the browser marks untrusted while the bar is driving
 * and no replay's veil is up, never a viewer's. A press the app makes synchronously inside the ghost's (a hidden file
 * input a button's handler clicks) is skipped; one the app makes later (from a timer, after an `await`) while the bar
 * is driving is judged as if it were the ghost's.
 */

/** A tour as the walk needs it: its id, its steps (only counted) and whether it opens on a page of its own. */
export interface WalkableTour {
    id: string
    steps: readonly unknown[]
    intro?: unknown
}

/** The bar's speed control: Fast takes the reading pauses out, not the waits for the world. */
export type WalkSpeed = 'slow' | 'normal' | 'fast'

/** The watchers a walk installs, each on unless set to `false` (the module's header says what each judges). */
export interface TourWatchers {
    hiddenPress?: boolean
    ringContrast?: boolean
    typingOutsideLight?: boolean
}

/** What a locator of the page has to offer the walk: a Playwright `Locator` is one. */
export interface TourLocator {
    click(options?: { timeout?: number }): Promise<void>
    isVisible(): Promise<boolean>
    setChecked(checked: boolean, options?: { timeout?: number }): Promise<void>
}

/**
 * What the walk asks of the page: a Playwright `Page` is one. Its functions run in the page, and their argument is typed
 * `any` because Playwright types it with its own `Unboxed<Arg>`, which no type outside Playwright can name: a generic
 * parameter here would leave a `Page` unassignable. The walk types each call itself (`inPage`, `waitInPage`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- see above: `any` is what lets a Playwright `Page` be a `TourPage` */
export interface TourPage {
    getByTestId(testId: string): TourLocator
    evaluate(pageFunction: (arg: any) => unknown, arg: any): Promise<any>
    waitForFunction(pageFunction: (arg: any) => unknown, arg: any, options?: { timeout?: number }): Promise<unknown>
    addInitScript(script: (arg: any) => unknown, arg: any): Promise<unknown>
    exposeFunction(name: string, callback: (text: string) => void): Promise<unknown>
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Run `pageFunction` in the page with `arg`, typed. */
function inPage<R, A>(page: TourPage, pageFunction: (arg: A) => R, arg: A): Promise<Awaited<R>> {
    return page.evaluate(pageFunction, arg) as Promise<Awaited<R>>
}

/** How long a step may take to settle: a replay to a late step waits for the world as the first pass did. */
const STEP_TIMEOUT_MS = 60_000
/** The name the page reports a watcher's fault under. */
const FAULT_BINDING = '__sssbTourWatchFault'

/** The faults each page's watchers have reported, and how many a check has already read. */
const watched = new WeakMap<
    TourPage,
    { faults: string[]; read: number; options: Required<TourWatchers>; installed: boolean }
>()

export interface StartTourOptions {
    /** The pace to start at. Fast by default. */
    speed?: WalkSpeed
    /**
     * Turn the Tours tab's "Show tour problems" on first, so the bar and the report also show each miss. The walk does not
     * need it: the bar and the report name every miss in `data-miss-list` whatever it says.
     */
    problems?: boolean
}

/**
 * Start `tour` from the Simulator's Tours tab, on a page already open on the app, and leave it on step 1: a tour with an
 * opening page shows it first, and this presses its Start (the bar's Next) once the page names the tour's length.
 */
export async function startTour(
    page: TourPage,
    tour: WalkableTour,
    { speed = 'fast', problems = false }: StartTourOptions = {},
) {
    await openToursTab(page)
    await page.getByTestId(speed === 'fast' ? 'tour-fast' : `tour-speed-${speed}`).click()
    if (problems) await page.getByTestId('tour-problems').setChecked(true)
    await page.getByTestId(`tour-start-${tour.id}`).click()
    if (tour.intro !== undefined) await pressStart(page, tour)
    // A start that builds the tour's world first (its snapshot) puts the bar up only once that is done.
    await waitInPage(
        page,
        () => document.querySelector('[data-testid="tour-progress"]')?.getAttribute('data-step') === '1',
        null,
        STEP_TIMEOUT_MS,
        async () => `startTour "${tour.id}": the bar never came up on step 1 (${await barState(page)})`,
    )
}

/** The tour's opening page is up: check it names the tour's length, and press its Start (the bar's Next). */
async function pressStart(page: TourPage, tour: WalkableTour) {
    await waitInPage(
        page,
        (length) => {
            const intro = document.querySelector('[data-testid="tour-intro-length"]')
            return intro !== null && new RegExp(`\\b${length}\\b`).test(intro.textContent ?? '')
        },
        tour.steps.length,
        STEP_TIMEOUT_MS,
        () => `startTour "${tour.id}": its opening page never named its ${tour.steps.length} steps`,
    )
    await page.getByTestId('tour-next').click()
    await waitInPage(
        page,
        () => document.querySelector('[data-testid="tour-intro"]') === null,
        null,
        STEP_TIMEOUT_MS,
        () => `startTour "${tour.id}": its opening page stayed up after Start`,
    )
}

/** The Simulator's panel open on its Tours tab. */
async function openToursTab(page: TourPage) {
    const tab = page.getByTestId('simulator-tab-tours')
    if (!(await tab.isVisible())) await page.getByTestId('simulator-pill').click()
    await tab.click()
}

export interface OnStepOptions {
    /** Also fail when the bar shows the hint that the viewer wandered off (`tour-derailed`). */
    notDerailed?: boolean
    /** How long the step may take to settle, in milliseconds. A minute by default. */
    timeout?: number
    /** Names the check in its failure (`step 3` by default). */
    label?: string
}

/**
 * The bar is on `step` (1-based) and the step has SETTLED, with nothing missed and no watcher's fault: fails, naming
 * each miss, otherwise. Reads the misses once, after the step has settled, never before.
 */
export async function onStep(
    page: TourPage,
    step: number,
    { notDerailed = false, timeout = STEP_TIMEOUT_MS, label = `step ${step}` }: OnStepOptions = {},
) {
    await waitForStep(page, step, { timeout, label })
    const bar = await readBar(page)
    if (bar.misses !== 0) throw new Error(`${label}: ${bar.misses} miss(es):\n  ${bar.missList.join('\n  ')}`)
    if (notDerailed && bar.derailed) throw new Error(`${label}: the bar says the viewer wandered off the tour`)
    expectNoFaults(page, label)
}

/**
 * The bar is on `step` (1-based), no replay's veil is up, and the step has SETTLED; nothing is read. For a spec that
 * knows a step misses (an issue it names) and checks something else there: `onStep` is the check. Fails at once when
 * the bar says the viewer wandered off before the step settled, since a derailed tour runs nothing more.
 */
export async function waitForStep(
    page: TourPage,
    step: number,
    { timeout = STEP_TIMEOUT_MS, label = `step ${step}` }: Pick<OnStepOptions, 'timeout' | 'label'> = {},
) {
    await waitInPage(
        page,
        (n) => {
            // A derailed tour runs nothing more until the viewer brings it back: no step of it will settle meanwhile.
            if (document.querySelector('[data-testid="tour-derailed"]')) return true
            if (document.querySelector('[data-testid="tour-replay-veil"]')) return false
            const on = document.querySelector('[data-testid="tour-progress"]')?.getAttribute('data-step')
            const settled = document.querySelector('[data-testid="tour-bar"]')?.getAttribute('data-step-settled')
            return on === String(n) && settled === String(n)
        },
        step,
        timeout,
        async () => `${label}: the bar did not settle on step ${step} within ${timeout} ms (${await barState(page)})`,
    )
    const bar = await readBar(page)
    if (bar.step !== String(step) || bar.settled !== String(step))
        throw new Error(`${label}: the tour derailed before the bar settled on step ${step} (${await barState(page)})`)
}

/** The step the bar is on, 1-based; fails while the tour's opening page is up, or with no bar. */
async function currentStep(page: TourPage, label: string): Promise<number> {
    const step = Number(
        await inPage(
            page,
            () => document.querySelector('[data-testid="tour-progress"]')?.getAttribute('data-step') ?? '-1',
            null,
        ),
    )
    if (step < 1)
        throw new Error(
            `${label}: the bar is on no step (${await barState(page)}); start the tour with startTour, which presses the opening page's Start`,
        )
    return step
}

/** Press the bar's Next. */
export async function pressNext(page: TourPage) {
    await page.getByTestId('tour-next').click()
}

/**
 * From the step the bar is on now, as a viewer does: each step before `last` settled clean, then Next, until the bar is on
 * `last`. That step is left unread, for a spec that expects a miss there (`onStep` reads it).
 */
export async function runTo(page: TourPage, last: number, options: Omit<OnStepOptions, 'label'> = {}) {
    const from = await currentStep(page, `runTo ${last}`)
    for (let step = from; step < last; step += 1) {
        await onStep(page, step, options)
        await pressNext(page)
    }
    await waitInPage(
        page,
        (n) => document.querySelector('[data-testid="tour-progress"]')?.getAttribute('data-step') === String(n),
        last,
        options.timeout ?? STEP_TIMEOUT_MS,
        async () => `runTo: the bar never reached step ${last} (${await barState(page)})`,
    )
}

/**
 * The bar has settled on whatever step it is on, with nothing missed there: for a spec that has driven the tour itself
 * (a Back, a reload) and does not name the step.
 */
export async function expectStepClean(page: TourPage, label = 'the current step') {
    await onStep(page, await currentStep(page, label), { label })
}

/** The run's report is up, and its tour missed nothing on any step: fails naming each miss otherwise. */
export async function expectReportClean(page: TourPage, { timeout = STEP_TIMEOUT_MS }: { timeout?: number } = {}) {
    await waitInPage(
        page,
        () => document.querySelector('[data-testid="tour-report"]') !== null,
        null,
        timeout,
        async () => `the run report never came up (${await barState(page)})`,
    )
    const report = await inPage(
        page,
        () => {
            const element = document.querySelector('[data-testid="tour-report"]')
            return {
                misses: Number(element?.getAttribute('data-misses') ?? 'NaN'),
                list: (element?.getAttribute('data-miss-list') ?? '').split('\n').filter((line) => line !== ''),
            }
        },
        null,
    )
    if (report.misses !== 0)
        throw new Error(`the run report: ${report.misses} miss(es):\n  ${report.list.join('\n  ')}`)
    expectNoFaults(page, 'the run')
}

export interface WalkTourOptions {
    /** How to start the tour, or `false` when the spec has started it already (the walk then goes on from the bar's step). */
    start?: StartTourOptions | false
    /**
     * The watchers to install, each on by default, or `false` for none. A page whose watchers `watchTour` installed
     * already keeps them when this is left out.
     */
    watchers?: TourWatchers | false
    /** Fail a step whose bar says the viewer wandered off. On by default: the tour's own moves never read as that. */
    notDerailed?: boolean
    /** How long each step may take to settle. A minute by default. */
    stepTimeout?: number
    /** Runs on each step once it has settled clean, before Next: a spec's own checks of the step. */
    onStep?: (step: number) => Promise<void> | void
}

/**
 * Walk `tour` to its end as a viewer does, on a page already open on the app: install the watchers (unless `watchTour`
 * has), start it, and on
 * every step wait for it to settle, fail it on a miss or a watcher's fault, run the spec's own check, and press Next;
 * then read the run report. Answers how many steps it walked.
 */
export async function walkTour(page: TourPage, tour: WalkableTour, options: WalkTourOptions = {}): Promise<number> {
    const { start = {}, watchers, notDerailed = true, stepTimeout = STEP_TIMEOUT_MS } = options
    if (watchers !== false) await watchTour(page, watchers)
    if (start !== false) await startTour(page, tour, start)
    const from = await currentStep(page, `tour "${tour.id}"`)
    for (let step = from; step <= tour.steps.length; step += 1) {
        await onStep(page, step, { notDerailed, timeout: stepTimeout, label: `tour "${tour.id}", step ${step}` })
        await options.onStep?.(step)
        await pressNext(page)
    }
    await expectReportClean(page, { timeout: stepTimeout })
    return tour.steps.length - from + 1
}

/**
 * Install the watchers on the page, for every document it loads from now on and the one it holds: each on unless set
 * to `false`. Once per page: a later call that names no watchers keeps them, and one that names others throws. `onStep`
 * and `expectReportClean` then fail on any fault they report. Answers the faults so far.
 */
export async function watchTour(page: TourPage, watchers?: TourWatchers): Promise<{ faults: () => readonly string[] }> {
    const options = {
        hiddenPress: watchers?.hiddenPress !== false,
        ringContrast: watchers?.ringContrast !== false,
        typingOutsideLight: watchers?.typingOutsideLight !== false,
    }
    let state = watched.get(page)
    if (state?.installed) {
        const installed = state.options
        // Installed already: a call that names no watchers keeps them; one that names others cannot change them.
        if (watchers !== undefined && JSON.stringify(installed) !== JSON.stringify(options))
            throw new Error(
                `watchTour: the page's watchers are installed already, as ${JSON.stringify(installed)}: install them once, with the options you want`,
            )
    } else {
        // The binding can be exposed once per page: a retry after an install that failed later reuses it.
        if (!state) {
            const mine = { faults: [] as string[], read: 0, options, installed: false }
            await page.exposeFunction(FAULT_BINDING, (text: string) => {
                mine.faults.push(text)
            })
            watched.set(page, mine)
            state = mine
        }
        state.options = options
        await page.addInitScript(installWatchers, options)
        await inPage(page, installWatchers, options)
        state.installed = true
    }
    const faults = state.faults
    return { faults: () => [...faults] }
}

/** Throws with every watcher's fault reported since the last check. */
function expectNoFaults(page: TourPage, label: string) {
    const state = watched.get(page)
    if (!state || state.faults.length === state.read) return
    const fresh = state.faults.slice(state.read)
    state.read = state.faults.length
    throw new Error(`${label}: the tour's watchers saw ${fresh.length} fault(s):\n  ${fresh.join('\n  ')}`)
}

/** What the bar says now, in one line, for a failure. */
async function barState(page: TourPage): Promise<string> {
    const bar = await readBar(page)
    if (bar.step === null) return 'no tour bar'
    return [
        `bar on step ${bar.step}`,
        bar.settled === null ? 'not settled' : `settled on ${bar.settled}`,
        bar.driving ? 'driving' : 'at rest',
        ...(bar.veil ? ['the replay veil up'] : []),
        ...(bar.derailed ? ['derailed'] : []),
        `${bar.misses} miss(es)${bar.missList.length > 0 ? `: ${bar.missList.join(' | ')}` : ''}`,
    ].join(', ')
}

async function readBar(page: TourPage) {
    return inPage(
        page,
        () => {
            const bar = document.querySelector('[data-testid="tour-bar"]')
            return {
                step: document.querySelector('[data-testid="tour-progress"]')?.getAttribute('data-step') ?? null,
                settled: bar?.getAttribute('data-step-settled') ?? null,
                driving: bar?.getAttribute('data-driving') === 'true',
                veil: document.querySelector('[data-testid="tour-replay-veil"]') !== null,
                derailed: document.querySelector('[data-testid="tour-derailed"]') !== null,
                misses: Number(bar?.getAttribute('data-step-misses') ?? '0'),
                missList: (bar?.getAttribute('data-miss-list') ?? '').split('\n').filter((line) => line !== ''),
            }
        },
        null,
    )
}

/** Wait until `condition` holds in the page, or fail with what `failure` says then. */
async function waitInPage<A>(
    page: TourPage,
    condition: (arg: A) => boolean,
    arg: A,
    timeout: number,
    failure: () => string | Promise<string>,
) {
    try {
        await page.waitForFunction(condition, arg, { timeout })
    } catch {
        throw new Error(await failure())
    }
}

/** The page reports a watcher's fault here: the binding `watchTour` exposes. */
declare function __sssbTourWatchFault(text: string): void

/**
 * The watchers, as they run in the page: a script Playwright serializes, so it names nothing outside itself but the
 * page's globals and the binding faults are reported through.
 */
function installWatchers(options: { hiddenPress: boolean; ringContrast: boolean; typingOutsideLight: boolean }) {
    const flag = document as unknown as { __sssbTourWatching?: boolean }
    if (flag.__sssbTourWatching) return
    flag.__sssbTourWatching = true

    const report = (text: string) => {
        const step = document.querySelector('[data-testid="tour-progress"]')?.getAttribute('data-step') ?? '?'
        try {
            __sssbTourWatchFault(`step ${step}: ${text}`)
        } catch {
            // The binding is gone with the page: nothing is left to fail.
        }
    }
    /** The bar is driving (a script, a Next's advance), and no replay's veil hides the page from the viewer. */
    const ghostAtWork = () =>
        document.querySelector('[data-testid="tour-bar"][data-driving="true"]') !== null &&
        document.querySelector('[data-testid="tour-replay-veil"]') === null
    const describe = (element: Element) => {
        const testId = element.getAttribute('data-testid')
        if (testId) return `[data-testid="${testId}"]`
        return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}`
    }

    type Rgba = [number, number, number, number]
    const parse = (text: string): Rgba[] =>
        [...text.matchAll(/rgba?\(([^)]+)\)/g)].map((match) => {
            const parts = (match[1] ?? '')
                .split(/[\s,/]+/)
                .filter((part) => part !== '')
                .map(Number)
            return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1]
        })
    const over = (top: Rgba, ground: Rgba): Rgba => {
        const a = top[3]
        return [top[0] * a + ground[0] * (1 - a), top[1] * a + ground[1] * (1 - a), top[2] * a + ground[2] * (1 - a), 1]
    }
    const luminance = ([r, g, b]: Rgba) => {
        const channel = (value: number) => {
            const c = value / 255
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }
    const contrast = (one: Rgba, two: Rgba) => {
        const [light, dark] = [luminance(one), luminance(two)].sort((a, b) => b - a) as [number, number]
        return (light + 0.05) / (dark + 0.05)
    }
    /** The fill under `element`: its background over its ancestors', on a white page. Null where an image paints it. */
    const groundOf = (element: Element): Rgba | null => {
        const chain: Element[] = []
        for (let node: Element | null = element; node; node = node.parentElement) chain.push(node)
        let ground: Rgba = [255, 255, 255, 1]
        for (const node of chain.reverse()) {
            const style = getComputedStyle(node)
            if (style.backgroundImage !== 'none') return null
            const fill = parse(style.backgroundColor)[0]
            if (fill && fill[3] > 0) ground = over(fill, ground)
        }
        return ground
    }

    /**
     * Why the viewer cannot see `element`, or null: it has no box, or it or an ancestor is `display: none`,
     * `visibility: hidden` or fully transparent. An ancestor on its way in (a menu fading in, whose opacity has a
     * transition or an animation) is not counted: the press landed as it appeared.
     */
    const unseen = (element: Element): string | null => {
        const box = element.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return 'it has no box'
        if (getComputedStyle(element).visibility === 'hidden') return 'visibility: hidden'
        for (let node: Element | null = element; node; node = node.parentElement) {
            const style = getComputedStyle(node)
            if (style.display === 'none') return `display: none on ${describe(node)}`
            if (Number(style.opacity) !== 0) continue
            const fading =
                node.getAnimations().length > 0 ||
                (/\b(opacity|all)\b/.test(style.transitionProperty) &&
                    style.transitionDuration.split(',').some((duration) => parseFloat(duration) > 0))
            if (!fading) return `opacity: 0 on ${describe(node)}`
        }
        return null
    }

    // A press the app makes while the ghost's own is being dispatched (a hidden file input a button opens) is the app's.
    let depth = 0
    document.addEventListener(
        'click',
        (event) => {
            if (event.isTrusted || !(event.target instanceof Element)) return
            depth += 1
            if (depth > 1) return
            queueMicrotask(() => {
                depth = 0
            })
            if (!ghostAtWork()) return
            const target = event.target
            if (options.hiddenPress) {
                // A control drawn by its label (a switch or a checkbox whose native input is visually hidden) is seen
                // where its label is.
                const labels = 'labels' in target ? [...((target as HTMLInputElement).labels ?? [])] : []
                const why = unseen(target)
                if (why && !labels.some((label) => unseen(label) === null))
                    report(`the ghost pressed ${describe(target)}, which the viewer cannot see (${why})`)
            }
            if (options.ringContrast) {
                const ring = document.getElementById('sssb-tour-cursor-ring')
                const ground = groundOf(target)
                if (ring && ground) {
                    const style = getComputedStyle(ring)
                    const colours = [...parse(style.borderTopColor), ...parse(style.boxShadow)]
                    const best = Math.max(0, ...colours.map((colour) => contrast(over(colour, ground), ground)))
                    if (best < 3)
                        report(
                            `the click ring on ${describe(target)} has ${best.toFixed(2)}:1 against its fill, under 3:1`,
                        )
                }
            }
        },
        true,
    )

    if (options.typingOutsideLight) {
        document.addEventListener(
            'input',
            (event) => {
                if (event.isTrusted || !(event.target instanceof Element) || !ghostAtWork()) return
                if (!document.querySelector('[data-testid="tour-spotlight"][data-lit="true"]')) return
                const halo = document.querySelector('[data-testid="tour-spotlight-halo"]')
                if (!halo) return
                const haloStyle = getComputedStyle(halo)
                if (haloStyle.visibility === 'hidden' || Number(haloStyle.opacity) === 0) return
                const light = halo.getBoundingClientRect()
                const field = event.target.getBoundingClientRect()
                const x = field.left + field.width / 2
                const y = field.top + field.height / 2
                if (x < light.left - 2 || x > light.right + 2 || y < light.top - 2 || y > light.bottom + 2)
                    report(`the ghost typed into ${describe(event.target)}, outside the lit target`)
            },
            true,
        )
    }
}
