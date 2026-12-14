import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { onStep, startTour } from './support/tours'

/**
 * The browser's own Back mid-tour, in the `file://` demo (safeinsights/sssb#665). This demo routes by hash, so a Back is a
 * move within the document, which the tour holds: it asks, in words that name the browser's Back and Forward, and
 * "Continue the tour" keeps the page and the bar where they were, while "Leave the tour" ends the tour and then goes back.
 * A Back the browser will not let the page hold derails the tour at once instead; that case is the unit tests', not this
 * spec's, which only drives the held Back.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!

/**
 * The browser's Back. A Back the tour holds never commits, so Playwright's wait for it gives up: that is expected. The
 * tour must have asked instead (its guard prompt is up) rather than let the page move.
 */
async function browserBack(page: Page) {
    await page.goBack({ waitUntil: 'commit', timeout: 3_000 }).catch(() => null)
    await expect(page.getByTestId('tour-guard'), 'the tour held the Back and asked').toBeVisible({ timeout: 3_000 })
}

test("the browser's Back mid-tour is held and asked about, and Continue keeps the page and the bar on their step", async ({
    page,
}) => {
    test.setTimeout(120_000)
    await page.goto(indexUrl)
    await startTour(page, { id: tour.id })
    await onStep(page, 1, { notDerailed: true })
    await page.getByTestId('tour-next').click()
    await onStep(page, 2, { notDerailed: true })
    const before = page.url()

    // Nothing of the tour is moving the page here, so Chromium lets it hold the move.
    await browserBack(page)
    await expect(page.getByTestId('tour-guard-body')).toHaveAttribute('data-reason', 'browser')
    expect(page.url()).toBe(before)
    await page.getByTestId('tour-guard-continue').click()
    await expect(page.getByTestId('tour-guard')).toHaveCount(0)
    await onStep(page, 2, { notDerailed: true })
    expect(page.url()).toBe(before)

    // And the story goes on as it would have.
    await page.getByTestId('tour-next').click()
    await onStep(page, 3, { notDerailed: true })
})

test("Leave the tour ends the tour, then makes the browser's Back the viewer asked for", async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto(indexUrl)
    await startTour(page, { id: tour.id })
    await onStep(page, 1, { notDerailed: true })
    await page.getByTestId('tour-next').click()
    await onStep(page, 2, { notDerailed: true })
    const before = page.url()

    await browserBack(page)
    await page.getByTestId('tour-guard-leave').click()
    await expect(page.getByTestId('tour-bar')).toHaveCount(0)
    await expect(page.getByTestId('tour-report')).toBeVisible()
    await expect.poll(() => page.url()).not.toBe(before)
})

test("a Back during step 3's long typing ends with the page and the bar on the same step", async ({ page }) => {
    test.setTimeout(240_000)
    // At Normal, so the typing is still under way when the Back comes.
    await page.goto(indexUrl)
    await startTour(page, { id: tour.id, speed: 'normal' })
    await onStep(page, 1, { notDerailed: true })
    await page.getByTestId('tour-next').click()
    await onStep(page, 2, { notDerailed: true })
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '3')
    const body = page.getByTestId('inbound-compose-body')
    await expect.poll(() => body.inputValue(), { timeout: 60_000 }).not.toBe('')
    // Still typing: the Back lands in the middle of it.
    expect(await body.inputValue()).not.toContain('re-loaded the roll')

    // Held, though the ghost is typing (the browser calls its Back the viewer's): the ghost waits under the prompt, then
    // finishes its typing on the page it began on. A move within the page that it could not hold is the unit tests' (derailed at once).
    await browserBack(page)
    await page.getByTestId('tour-guard-continue').click()
    await onStep(page, 3, { notDerailed: true })
    await expect.poll(() => body.inputValue(), { timeout: 120_000 }).toContain('re-loaded the roll')

    // Step 3's Next files the email, once, and step 4 finds it.
    await page.getByTestId('tour-bar-fast').click()
    await page.getByTestId('tour-next').click()
    await onStep(page, 4, { notDerailed: true })
})
