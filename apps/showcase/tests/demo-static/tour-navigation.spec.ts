import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * The browser's own Back mid-tour, in the `file://` demo (safeinsights/sssb#665). This demo routes by hash, so a Back is a
 * move within the document, which the tour holds: it asks, in words that name the browser's Back and Forward, and
 * "Continue the tour" keeps the page and the bar where they were, while "Leave the tour" ends the tour and then goes back.
 * Where the browser will not let the page hold a move, the tour derails at once instead, and Next brings the page and
 * the bar back to the same step. Either way, never a bar on one step over a page from another: that is what each test
 * ends on.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!

async function startTicketTour(page: Page, speed: 'fast' | 'normal') {
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    if (speed === 'fast') await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${tour.id}`).click()
    if (tour.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await page.getByTestId('tour-next').click()
    }
}

/** The bar is on `step`, with nothing missed there, no replay's veil and no derail hint. */
async function onStep(page: Page, step: number) {
    await expect(page.getByTestId('tour-replay-veil')).toHaveCount(0, { timeout: 60_000 })
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step), { timeout: 60_000 })
    await expect(page.getByTestId('tour-bar'), `step ${step}: nothing missed`).toHaveAttribute('data-step-misses', '0')
    await expect(page.getByTestId('tour-derailed'), `step ${step}: not derailed`).toHaveCount(0)
}

/**
 * The browser's Back. A Back the tour holds never commits, so Playwright's wait for it gives up: that is expected.
 * Answers whether the tour asked (the prompt is up, naming the browser) rather than let the page move.
 */
async function browserBack(page: Page): Promise<boolean> {
    await page.goBack({ waitUntil: 'commit', timeout: 3_000 }).catch(() => null)
    const asked = await page
        .getByTestId('tour-guard-body')
        .waitFor({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false)
    test.info().annotations.push({ type: 'browser Back', description: asked ? 'held, and asked' : 'moved the page' })
    return asked
}

test("the browser's Back mid-tour is held and asked about, and Continue keeps the page and the bar on their step", async ({
    page,
}) => {
    test.setTimeout(120_000)
    await startTicketTour(page, 'fast')
    await onStep(page, 1)
    await page.getByTestId('tour-next').click()
    await onStep(page, 2)
    const before = page.url()

    // Nothing of the tour is moving the page here, so Chromium lets it hold the move.
    expect(await browserBack(page)).toBe(true)
    await expect(page.getByTestId('tour-guard-body')).toHaveAttribute('data-reason', 'browser')
    expect(page.url()).toBe(before)
    await page.getByTestId('tour-guard-continue').click()
    await expect(page.getByTestId('tour-guard')).toHaveCount(0)
    await onStep(page, 2)
    expect(page.url()).toBe(before)

    // And the story goes on as it would have.
    await page.getByTestId('tour-next').click()
    await onStep(page, 3)
})

test("Leave the tour ends the tour, then makes the browser's Back the viewer asked for", async ({ page }) => {
    test.setTimeout(120_000)
    await startTicketTour(page, 'fast')
    await onStep(page, 1)
    await page.getByTestId('tour-next').click()
    await onStep(page, 2)
    const before = page.url()

    expect(await browserBack(page)).toBe(true)
    await page.getByTestId('tour-guard-leave').click()
    await expect(page.getByTestId('tour-bar')).toHaveCount(0)
    await expect(page.getByTestId('tour-report')).toBeVisible()
    await expect.poll(() => page.url()).not.toBe(before)
})

test("a Back during step 3's long typing ends with the page and the bar on the same step", async ({ page }) => {
    test.setTimeout(240_000)
    // At Normal, so the typing is still under way when the Back comes.
    await startTicketTour(page, 'normal')
    await onStep(page, 1)
    await page.getByTestId('tour-next').click()
    await onStep(page, 2)
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '3')
    const body = page.getByTestId('inbound-compose-body')
    await expect.poll(() => body.inputValue(), { timeout: 60_000 }).not.toBe('')
    // Still typing: the Back lands in the middle of it.
    expect(await body.inputValue()).not.toContain('re-loaded the roll')

    if (await browserBack(page)) {
        // Held: the ghost waits under the prompt, then finishes its typing on the page it began on.
        await page.getByTestId('tour-guard-continue').click()
    } else {
        // Moved anyway: the tour derailed at once, and Next replays to the step rather than run its advance.
        await expect(page.getByTestId('tour-derailed')).toBeVisible()
        await page.getByTestId('tour-next').click()
    }
    await onStep(page, 3)
    await expect.poll(() => body.inputValue(), { timeout: 120_000 }).toContain('re-loaded the roll')

    // Step 3's Next files the email, once, and step 4 finds it.
    await page.getByTestId('tour-bar-fast').click()
    await page.getByTestId('tour-next').click()
    await onStep(page, 4)
})
