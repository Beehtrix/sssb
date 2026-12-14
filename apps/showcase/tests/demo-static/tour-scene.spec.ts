import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { appMessage } from '../catalog'
import { tours } from '../../src/app-config/tours'

/**
 * The switch scene and the opening page (safeinsights/sssb#679), read back from a real browser, at 390x844 and 1440x900
 * in both languages:
 * - both fit above the bar without their panel scrolling, and on the phone there is room for a third person's row (the
 *   showcase's story has two);
 * - the tiles are rows under 600 px and columns above it;
 * - the scene's heading is the app's own words (the showcase's first scene sets `titleKey`), naming the person once;
 * - the pick is in full strength with a solid edge; the others' words, toned down, still pass contrast (4.5 to 1);
 * - no address shows, since the showcase asks for none.
 * The unit tests pin the words and the rules (tour-stage.test.tsx, use-tours-scenes.test.tsx); the fit, the layout and
 * the contrast are what they cannot read.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!
const scene = tour.steps[0]!.switchTo!
const sizes = [
    [390, 844],
    [1440, 900],
] as const
const locales = ['en', 'es'] as const

/** A seed person's name, as the tiles show it. */
function personName(id: string): string {
    const seed = readFileSync(path.resolve(__dirname, '../../../../packages/seed/src/index.ts'), 'utf8')
    const at = seed.indexOf(`id: '${id}'`)
    const name = /name: '([^']+)'/.exec(seed.slice(at))?.[1]
    if (at < 0 || !name) throw new Error(`no seed person ${id}`)
    return name
}

async function start(page: Page, locale: string) {
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    if (locale !== 'en') await page.getByTestId('simulator-locale').getByText(locale, { exact: true }).click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId(`tour-start-${tour.id}`).click()
    await expect(page.getByTestId('tour-intro')).toBeVisible()
}

/** The card's panel holds its content without scrolling, and its frame's foot is above the bar. */
async function fits(page: Page, testId: string) {
    const panel = page.getByTestId(`${testId}-panel`)
    const room = await panel.evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight }))
    expect(room.scroll, `${testId}: the panel holds its content without scrolling`).toBeLessThanOrEqual(room.client)
    const frame = await page.getByTestId(`${testId}-frame`).boundingBox()
    const bar = await page.getByTestId('tour-bar').boundingBox()
    expect(frame!.y, `${testId}: its top is in view`).toBeGreaterThanOrEqual(0)
    expect(frame!.y + frame!.height, `${testId}: its foot is above the bar`).toBeLessThanOrEqual(bar!.y)
}

/** The tiles' layout, and on a phone, that the room above the bar holds one more row than the cast has. */
async function laidOut(page: Page, prefix: string, rows: boolean, testId: string) {
    const tiles = page.locator(`[data-testid^="${prefix}"][data-layout]`)
    expect(await tiles.count()).toBe(tour.cast!.length)
    for (const tile of await tiles.all()) await expect(tile).toHaveAttribute('data-layout', rows ? 'row' : 'column')
    if (!rows) return
    // A third person: the frame could grow by one more row (and the grid's gap) and still end above the bar.
    const last = await tiles.last().boundingBox()
    const frame = await page.getByTestId(`${testId}-frame`).boundingBox()
    const bar = await page.getByTestId('tour-bar').boundingBox()
    // The card is centred in the room above the bar, so it grows half up, half down: what it needs is the row's height
    // on the room left above and below it together.
    const roomLeft = bar!.y - (frame!.y + frame!.height) + frame!.y
    expect(roomLeft, `${testId}: room for a third row`).toBeGreaterThanOrEqual(last!.height + 10)
}

/** The relative luminance of a computed `rgb(...)` colour, and the contrast of two (WCAG 2). */
function luminance(colour: string): number {
    const [r, g, b] = (/rgba?\(([^)]+)\)/.exec(colour)?.[1] ?? '0,0,0')
        .split(',')
        .slice(0, 3)
        .map((part) => Number(part.trim()) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (high! + 0.05) / (low! + 0.05)
}

for (const [width, height] of sizes)
    for (const locale of locales)
        test(`at ${width} by ${height} in ${locale}, the opening page and the switch scene fit, name the person once and fade the others readably`, async ({
            page,
        }) => {
            test.setTimeout(120_000)
            await page.setViewportSize({ width, height })
            await start(page, locale)
            const rows = width < 600

            // The opening page: every tile as the scene draws them, with nobody picked and no address.
            await fits(page, 'tour-intro')
            await laidOut(page, 'tour-intro-cast-', rows, 'tour-intro')
            await expect(page.getByTestId('tour-intro-cast')).not.toContainText('@')

            await page.getByTestId('tour-next').click()
            await expect(page.getByTestId('tour-scene-reason')).toHaveAttribute('data-waiting', 'true', {
                timeout: 30_000,
            })
            await fits(page, 'tour-stage-cast')
            await laidOut(page, 'tour-cast-', rows, 'tour-stage-cast')

            // The heading: the showcase's own words, with the name on the tile, once.
            const name = personName(scene.person)
            const heading = appMessage(locale, scene.titleKey!).replace('{name}', name)
            await expect(page.getByTestId('tour-scene-next')).toHaveText(heading)
            expect(heading.split(name).length - 1).toBe(1)
            await expect(page.getByTestId('tour-stage-cast')).not.toContainText('@')

            // The pick: full strength, a solid accent edge. The others: faded, their words still readable.
            const pick = page.getByTestId(`tour-cast-${scene.person}`)
            await expect(pick).toHaveAttribute('data-next', 'true')
            await expect(pick).toHaveCSS('border-top-style', 'solid')
            expect(await pick.getAttribute('data-faded')).toBeNull()
            const others = page.locator('[data-testid^="tour-cast-"][data-faded="true"]')
            expect(await others.count()).toBe(tour.cast!.length - 1)
            const panelBg = await page
                .getByTestId('tour-stage-cast-panel')
                .evaluate((element) => getComputedStyle(element).backgroundColor)
            for (const other of await others.all()) {
                for (const part of ['name', 'role']) {
                    // The colour as seen: its own, blended into the panel by every opacity between it and the panel.
                    const seen = await other.locator(`[data-part="${part}"]`).evaluate((element, ground) => {
                        const rgb = (colour: string) =>
                            (/rgba?\(([^)]+)\)/.exec(colour)?.[1] ?? '0,0,0').split(',').map((n) => Number(n.trim()))
                        let alpha = 1
                        for (let node: Element | null = element; node; node = node.parentElement) {
                            alpha *= Number(getComputedStyle(node).opacity)
                            if (node.getAttribute('data-testid') === 'tour-stage-cast-panel') break
                        }
                        const [text, back] = [rgb(getComputedStyle(element).color), rgb(ground)]
                        const mixed = [0, 1, 2].map((at) => Math.round(text[at]! * alpha + back[at]! * (1 - alpha)))
                        return `rgb(${mixed.join(', ')})`
                    }, panelBg)
                    expect(contrast(seen, panelBg), `a faded ${part} passes 4.5 to 1`).toBeGreaterThanOrEqual(4.5)
                }
            }
        })
