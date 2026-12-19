import path from 'node:path'
import { expect, test } from '@playwright/test'
import { onStep, pressNext, startTour, walkTour, watchTour } from '@sssb/kit/testing/e2e'
import { tours } from '../../src/app-config/tours'

/**
 * The walk fails what it should (safeinsights/sssb#920): `@sssb/kit/testing/e2e`'s helpers, which every tour spec here
 * uses, seen to go red. A step whose script misses seconds after the step arrives, which a read of the bar's count on
 * arrival passed, fails `onStep`; and a click ring the viewer cannot see on its button fails the walk through its
 * watcher. Each breaks the page, not the tour: the registry stays as it ships.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const TOUR = tours.find((tour) => tour.id === 'ticket-end-to-end')!
/** The step whose script reads the tickets list (`expectText`), after its light. */
const LIST_STEP =
    TOUR.steps.findIndex((step) => step.script?.some((action) => action[1] === '[data-testid="tickets-list"]')) + 1

test('fails a step whose script misses after the step arrives, naming the miss', async ({ page }) => {
    test.setTimeout(120_000)
    expect(LIST_STEP, 'the ticket tour reads the tickets list in a script').toBeGreaterThan(1)
    await page.goto(indexUrl)
    await startTour(page, TOUR)
    for (let step = 1; step < LIST_STEP; step += 1) {
        await onStep(page, step)
        await pressNext(page)
    }
    // Rename the list as it renders: the step's script waits for it, its own deadline passes, and only then is the miss
    // recorded, long after the bar arrived on the step with a count of 0.
    await page.evaluate(() => {
        const rename = () => {
            for (const list of document.querySelectorAll('[data-testid="tickets-list"]'))
                list.setAttribute('data-testid', 'tickets-list-renamed')
        }
        rename()
        new MutationObserver(rename).observe(document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['data-testid'],
        })
    })
    await expect(onStep(page, LIST_STEP)).rejects.toThrow(
        new RegExp(
            `step ${LIST_STEP}: 1 miss\\(es\\):\\n {2}step ${LIST_STEP}: expectText \\[data-testid="tickets-list"\\]`,
        ),
    )
})

test('fails the walk when the click ring has no contrast on the control it presses', async ({ page }) => {
    test.setTimeout(120_000)
    await page.goto(indexUrl)
    // The ring and both its edges made transparent: on any button, nothing of it shows.
    await page.addStyleTag({
        content: '#sssb-tour-cursor-ring { border-color: transparent !important; box-shadow: none !important; }',
    })
    // Only the ring's watcher: the walk installs no others over it, and it fails on the ring's fault alone.
    const watch = await watchTour(page, { hiddenPress: false, typingOutsideLight: false })
    await expect(walkTour(page, TOUR)).rejects.toThrow(
        /the tour's watchers saw \d+ fault\(s\):\n {2}step \d+: the click ring on .* has 1\.00:1 against its fill, under 3:1/,
    )
    expect(watch.faults().every((fault) => /the click ring on /.test(fault))).toBe(true)
})
