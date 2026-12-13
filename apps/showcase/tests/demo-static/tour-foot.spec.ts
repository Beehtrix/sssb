import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * The foot (safeinsights/sssb#634): while a tour runs the overlay publishes the bar's height as `--sssb-tour-clearance`,
 * so an app's own sticky footer can sit above the bar; and a press on something the bar covers is a miss, never made.
 *
 * The ticket tour's fourth step clicks the Dashboard link. Pinned to the foot of the viewport (as a footer's would be),
 * the bar covers it; pinned at the clearance, it is clear.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
const LINK = '[data-testid="nav-dashboard"]'
const TOUR_HAS_INTRO = TOUR.intro !== undefined
/** Past the tour's opening page, when it has one: its Start is the bar's Next. */
async function passIntro(page: Page) {
    if (!TOUR_HAS_INTRO) return
    await expect(page.getByTestId('tour-intro')).toBeVisible()
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-intro')).toHaveCount(0)
}

const STEP = TOUR.steps.findIndex((step) => step.script?.some((action) => action[0] === 'click' && action[1] === LINK))

const clearance = (page: Page) =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--sssb-tour-clearance').trim())

async function runTo(page: Page, last: number) {
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId('tour-problems').click()
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    await passIntro(page)
    for (let step = 1; step < last; step += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(last))
}

test("publishes the bar's height while a tour runs, and takes it away when it ends", async ({ page }) => {
    await page.goto(indexUrl)
    expect(await clearance(page)).toBe('')
    await runTo(page, 1)
    const bar = (await page.getByTestId('tour-bar').boundingBox())!
    expect(await clearance(page)).toBe(`${bar.height}px`)
    await page.getByTestId('tour-exit').click()
    expect(await clearance(page)).toBe('')
})

test('a press on a link the bar covers is a miss, and is not made', async ({ page }) => {
    test.setTimeout(120_000)
    expect(STEP, 'the ticket tour clicks the Dashboard link').toBeGreaterThan(0)
    await page.goto(indexUrl)
    await page.addStyleTag({ content: `${LINK} { position: fixed !important; left: 24px; bottom: 8px; z-index: 5; }` })
    // Every click that reaches the link, the ghost's included (it dispatches straight to the element).
    await page.evaluate((selector) => {
        const w = window as unknown as { __linkClicks: number }
        w.__linkClicks = 0
        document.addEventListener(
            'click',
            (event) => {
                if (event.target instanceof Element && event.target.closest(selector)) w.__linkClicks += 1
            },
            true,
        )
    }, LINK)
    await runTo(page, STEP + 1)
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', /^[1-9]/, { timeout: 30_000 })
    await expect(page.getByTestId('tour-miss').first()).toContainText(`${LINK} (under the tour bar)`)
    // The step's script goes on to wait for the dashboard's list; give it time to have pressed, had it pressed.
    await page.waitForTimeout(1_000)
    expect(await page.evaluate(() => (window as unknown as { __linkClicks: number }).__linkClicks)).toBe(0)
})

test('a footer that sits at the clearance stays clear of the bar', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto(indexUrl)
    await page.addStyleTag({
        content: `${LINK} { position: fixed !important; left: 24px; bottom: calc(var(--sssb-tour-clearance, 0px) + 8px); z-index: 5; }`,
    })
    await runTo(page, STEP + 1)
    // The step's script ends by waiting for the dashboard's list, which the click brought.
    await expect(page.getByTestId('tickets-list')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP + 2))
    await page.getByTestId('tour-back').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP + 1))
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
})
