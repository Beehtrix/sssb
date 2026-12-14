import path from 'node:path'
import { expect, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * The press ring and the arrow's tip (safeinsights/sssb#673): the ghost cursor puts its box's origin on the point it
 * presses, and the ring is centred on that origin, with the arrow's tip on it too. A press the cursor makes is read back
 * as it lands: where the element's aim point is, where the ring's middle is, where the arrow's tip is.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
/** The first step (1-based) whose script presses something. */
const PRESS_STEP = TOUR.steps.findIndex((step) => step.script?.some((action) => action[0] === 'click')) + 1

interface Press {
    /** Where the driver aims at the element it presses. */
    aim: { x: number; y: number }
    /** Where the cursor was sent: its box's inline `translate(x, y)`. */
    sent: { x: number; y: number }
    /** The ring's middle, and the arrow's tip, from the cursor box's origin. */
    ring: { x: number; y: number }
    tip: { x: number; y: number }
}

test("the ring is centred on the pressed element's aim point, and the arrow's tip is on it", async ({ page }) => {
    test.setTimeout(120_000)
    expect(PRESS_STEP, 'the ticket tour presses something in a script').toBeGreaterThan(0)
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    // Every click the ghost makes (not a trusted one: the viewer's own), read as it lands: the driver's aim at the element
    // it presses (the middle, never more than 140 px in), where it sent the cursor, and where the ring and the arrow's tip
    // are from the cursor's origin (the glide may still be under way at Fast, so positions are read against that origin).
    await page.evaluate(() => {
        const w = window as unknown as { __presses: unknown[] }
        w.__presses = []
        document.addEventListener(
            'click',
            (event) => {
                const cursor = document.getElementById('sssb-tour-cursor')
                const ring = document.getElementById('sssb-tour-cursor-ring')
                const svg = cursor?.querySelector('svg')
                if (event.isTrusted || !(event.target instanceof Element) || !cursor || !ring || !svg) return
                const rect = event.target.getBoundingClientRect()
                const sent = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(cursor.style.transform)
                const origin = cursor.getBoundingClientRect()
                const ringBox = ring.getBoundingClientRect()
                const svgBox = svg.getBoundingClientRect()
                w.__presses.push({
                    aim: { x: rect.left + Math.min(rect.width / 2, 140), y: rect.top + rect.height / 2 },
                    sent: { x: Number(sent?.[1]), y: Number(sent?.[2]) },
                    ring: {
                        x: ringBox.left + ringBox.width / 2 - origin.left,
                        y: ringBox.top + ringBox.height / 2 - origin.top,
                    },
                    tip: {
                        x: svgBox.left + (5 * svgBox.width) / 24 - origin.left,
                        y: svgBox.top + (3 * svgBox.height) / 24 - origin.top,
                    },
                })
            },
            true,
        )
    })
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    if (TOUR.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await page.getByTestId('tour-next').click()
    }
    for (let step = 1; step < PRESS_STEP; step += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(PRESS_STEP))
    await expect
        .poll(async () => page.evaluate(() => (window as unknown as { __presses: unknown[] }).__presses.length))
        .toBeGreaterThan(0)
    const press = await page.evaluate(() => (window as unknown as { __presses: Press[] }).__presses[0]!)

    // The cursor was sent to the aim point, and the ring's middle and the arrow's tip are on the cursor's origin.
    expect(press.sent.x).toBeCloseTo(press.aim.x, 0)
    expect(press.sent.y).toBeCloseTo(press.aim.y, 0)
    expect(Math.abs(press.ring.x), `the ring's middle is ${press.ring.x}, ${press.ring.y} from the point`).toBeLessThan(
        1,
    )
    expect(Math.abs(press.ring.y)).toBeLessThan(1)
    expect(Math.abs(press.tip.x), `the arrow's tip is ${press.tip.x}, ${press.tip.y} from the point`).toBeLessThan(1)
    expect(Math.abs(press.tip.y)).toBeLessThan(1)
})
