import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import type { TourDefinition } from '@sssb/kit/demo-static/tour/contracts'
import { tours } from '../../src/app-config/tours'

/**
 * The look of the cards that show something outside the product (safeinsights/sssb#622, #633), read back from a real
 * browser: the email card's From line and `Name <address>` on both sides, its taller frame and wider card, and the
 * dashed, striped outside-the-app frame an email and an actor's card wear, drawn from the `--sssb-tour-outside-*` theme
 * tokens, with the app's own job outside it. The unit tests pin the card's content and what each flag drops
 * (email-card.test.tsx, actor-card.test.tsx); the lengths and the paint here are what a DOM without layout cannot read.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!

/** The first step (1-based) whose script puts up this card. */
function stepShowing(action: 'showEmail' | 'showActor'): number {
    const index = tour.steps.findIndex((step) => step.script?.some((entry) => entry[0] === action))
    expect(index, `the ticket tour has a ${action} step`).toBeGreaterThanOrEqual(0)
    return index + 1
}

/** Start the tour from the Simulator's Tours tab at Fast speed, past its opening page. */
async function startFromTab(page: Page, definition: TourDefinition) {
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${definition.id}`).click()
    if (definition.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-intro')).toHaveCount(0)
    }
}

/** Press Next until the tour is on `step`, one press at a time, so each step's own scripts run as a viewer's would. */
async function walkTo(page: Page, step: number) {
    for (let at = 1; at < step; at += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(at))
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step), { timeout: 60_000 })
}

test.beforeEach(async ({ page }) => {
    await page.goto(indexUrl)
    await startFromTab(page, tour)
})

test('the email card says who it is from and to, with a taller body in a wider card, inside the outside frame', async ({
    page,
}) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await walkTo(page, stepShowing('showEmail'))

    const card = page.getByTestId('tour-stage-email')
    await expect(card).toBeVisible()
    // From is the host's `mailFrom` (the product's name and the demo's address) and To is the person, each as
    // `Name <address>`; the Sent time and the simulated banner are on unless an action drops them.
    await expect(card).toContainText(/<support@[^>]+>/)
    // To, read from its own line: a person's name, then their address in angle brackets.
    const to = card.getByText(/^To$/i).locator('xpath=following-sibling::p')
    await expect(to).toHaveText(/^[^<]*\S[^<]*<[^>@\s]+@[^>\s]+>$/)
    await expect(page.getByTestId('tour-stage-email-banner')).toBeVisible()

    // The frame is taller than the 280 px it was and no taller than 520 (at 1440 by 900; a shorter screen leaves it less,
    // the bar's room taken off); the card is wider than the 560 px of the other cards.
    const body = await page.getByTestId('tour-stage-email-body').boundingBox()
    expect(body?.height ?? 0).toBeGreaterThan(280)
    expect(body?.height ?? 0).toBeLessThanOrEqual(520)
    const box = await card.boundingBox()
    expect(box?.width ?? 0).toBeGreaterThan(560)

    // The frame around it: dashed, striped, with its badge, its place and what plays it.
    const frame = page.getByTestId('tour-outside-frame')
    await expect(frame).toBeVisible()
    await expect(frame.getByTestId('tour-outside-badge')).toBeVisible()
    await expect(frame.getByTestId('tour-outside-place')).toBeVisible()
    await expect(frame.getByTestId('tour-outside-played-by')).toBeVisible()
    await expect(frame.getByTestId('tour-stage-email-body')).toBeVisible()
    const paint = await frame.evaluate((element) => {
        const style = getComputedStyle(element)
        return { borderStyle: style.borderTopStyle, image: style.backgroundImage }
    })
    expect(paint.borderStyle).toBe('dashed')
    expect(paint.image).toContain('repeating-linear-gradient')
})

test('an app restyles the outside frame with the --sssb-tour-outside-* tokens alone', async ({ page }) => {
    test.setTimeout(180_000)
    await walkTo(page, stepShowing('showEmail'))
    await expect(page.getByTestId('tour-outside-frame')).toBeVisible()

    await page.addStyleTag({
        content:
            ':root { --sssb-tour-outside-border: rgb(1, 2, 3); --sssb-tour-outside-badge-bg: rgb(4, 5, 6); --sssb-tour-outside-badge-fg: rgb(7, 8, 9); }',
    })
    const colours = await page.evaluate(() => {
        const frame = getComputedStyle(document.querySelector('[data-testid="tour-outside-frame"]')!)
        const badge = getComputedStyle(document.querySelector('[data-testid="tour-outside-badge"]')!)
        return { border: frame.borderTopColor, badgeBg: badge.backgroundColor, badgeFg: badge.color }
    })
    expect(colours).toEqual({ border: 'rgb(1, 2, 3)', badgeBg: 'rgb(4, 5, 6)', badgeFg: 'rgb(7, 8, 9)' })
})

test("the actor's card wears the outside frame around its log, and the app's own job stays outside it", async ({
    page,
}) => {
    test.setTimeout(180_000)
    await walkTo(page, stepShowing('showActor'))

    await expect(page.getByTestId('tour-stage-actor')).toBeVisible()
    const frame = page.getByTestId('tour-outside-frame')
    await expect(frame).toBeVisible()
    await expect(frame.getByTestId('tour-outside-badge')).toBeVisible()
    await expect(frame.getByTestId('tour-outside-place')).toBeVisible()
    // The log is what happens outside; the job is the app's own background work.
    await expect(
        frame.getByTestId('tour-stage-actor-waiting').or(frame.getByTestId('tour-stage-actor-entry').first()),
    ).toBeVisible()
    await expect(page.getByTestId('tour-stage-job')).toBeVisible()
    await expect(frame.getByTestId('tour-stage-job')).toHaveCount(0)
})

// Continue is in view at every screen size, above the tour bar: the stage keeps the bar's height clear, the body is as
// tall as a desktop screen leaves room for (`clamp(160px, calc(100vh - 390px - var(--sssb-tour-clearance, 0px)), 520px)`), and where the card is still
// taller than the room above the bar (a phone's narrow card has more rows to wrap; a laptop's bar takes its own height)
// its actions row is stuck to the foot of the card's scroll.
for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [1024, 600],
    [1440, 900],
    [390, 844],
    [360, 640],
] as const) {
    test(`the email card's Continue button is in view at ${width} by ${height}`, async ({ page }) => {
        test.setTimeout(180_000)
        await page.setViewportSize({ width, height })
        await walkTo(page, stepShowing('showEmail'))
        await expect(page.getByTestId('tour-stage-email')).toBeVisible()
        const button = await page.getByTestId('tour-stage-continue').boundingBox()
        expect(button, 'the Continue button is on the page').not.toBeNull()
        expect(button!.y).toBeGreaterThanOrEqual(0)
        // Above the tour bar, which sits over the stage: a button under it is on the page and still cannot be seen.
        const bar = await page.getByTestId('tour-bar').boundingBox()
        expect(button!.y + button!.height).toBeLessThanOrEqual(bar ? bar.y : height)
    })
}

// The card's foot and the email frame at 1440 by 900 (safeinsights/sssb#669).
test('at 1440 by 900 the email card holds its message without scrolling, and its foot covers none of it', async ({
    page,
}) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await walkTo(page, stepShowing('showEmail'))
    const card = page.getByTestId('tour-stage-email')
    await expect(card).toBeVisible()
    const fits = await card.evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight }))
    expect(
        fits.scroll,
        `the card's content (${fits.scroll}) is no taller than the card (${fits.client})`,
    ).toBeLessThanOrEqual(fits.client)
    // The buttons are below the last of the content, not over it.
    const [frame, actions] = await Promise.all([
        page.getByTestId('tour-stage-email-body').boundingBox(),
        page.getByTestId('tour-stage-email-actions').boundingBox(),
    ])
    expect(actions!.y).toBeGreaterThanOrEqual(frame!.y + frame!.height)
})

for (const [width, height] of [
    [390, 844],
    [1024, 600],
] as const) {
    test(`on a card that scrolls (${width} by ${height}) no content shows below the foot`, async ({ page }) => {
        test.setTimeout(180_000)
        await page.setViewportSize({ width, height })
        await walkTo(page, stepShowing('showEmail'))
        const card = page.getByTestId('tour-stage-email')
        await expect(card).toBeVisible()
        const scrolls = await card.evaluate((element) => element.scrollHeight > element.clientHeight)
        expect(scrolls, 'the card is taller than the screen leaves room for').toBe(true)
        // The strip between the buttons' group and the card's lower edge, at the top of the scroll (the group is stuck
        // to the foot of the card) and at its foot (the group is where the content ends): nothing of the card's content
        // may show in it, only the card's own padding.
        for (const where of ['top', 'bottom']) {
            await card.evaluate((element, at) => {
                element.scrollTop = at === 'top' ? 0 : element.scrollHeight
            }, where)
            const strip = await page.evaluate(() => {
                const card = document.querySelector('[data-testid="tour-stage-email"]') as HTMLElement
                const actions = document.querySelector('[data-testid="tour-stage-email-actions"]') as HTMLElement
                const box = card.getBoundingClientRect()
                const edge = box.top + card.clientTop + card.clientHeight
                const below = actions.getBoundingClientRect().bottom
                // The first thing painted just under the buttons' group, in the middle of the strip.
                const hit = document.elementFromPoint(box.left + box.width / 2, (below + edge) / 2)
                return { height: edge - below, hit: hit === card ? 'the card' : (hit?.tagName ?? 'nothing') }
            })
            expect(strip.height, `scrolled to the ${where}: the group ends within the card`).toBeGreaterThanOrEqual(-1)
            if (strip.height > 1)
                expect(strip.hit, `scrolled to the ${where}: only the card's padding is under the buttons`).toBe(
                    'the card',
                )
        }
    })
}
