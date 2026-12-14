import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * A step that lights before its script (safeinsights/sssb#668). The ticket tour's second step lights the tickets card and
 * its script expects text in the list inside it, so it lights first. With the card pushed below the fold, the light's
 * reveal scrolls smoothly to it at Slow and Normal, and so would the script's first action, for the list: started
 * together, the later smooth scroll cancels the earlier one, and the card can end under the tour bar. The script waits
 * for the light to settle instead, so the card ends in view and nothing is recorded as missed.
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

for (const speed of ['slow', 'normal'] as const) {
    test(`a light-first step whose target is below the fold ends in view, at ${speed}`, async ({ page }) => {
        test.setTimeout(120_000)
        expect(STEP, 'the ticket tour lights the tickets card on a step of its own').toBeGreaterThan(0)
        await page.goto(indexUrl)
        // The card, a long way below the fold: a browser's smooth scroll takes longer the further it goes, and this far
        // the light's scroll is still under way when the script's first action reveals the list (after the driver's
        // `runStartMs`). Without the wait, Chromium ends with the card under the bar at both paces.
        await page.addStyleTag({ content: `${CARD} { margin-top: 16000px !important; }` })
        await startAt(page, speed)
        for (let step = 1; step < STEP; step += 1) {
            await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
            await page.getByTestId('tour-next').click()
        }
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP))
        await expect(page.getByTestId('tickets-list')).toContainText('NW-1028')
        // The light, its fade and the script's expect, at the slower paces: then look.
        await page.waitForTimeout(4_000)
        await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
        const card = (await page.locator(CARD).boundingBox())!
        const bar = (await page.getByTestId('tour-bar').boundingBox())!
        expect(card.y, 'the card starts in the viewport').toBeGreaterThanOrEqual(0)
        expect(card.y, 'the card starts above the bar').toBeLessThan(bar.y)
    })
}
