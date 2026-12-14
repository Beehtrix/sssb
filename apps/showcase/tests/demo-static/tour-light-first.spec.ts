import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * A step that lights before its script (safeinsights/sssb#668). The ticket tour's second step lights the tickets card and
 * its script expects text in the list inside it, so it lights first. With the card pushed below the fold, the light's
 * reveal scrolls smoothly to it at Slow and Normal, and so would the script's first action, for the list: started
 * together, the later smooth scroll cancels the earlier one, and the card can end under the tour bar. The script waits
 * for the light to settle instead, so the card ends in view and nothing is recorded as missed.
 *
 * On a loaded machine the light's smooth scroll can start late (safeinsights/sssb#734): the step runs once more under a
 * CPU throttle, where Chromium shows the scroll's first movement after 200 to 400 ms, and the reveal must neither take
 * the still frames before it for rest nor wait for it past its start bound. `TOUR_CPU_THROTTLE=<rate>` runs every case
 * under that throttle instead, to repeat the spec at another rate (`--repeat-each`).
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
const CARD = '[data-testid="tickets-card"]'
const STEP = TOUR.steps.findIndex((step) => step.spotlight === CARD) + 1

async function startAt(page: Page, speed: 'slow' | 'normal') {
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId(`tour-speed-${speed}`).click()
    await page.getByTestId('tour-problems').click()
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    if (TOUR.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await page.getByTestId('tour-next').click()
    }
}

/** The CPU throttle every case runs under, when one is asked for; else only the throttled case's. */
const THROTTLE = Number(process.env.TOUR_CPU_THROTTLE) || undefined

/** A CPU throttle from here on, through the Chrome DevTools Protocol: every task on the page's main thread takes `rate`
 *  times as long. */
async function throttle(page: Page, rate: number) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
}

/** The bar's count of what the step missed, and what it says each was (shown with "Show tour problems" on). */
async function misses(page: Page): Promise<string> {
    const count = await page.getByTestId('tour-bar').getAttribute('data-step-misses')
    const named = await page.getByTestId('tour-miss').allTextContents()
    return `${count}${named.length > 0 ? `: ${named.join('; ')}` : ''}`
}

/** Both paces, then Normal under a 20x throttle; or both paces under the throttle `TOUR_CPU_THROTTLE` asks for. */
const CASES: Array<{ speed: 'slow' | 'normal'; rate?: number }> = THROTTLE
    ? [
          { speed: 'slow', rate: THROTTLE },
          { speed: 'normal', rate: THROTTLE },
      ]
    : [{ speed: 'slow' }, { speed: 'normal' }, { speed: 'normal', rate: 20 }]

for (const { speed, rate } of CASES) {
    const name = `a light-first step whose target is below the fold ends in view, at ${speed}${rate ? `, CPU throttled ${rate}x` : ''}`
    test(name, async ({ page }) => {
        test.setTimeout(rate ? 240_000 : 120_000)
        expect(STEP, 'the ticket tour lights the tickets card on a step of its own').toBeGreaterThan(0)
        await page.goto(indexUrl)
        // The card, a long way below the fold: a browser's smooth scroll takes longer the further it goes, and this far
        // the light's scroll is still under way when the script's first action reveals the list (after the driver's
        // `runStartMs`). Without the wait, Chromium ends with the card under the bar at both paces.
        await page.addStyleTag({ content: `${CARD} { margin-top: 16000px !important; }` })
        await startAt(page, speed)
        for (let step = 1; step < STEP; step += 1) {
            await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
            // The step before the light, under the throttle: the light's reveal starts on a loaded machine.
            if (rate && step === STEP - 1) await throttle(page, rate)
            await page.getByTestId('tour-next').click()
        }
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP), { timeout: 60_000 })
        await expect(page.getByTestId('tickets-list')).toContainText('NW-1028', { timeout: 60_000 })
        // The light, its fade and the script's expect, at the slower paces: then look. A throttled page needs longer.
        await page.waitForTimeout(rate ? 12_000 : 4_000)
        expect(await misses(page), 'the step missed nothing').toBe('0')
        const card = (await page.locator(CARD).boundingBox())!
        const bar = (await page.getByTestId('tour-bar').boundingBox())!
        expect(card.y, 'the card starts in the viewport').toBeGreaterThanOrEqual(0)
        expect(card.y, 'the card starts above the bar').toBeLessThan(bar.y)
    })
}
