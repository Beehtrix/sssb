import path from 'node:path'
import { expect, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { onStep, startTour } from '@sssb/kit/testing/e2e'

/**
 * The light's hole and an app's own footer (safeinsights/sssb#745). On a phone-sized window, a footer pinned above the
 * tour bar (at `--sssb-tour-clearance`) sits over a lit target taller than the room above it. The hole ends at the
 * footer's top, so the footer stays dimmed: lit, it would look like part of the step.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
const LIT = '[data-testid="tickets-heading"]'
const STEP = TOUR.steps.findIndex((step) => step.spotlight === LIT) + 1

test.use({ viewport: { width: 390, height: 844 } })

test("a tall lit target's hole ends at the top of the app's footer, which stays dimmed", async ({ page }) => {
    test.setTimeout(120_000)
    expect(STEP, "the ticket tour lights the tickets card's heading on a step of its own").toBeGreaterThan(0)
    await page.goto(indexUrl)
    // A lit target about as tall as the window, as the tickets card was in the report: the step lights the card's
    // heading, which is stretched to that height here.
    await page.addStyleTag({ content: `${LIT} { height: 830px !important; overflow: hidden !important; }` })
    // The app's footer, at the clearance the overlay publishes, as an app keeps its own above the bar.
    await page.evaluate(() => {
        const footer = document.createElement('footer')
        footer.dataset.testid = 'app-footer'
        footer.textContent = 'Save'
        Object.assign(footer.style, {
            position: 'fixed',
            left: '0',
            right: '0',
            bottom: 'var(--sssb-tour-clearance, 0px)',
            height: '56px',
            background: 'white',
            zIndex: '5',
        })
        document.body.append(footer)
    })
    await startTour(page, TOUR, { speed: 'normal', problems: true })
    await onStep(page, STEP - 1)
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP))
    await expect(page.getByTestId('tour-spotlight')).toHaveAttribute('data-shown', 'true', { timeout: 30_000 })
    // Misses are not asked about: at this width the Simulator's panel stays over the page while a tour runs, so the light
    // finds the target's middle covered. The hole is drawn all the same, and its foot is what this spec is about.
    const footer = (await page.getByTestId('app-footer').boundingBox())!
    const card = (await page.locator(LIT).boundingBox())!
    expect(card.y + card.height, 'the lit target runs on under the footer').toBeGreaterThan(footer.y + footer.height)
    const halo = (await page.getByTestId('tour-spotlight-halo').boundingBox())!
    expect(halo.y + halo.height, "the hole ends at the footer's top").toBeLessThanOrEqual(footer.y + 0.5)
    expect(halo.y + halo.height, "the hole reaches the footer's top").toBeGreaterThanOrEqual(footer.y - 0.5)
})
