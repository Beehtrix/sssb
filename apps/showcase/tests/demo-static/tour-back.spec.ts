import path from 'node:path'
import { expect, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { expectNoMisses, onStep, startTour } from './support/tours'

/**
 * Back, and a reload, in the `file://` demo (safeinsights/sssb#614, #619).
 *
 * Back to a step whose Next changed the world builds the tour's start world again and replays the tour to that step,
 * under a "Going back…" veil, so the step's targets are there again. The ticket tour opens on a switch scene and submits
 * an email in step 3's Next: Back across both, then the walkthrough to its end, finds everything it drives.
 *
 * This demo's world lives in the page. A reload mid-tour asks first, and one made anyway ends the tour with a notice,
 * rather than resuming its step in a fresh, signed-out world.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!

test('Back across a switch and a submission replays the tour, and the walkthrough still runs clean', async ({
    page,
}) => {
    test.setTimeout(240_000)
    await page.goto(indexUrl)
    await startTour(page, { id: tour.id })

    // Step 1 is the switch scene; its Next becomes Dana. Back from step 2 replays to it: the start world again, the scene
    // up again, waiting for Next.
    await onStep(page, 1)
    await page.getByTestId('tour-next').click()
    await onStep(page, 2)
    await page.getByTestId('tour-back').click()
    await onStep(page, 1)
    await expect(page.getByTestId('tour-scene-reason')).toBeVisible()
    // The start world again: the switch to Dana is undone (the replay to step 1 is too quick for its veil to be seen).
    await expect(page.getByTestId('signed-in-as').filter({ hasText: 'Dana Okoye' })).toHaveCount(0)

    // On to step 4, past step 3's Next, which files an email into the desk. Back to step 3 replays the switch, step 2 and
    // step 3's script: the compose form is filled in again, and nothing is filed twice.
    for (const step of [1, 2, 3]) {
        await onStep(page, step)
        await page.getByTestId('tour-next').click()
    }
    await onStep(page, 4)
    await page.getByTestId('tour-back').click()
    await onStep(page, 3)

    // And from there to the end, as a viewer would, with nothing missing anywhere.
    for (let step = 3; step <= tour.steps.length; step += 1) {
        await onStep(page, step)
        await expect(page.getByTestId('tour-derailed'), `step ${step}: not derailed`).toHaveCount(0)
        await page.getByTestId('tour-next').click()
    }
    const report = page.getByTestId('tour-report')
    await expect(report).toBeVisible()
    await expectNoMisses(report, 'the run report')
})

test('a reload mid-tour asks first, and one made anyway ends the tour with a notice', async ({ page }) => {
    await page.goto(indexUrl)
    await startTour(page, { id: tour.id })
    await page.getByTestId('tour-next').click()
    await onStep(page, 2)

    // The browser asks before the reload; accepting it reloads.
    const asked: string[] = []
    page.on('dialog', (dialog) => {
        asked.push(dialog.type())
        void dialog.accept()
    })
    await page.reload()
    expect(asked).toContain('beforeunload')

    await expect(page.getByTestId('tour-reload-notice')).toBeVisible()
    await expect(page.getByTestId('tour-bar')).toHaveCount(0)
    await page.getByTestId('tour-reload-notice-dismiss').click()
    await expect(page.getByTestId('tour-reload-notice')).toHaveCount(0)
})

// Every tour, forwards and backwards (safeinsights/sssb#614): on every step past the first, after the viewer has read a
// while, Back and then Next again. Each Back replays the tour to the step before, so a script that leaves the page in a
// state the step before never had (a panel closed, a row toggled) cannot strand it, and the replay's own navigation never
// reads as the viewer wandering off.
for (const each of tours) {
    test(`tour "${each.id}" walks forwards and backwards with nothing missed`, async ({ page }) => {
        test.setTimeout(420_000)
        await page.goto(indexUrl)
        await startTour(page, { id: each.id })
        for (let step = 1; step <= each.steps.length; step += 1) {
            await onStep(page, step)
            if (step > 1) {
                // A dwell first: the derail guard's quiet time is long past, as a viewer's would be.
                await page.waitForTimeout(500)
                await page.getByTestId('tour-back').click()
                await expect(page.getByTestId('tour-derailed'), `step ${step}: Back is not a derail`).toHaveCount(0)
                await onStep(page, step - 1)
                await expect(page.getByTestId('tour-derailed')).toHaveCount(0)
                await page.getByTestId('tour-next').click()
                await onStep(page, step)
            }
            await page.getByTestId('tour-next').click()
        }
        const report = page.getByTestId('tour-report')
        await expect(report).toBeVisible()
        await expectNoMisses(report, 'the run report')
    })
}
