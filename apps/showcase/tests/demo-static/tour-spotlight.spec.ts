import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { expectStepClean, startTour } from '@sssb/kit/testing/e2e'
import { tours } from '../../src/app-config/tours'

/**
 * The light (safeinsights/sssb#616): a spotlit target inside a stacking context of its own is still seen, because the
 * dim has a hole where it is rather than the target being lifted above the dim; and a target the app covers is a miss.
 * Step 2 of the ticket tour lights the tickets card's heading.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
const TARGET = '[data-testid="tickets-heading"]'

async function toLitStep(page: Page) {
    await startTour(page, TOUR)
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '1')
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')
    await expect(page.getByTestId('tour-spotlight')).toHaveAttribute('data-shown', 'true')
}

/** The colour of one pixel of the page, as the viewer sees it (a screenshot, read back through a canvas). */
async function pixelAt(page: Page, x: number, y: number): Promise<number[]> {
    const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } })
    return page.evaluate(async (data) => {
        const image = new Image()
        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    }, png.toString('base64'))
}

/** The first element at the target's middle that is not one of the tour's own layers, and whether it is the target's. */
async function seenAtTarget(page: Page) {
    return page.evaluate((selector) => {
        const target = document.querySelector(selector)!
        const rect = target.getBoundingClientRect()
        const tour = '[data-testid="tour-shield"], [data-testid^="tour-spotlight"], #sssb-tour-cursor'
        const first = document
            .elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            .find((element) => !element.closest(tour))
        return { inTarget: !!first && target.contains(first), style: target.getAttribute('style') }
    }, TARGET)
}

test('a target inside its own stacking context shows through the hole, unlifted', async ({ page }) => {
    await page.goto(indexUrl)
    // The heading's parent becomes a stacking context low in the page's order: a z-index set on the heading itself could
    // not climb out of it, which is how a lifted target used to stay under the dim.
    await page.addStyleTag({
        content: `:has(> ${TARGET}) { position: relative; z-index: 1; transform: translateZ(0); }`,
    })
    await toLitStep(page)

    await expectStepClean(page, 'the lit step: nothing missed')
    const seen = await seenAtTarget(page)
    expect(seen.inTarget).toBe(true)
    // Never restyled: the heading carries no inline z-index or position of the tour's.
    expect(seen.style ?? '').not.toMatch(/z-index|position/)

    // What the viewer sees just inside the heading's corner is the heading itself, undimmed: the same pixel with the dim hidden.
    const box0 = (await page.locator(TARGET).boundingBox())!
    const [x, y] = [Math.round(box0.x + 12), Math.round(box0.y + 12)]
    const lit = await pixelAt(page, x, y)
    await page.getByTestId('tour-spotlight').evaluate((el) => {
        ;(el as HTMLElement).style.display = 'none'
    })
    const bare = await pixelAt(page, x, y)
    await page.getByTestId('tour-spotlight').evaluate((el) => {
        ;(el as HTMLElement).style.display = ''
    })
    expect(lit).toEqual(bare)

    // The hole is where the heading is: its first move is its left edge less the pad, plus the corner radius.
    const box = (await page.locator(TARGET).boundingBox())!
    const clip = await page.getByTestId('tour-spotlight').evaluate((el) => (el as HTMLElement).style.clipPath)
    // The browser may re-serialise the path (spaces between commands): read the inner path's first point either way.
    const hole = /Z\s*M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/.exec(clip)
    expect(hole).not.toBeNull()
    expect(Math.abs(Number(hole![1]) - (box.x - 6 + 10))).toBeLessThan(1.5)
    expect(Math.abs(Number(hole![2]) - (box.y - 6))).toBeLessThan(1.5)
})

test('the light shows again when Back and then Next lights the same step at Fast (safeinsights/sssb#666)', async ({
    page,
}) => {
    // A page tall enough to need no scroll: the step's target is then where it was each time, so the light has no new
    // rect to repaint at and has to come back on the key it went out on.
    await page.setViewportSize({ width: 1280, height: 4000 })
    await page.goto(indexUrl)
    await toLitStep(page)
    await expect(page.getByTestId('tour-spotlight')).toHaveCSS('visibility', 'visible')
    const clip = await page.getByTestId('tour-spotlight').evaluate((el) => (el as HTMLElement).style.clipPath)

    // Back leaves the lit step: the light goes out. Fast has no fade, so Next lights the same node at the same rect.
    await page.getByTestId('tour-back').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '1')
    await expect(page.getByTestId('tour-spotlight')).toHaveCSS('visibility', 'hidden')
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')

    await expect(page.getByTestId('tour-spotlight')).toHaveAttribute('data-shown', 'true')
    await expect(page.getByTestId('tour-spotlight')).toHaveCSS('visibility', 'visible')
    await expect(page.getByTestId('tour-spotlight-halo')).toHaveCSS('visibility', 'visible')
    // The same place, so the case the test is for: nothing but the visibility could have told the light to come back.
    expect(await page.getByTestId('tour-spotlight').evaluate((el) => (el as HTMLElement).style.clipPath)).toBe(clip)
})

test('a target the app covers is a miss', async ({ page }) => {
    await page.goto(indexUrl)
    // An overlay of the app's own over the heading (its parent's ::after), wherever the heading ends up on screen.
    await page.addStyleTag({
        content: `:has(> ${TARGET}) { position: relative; } :has(> ${TARGET})::after { content: ''; position: absolute; inset: 0; z-index: 10; }`,
    })
    await startTour(page, TOUR, { problems: true })
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '1')
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '1')
    await expect(page.getByTestId('tour-miss')).toContainText(`${TARGET} (covered)`)
})
