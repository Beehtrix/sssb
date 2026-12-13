import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * Reach (safeinsights/sssb#618): the ghost scrolls only when what it touches is out of view, and then once. The ticket
 * tour's webhook step brings the endpoints card into view, opens its event-kind picker, picks an option from the
 * dropdown that opens below the card, and types a URL in the card: one move of the page for the card, one for the
 * dropdown if the bar covers its option, and none for what the cursor does inside the card once it is in view. (A
 * driver that centres every target moves the page for each of them.)
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
const TOUR_HAS_INTRO = TOUR.intro !== undefined
/** Past the tour's opening page, when it has one: its Start is the bar's Next. */
async function passIntro(page: Page) {
    if (!TOUR_HAS_INTRO) return
    await expect(page.getByTestId('tour-intro')).toBeVisible()
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-intro')).toHaveCount(0)
}

const STEP = TOUR.steps.findIndex((step) =>
    step.script?.some((action) => action[0] === 'scrollTo' && action[1] === '[data-testid="webhook-endpoints-card"]'),
)

test('the actions inside one card move the page at most twice: the card, and its dropdown', async ({ page }) => {
    test.setTimeout(180_000)
    expect(STEP, 'the ticket tour has its webhook step').toBeGreaterThan(0)
    await page.goto(indexUrl)
    // Room below every page, so a driver that centred its targets would move the page for each (on a page that ends
    // just under the card, every scroll would stop at its bottom and prove nothing).
    await page.addStyleTag({ content: "body::after { content: ''; display: block; height: 1500px; }" })
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    await passIntro(page)
    for (let step = 1; step <= STEP; step += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
        await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
        if (step === STEP) {
            // From the moment the step's page holds the card: every frame's scroll position, so each run of change is a
            // move; and where the page stood when the URL's first character went in.
            await page.evaluate(() => {
                const w = window as unknown as { __scrolls: number[]; __stop: boolean; __typing?: number }
                w.__scrolls = []
                w.__stop = false
                const frame = () => {
                    if (document.querySelector('[data-testid="webhook-endpoints-card"]'))
                        w.__scrolls.push(window.scrollY)
                    const url = document.querySelector<HTMLInputElement>('[data-testid="webhook-url"]')
                    if (w.__typing === undefined && url && url.value.length > 0) w.__typing = window.scrollY
                    if (!w.__stop) requestAnimationFrame(frame)
                }
                frame()
            })
        }
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(STEP + 1))
    // The step's script ends by typing the endpoint's URL.
    await expect(page.getByTestId('webhook-url')).toHaveValue('https://partner.example.test/hooks/desk', {
        timeout: 30_000,
    })
    await page.waitForTimeout(500)
    const { scrolls, typing } = await page.evaluate(() => {
        const w = window as unknown as { __scrolls: number[]; __stop: boolean; __typing?: number }
        w.__stop = true
        return { scrolls: w.__scrolls, typing: w.__typing }
    })
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')

    // A move is a run of frames in which the page's scroll position changed; two runs a frame apart are one move.
    let moves = 0
    let quiet = Infinity
    for (let i = 1; i < scrolls.length; i += 1) {
        if (scrolls[i] !== scrolls[i - 1]) {
            if (quiet > 2) moves += 1
            quiet = 0
        } else quiet += 1
    }
    // At least the card's own reveal (the step starts at the top of the Team page, the card below it), and at most that
    // and the dropdown's.
    expect(moves, `scroll positions: ${[...new Set(scrolls)].join(', ')}`).toBeGreaterThanOrEqual(1)
    expect(moves, `scroll positions: ${[...new Set(scrolls)].join(', ')}`).toBeLessThanOrEqual(2)
    // Typing in the card, once it is in view, moves nothing.
    expect(typing).toBe(scrolls.at(-1))
})
