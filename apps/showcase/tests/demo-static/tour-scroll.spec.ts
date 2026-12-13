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
/** The step that clicks the Dashboard link, which sits at the top of the app's own header. */
const NAV = '[data-testid="nav-dashboard"]'
const NAV_STEP = TOUR.steps.findIndex((step) =>
    step.script?.some((action) => action[0] === 'click' && action[1] === NAV),
)

/** Start the ticket tour at Fast, with its problems shown, and step to `last`, each step clean. */
async function runTo(page: Page, last: number) {
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId('tour-problems').click()
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    await passIntro(page)
    for (let step = 1; step < last; step += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
        await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(last))
}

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

/**
 * An app's own pinned bars (safeinsights/sssb#667). A full-screen layer (`position: fixed; inset: 0`) over a sticky
 * header painted under it: the header hides nothing in the layer, so a control near the layer's top is in view, and is
 * pressed. The header here is taller than the app's own, so the Dashboard link (at the top of the app's header) lies
 * within its rows: a reveal that counted it would judge controls near the layer's top never in view, and the tour would
 * not get through these steps clean (on the engine before safeinsights/sssb#667 it stopped short of the link's step).
 */
test('a control near the top of a full-screen layer over a sticky header is pressed: the header is under the layer', async ({
    page,
}) => {
    test.setTimeout(120_000)
    expect(NAV_STEP, 'the ticket tour clicks the Dashboard link').toBeGreaterThan(0)
    await page.goto(indexUrl)
    await page.evaluate(() => {
        const header = document.createElement('div')
        header.setAttribute('data-testid', 'app-under-header')
        header.style.cssText = 'position: sticky; top: 0; height: 160px; background: #333; z-index: 1'
        document.body.prepend(header)
        const root = document.getElementById('root')!
        root.style.cssText = 'position: fixed; inset: 0; overflow: auto; z-index: 2; background: #fff'
    })
    await runTo(page, NAV_STEP + 1)
    // The click took the page to the dashboard, whose list the step then waits for.
    await expect(page.getByTestId('tickets-list')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
    expect(await page.evaluate(() => location.hash)).toBe('#/dashboard')
})

/**
 * A footer an app pins above the tour bar, at `--sssb-tour-clearance`, covers the bottom of the viewport: every control
 * the webhook step presses or types into is scrolled clear of it first, never pressed while the footer hides it.
 */
test('a fixed footer at the clearance: nothing the tour presses or types into is under it', async ({ page }) => {
    test.setTimeout(180_000)
    expect(STEP, 'the ticket tour has its webhook step').toBeGreaterThan(0)
    await page.goto(indexUrl)
    await page.addStyleTag({ content: "body::after { content: ''; display: block; height: 1500px; }" })
    await page.evaluate(() => {
        const footer = document.createElement('div')
        footer.setAttribute('data-testid', 'app-footer')
        footer.style.cssText =
            'position: fixed; left: 0; right: 0; bottom: var(--sssb-tour-clearance, 0px); height: 140px; background: #333; z-index: 50'
        document.body.append(footer)
        // Every control the ghost presses or focuses, and whether the footer hid its middle at that moment.
        const w = window as unknown as { __hidden: string[]; __touched: number }
        w.__hidden = []
        w.__touched = 0
        const look = (event: Event) => {
            const target = event.target
            if (!(target instanceof Element) || target.closest('[data-tour-control], [data-testid="tour-bar"]')) return
            if (!target.closest('[data-testid="webhook-endpoints-card"], [role="listbox"]')) return
            w.__touched += 1
            const rect = target.getBoundingClientRect()
            const middle = rect.top + rect.height / 2
            if (middle > footer.getBoundingClientRect().top)
                w.__hidden.push(`${event.type} ${target.outerHTML.slice(0, 80)}`)
        }
        document.addEventListener('click', look, true)
        document.addEventListener('focusin', look, true)
    })
    await runTo(page, STEP + 1)
    await expect(page.getByTestId('webhook-url')).toHaveValue('https://partner.example.test/hooks/desk', {
        timeout: 30_000,
    })
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
    const { hidden, touched } = await page.evaluate(() => {
        const w = window as unknown as { __hidden: string[]; __touched: number }
        return { hidden: w.__hidden, touched: w.__touched }
    })
    expect(touched, 'the step presses or types into the card').toBeGreaterThan(0)
    expect(hidden).toEqual([])
})
