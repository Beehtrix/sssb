import path from 'node:path'
import { expect, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { expectNoMisses, onStep } from './support/tours'

/**
 * A tour started from the APP's own page (safeinsights/sssb#620): the welcome screen's "Take the tour" button calls
 * `startTour` from `@sssb/kit/demo-static/tour/start-tour`, shown only while the page has a tour engine to start it. The
 * tour it starts opens on its opening page, and its first step is a switch scene that waits for Next before the cursor
 * picks anyone. Neither card has a button: the tour bar's Next moves the tour on (safeinsights/sssb#664).
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!
const scene = tour.steps[0]!.switchTo!

test("the welcome screen's button starts the tour: its opening page, then a switch scene that waits for Next", async ({
    page,
}) => {
    test.setTimeout(120_000)
    await page.goto(indexUrl)

    await page.getByTestId('welcome-take-tour').click()

    // The opening page: the tour's length and its cast, and nothing driven yet.
    const intro = page.getByTestId('tour-intro')
    await expect(intro).toBeVisible()
    await expect(page.getByTestId('tour-intro-length')).toContainText(String(tour.steps.length))
    for (const member of tour.cast ?? [])
        await expect(page.getByTestId(`tour-intro-cast-${member.person}`)).toBeVisible()
    await expect(page.getByTestId('tour-back')).toBeDisabled()
    await expect(intro.locator('button')).toHaveCount(0)
    await page.getByTestId('tour-next').click()
    await expect(intro).toHaveCount(0)

    // Step 1 is the switch scene: the pick marked, the reason shown, and the switcher waiting on the bar's Next.
    await onStep(page, 1)
    await expect(page.getByTestId('tour-scene-reason')).toBeVisible()
    await expect(page.getByTestId(`tour-cast-${scene.person}`)).toHaveAttribute('data-next', 'true')
    await expect(page.getByTestId('tour-scene-reason')).toHaveAttribute('data-waiting', 'true')
    await expect(page.getByTestId('tour-stage-cast').locator('button')).toHaveCount(0)
    // Back from step 1 is the opening page again.
    await expect(page.getByTestId('tour-back')).toBeEnabled()

    // Next: the cursor picks the tile and the switch runs; the story moves on as the person picked, on its path.
    await page.getByTestId('tour-next').click()
    await onStep(page, 2, { notDerailed: true })
    await expect(page.getByTestId('tour-stage-cast')).toHaveCount(0)
    // Step 2's own misses too (safeinsights/sssb#731): the bar is on step 2 before its light and its script have run, so
    // the count above can pass before either has had a chance to miss. Once the tour comes to rest (the bar's
    // `data-driving` clears), nothing was missed, and a miss is named in the failure.
    await expect(page.getByTestId('tour-bar')).not.toHaveAttribute('data-driving', /.*/, { timeout: 20_000 })
    // Its light is judged a moment after the script (found, or a miss once it gives up): wait for it either way, so a
    // miss is on the bar before the count is read, and named.
    await expect(page.getByTestId('tour-spotlight'))
        .toBeVisible()
        .catch(() => undefined)
    await expectNoMisses(page.getByTestId('tour-bar'), 'step 2: nothing missed once its script has run')

    // While a tour runs, the welcome screen is not where the viewer is; leaving ends it cleanly.
    await page.getByTestId('tour-exit').click()
    await expectNoMisses(page.getByTestId('tour-report'))
})
