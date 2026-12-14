import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { expectNoMisses, onStep, runTo, startTour } from './support/tours'

/**
 * A step that lights before its script (safeinsights/sssb#668). The ticket tour's second step lights the tickets card and
 * its script expects text in the list inside it, so it lights first. With the card pushed below the fold, the light's
 * reveal scrolls smoothly to it at Slow and Normal, and so would the script's first action, for the list: started
 * together, the later smooth scroll cancels the earlier one, and the card can end under the tour bar. The script waits
 * for the light to settle instead, so the card ends in view and nothing is recorded as missed.
 *
 * On a loaded machine the light's smooth scroll can start late (safeinsights/sssb#734): the step runs once more under a
 * 20x CPU throttle, where Chromium showed the scroll's first movement after about 200 to 270 ms on a fast laptop, and
 * the reveal must neither take the still frames before it for rest nor wait for it past its start bound.
 * `TOUR_CPU_THROTTLE=<rate>` runs both paces under that throttle instead, to repeat the spec at another rate
 * (`--repeat-each`).
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
const CARD = '[data-testid="tickets-card"]'
const STEP = TOUR.steps.findIndex((step) => step.spotlight === CARD) + 1

/** The CPU throttle every case runs under, when one is asked for; else only the throttled case's. */
const THROTTLE = Number(process.env.TOUR_CPU_THROTTLE) || undefined

/** A CPU throttle from here on, through the Chrome DevTools Protocol: every task on the page's main thread takes `rate`
 *  times as long. */
async function throttle(page: Page, rate: number) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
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
        await startTour(page, { id: TOUR.id, speed, problems: true })
        await runTo(page, STEP - 1)
        await onStep(page, STEP - 1)
        // The step before the light, under the throttle: the light's reveal starts on a loaded machine.
        if (rate) await throttle(page, rate)
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP), { timeout: 60_000 })
        await expect(page.getByTestId('tickets-list')).toContainText('NW-1028', { timeout: 60_000 })
        // The light, its fade and the script's expect, at the slower paces: then look. A throttled page needs longer.
        await page.waitForTimeout(rate ? 12_000 : 4_000)
        await expectNoMisses(page.getByTestId('tour-bar'), 'the step missed nothing')
        const card = (await page.locator(CARD).boundingBox())!
        const bar = (await page.getByTestId('tour-bar').boundingBox())!
        expect(card.y, 'the card starts in the viewport').toBeGreaterThanOrEqual(0)
        expect(card.y, 'the card starts above the bar').toBeLessThan(bar.y)
    })
}
