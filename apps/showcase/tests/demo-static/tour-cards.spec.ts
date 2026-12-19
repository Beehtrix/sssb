import { readFileSync } from 'node:fs'
import path from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'
import { tours } from '../../src/app-config/tours'
import { onStep } from '@sssb/kit/testing/e2e'

/**
 * The tour's cards as frames (safeinsights/sssb#677), read back from a real browser. Every card is a frame round one
 * panel, with a label in its top edge: the tour's plain frame ("Guided tour") on the opening page, the switch scene and the
 * guard's prompt, and the striped outside frame, its badge the label, on the email and the actor's card, whose job sits
 * under it in a second, plain frame. At 1440x900, 1280x640 and 390x844, in both languages: each frame's four edges are in
 * view and above the bar, nothing of the card lies outside its frames, the email's body scrolls inside its panel, and an
 * axe pass is clean. The frame tokens take an app's value, and the plain frame is told from a dialog drawn in the app's
 * own surface colours. The unit tests pin the structure and the tokens each part reads (tour-stage.test.tsx,
 * email-card.test.tsx, actor-card.test.tsx); the lengths and the paint here are what a DOM without layout cannot read.
 *
 * The job card (`showJob`) wears the same plain frame as the opening page, through the same `TourDialog`; no tour of the
 * showcase shows one, so its frame is the unit tests' alone.
 */

const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`
const tour = tours.find((candidate) => candidate.id === 'ticket-end-to-end')!
const sizes = [
    [1440, 900],
    [1280, 640],
    [390, 844],
] as const
const locales = ['en', 'es'] as const

/** A string of the kit's Simulator catalog, as the app serves it: the app's own override of the key, else the kit's. */
function kitMessage(locale: string, key: string): string {
    const read = (file: string) =>
        JSON.parse(readFileSync(path.resolve(__dirname, file), 'utf8')) as { simulator?: Record<string, unknown> }
    const value =
        read(`../../messages/${locale}.json`).simulator?.[key] ??
        read(`../../../../packages/kit/src/i18n/messages/${locale}.json`).simulator?.[key]
    if (typeof value !== 'string') throw new Error(`the ${locale} catalogs have no simulator.${key}`)
    return value
}

/** The first step (1-based) that puts up this card: a show action in its script, or a switch scene. */
function stepShowing(what: 'showEmail' | 'showActor' | 'switchTo'): number {
    const index = tour.steps.findIndex((step) =>
        what === 'switchTo' ? step.switchTo !== undefined : step.script?.some((entry) => entry[0] === what),
    )
    expect(index, `the ticket tour has a ${what} step`).toBeGreaterThanOrEqual(0)
    return index + 1
}

async function start(page: Page, locale: string) {
    await page.goto(indexUrl)
    await page.getByTestId('simulator-pill').click()
    if (locale !== 'en') await page.getByTestId('simulator-locale').getByText(locale, { exact: true }).click()
    await page.getByTestId('simulator-tab-tours').click()
    await page.getByTestId('tour-fast').click()
    await page.getByTestId('tour-problems').setChecked(true)
    await page.getByTestId(`tour-start-${tour.id}`).click()
    await expect(page.getByTestId('tour-intro')).toBeVisible()
}

/**
 * From the opening page, press Next until the tour is on `step`, each step before it clean, as a viewer's run would leave
 * it. Below 720 px the steps are not checked for misses: step 2's light misses there as covered (safeinsights/sssb#747),
 * and this spec is about the cards.
 */
async function walkTo(page: Page, step: number) {
    if (await page.getByTestId('tour-intro').isVisible()) {
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-intro')).toHaveCount(0)
    }
    if ((page.viewportSize()?.width ?? 1280) >= 720) {
        const at = Number(await page.getByTestId('tour-progress').getAttribute('data-step'))
        for (let next = at; next < step; next += 1) {
            await onStep(page, next)
            await page.getByTestId('tour-next').click()
        }
        await onStep(page, step)
        return
    }
    for (;;) {
        const at = Number(await page.getByTestId('tour-progress').getAttribute('data-step'))
        if (at >= step) break
        await expect(page.getByTestId('tour-replay-veil')).toHaveCount(0, { timeout: 60_000 })
        await page.getByTestId('tour-next').click()
        await expect(page.getByTestId('tour-progress')).toHaveAttribute('data-step', String(at + 1), {
            timeout: 60_000,
        })
    }
}

/**
 * The card's frames as a browser lays them out, and every part of the card that lies outside them: each element's box,
 * cut to what its scrolling ancestors show, must sit inside one of the card's frames.
 */
async function frameLayout(page: Page, testId: string) {
    return page.getByTestId(testId).evaluate((card) => {
        // A frame is a child of the card itself; a part named "...-frame" deeper in it is not one.
        const frames = [...card.children].filter(
            (child): child is HTMLElement =>
                child instanceof HTMLElement && /-frame$/.test(child.getAttribute('data-testid') ?? ''),
        )
        const boxes = frames.map((frame) => frame.getBoundingClientRect())
        const outside: string[] = []
        for (const element of card.querySelectorAll<HTMLElement>('*')) {
            let { left, top, right, bottom } = element.getBoundingClientRect()
            if (right - left < 1 || bottom - top < 1) continue
            for (let node = element.parentElement; node && node !== card; node = node.parentElement) {
                const style = getComputedStyle(node)
                if (style.overflowY === 'visible' && style.overflowX === 'visible') continue
                const clip = node.getBoundingClientRect()
                left = Math.max(left, clip.left)
                top = Math.max(top, clip.top)
                right = Math.min(right, clip.right)
                bottom = Math.min(bottom, clip.bottom)
            }
            if (right - left < 1 || bottom - top < 1) continue
            const inside = boxes.some(
                (box) =>
                    left >= box.left - 1 && top >= box.top - 1 && right <= box.right + 1 && bottom <= box.bottom + 1,
            )
            if (!inside) outside.push(`${element.tagName.toLowerCase()}[${element.getAttribute('data-testid') ?? ''}]`)
        }
        const frameScrolls = frames.some((frame) => ['auto', 'scroll'].includes(getComputedStyle(frame).overflowY))
        return {
            frames: boxes.map(({ left, top, right, bottom }) => ({ left, top, right, bottom })),
            outside,
            frameScrolls,
        }
    })
}

/** An axe pass over the card and the bar, while the card is up. */
async function axeIsClean(page: Page, testId: string) {
    const { violations } = await new AxeBuilder({ page })
        .include(`[data-testid="${testId}-backdrop"]`)
        .include('[data-testid="tour-bar"]')
        .analyze()
    expect(
        violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(', ')}`),
        `axe with ${testId} up`,
    ).toEqual([])
}

/**
 * The card is a frame of the kind it should be, labelled as it should be and named by its label and heading, with its
 * four edges in view above the bar, nothing outside it, no frame that scrolls, and a clean axe pass.
 */
async function framed(page: Page, testId: string, kind: 'plain' | 'outside', locale: string) {
    const card = page.getByTestId(testId)
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-frame', kind)
    const label =
        kind === 'outside' ? card.getByTestId('tour-outside-badge') : card.getByTestId(`${testId}-frame-label`)
    await expect(label).toHaveText(kitMessage(locale, kind === 'outside' ? 'tourOutsideBadge' : 'tourFrameLabel'))
    const names = ((await card.getAttribute('aria-labelledby')) ?? '').split(' ')
    expect(names, `${testId} is named by its label and its heading`).toHaveLength(2)
    expect(names[0], `${testId} is named by its label first`).toBe(await label.getAttribute('id'))

    const { width, height } = page.viewportSize()!
    const bar = await page.getByTestId('tour-bar').boundingBox()
    const floor = bar ? bar.y : height
    const layout = await frameLayout(page, testId)
    expect(layout.frames.length, `${testId} has a frame`).toBeGreaterThan(0)
    for (const frame of layout.frames) {
        expect(frame.left, `${testId}: the frame's left edge is in view`).toBeGreaterThanOrEqual(0)
        expect(frame.top, `${testId}: its top edge is in view`).toBeGreaterThanOrEqual(0)
        expect(frame.right, `${testId}: its right edge is in view`).toBeLessThanOrEqual(width)
        expect(frame.bottom, `${testId}: its foot is above the bar`).toBeLessThanOrEqual(floor)
    }
    expect(layout.outside, `${testId}: nothing of the card lies outside its frames`).toEqual([])
    expect(layout.frameScrolls, `${testId}: no frame scrolls`).toBe(false)
    await axeIsClean(page, testId)
}

for (const [width, height] of sizes)
    for (const locale of locales)
        test(`at ${width} by ${height} in ${locale}, every card is a frame in view above the bar, with nothing outside it`, async ({
            page,
        }) => {
            test.setTimeout(240_000)
            await page.setViewportSize({ width, height })
            await start(page, locale)

            // The opening page, and the guard's prompt over it: the tour's own plain frame.
            await framed(page, 'tour-intro', 'plain', locale)
            await page.getByTestId('tour-intro-backdrop').click({ position: { x: 4, y: 4 } })
            await framed(page, 'tour-guard', 'plain', locale)
            await page.getByTestId('tour-guard-continue').click()
            await expect(page.getByTestId('tour-guard')).toHaveCount(0)

            await walkTo(page, stepShowing('switchTo'))
            await framed(page, 'tour-stage-cast', 'plain', locale)

            // The email: the outside frame is the card, and its body scrolls inside the panel, never the frame.
            await walkTo(page, stepShowing('showEmail'))
            await framed(page, 'tour-stage-email', 'outside', locale)
            const panel = page.getByTestId('tour-stage-email-panel')
            await expect(panel.getByTestId('tour-stage-email-body')).toBeVisible()
            await expect(panel).toHaveCSS('overflow-y', 'auto')
            const frameBefore = await page.getByTestId('tour-outside-frame').boundingBox()
            await panel.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
            expect(
                await page.getByTestId('tour-outside-frame').boundingBox(),
                'the frame stays where it is as the panel scrolls',
            ).toEqual(frameBefore)

            // The actor: the outside frame round its log, the job in a second, plain frame under it.
            await walkTo(page, stepShowing('showActor'))
            await framed(page, 'tour-stage-actor', 'outside', locale)
            await expect(page.getByTestId('tour-outside-frame').getByTestId('tour-stage-actor-log')).toBeVisible()
            await expect(page.getByTestId('tour-stage-actor-job-frame').getByTestId('tour-stage-job')).toBeVisible()
            await expect(page.getByTestId('tour-outside-frame').getByTestId('tour-stage-job')).toHaveCount(0)
        })

test('the email card says who it is from and to, in a wider card whose body fills the panel', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await start(page, 'en')
    await walkTo(page, stepShowing('showEmail'))

    const card = page.getByTestId('tour-stage-email')
    await expect(card).toBeVisible()
    await expect(card.locator('button')).toHaveCount(0)
    // From is the host's `mailFrom` (the product's name and the demo's address) and To is the person, each as
    // `Name <address>`; the Sent time and the simulated banner are on unless an action drops them.
    await expect(card).toContainText(/<support@[^>]+>/)
    const to = card.getByText(/^To$/i).locator('xpath=following-sibling::p')
    await expect(to).toHaveText(/^[^<]*\S[^<]*<[^>@\s]+@[^>\s]+>$/)
    await expect(page.getByTestId('tour-stage-email-banner')).toBeVisible()
    await expect(page.getByTestId('tour-outside-place')).toHaveText(kitMessage('en', 'tourOutsidePlaceEmail'))
    await expect(page.getByTestId('tour-outside-played-by')).toBeVisible()

    // The card is wider than the 560 px of the others, and at 1440 by 900 the body takes the room the panel has: it
    // reaches to the panel's foot, the panel holds it without scrolling, and so the panel is no Tab stop.
    const box = await card.boundingBox()
    expect(box?.width ?? 0).toBeGreaterThan(560)
    const body = await page.getByTestId('tour-stage-email-body').boundingBox()
    expect(body?.height ?? 0).toBeGreaterThan(280)
    const panel = page.getByTestId('tour-stage-email-panel')
    const fits = await panel.evaluate((element) => ({
        scroll: element.scrollHeight,
        client: element.clientHeight,
        foot: element.getBoundingClientRect().bottom,
    }))
    expect(fits.scroll, 'the panel holds the email without scrolling').toBeLessThanOrEqual(fits.client)
    expect(fits.foot - (body!.y + body!.height), 'the body reaches the foot of the panel').toBeLessThanOrEqual(24)
    await expect(panel).not.toHaveAttribute('tabindex', '0')
    await expect(page.getByTestId('tour-next')).toBeFocused()
})

test('an app restyles the frames with the frame and outside tokens alone', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await start(page, 'en')
    await page.addStyleTag({
        content: [
            ':root {',
            '  --sssb-tour-frame-bg: rgb(1, 2, 3);',
            '  --sssb-tour-frame-label-fg: rgb(4, 5, 6);',
            '  --sssb-tour-outside-frame-bg: rgb(7, 8, 9);',
            '  --sssb-tour-outside-badge-bg: rgb(10, 11, 12);',
            '  --sssb-tour-outside-badge-fg: rgb(13, 14, 15);',
            '}',
        ].join('\n'),
    })
    const plain = await page.evaluate(() => ({
        frame: getComputedStyle(document.querySelector('[data-testid="tour-intro-frame"]')!).backgroundColor,
        label: getComputedStyle(document.querySelector('[data-testid="tour-intro-frame-label"]')!).color,
    }))
    expect(plain).toEqual({ frame: 'rgb(1, 2, 3)', label: 'rgb(4, 5, 6)' })

    await walkTo(page, stepShowing('showEmail'))
    await expect(page.getByTestId('tour-outside-frame')).toBeVisible()
    const outside = await page.evaluate(() => {
        const frame = getComputedStyle(document.querySelector('[data-testid="tour-outside-frame"]')!)
        const badge = getComputedStyle(document.querySelector('[data-testid="tour-outside-badge"]')!)
        return {
            frame: frame.backgroundColor,
            image: frame.backgroundImage,
            badgeBg: badge.backgroundColor,
            badgeFg: badge.color,
        }
    })
    // The app's value replaces the stripes outright: one token, one background.
    expect(outside).toEqual({
        frame: 'rgb(7, 8, 9)',
        image: 'none',
        badgeBg: 'rgb(10, 11, 12)',
        badgeFg: 'rgb(13, 14, 15)',
    })
})

test("the plain frame is told from a dialog in the app's own surface colours", async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await start(page, 'en')
    // The reproduction of safeinsights/sssb#677: the app gives the cards its own surface and text.
    await page.addStyleTag({ content: ':root { --sssb-tour-dialog-bg: #ffffff; --sssb-tour-dialog-fg: #1a1b1e; }' })
    const paint = await page.evaluate(() => {
        const style = (testId: string) => getComputedStyle(document.querySelector(`[data-testid="${testId}"]`)!)
        return {
            panel: style('tour-intro-panel').backgroundColor,
            frame: style('tour-intro-frame').backgroundColor,
        }
    })
    // The panel is the app's surface, as its own dialog would be; the frame round it is not, and says whose card it is.
    expect(paint.panel).toBe('rgb(255, 255, 255)')
    expect(paint.frame).not.toBe(paint.panel)
    await expect(page.getByTestId('tour-intro-frame-label')).toBeVisible()
    await expect(page.getByTestId('tour-intro-frame-label')).toHaveText(kitMessage('en', 'tourFrameLabel'))
})

// A small phone, where the email's panel is taller than the room above the bar even with the body at its 160 px floor
// (at 390 by 844, in English, the body shrinks to fit, and the panel holds it).
for (const [width, height] of [[360, 640]] as const) {
    test(`a panel that scrolls (${width} by ${height}) is a Tab stop, and the keyboard scrolls it`, async ({
        page,
    }) => {
        test.setTimeout(180_000)
        await page.setViewportSize({ width, height })
        await start(page, 'en')
        await walkTo(page, stepShowing('showEmail'))
        const panel = page.getByTestId('tour-stage-email-panel')
        await expect(panel).toBeVisible()
        const scrolls = await panel.evaluate((element) => element.scrollHeight > element.clientHeight)
        expect(scrolls, 'the panel is taller than the screen leaves room for').toBe(true)
        // A stage card is no modal (safeinsights/sssb#664): the focus is on the bar's Next, and Tab goes round the bar
        // and the card's scroll region, its panel, which then scrolls with the keyboard.
        await expect(page.getByTestId('tour-next')).toBeFocused()
        await expect(panel).toHaveAttribute('tabindex', '0')
        for (let press = 0; press < 12; press += 1) {
            if (await panel.evaluate((element) => element === document.activeElement)) break
            await page.keyboard.press('Tab')
        }
        await expect(panel).toBeFocused()
        await page.keyboard.press('End')
        await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    })
}

/**
 * A body taller and wider than the card (safeinsights/sssb#761): a 900 px layout four screens tall, in place of the email
 * the world sent. It goes in behind the card's own policy and size report, which the frame's document keeps, as a longer
 * email from an app's own template would arrive. Its first and last words must both come into view in the panel, the
 * last by the panel's own scroll, and nothing of the layout may lie past the panel's sides.
 */
test('a tall, wide email is read to its end at 390 by 844, with nothing cut off at the sides', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 390, height: 844 })
    await start(page, 'en')
    await walkTo(page, stepShowing('showEmail'))
    const panel = page.getByTestId('tour-stage-email-panel')
    const body = panel.getByTestId('tour-stage-email-body')
    await expect(body).toBeVisible()

    const tallWide = [
        '<!DOCTYPE html><html><body style="margin:0">',
        '<table style="width:900px;border-collapse:collapse"><tr>',
        '<td id="first" style="height:40px">First words</td>',
        '<td id="far" style="width:120px;text-align:right">Far side</td></tr>',
        '<tr><td colspan="2" style="height:3200px">A long body</td></tr>',
        '<tr><td colspan="2" id="last" style="height:40px">Last words</td></tr></table>',
        '</body></html>',
    ].join('')
    await body.evaluate((frame, html) => {
        const document = frame.getAttribute('srcdoc') ?? ''
        // Keep what leads the card's frame: its policy and its size report (the script that carries the nonce). A frame
        // without them (the card before safeinsights/sssb#761) takes the email as it is.
        const at = document.indexOf('<meta http-equiv="Content-Security-Policy"')
        const end = document.indexOf('</script>')
        const lead = at >= 0 && end > at ? document.slice(at, end + '</script>'.length) : ''
        frame.setAttribute('srcdoc', `<!DOCTYPE html>${lead}${html.replace('<!DOCTYPE html>', '')}`)
    }, tallWide)

    const inner = page.frameLocator('[data-testid="tour-stage-email-body"]')
    await expect(inner.locator('#last')).toHaveText('Last words')
    // The box grows to the whole body, scaled to the panel's width: far taller than the panel's room.
    await expect.poll(async () => (await body.boundingBox())?.height ?? 0).toBeGreaterThan(1_000)

    const panelBox = (await panel.boundingBox())!
    const inside = async (selector: string) => {
        const box = (await inner.locator(selector).boundingBox())!
        return (
            box.x >= panelBox.x - 1 &&
            box.x + box.width <= panelBox.x + panelBox.width + 1 &&
            box.y >= panelBox.y - 1 &&
            box.y + box.height <= panelBox.y + panelBox.height + 1
        )
    }
    expect(await inside('#first'), 'the first words are in view').toBe(true)
    expect(await inside('#far'), 'the right-hand column is in view, not cut off at the side').toBe(true)
    await panel.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
    await expect.poll(() => inside('#last'), { message: "the panel's scroll reaches the last words" }).toBe(true)
    expect(
        await panel.evaluate((element) => element.scrollWidth <= element.clientWidth),
        'the panel does not scroll sideways',
    ).toBe(true)
})

/**
 * A body that overflows its frame at every width (`width: 100%` and a padding, a common email pattern) widens the frame
 * once and settles there (safeinsights/sssb#761), rather than widening it for ever until the email is a speck.
 */
test('a body that overflows at every width widens the frame once, then holds', async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 390, height: 844 })
    await start(page, 'en')
    await walkTo(page, stepShowing('showEmail'))
    const body = page.getByTestId('tour-stage-email-panel').getByTestId('tour-stage-email-body')
    await expect(body).toBeVisible()
    const fluid =
        '<!DOCTYPE html><html><body style="margin:0"><div id="wide" style="width:100%;padding:0 20px">Always a little wider</div></body></html>'
    await body.evaluate((frame, html) => {
        const document = frame.getAttribute('srcdoc') ?? ''
        // Keep the card's policy and size report (the script that carries the nonce), which lead the frame's document.
        const lead = document.slice(document.indexOf('<meta'), document.indexOf('</script>') + '</script>'.length)
        frame.setAttribute('srcdoc', `<!DOCTYPE html>${lead}${html.replace('<!DOCTYPE html>', '')}`)
    }, fluid)
    await expect(page.frameLocator('[data-testid="tour-stage-email-body"]').locator('#wide')).toBeVisible()
    const width = () => body.evaluate((frame) => (frame as HTMLIFrameElement).offsetWidth)
    await page.waitForTimeout(500)
    const settled = await width()
    await page.waitForTimeout(2_000)
    expect(await width(), 'the frame keeps the width it widened to').toBe(settled)
    expect(settled, 'one widening, not many').toBeLessThan(800)
})

/**
 * The email's own script runs nowhere in the frame (safeinsights/sssb#761), though the frame runs the card's: not inline,
 * not from an attribute, not in a frame or an object it nests. Each would report a body 5,000 px wide, with the card's
 * nonce written into it here so a report that ran would be taken, and the card would widen its frame to it for good (it
 * widens once per email); the frame stays as wide as the panel.
 */
test("the email's own scripts (inline, in an attribute, in a frame or an object it nests) do not run in its frame", async ({
    page,
}) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 900 })
    await start(page, 'en')
    await walkTo(page, stepShowing('showEmail'))
    const body = page.getByTestId('tour-stage-email-panel').getByTestId('tour-stage-email-body')
    await expect(body).toBeVisible()
    await body.evaluate((frame) => {
        const document = frame.getAttribute('srcdoc') ?? ''
        const nonce = /nonce="([0-9a-f]+)"/.exec(document)?.[1] ?? ''
        const forge = `parent.postMessage({ sssbTourEmailSize: { nonce: '${nonce}', width: 5000, client: 10, height: 100 } }, '*')`
        const lead = document.slice(document.indexOf('<meta'), document.indexOf('</script>') + '</script>'.length)
        const email = [
            '<p id="said">A short email</p>',
            `<script>${forge}</script>`,
            `<img src="data:," onerror="${forge.replace(/"/g, '&quot;')}">`,
            `<iframe srcdoc="<script>${forge.replace('parent.', 'top.').replace(/"/g, '&quot;')}</script>"></iframe>`,
            `<object data="data:text/html,<script>${encodeURIComponent(forge.replace('parent.', 'top.'))}</script>"></object>`,
        ].join('')
        frame.setAttribute('srcdoc', `<!DOCTYPE html>${lead}<html><body>${email}</body></html>`)
    })
    await expect(page.frameLocator('[data-testid="tour-stage-email-body"]').locator('#said')).toBeVisible()
    await page.waitForTimeout(1_500)
    const width = await body.evaluate((frame) => (frame as HTMLIFrameElement).offsetWidth)
    expect(width, 'no report of the email’s own was taken').toBeLessThan(2_000)
})
