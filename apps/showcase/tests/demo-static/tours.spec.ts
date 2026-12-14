import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import type { TourDefinition } from '@sssb/kit/demo-static/tour/contracts'
import { tours } from '../../src/app-config/tours'

/**
 * THE GATE for tours: every registered tour must run to its last step from `file://`, finding every
 * element it drives along the way.
 *
 * A tour that runs end to end IS an e2e walkthrough — it signs in, files an email into the desk,
 * assigns the ticket that email became, holds the world, watches an autonomous actor finish a job,
 * registers a webhook endpoint and accepts an escalation — so wiring it into `pnpm e2e:demo-static`
 * costs one spec and buys the thing that stops tours rotting: a screen change that breaks the
 * walkthrough fails the build instead of embarrassing someone in front of a stakeholder.
 *
 * The loop is exactly what a viewer does (press Next, read, press Next), which is deliberate: the
 * `advance` scripts where every submission lives only run on that press, so a gate that clicked
 * through some other way would not be testing the tour people actually watch.
 *
 * The verdict is the run REPORT the overlay leaves behind: `data-misses="0"`. The driver keeps a tour
 * alive through a missing element (stranding a viewer mid-story is worse than finishing awkwardly) and
 * records it instead, so "the tour finished" is not by itself proof — "the tour finished having found
 * everything" is. A viewer is shown none of that (the Tours tab's "Show tour problems" is off), so the gate reads
 * the counts the bar and the report always carry: `data-step-misses` per step, `data-misses` at the end.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

/** The card each show action puts over the app (safeinsights/sssb#522): a step that shows one must show it. */
const stageCards: Record<string, string> = {
    showEmail: 'tour-stage-email',
    showJob: 'tour-stage-job-card',
    showActor: 'tour-stage-actor',
}

/**
 * Start a tour from the Simulator's Tours tab at Fast speed. A tour with an opening page (`intro`) shows it first, and
 * its Start (the bar's Next) begins step 1: this presses it, so every test starts on step 1.
 */
async function startFromTab(page: Page, tour: TourDefinition) {
    await page.getByTestId('simulator-pill').click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${tour.id}`).click()
    if (tour.intro) {
        await expect(page.getByTestId('tour-intro')).toBeVisible()
        await expect(page.getByTestId('tour-intro-length')).toHaveText(new RegExp(`\\b${tour.steps.length}\\b`))
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-intro')).toHaveCount(0)
    }
}

/** The bar's height, and where its Next button sits (its right edge, top and height), to the pixel. */
async function barChrome(page: Page) {
    const bar = await page.getByTestId('tour-bar').boundingBox()
    const next = await page.getByTestId('tour-next').boundingBox()
    expect(bar).not.toBeNull()
    expect(next).not.toBeNull()
    const px = (value: number) => Math.round(value)
    return {
        barHeight: px(bar!.height),
        barBottom: px(bar!.y + bar!.height),
        nextRight: px(next!.x + next!.width),
        nextTop: px(next!.y),
        nextHeight: px(next!.height),
    }
}

for (const tour of tours) {
    test(`tour "${tour.id}" runs to completion from file://`, async ({ page }) => {
        // Fast speed removes the reading pauses, but not the waits for the world itself (an actor
        // claiming a job takes as long as it takes), so this is minutes of narration in ~30 seconds.
        test.setTimeout(180_000)

        await page.goto(indexUrl)
        await startFromTab(page, tour)

        await expect(page.getByTestId('tour-bar')).toBeVisible()
        let reference: Awaited<ReturnType<typeof barChrome>> | undefined
        for (let step = 1; step <= tour.steps.length; step += 1) {
            await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
            // A step's own card is up over the app (it stays until Next), showing what the world just did.
            for (const action of tour.steps[step - 1]?.script ?? []) {
                const card = stageCards[action[0]]
                if (card) await expect(page.getByTestId(card), `step ${step}: ${action[0]}`).toBeVisible()
            }
            // A switch scene waits with its pick and its reason up, for the Next below.
            if (tour.steps[step - 1]?.switchTo) {
                await expect(page.getByTestId('tour-scene-reason'), `step ${step}: the switch scene`).toBeVisible()
            }
            // Fail on the step that broke rather than only in the summary, so the failure names it.
            await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-step-misses', '0')
            // The tour's own navigation (a person switch, a submission) never reads as the viewer wandering off
            // (safeinsights/sssb#527).
            await expect(page.getByTestId('tour-derailed'), `step ${step}: not derailed`).toHaveCount(0)
            // The bar is one height on every step, and its buttons stay where they were (#626): the right edge is
            // the one that holds, since "Finish" is a wider word than "Next".
            const chrome = await barChrome(page)
            reference ??= chrome
            expect(chrome, `step ${step}: the bar and its Next button hold still`).toEqual(reference)
            await page.getByTestId('tour-next').click()
        }

        const report = page.getByTestId('tour-report')
        await expect(report).toBeVisible()
        await expect(report).toHaveAttribute('data-misses', '0')
    })
}

// The click guard (safeinsights/sssb#520), with a real pointer: a viewer's click on the app mid-tour reaches the shield,
// never the app, and asks whether to leave; the story stays where it was. The first tour is enough to prove the host.
for (const tour of tours.slice(0, 1)) {
    test(`a viewer's click mid-tour is held and asks to continue or leave ("${tour.id}")`, async ({ page }) => {
        await page.goto(indexUrl)
        await startFromTab(page, tour)
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')

        // The Team link would navigate; under the shield it must not. Step 2's spotlight scrolls its card to the middle
        // of the screen, so wait for it to light, then scroll back up to the header (the wheel and scrolling still work).
        // The step lights first, and its script runs once the light has settled (safeinsights/sssb#668): it reveals the
        // list it reads, which can scroll the page back down between a scroll up and the click. A click that then lands
        // off the page does nothing, so scroll up and click again until the guard asks.
        await expect(page.getByTestId('tour-spotlight')).toBeVisible()
        const before = page.url()
        await expect(async () => {
            await page.evaluate(() => window.scrollTo(0, 0))
            await expect(page.getByTestId('nav-org')).toBeInViewport({ timeout: 500 })
            const teamLink = await page.getByTestId('nav-org').boundingBox()
            expect(teamLink).not.toBeNull()
            await page.mouse.click(teamLink!.x + teamLink!.width / 2, teamLink!.y + teamLink!.height / 2)
            await expect(page.getByTestId('tour-guard')).toBeVisible({ timeout: 1_000 })
        }).toPass({ timeout: 20_000 })

        await expect(page.getByTestId('tour-guard')).toBeVisible()
        expect(page.url()).toBe(before)
        await page.getByTestId('tour-guard-continue').click()
        await expect(page.getByTestId('tour-guard')).toHaveCount(0)
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', '2')

        // Esc offers to leave, and Leave ends the tour.
        await page.keyboard.press('Escape')
        await page.getByTestId('tour-guard-leave').click()
        await expect(page.getByTestId('tour-bar')).toHaveCount(0)
        await expect(page.getByTestId('tour-report')).toBeVisible()
    })
}

// Theme tokens (safeinsights/sssb#625) and the fixed height (#626): an app restyles the bar with custom properties in its
// own stylesheet, without `!important`, and the bar's height is the token's, not the narration's.
test('an app restyles the bar with the --sssb-tour-* tokens', async ({ page }) => {
    await page.goto(indexUrl)
    await page.addStyleTag({ content: ':root { --sssb-tour-bar-bg: rgb(10, 20, 30); --sssb-tour-bar-height: 90px; }' })
    await startFromTab(page, tours[0]!)

    const bar = page.getByTestId('tour-bar')
    await expect(bar).toBeVisible()
    await expect(bar).toHaveCSS('background-color', 'rgb(10, 20, 30)')
    await expect(bar).toHaveCSS('height', '90px')
    // The page keeps that much clear under it, and a little more.
    const padding = await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom))
    expect(padding).toBe(90 + 24)
})

// The cast switcher (#617) does not resize when the cursor picks a tile: every tile keeps the line that says who is
// current, hidden where it does not apply, so the picked tile and the others hold their size from the first frame to the last.
for (const tour of tours) {
    // A switch scene's step, or a step whose advance makes a quick switch.
    const index = tour.steps.findIndex(
        (step) => step.switchTo !== undefined || step.advance?.some((action) => action[0] === 'switchTo'),
    )
    if (index < 0) continue
    test(`the cast tiles keep their size across the pick ("${tour.id}", step ${index + 1})`, async ({ page }) => {
        test.setTimeout(120_000)
        await page.goto(indexUrl)
        await startFromTab(page, tour)
        for (let step = 1; step <= index; step += 1) {
            await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(step))
            await page.getByTestId('tour-next').click()
        }
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(index + 1))
        // The pick plays at presentation speed (the bar's speed control, at Normal), so the frames before it, at it and after
        // it are all there to measure.
        await page.getByTestId('tour-bar-speed-normal').click()
        await page.evaluate(() => {
            const w = window as unknown as {
                __tiles: Record<string, Array<[number, number, boolean]>>
                __stop: boolean
            }
            w.__tiles = {}
            w.__stop = false
            const tiles =
                '[data-testid^="tour-cast-"]:not([data-testid^="tour-cast-now-"]):not([data-testid="tour-cast-switching"])'
            const frame = () => {
                for (const tile of document.querySelectorAll<HTMLElement>(tiles)) {
                    const id = tile.dataset.testid!
                    // Layout size, not the rect: the card scales in as it opens.
                    ;(w.__tiles[id] ??= []).push([tile.offsetWidth, tile.offsetHeight, tile.dataset.current === 'true'])
                }
                if (!w.__stop) requestAnimationFrame(frame)
            }
            frame()
        })
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-stage-cast')).toBeVisible()
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(index + 2), {
            timeout: 60_000,
        })
        const tiles = await page.evaluate(() => {
            const w = window as unknown as {
                __tiles: Record<string, Array<[number, number, boolean]>>
                __stop: boolean
            }
            w.__stop = true
            return w.__tiles
        })
        const people = Object.keys(tiles)
        expect(people.length, 'the cast is on stage').toBeGreaterThanOrEqual(2)
        for (const id of people) {
            const frames = tiles[id]!
            expect(frames.length, `${id} is measured across the pick`).toBeGreaterThan(10)
            expect(new Set(frames.map(([width]) => width)).size, `${id} keeps its width`).toBe(1)
            expect(new Set(frames.map(([, height]) => height)).size, `${id} keeps its height`).toBe(1)
        }
        // The pick happened with the stage up: some tile was not current, then was (or the other way round).
        expect(
            people.some((id) => new Set(tiles[id]!.map(([, , current]) => current)).size === 2),
            'a tile became current while the cast was on stage',
        ).toBe(true)
        // And the tiles are as tall as each other.
        expect(new Set(people.map((id) => tiles[id]![0]![1])).size).toBe(1)
    })
}
