import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { onStep, runTo, startTour } from '@sssb/kit/testing/e2e'
import { tours } from '../../src/app-config/tours'

/**
 * A click in a show-only step's light (safeinsights/sssb#1133), with a real pointer through the shield: the ticket tour's
 * second step lights the tickets card's heading and gives Next nothing to do. A click on the heading is Next; a click on
 * a link inside the light is the link's own, which opens the ticket and takes the page off the tour's path. The step
 * lights the heading rather than the card so that no Delete or create control is in its light, so the spec puts a
 * ticket's link into the heading itself to have a control there.
 * The bar names the running tour as `data-tour-id` throughout.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const ticketTour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!

/** On the lit step, at rest: the heading is the light, and nothing of the tour moves the page. */
async function onTheLitStep(page: Page) {
    await page.goto(indexUrl)
    await startTour(page, ticketTour)
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-tour-id', ticketTour.id)
    await runTo(page, 2)
    await onStep(page, 2)
    await expect(page.getByTestId('tour-spotlight')).toHaveAttribute('data-shown', 'true')
}

/** A viewer's click at the middle of `locator`: it lands on the shield above it. */
async function clickThrough(page: Page, locator: ReturnType<Page['getByTestId']>) {
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
}

test('a click on the light of a show-only step is Next', async ({ page }) => {
    test.setTimeout(120_000)
    await onTheLitStep(page)
    // The app under the shield is hidden from assistive technology, so the heading is found by its tag.
    await clickThrough(page, page.getByTestId('tickets-heading'))
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '3')
    await expect(page.getByTestId('tour-guard')).toHaveCount(0)
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-tour-id', ticketTour.id)
})

test("a link inside a show-only step's light gets the click itself", async ({ page }) => {
    test.setTimeout(120_000)
    await onTheLitStep(page)
    // A copy of the first ticket's link, inside the lit heading: the light holds no control of the app's own.
    await page.evaluate(() => {
        const original = document.querySelector<HTMLAnchorElement>('[data-testid^="ticket-link-"]')!
        const copy = document.createElement('a')
        copy.href = original.getAttribute('href')!
        copy.textContent = original.textContent
        copy.dataset.testid = 'lit-ticket-link'
        document.querySelector('[data-testid="tickets-heading"]')!.append(' ', copy)
    })
    const link = page.getByTestId('lit-ticket-link')
    const href = await link.getAttribute('href')
    expect(href).toMatch(/^#\/tickets\//)
    await clickThrough(page, link)
    // The link opened its ticket: the page is off the tour's path, and the bar says so and stays on its step.
    await expect.poll(() => new URL(page.url()).hash).toBe(href)
    await expect(page.getByTestId('tour-derailed')).toBeVisible()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')
    await expect(page.getByTestId('tour-guard')).toHaveCount(0)
})
