import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { onStep } from '@sssb/kit/testing/e2e'

/**
 * One backdrop held between the tour's cards, coloured by their kind (safeinsights/sssb#674, #678), read back from a
 * real browser at presentation speed (Normal), where the fades are seen. The backdrop is looked at on every frame, and
 * every 5 ms between them:
 * - from the opening page into the first switch scene, two cards in a row, it never fades below full and never leaves;
 * - each kind shows its own token: the scene's, the email card's, and the guard's prompt's;
 * - raising the prompt over the email changes the kind under it: its colour moves from the card's to the dialog's
 *   without leaving the span between them, at full opacity, and there is only ever one backdrop.
 * The unit tests pin the rules (tour-overlay.test.tsx, use-tours-scenes.test.tsx); the frames are what they cannot read.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!

/** Three colours an app could set, far enough apart that a tween between two of them can be told from either. */
const SCENE = 'rgba(200, 30, 30, 0.6)'
const CARD = 'rgba(30, 200, 30, 0.5)'
const DIALOG = 'rgba(30, 30, 200, 0.7)'

/** The first step (1-based) that puts up an email. */
const emailStep = tour.steps.findIndex((step) => step.script?.some((entry) => entry[0] === 'showEmail')) + 1

async function start(page: Page, speed: 'normal' | 'fast') {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(indexUrl)
    await page.addStyleTag({
        content: `:root { --sssb-tour-scene-backdrop: ${SCENE}; --sssb-tour-card-backdrop: ${CARD}; --sssb-tour-dialog-backdrop: ${DIALOG}; }`,
    })
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId(speed === 'fast' ? 'tour-fast' : 'tour-speed-normal').click()
    await page.getByTestId('tour-problems').setChecked(true)
    await page.getByTestId(`tour-start-${tour.id}`).click()
    await expect(page.getByTestId('tour-intro')).toBeVisible()
}

/** One look at the backdrop: how many there are, its opacity and colour, and whether a card is up over it. */
interface Sample {
    count: number
    opacity: number
    colour: string
    cardUp: boolean
}

/**
 * Start looking at the backdrop on every frame, and every 5 ms between them: a headless browser can paint seldom, and
 * the moment between two cards is short.
 */
async function sample(page: Page) {
    await page.evaluate(() => {
        const frames: Sample[] = []
        const state = window as unknown as { __frames: Sample[]; __stop?: boolean; __timer?: number }
        state.__frames = frames
        const look = () => {
            const all = document.querySelectorAll<HTMLElement>('[data-testid="tour-stage-backdrop"]')
            const one = all[0]
            // A card is up while its dialog is in the page and not on its way out (inert while it fades).
            const dialogs = [...document.querySelectorAll('[role="dialog"]')]
            frames.push({
                count: all.length,
                opacity: one ? Number(getComputedStyle(one).opacity) : 0,
                colour: one ? getComputedStyle(one).backgroundColor : 'none',
                cardUp: dialogs.some((dialog) => dialog.closest('[inert]') === null),
            })
        }
        const tick = () => {
            look()
            if (!state.__stop) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        state.__timer = window.setInterval(look, 5)
    })
}

async function sampled(page: Page): Promise<Sample[]> {
    return page.evaluate(() => {
        const state = window as unknown as { __frames: Sample[]; __stop?: boolean; __timer?: number }
        state.__stop = true
        window.clearInterval(state.__timer)
        return state.__frames
    })
}

/** A computed `rgba(...)` or `rgb(...)` as its four numbers. */
function channels(colour: string): number[] {
    const parts =
        /rgba?\(([^)]+)\)/
            .exec(colour)?.[1]
            ?.split(',')
            .map((part) => Number(part.trim())) ?? []
    return parts.length === 3 ? [...parts, 1] : parts
}

const backdropColour = (page: Page) =>
    page.getByTestId('tour-stage-backdrop').evaluate((element) => getComputedStyle(element).backgroundColor)

test('the backdrop stays at full strength from the opening page into the first scene, two cards in a row', async ({
    page,
}) => {
    test.setTimeout(120_000)
    await start(page, 'normal')
    await expect(page.getByTestId('tour-stage-backdrop')).toHaveAttribute('data-kind', 'scene')
    // Let the opening page's own fade in finish: what is measured is the moment between the two cards.
    await expect
        .poll(() => page.getByTestId('tour-stage-backdrop').evaluate((el) => getComputedStyle(el).opacity))
        .toBe('1')
    await sample(page)
    await page.getByTestId('tour-next').click()
    await expect(page.getByTestId('tour-scene-reason')).toHaveAttribute('data-waiting', 'true', { timeout: 30_000 })
    const frames = await sampled(page)
    // Looks taken in the moment between the cards, neither one up: what the hold is for, so the test has seen it.
    expect(frames.filter((frame) => !frame.cardUp).length, 'looks taken between the two cards').toBeGreaterThan(0)
    expect(
        frames.filter((frame) => frame.count !== 1),
        'one backdrop, on every look',
    ).toEqual([])
    expect(Math.min(...frames.map((frame) => frame.opacity)), 'never below full between the cards').toBe(1)
    expect(new Set(frames.map((frame) => frame.colour)), "the scene's colour throughout").toEqual(
        new Set([await backdropColour(page)]),
    )
    expect(channels(await backdropColour(page))).toEqual(channels(SCENE))
})

test("each kind shows its token, and the prompt over a card moves the backdrop's colour within the span, at full strength", async ({
    page,
}) => {
    test.setTimeout(180_000)
    // Fast to the email (the steps between are not what this is about), then Normal, where the tween is seen.
    await start(page, 'fast')
    await page.getByTestId('tour-next').click()
    for (let step = 1; step < emailStep; step += 1) {
        await onStep(page, step)
        await page.getByTestId('tour-next').click()
    }
    await onStep(page, emailStep)
    await expect(page.getByTestId('tour-stage-email')).toBeVisible()
    await expect(page.getByTestId('tour-stage-backdrop')).toHaveAttribute('data-kind', 'card')
    expect(channels(await backdropColour(page))).toEqual(channels(CARD))
    await page.getByTestId('tour-bar-speed-normal').click()

    await sample(page)
    // A stray press around the card: the prompt comes up over it.
    await page.getByTestId('tour-stage-email-backdrop').click({ position: { x: 4, y: 4 } })
    await expect(page.getByTestId('tour-guard')).toBeVisible()
    await expect(page.getByTestId('tour-stage-backdrop')).toHaveAttribute('data-kind', 'dialog')
    await expect.poll(async () => channels(await backdropColour(page))).toEqual(channels(DIALOG))
    const frames = await sampled(page)
    expect(
        frames.filter((frame) => frame.count !== 1),
        'one backdrop, never a second dim',
    ).toEqual([])
    expect(Math.min(...frames.map((frame) => frame.opacity)), 'at full strength throughout').toBe(1)
    const [from, to] = [channels(CARD), channels(DIALOG)]
    const outside = frames.filter((frame) =>
        channels(frame.colour).some((value, at) => {
            const [low, high] = [Math.min(from[at]!, to[at]!), Math.max(from[at]!, to[at]!)]
            return value < low - 0.01 || value > high + 0.01
        }),
    )
    expect(outside, "the colour stays between the card's and the dialog's").toEqual([])
    // A tween, not a jump: some frame lies strictly between the two.
    expect(
        frames.some((frame) => {
            const now = channels(frame.colour)
            return now.join() !== from.join() && now.join() !== to.join()
        }),
        'the colour moved through the span',
    ).toBe(true)
})
