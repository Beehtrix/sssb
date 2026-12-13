import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'

/**
 * The actor card (safeinsights/sssb#624): a tour holds an actor it will show at work until the actor's card is up, so the
 * card sees that work from its start; the card shows that one piece of work, the job it is about, and says when it is
 * done (`data-done`), which the step's own `expect` waits on. The ticket tour shows the bundle analyzer at work on the job
 * the step before it starts.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
/** The step (zero-based) whose script shows the analyzer at work. */
const ACTOR_STEP = TOUR.steps.findIndex((step) => step.script?.some((action) => action[0] === 'showActor'))
const analyzer = '[data-testid="actor-shell"][data-actor="bundle-analyzer"] [data-testid="actor-status"]'

test('the analyzer waits for its card, which then shows its work on the job from the claim to done', async ({
    page,
}) => {
    test.setTimeout(180_000)
    expect(ACTOR_STEP, 'the ticket tour shows an actor at work').toBeGreaterThan(0)
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    if (TOUR.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await page.getByTestId('tour-next').click()
    }
    for (let step = 1; step <= ACTOR_STEP; step += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
        await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
        if (step === ACTOR_STEP) {
            // The step whose Next starts the job: the analyzer is held, its ticks skipped, until the next step's card.
            await expect(page.locator(analyzer)).toHaveAttribute('data-state', 'held', { timeout: 15_000 })
        }
        await page.getByTestId('tour-next').click()
    }

    await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(ACTOR_STEP + 1))
    const card = page.getByTestId('tour-stage-actor')
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-done', 'true', { timeout: 30_000 })
    const lines = await page.getByTestId('tour-stage-actor-entry').allTextContents()
    // Nothing lost before the card: its first line is the claim. Its last is the finish. Every line is about the job: no
    // poll and no idling.
    expect(lines[0], lines.join(' | ')).toMatch(/^Claimed job /)
    expect(lines.at(-1), lines.join(' | ')).toMatch(/^Completed job /)
    const job = /job (\S+)/.exec(lines[0] ?? '')?.[1]
    expect(
        lines.every((line) => line.includes(`job ${job}`)),
        lines.join(' | '),
    ).toBe(true)
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
})

/** To the actor's step with its card about to come up: Fast, every earlier step passed. */
async function toActorCard(page: Page, css = '') {
    await page.goto(indexUrl)
    if (css) await page.addStyleTag({ content: css })
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${TOUR.id}`).click()
    if (TOUR.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await page.getByTestId('tour-next').click()
    }
    for (let step = 1; step <= ACTOR_STEP; step += 1) {
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
        if (step === ACTOR_STEP) {
            await expect(page.locator(analyzer)).toHaveAttribute('data-state', 'held', { timeout: 15_000 })
            // From here, the card's box is read on every frame, so none of its sizes goes unseen.
            await page.evaluate(() => {
                const seen: number[][] = []
                ;(window as unknown as { __cardBoxes: number[][] }).__cardBoxes = seen
                const tick = () => {
                    const card = document.querySelector('[data-testid="tour-stage-actor"]')
                    if (card) {
                        const box = card.getBoundingClientRect()
                        const entries = document.querySelectorAll('[data-testid="tour-stage-actor-entry"]').length
                        seen.push([entries, Math.round(box.top), Math.round(box.width), Math.round(box.height)])
                    }
                    requestAnimationFrame(tick)
                }
                tick()
            })
        }
        await page.getByTestId('tour-next').click()
    }
    await expect(page.getByTestId('tour-stage-actor')).toHaveAttribute('data-done', 'true', { timeout: 30_000 })
}

test("the actor's card is the same box from its first moment to its last line (safeinsights/sssb#675)", async ({
    page,
}) => {
    test.setTimeout(180_000)
    await toActorCard(page)
    const seen = await page.evaluate(() => (window as unknown as { __cardBoxes: number[][] }).__cardBoxes)
    const counts = new Set(seen.map(([entries]) => entries))
    expect(
        counts.size,
        `the card was seen with more than one number of lines: ${[...counts].join(', ')}`,
    ).toBeGreaterThan(1)
    // Nothing about its place or size changed: not as lines came, and not as the job's timeline did.
    const boxes = new Set(seen.map(([, top, width, height]) => `${top}/${width}/${height}`))
    expect([...boxes], 'the card box (top/width/height) on every frame').toHaveLength(1)
    await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
})

test("the last line of the actor's log is in view, and the log and the job's timeline can be reached by keyboard", async ({
    page,
}) => {
    test.setTimeout(180_000)
    // A log too short to hold what the actor writes, so it has to scroll as the lines come.
    await toActorCard(page, '[data-testid="tour-stage-actor-log"] { height: 40px !important; }')
    const log = page.getByTestId('tour-stage-actor-log')
    const count = await page.getByTestId('tour-stage-actor-entry').count()
    expect(count, 'the actor wrote more than one line').toBeGreaterThan(1)
    expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    // The log follows its end: its newest line is the one in view, however tall the line is next to the box.
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const box = document.querySelector('[data-testid="tour-stage-actor-log"]')!
                    const last = [...document.querySelectorAll('[data-testid="tour-stage-actor-entry"]')].at(-1)!
                    const b = last.getBoundingClientRect().bottom
                    const a = box.getBoundingClientRect()
                    return box.scrollHeight - box.scrollTop - box.clientHeight <= 2 && b <= a.bottom + 1 && b > a.top
                }),
            { message: 'the log is at its end, and its last line ends in view' },
        )
        .toBe(true)

    await expect(log).toHaveAttribute('tabindex', '0')
    await expect(page.getByTestId('tour-stage-job-timeline')).toHaveAttribute('tabindex', '0')
})
