import { expect, type Locator, type Page } from '@playwright/test'
import { tours } from '../../../src/app-config/tours'

/**
 * What the static-demo tour specs share (safeinsights/sssb#716): starting a tour from the Simulator's Tours tab, waiting
 * for a step to be the one the bar is on, and the check that a tour found everything it drives. A spec that needs one of
 * these writes no copy of it: a change to the start-up (a new control in the tab, a new opening page) is made here, once.
 */

export type TourSpeed = 'slow' | 'normal' | 'fast'

export interface StartTourOptions {
    /** The tour's id (`tours[].id`). */
    id: string
    /** The pace to start at: the bar's speed control. Fast by default, which removes the reading pauses. */
    speed?: TourSpeed
    /**
     * Turn the Tours tab's "Show tour problems" on before the start, so the bar and the report name each target a step
     * missed. Off by default, as a viewer has it: `expectNoMisses` turns it on itself when it has a miss to name.
     */
    problems?: boolean
}

/**
 * Start a tour from the Simulator's Tours tab, on a page that is already open on the demo, and leave it on step 1: a
 * tour with an opening page (`intro`) shows it first, and this presses its Start (the bar's Next) once it has checked
 * the page names the tour's length.
 */
export async function startTour(page: Page, { id, speed = 'fast', problems = false }: StartTourOptions) {
    const tour = tours.find((candidate) => candidate.id === id)
    if (!tour) throw new Error(`startTour: no tour "${id}" is registered (${tours.map((each) => each.id).join(', ')})`)
    await openToursTab(page)
    await page.getByTestId(speed === 'fast' ? 'tour-fast' : `tour-speed-${speed}`).click()
    if (problems) await page.getByTestId('tour-problems').setChecked(true)
    await page.getByTestId(`tour-start-${id}`).click()
    if (tour.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await expect(page.getByTestId('tour-intro-length')).toHaveText(new RegExp(`\\b${tour.steps.length}\\b`))
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-intro')).toHaveCount(0)
    }
}

/** The Simulator's panel open on its Tours tab. */
async function openToursTab(page: Page, timeout?: number) {
    const tab = page.getByTestId('simulator-tab-tours')
    if (!(await tab.isVisible())) await page.getByTestId('simulator-pill').click({ timeout })
    await tab.click({ timeout })
}

export interface OnStepOptions {
    /** Also assert the bar shows no hint that the viewer wandered off (`tour-derailed`). */
    notDerailed?: boolean
}

/**
 * The bar is on `step` (1-based), with nothing missed there and no replay's veil. A replay to a late step waits for
 * the world as the first pass did (an actor finishing its job): seconds, not more, so the waits are a minute.
 */
export async function onStep(page: Page, step: number, { notDerailed = false }: OnStepOptions = {}) {
    await expect(page.getByTestId('tour-replay-veil'), `step ${step}: the veil is gone`).toHaveCount(0, {
        timeout: 60_000,
    })
    await expect(page.getByTestId('tour-progress'), `step ${step}: the bar is on it`).toHaveAttribute(
        'data-step',
        String(step),
        { timeout: 60_000 },
    )
    await expectNoMisses(page.getByTestId('tour-bar'), `step ${step}: nothing missed`)
    if (notDerailed) await expect(page.getByTestId('tour-derailed'), `step ${step}: not derailed`).toHaveCount(0)
}

/**
 * From step 1, as a viewer does (press Next, read, press Next): each step before `last` passed clean, then Next, until
 * the bar is on `last`. That step is left unchecked for misses, for a spec that expects one there.
 */
export async function runTo(page: Page, last: number) {
    for (let step = 1; step < last; step += 1) {
        await onStep(page, step)
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(last))
}

/** What a locator on the bar (`data-step-misses`) or the run report (`data-misses`) says about misses, in one line. */
async function readMisses(locator: Locator): Promise<string> {
    const found = await locator
        .evaluate(
            (element) => {
                const attribute = element.getAttribute('data-misses') ?? element.getAttribute('data-step-misses')
                if (attribute === null) return null
                const count = Number(attribute)
                const texts = [
                    ...element.querySelectorAll('[data-testid="tour-miss"], [data-testid="tour-report-miss"]'),
                ]
                return { count, texts: texts.map((text) => text.textContent ?? '') }
            },
            undefined,
            { timeout: 1_000 },
        )
        .catch(() => null)
    if (!found) return 'the element is not there, or carries no misses count'
    if (found.count === 0) return 'no misses'
    return `${found.count} miss(es): ${found.texts.length > 0 ? found.texts.join(' | ') : '(not named: "Show tour problems" is off)'}`
}

/**
 * The tour has found everything it drives: the bar's `data-step-misses`, or the run report's `data-misses`, is 0. The
 * count is what a viewer's run leaves (the problems are not shown to a viewer), so the check reads it; but a count says
 * nothing of WHAT was missed, so a check that fails turns "Show tour problems" on and puts the miss texts (the
 * `tour-miss` and `tour-report-miss` lines) in the assertion's failure.
 */
export async function expectNoMisses(locator: Locator, message?: string) {
    try {
        await expect.poll(() => readMisses(locator), { message, timeout: 10_000 }).toBe('no misses')
    } catch (error) {
        // The first look failed, so the run is failing: turn the problems on and read what they say, once. The failure
        // is the first one's; this look only adds the texts (it never lets the check pass after its time ran out).
        await showProblems(locator.page())
        const now = await readMisses(locator)
        if (now === 'no misses') throw error
        await expect(now, message).toBe('no misses')
    }
}

/** "Show tour problems" on, from the Simulator's panel. The texts are held in the run's state, so the switch names them live. */
async function showProblems(page: Page) {
    try {
        await openToursTab(page, 3_000)
        await page.getByTestId('tour-problems').setChecked(true, { timeout: 3_000 })
    } catch {
        // The panel is not reachable (a spec that took it away): the failure then names the count alone.
    }
}
