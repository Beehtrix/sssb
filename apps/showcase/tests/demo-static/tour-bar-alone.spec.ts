import { readFileSync } from 'node:fs'
import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'
import { appMessage } from '../catalog'
import { tours } from '../../src/app-config/tours'
import { expectReportClean, onStep, waitForStep } from '@sssb/kit/testing/e2e'

/**
 * The tour bar alone moves a tour (safeinsights/sssb#664), read back from a real browser at 1440 and 390 px, in both
 * languages: no stage card has a button; the switch scene's card keeps its height across Next; Next takes the focus
 * when a card comes up, and six Tabs from there stay in the bar and the card; a press on a card, and one on its backdrop,
 * each raise the guard's prompt; Next says what comes next, and Back never moves as it does; axe finds nothing in the
 * card or the bar. The unit tests pin the rules (tour-overlay.test.tsx, use-tours-scenes.test.tsx); the layout, the
 * focus a browser moves and the presses it makes are what a DOM without layout cannot show.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!
const sizes = [
    [1440, 900],
    [390, 844],
] as const
const locales = ['en', 'es'] as const

/** A string of the kit's Simulator catalog, as the app serves it: the app's own override of the key, else the kit's. */
function kitMessage(locale: string, key: string): string {
    const read = (file: string) =>
        JSON.parse(readFileSync(path.resolve(__dirname, file), 'utf8')) as { simulator?: Record<string, unknown> }
    const value =
        read(`../../messages/${locale}.json`).simulator?.[key] ??
        read(`../../../../packages/kit/src/i18n/messages/${locale}.json`).simulator?.[key]
    if (typeof value !== 'string') throw new Error(`the ${locale} catalogs have no simulator.${key}`)
    return value
}

/**
 * What the bar's Next says on each beat of the tour: first its opening page (Start, or the tour's own word), then each
 * step (the step's own word, else Finish on the last step, else Next).
 */
function labels(locale: string): string[] {
    const start = tour.intro?.nextKey ? appMessage(locale, tour.intro.nextKey) : kitMessage(locale, 'tourIntroStart')
    const last = tour.steps.length - 1
    return [
        start,
        ...tour.steps.map((step, at) =>
            step.nextKey
                ? appMessage(locale, step.nextKey)
                : kitMessage(locale, at === last ? 'tourFinish' : 'tourNext'),
        ),
    ]
}

/**
 * Open the Simulator, choose the language and the speed, and start the ticket tour from its Tours tab, leaving its
 * opening page up (the shared `startTour` presses through it, and this spec is about that page too).
 */
async function start(page: Page, locale: string, speed: 'normal' | 'fast') {
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    if (locale !== 'en') await page.getByTestId('simulator-locale').getByText(locale, { exact: true }).click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId(speed === 'fast' ? 'tour-fast' : 'tour-speed-normal').click()
    // A miss is named on the bar, so a failing check says what was missed (the shield keeps the panel out of reach later).
    await page.getByTestId('tour-problems').setChecked(true)
    await page.getByTestId(`tour-start-${tour.id}`).click()
}

/** Where the focus is: the bar, a stage card, or (by its tag) somewhere it must not be. */
function focusIsIn(page: Page): Promise<string> {
    return page.evaluate(() => {
        const active = document.activeElement
        if (active?.closest('[data-testid="tour-bar"]')) return 'the bar'
        if (active?.closest('[role="dialog"]')) return 'the card'
        return active?.tagName ?? 'nothing'
    })
}

/** Six Tabs from where the focus is: each one stays in the bar or the card, never the page behind. */
async function sixTabsStay(page: Page, card: string) {
    for (let press = 1; press <= 6; press += 1) {
        await page.keyboard.press('Tab')
        expect(['the bar', 'the card'], `Tab ${press} on ${card}`).toContain(await focusIsIn(page))
    }
}

/** Raise the prompt with a press, check it is up, close it again with its Continue, and find the focus on Next. */
async function pressAsks(page: Page, press: () => Promise<void>, what: string) {
    await press()
    await expect(page.getByTestId('tour-guard'), `a press on ${what} asks`).toBeVisible()
    await page.getByTestId('tour-guard-continue').click()
    await expect(page.getByTestId('tour-guard')).toHaveCount(0)
    await expect(page.getByTestId('tour-next'), `the focus is back on Next after a press on ${what}`).toBeFocused()
}

/** The card is up with no button in it, and the bar's Next holds the focus. */
async function cardIsUp(page: Page, testId: string) {
    const card = page.getByTestId(testId)
    await expect(card).toBeVisible()
    await expect(card.locator('button, [role="button"]')).toHaveCount(0)
    await expect(card).not.toHaveAttribute('aria-modal', 'true')
    await expect(page.getByTestId('tour-next')).toBeFocused()
}

/** An axe pass over the card and the bar, while the card is up. */
async function axeIsClean(page: Page, testId: string) {
    const { violations } = await new AxeBuilder({ page })
        .include(`[data-testid="${testId}-backdrop"]`)
        .include('[data-testid="tour-bar"]')
        .analyze()
    expect(
        violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(', ')}`),
        `axe with ${testId} up`,
    ).toEqual([])
}

for (const [width, height] of sizes)
    for (const locale of locales)
        test(`at ${width} px in ${locale}, the bar alone moves the tour past its opening page and its switch scene`, async ({
            page,
        }) => {
            test.setTimeout(180_000)
            await page.setViewportSize({ width, height })
            const said = labels(locale)
            await start(page, locale, 'normal')

            // The opening page: no button of its own, the bar's Next says Start and holds the focus.
            await cardIsUp(page, 'tour-intro')
            await expect(page.getByTestId('tour-next')).toHaveText(said[0]!)
            const back = await page.getByTestId('tour-back').boundingBox()
            // At a phone's width Exit, Back and Next share one row, Next as wide as the tour's longest label.
            if (width < 720) {
                const [exit, next] = await Promise.all([
                    page.getByTestId('tour-exit').boundingBox(),
                    page.getByTestId('tour-next').boundingBox(),
                ])
                const middle = (box: { y: number; height: number }) => box.y + box.height / 2
                expect(Math.abs(middle(exit!) - middle(next!)), 'Exit and Next on one row').toBeLessThan(8)
                expect(Math.abs(middle(back!) - middle(next!)), 'Back and Next on one row').toBeLessThan(8)
            }
            await sixTabsStay(page, 'the opening page')
            await pressAsks(
                page,
                () => page.getByTestId('tour-intro').click({ position: { x: 24, y: 24 } }),
                'the card',
            )
            await pressAsks(
                page,
                () => page.getByTestId('tour-intro-backdrop').click({ position: { x: 4, y: 4 } }),
                'the backdrop',
            )
            await axeIsClean(page, 'tour-intro')

            // The switch scene: the same, and its card keeps its height as Next takes it on.
            await page.getByTestId('tour-next').click()
            await onStep(page, 1)
            await cardIsUp(page, 'tour-stage-cast')
            await expect(page.getByTestId('tour-scene-reason')).toHaveAttribute('data-waiting', 'true')
            await expect(page.getByTestId('tour-next')).toHaveText(said[1]!)
            expect(await page.getByTestId('tour-back').boundingBox(), 'Back has not moved').toEqual(back)
            await sixTabsStay(page, 'the switch scene')
            await pressAsks(
                page,
                () => page.getByTestId('tour-stage-cast').click({ position: { x: 24, y: 24 } }),
                'the card',
            )
            await pressAsks(
                page,
                () => page.getByTestId('tour-stage-cast-backdrop').click({ position: { x: 4, y: 4 } }),
                'the backdrop',
            )
            await axeIsClean(page, 'tour-stage-cast')
            // Next pressed, and the card read in the frame after: its layout height (no entrance transform) is the same.
            const across = await page.evaluate(async () => {
                const card = () => document.querySelector<HTMLElement>('[data-testid="tour-stage-cast"]')
                const before = card()!.offsetHeight
                document.querySelector<HTMLElement>('[data-testid="tour-next"]')!.click()
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                const reason = document.querySelector('[data-testid="tour-scene-reason"]')
                return { before, after: card()?.offsetHeight ?? null, waiting: reason?.getAttribute('data-waiting') }
            })
            expect(across.waiting, 'the scene took Next').toBeNull()
            expect(across.after, "the scene's card is as tall after Next as before").toBe(across.before)

            // Below 720 px step 2's light misses as covered (safeinsights/sssb#747): this spec is about the bar, so there
            // it waits for the step to settle without reading its misses.
            if (width < 720) await waitForStep(page, 2)
            else await onStep(page, 2)
            await expect(page.getByTestId('tour-next')).toHaveText(said[2]!)
            expect(await page.getByTestId('tour-back').boundingBox(), 'Back has not moved').toEqual(back)
        })

test("every step's Next says what comes next, and Back never moves, from the opening page to Finish", async ({
    page,
}) => {
    test.setTimeout(300_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const said = labels('en')
    await start(page, 'en', 'fast')
    await expect(page.getByTestId('tour-intro')).toBeVisible()
    await expect(page.getByTestId('tour-next')).toHaveText(said[0]!)
    const back = await page.getByTestId('tour-back').boundingBox()
    for (let step = 1; step <= tour.steps.length; step += 1) {
        await page.getByTestId('tour-next').click()
        await onStep(page, step)
        await expect(page.getByTestId('tour-next'), `step ${step}'s label`).toHaveText(said[step]!)
        expect(await page.getByTestId('tour-back').boundingBox(), `Back on step ${step}`).toEqual(back)
    }
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-report')).toBeVisible({ timeout: 60_000 })
    await expectReportClean(page)
})
