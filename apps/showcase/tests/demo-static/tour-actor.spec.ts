import path from 'node:path'
import { expect, test } from '@playwright/test'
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
