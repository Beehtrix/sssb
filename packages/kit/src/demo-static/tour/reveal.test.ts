import { afterEach, describe, expect, it, vi } from 'vitest'
import { setDriverSpeed, tourPace } from './pace'
import {
    bottomInset,
    coveredMiss,
    freeBand,
    holeFoot,
    inBand,
    isRevealed,
    pointUnderBar,
    reveal,
    topInset,
} from './reveal'

/**
 * The free band and the one move (safeinsights/sssb#618, #634), against stubbed rects: happy-dom has no layout, so each
 * element here says where it is.
 */

function rectOf(top: number, height: number, left = 100, width = 300): DOMRect {
    return {
        top,
        bottom: top + height,
        left,
        right: left + width,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
    } as DOMRect
}

/** An element at a stubbed place: `where()` is read on every call, so a test can move it. */
function placed(where: () => DOMRect, attrs: Record<string, string> = {}): HTMLElement {
    const el = document.createElement('div')
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
    el.getBoundingClientRect = where
    document.body.append(el)
    return el
}

const viewport = () => window.innerHeight

function withBar(height = 76): HTMLElement {
    return placed(() => rectOf(viewport() - height, height, 0, window.innerWidth), { 'data-testid': 'tour-bar' })
}

const originalElementsFromPoint = document.elementsFromPoint

afterEach(() => {
    setDriverSpeed(1)
    document.body.replaceChildren()
    document.documentElement.style.removeProperty('scroll-padding-top')
    document.documentElement.style.removeProperty('scroll-padding-bottom')
    document.elementsFromPoint = originalElementsFromPoint
})

describe('inBand', () => {
    const band = { top: 60, bottom: 700 }

    it('holds a target that fits when all of it is inside, and not when any of it is out', () => {
        expect(inBand({ top: 60, bottom: 200 }, band)).toBe(true)
        expect(inBand({ top: 500, bottom: 700 }, band)).toBe(true)
        expect(inBand({ top: 40, bottom: 200 }, band)).toBe(false) // under the header
        expect(inBand({ top: 600, bottom: 720 }, band)).toBe(false) // under the bar
    })

    it('holds a taller target when its top is in the band and it fills half of it', () => {
        expect(inBand({ top: 80, bottom: 1500 }, band)).toBe(true)
        expect(inBand({ top: 380, bottom: 1500 }, band)).toBe(true) // exactly half
        expect(inBand({ top: 500, bottom: 1500 }, band)).toBe(false) // under half shows
        expect(inBand({ top: 20, bottom: 1500 }, band)).toBe(false) // its top is behind the header
    })
})

describe('the free band', () => {
    it('runs from the top of the viewport to the top of the tour bar', () => {
        withBar(76)
        const target = placed(() => rectOf(300, 40))
        expect(freeBand(target)).toEqual({ top: 0, bottom: viewport() - 76 })
    })

    it('starts below a fixed header over the target, and ignores the tour’s own layers', () => {
        const header = placed(() => rectOf(0, 64, 0, window.innerWidth))
        header.style.position = 'fixed'
        // The shield covers the whole viewport and is fixed: it must never count as a header.
        const shield = placed(() => rectOf(0, viewport(), 0, window.innerWidth), { 'data-testid': 'tour-shield' })
        shield.style.position = 'fixed'
        const target = placed(() => rectOf(300, 40))
        document.elementsFromPoint = () => [shield, header, document.body]
        expect(topInset(target)).toBe(64)
    })

    it('does not count a header the target sits in, or a side panel the height of the viewport', () => {
        const header = placed(() => rectOf(0, 64, 0, window.innerWidth))
        header.style.position = 'sticky'
        const inHeader = document.createElement('button')
        inHeader.getBoundingClientRect = () => rectOf(10, 40)
        header.append(inHeader)
        const panel = placed(() => rectOf(0, viewport(), 700, 300))
        panel.style.position = 'sticky'
        document.elementsFromPoint = () => [inHeader, header, panel, document.body]
        expect(topInset(inHeader)).toBe(0)
    })

    it("uses the root's scroll-padding-top when an app sets one", () => {
        document.documentElement.style.setProperty('scroll-padding-top', '90px')
        const target = placed(() => rectOf(300, 40))
        document.elementsFromPoint = () => [document.body]
        expect(topInset(target)).toBe(90)
    })
})

describe('reveal', () => {
    it('does not scroll a target already in the band', async () => {
        withBar()
        const target = placed(() => rectOf(200, 40))
        const scroll = vi.fn()
        target.scrollIntoView = scroll
        expect(isRevealed(target)).toBe(true)
        expect(await reveal(target)).toEqual({ scrolled: false, coveredBy: null })
        expect(scroll).not.toHaveBeenCalled()
    })

    it('makes one move for a target out of the band: nearest when it fits, clear of the bar, margins put back', async () => {
        withBar(76)
        let top = 900
        const target = placed(() => rectOf(top, 40))
        target.style.scrollMarginTop = '3px'
        const calls: Array<{ options: ScrollIntoViewOptions; marginBottom: string }> = []
        target.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            calls.push({ options, marginBottom: target.style.scrollMarginBottom })
            top = 400
        }) as typeof target.scrollIntoView
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        expect(calls).toHaveLength(1)
        expect(calls[0]!.options.block).toBe('nearest')
        // The bar's height and a little air, while the move is made.
        expect(calls[0]!.marginBottom).toBe(`${76 + 8}px`)
        expect(target.style.scrollMarginTop).toBe('3px')
        expect(target.style.scrollMarginBottom).toBe('')
    })

    it('aligns a target taller than the band to its start', async () => {
        withBar()
        let top = -400
        const target = placed(() => rectOf(top, 2000))
        let block: ScrollLogicalPosition | undefined
        target.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            block = options.block
            top = 8
        }) as typeof target.scrollIntoView
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        expect(block).toBe('start')
    })

    it('answers under the bar for a target stuck to the foot of the viewport', async () => {
        withBar(76)
        // A sticky footer: no scroll moves it.
        const target = placed(() => rectOf(viewport() - 40, 40))
        target.scrollIntoView = vi.fn()
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: 'bar' })
    })

    it('does not count a list whose last rows the bar covers, when most of it shows', async () => {
        withBar(76)
        // A list in a panel that cannot scroll further: its foot is under the bar, three quarters of it shows.
        const list = placed(() => rectOf(viewport() - 76 - 300, 400))
        list.scrollIntoView = vi.fn()
        expect(await reveal(list)).toEqual({ scrolled: true, coveredBy: null })
    })

    it('says whether a point is under the bar, and keeps a reveal clear of the strip above it while it shows', () => {
        const bar = withBar(76)
        expect(pointUnderBar(200, viewport() - 10)).toBe(true)
        expect(pointUnderBar(200, viewport() - 100)).toBe(false)
        const strip = document.createElement('div')
        strip.setAttribute('data-testid', 'tour-strip')
        strip.getBoundingClientRect = () => rectOf(viewport() - 76 - 40, 40, 0, window.innerWidth)
        bar.append(strip)
        // The strip comes and goes with the step: a press behind it is still made...
        expect(pointUnderBar(200, viewport() - 100)).toBe(false)
        // ...but a target behind it is not in view, so a reveal moves it clear.
        expect(isRevealed(placed(() => rectOf(viewport() - 100, 20)))).toBe(false)
        expect(freeBand(placed(() => rectOf(100, 20))).bottom).toBe(viewport() - 116)
    })

    it("never scrolls the tour's own controls, nor counts them under the bar", async () => {
        const bar = withBar(76)
        const button = document.createElement('button')
        button.getBoundingClientRect = () => rectOf(viewport() - 50, 30)
        bar.append(button)
        const scroll = vi.fn()
        button.scrollIntoView = scroll
        expect(isRevealed(button)).toBe(true)
        expect(await reveal(button)).toEqual({ scrolled: false, coveredBy: null })
        expect(scroll).not.toHaveBeenCalled()
    })

    it('scrolls a target its scroll box has scrolled out of sight, though it is inside the viewport', async () => {
        withBar(76)
        // A list scrolled up under its box's top edge (the Simulator panel's header sits above the box).
        const box = placed(() => rectOf(150, 400, 900, 300))
        box.style.overflowY = 'auto'
        let top = 100
        const row = document.createElement('div')
        row.getBoundingClientRect = () => rectOf(top, 40, 900, 300)
        box.append(row)
        const scroll = vi.fn(() => {
            top = 160
        })
        row.scrollIntoView = scroll as unknown as typeof row.scrollIntoView
        expect(isRevealed(row)).toBe(false)
        expect(await reveal(row)).toEqual({ scrolled: true, coveredBy: null })
        expect(scroll).toHaveBeenCalledTimes(1)
    })

    it('sizes the move by the header and the bar, not by a clipping ancestor that scrolls with the target', async () => {
        withBar(76)
        // A card that clips its overflow, its top near the foot of the viewport, and a list inside it below the fold.
        const barTop = viewport() - 76
        const listTop = barTop - 40 // all but 40px of it below the bar
        let shift = 0
        const card = placed(() => rectOf(listTop - 95 - shift, 900))
        // The longhand: happy-dom computes no `overflow-y` from the `overflow` shorthand, which would clip nothing.
        card.style.overflowY = 'hidden'
        const list = document.createElement('div')
        list.getBoundingClientRect = () => rectOf(listTop - shift, 490)
        card.append(list)
        const calls: Array<{ block: ScrollLogicalPosition | undefined; marginTop: string }> = []
        list.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            calls.push({ block: options.block, marginTop: list.style.scrollMarginTop })
            shift = listTop + 490 - (barTop - 8) // nearest: its bottom just above the bar
        }) as typeof list.scrollIntoView
        expect(await reveal(list)).toEqual({ scrolled: true, coveredBy: null })
        // It fits the band between the top of the viewport and the bar: nearest, with no margin for the card's top.
        expect(calls).toEqual([{ block: 'nearest', marginTop: '8px' }])
    })

    it("scrolls a tour dialog's content within its card only: no margins, no band, never under the bar", async () => {
        withBar(76)
        const card = placed(() => rectOf(16, viewport() - 32), { 'data-tour-control': '' })
        card.style.overflowY = 'auto'
        let top = viewport() - 10 // a tile the card has scrolled below its foot, behind the bar
        const tile = document.createElement('div')
        tile.getBoundingClientRect = () => rectOf(top, 40)
        card.append(tile)
        const calls: Array<{ block: ScrollLogicalPosition | undefined; margin: string }> = []
        tile.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            calls.push({ block: options.block, margin: tile.style.scrollMarginBottom })
            top = viewport() - 100
        }) as typeof tile.scrollIntoView
        expect(await reveal(tile)).toEqual({ scrolled: true, coveredBy: null })
        expect(calls).toEqual([{ block: 'nearest', margin: '' }])
        // In its card, it is in view, though the bar is over it: the card is the tour's.
        expect(isRevealed(tile)).toBe(true)
    })

    it('does not count a fixed target as clipped, nor an axis its ancestor leaves visible', () => {
        const box = placed(() => rectOf(100, 100, 0, 300))
        box.style.overflowY = 'hidden'
        const fixed = document.createElement('div')
        fixed.style.position = 'fixed'
        fixed.getBoundingClientRect = () => rectOf(400, 40)
        box.append(fixed)
        expect(isRevealed(fixed)).toBe(true)
        // Inside a fixed box (a drawer) inside that clipping box: the drawer is clipped by the viewport alone.
        const drawer = document.createElement('div')
        drawer.style.position = 'fixed'
        drawer.style.overflowY = 'auto'
        drawer.getBoundingClientRect = () => rectOf(300, 400)
        box.append(drawer)
        const item = document.createElement('div')
        item.getBoundingClientRect = () => rectOf(400, 40)
        drawer.append(item)
        expect(isRevealed(item)).toBe(true)
        const row = placed(() => rectOf(100, 100, 0, 600))
        row.style.overflowX = 'clip'
        const below = document.createElement('div')
        below.getBoundingClientRect = () => rectOf(300, 40, 100, 200) // under the row's box, inside its width
        row.append(below)
        expect(isRevealed(below)).toBe(true)
    })

    it('waits for a sideways scroll to come to rest', async () => {
        setDriverSpeed(1)
        withBar(76)
        const box = placed(() => rectOf(100, 300, 0, 400))
        box.style.overflowX = 'auto'
        let left = 600
        let since = 0
        const cell = document.createElement('div')
        // A smooth sideways scroll, top unchanged, landing 700 ms after it starts: still moving well after the 150 ms a
        // smooth scroll is given to start.
        cell.getBoundingClientRect = () => {
            if (since) left = Math.max(250, 600 - (Date.now() - since) / 2)
            return rectOf(150, 40, left, 100)
        }
        box.append(cell)
        cell.scrollIntoView = (() => {
            since = Date.now()
        }) as typeof cell.scrollIntoView
        // Frames at a screen's pace: happy-dom runs them back to back, where a moving target looks still between two.
        const raf = window.requestAnimationFrame
        window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
            setTimeout(() => callback(performance.now()), 16)) as unknown as typeof window.requestAnimationFrame
        try {
            await reveal(cell)
        } finally {
            window.requestAnimationFrame = raf
        }
        expect(left).toBe(250)
    })

    it('jumps to the end of a smooth scroll when hurried mid-way', async () => {
        setDriverSpeed(1)
        withBar(76)
        let top = 1200
        let hurried = false
        let creeping = false
        // A smooth scroll that creeps on every frame, so it would not come to rest before the 1.2 s cap.
        const target = placed(() => {
            if (creeping) top -= 1
            return rectOf(top, 40)
        })
        const behaviors: Array<ScrollBehavior | undefined> = []
        target.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            behaviors.push(options.behavior)
            if (options.behavior === 'auto') {
                creeping = false
                top = 400
            } else {
                creeping = true
                setTimeout(() => (hurried = true), 30) // Next pressed while it creeps
            }
        }) as typeof target.scrollIntoView
        const started = Date.now()
        expect(await reveal(target, { instant: () => hurried })).toEqual({
            scrolled: true,

            coveredBy: null,
        })
        expect(behaviors).toEqual(['smooth', 'auto'])
        expect(Date.now() - started).toBeLessThan(1_000)
    })

    it('jumps to the end of a smooth scroll still under way when its wait runs out, and judges it there', async () => {
        setDriverSpeed(1)
        withBar(76)
        let top = 1200
        let creeping = false
        // A long smooth scroll on a slow machine: it creeps on every frame, and is nowhere near its end at the cap.
        const target = placed(() => {
            if (creeping) top -= 1
            return rectOf(top, 40)
        })
        const behaviors: Array<ScrollBehavior | undefined> = []
        target.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            behaviors.push(options.behavior)
            if (options.behavior === 'auto') {
                creeping = false
                top = 400
            } else creeping = true
        }) as typeof target.scrollIntoView
        // Where the scroll was going is in view: judged there, nothing covers it.
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        expect(behaviors).toEqual(['smooth', 'auto'])
    }, 10_000)

    it('scrolls a target off to the side of its scroll box', () => {
        const box = placed(() => rectOf(100, 300, 0, 400))
        box.style.overflowX = 'auto'
        const cell = document.createElement('div')
        cell.getBoundingClientRect = () => rectOf(150, 40, 500, 100)
        box.append(cell)
        expect(isRevealed(cell)).toBe(false)
    })

    it('waits for a smooth scroll that is slow to start before measuring where it ended', async () => {
        withBar(76)
        let top = 900
        const target = placed(() => rectOf(top, 40))
        target.scrollIntoView = (() => {
            // The page shows no movement for a few frames, then lands.
            setTimeout(() => {
                top = 400
            }, 80)
        }) as typeof target.scrollIntoView
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
    })

    /**
     * A smooth scroll on a loaded machine (safeinsights/sssb#734): nothing moves for `startMs` after the call, then it
     * glides from below the fold to its end over 400 ms. Answers the target and the behaviours asked for.
     */
    function lateSmoothScroll(startMs: number) {
        withBar(76)
        const from = 1200
        const to = 400
        let calledAt = 0
        let jumped = false
        const target = placed(() => {
            if (jumped) return rectOf(to, 40)
            const since = calledAt ? Date.now() - calledAt - startMs : -1
            return rectOf(since < 0 ? from : Math.max(to, from - ((from - to) * since) / 400), 40)
        })
        const behaviors: Array<ScrollBehavior | undefined> = []
        target.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            behaviors.push(options.behavior)
            if (options.behavior === 'auto') jumped = true
            else calledAt = Date.now()
        }) as typeof target.scrollIntoView
        return { target, behaviors }
    }

    /** Frames at a screen's pace: happy-dom runs them back to back, where a moving target looks still between two. */
    async function atScreenPace<T>(run: () => Promise<T>): Promise<T> {
        const raf = window.requestAnimationFrame
        window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
            setTimeout(() => callback(performance.now()), 16)) as unknown as typeof window.requestAnimationFrame
        try {
            return await run()
        } finally {
            window.requestAnimationFrame = raf
        }
    }

    it('waits for a smooth scroll that starts 300 ms late, and judges it where it ends', async () => {
        setDriverSpeed(1)
        const { target, behaviors } = lateSmoothScroll(300)
        expect(await atScreenPace(() => reveal(target))).toEqual({ scrolled: true, coveredBy: null })
        // It moved by itself: no jump was needed.
        expect(behaviors).toEqual(['smooth'])
        expect(target.getBoundingClientRect().top).toBe(400)
    })

    it('judges a smooth scroll that starts 600 ms late where it ends, whether it waited or jumped', async () => {
        setDriverSpeed(1)
        const { target } = lateSmoothScroll(600)
        expect(await atScreenPace(() => reveal(target))).toEqual({ scrolled: true, coveredBy: null })
        expect(target.getBoundingClientRect().top).toBe(400)
    })

    it('jumps when a smooth scroll shows no movement by its start bound, and judges it where the jump lands', async () => {
        setDriverSpeed(1)
        // Later than the bound: the reveal does not wait for it, and does not take the still frames before it for rest.
        const { target, behaviors } = lateSmoothScroll(5_000)
        const started = Date.now()
        expect(await atScreenPace(() => reveal(target))).toEqual({ scrolled: true, coveredBy: null })
        expect(behaviors).toEqual(['smooth', 'auto'])
        expect(target.getBoundingClientRect().top).toBe(400)
        // At the start bound, not at the settle's cap.
        expect(Date.now() - started).toBeLessThan(tourPace().scrollSettle)
    })

    it('does not count a scrollend that comes before the scroll has moved', async () => {
        setDriverSpeed(1)
        const { target, behaviors } = lateSmoothScroll(300)
        // Another scroll's end, while this one has not begun.
        setTimeout(() => window.dispatchEvent(new Event('scrollend')), 200)
        expect(await atScreenPace(() => reveal(target))).toEqual({ scrolled: true, coveredBy: null })
        expect(behaviors).toEqual(['smooth'])
    })

    it('counts the scrollend of a scroll that ran to its end between two slow frames', async () => {
        setDriverSpeed(1)
        withBar(76)
        let top = 1200
        const target = placed(() => rectOf(top, 40))
        target.scrollIntoView = (() => {
            // A short scroll on a loaded machine: it lands, and says so, before the next frame comes.
            setTimeout(() => {
                top = 400
                window.dispatchEvent(new Event('scrollend'))
            }, 20)
        }) as typeof target.scrollIntoView
        // Frames 100 ms apart: two still ones after the move would take until 300 ms.
        const raf = window.requestAnimationFrame
        window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
            setTimeout(() => callback(performance.now()), 100)) as unknown as typeof window.requestAnimationFrame
        const started = Date.now()
        try {
            expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        } finally {
            window.requestAnimationFrame = raf
        }
        expect(Date.now() - started).toBeLessThan(250)
    })

    it("puts the app's own scroll-margin back when two reveals of one target overlap", async () => {
        setDriverSpeed(1)
        withBar(76)
        let top = 900
        const target = placed(() => rectOf(top, 40))
        target.style.scrollMarginTop = '3px'
        target.scrollIntoView = (() => {
            setTimeout(() => {
                top = 400
            }, 60)
        }) as typeof target.scrollIntoView
        const first = reveal(target)
        const second = reveal(target)
        await Promise.all([first, second])
        expect(target.style.scrollMarginTop).toBe('3px')
        expect(target.style.scrollMarginBottom).toBe('')
    })

    it('leaves a target with no layout alone', async () => {
        const target = placed(() => rectOf(0, 0, 0, 0))
        const scroll = vi.fn()
        target.scrollIntoView = scroll
        expect(await reveal(target)).toEqual({ scrolled: false, coveredBy: null })
        expect(scroll).not.toHaveBeenCalled()
    })
})

/**
 * An app's own pinned boxes at either edge (safeinsights/sssb#667). `elementsFromPoint` answers in paint order, topmost
 * first, as a browser does; each stub below says what lies at a point.
 */
describe("an app's fixed and sticky bars", () => {
    /** A box pinned with `position`, at a stubbed place. */
    function pinned(where: () => DOMRect, position: 'fixed' | 'sticky', parent: Element = document.body): HTMLElement {
        const el = document.createElement('div')
        el.style.position = position
        el.getBoundingClientRect = where
        parent.append(el)
        return el
    }

    it('does not count a header painted under the layer the target is in (a full-screen layer over a sticky header)', () => {
        withBar(76)
        const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'sticky')
        const layer = pinned(() => rectOf(0, viewport(), 0, window.innerWidth), 'fixed')
        const control = document.createElement('button')
        control.getBoundingClientRect = () => rectOf(22, 30)
        layer.append(control)
        // At the top edge: the layer's own surface first, then the header it covers, then the page.
        document.elementsFromPoint = () => [layer, header, document.body, document.documentElement]
        expect(topInset(control)).toBe(0)
        expect(isRevealed(control)).toBe(true)
    })

    it('still counts a header painted over that layer, and a toolbar pinned inside it above the target', () => {
        withBar(76)
        const over = pinned(() => rectOf(0, 48, 0, window.innerWidth), 'fixed')
        const layer = pinned(() => rectOf(0, viewport(), 0, window.innerWidth), 'fixed')
        const toolbar = pinned(() => rectOf(0, 56, 0, window.innerWidth), 'sticky', layer)
        const control = document.createElement('button')
        control.getBoundingClientRect = () => rectOf(300, 30)
        layer.append(control)
        document.elementsFromPoint = () => [over, document.body]
        expect(topInset(control)).toBe(48)
        document.elementsFromPoint = () => [toolbar, layer, document.body]
        expect(topInset(control)).toBe(56)
    })

    it('ends the free band at the top of a sticky footer that sits above the bar', () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'sticky')
        footer.style.bottom = '76px' // sticks to the bottom, at the bar's clearance
        const target = placed(() => rectOf(barTop - 40, 30))
        document.elementsFromPoint = (_x: number, y: number) =>
            y >= barTop - 56 && y < barTop ? [footer, document.body] : [document.body]
        expect(bottomInset(target)).toBe(barTop - 56)
        expect(freeBand(target)).toEqual({ top: 0, bottom: barTop - 56 })
        expect(isRevealed(target)).toBe(false)
    })

    it('scrolls a target under that footer clear of it, its margin sized by the footer and the bar', async () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'sticky')
        footer.style.bottom = '76px' // sticks to the bottom, at the bar's clearance
        let top = barTop - 40
        const target = placed(() => rectOf(top, 30))
        document.elementsFromPoint = (_x: number, y: number) =>
            y >= barTop - 56 && y < barTop ? [footer, document.body] : [document.body]
        const margins: string[] = []
        target.scrollIntoView = (() => {
            margins.push(target.style.scrollMarginBottom)
            top = 300
        }) as typeof target.scrollIntoView
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        expect(margins).toEqual([`${76 + 56 + 8}px`])
    })

    it('does not count a footer the target sits in, or one painted under the target’s layer', () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'sticky')
        footer.style.bottom = '76px' // sticks to the bottom, at the bar's clearance
        const save = document.createElement('button')
        save.getBoundingClientRect = () => rectOf(barTop - 46, 30)
        footer.append(save)
        document.elementsFromPoint = () => [save, footer, document.body]
        expect(bottomInset(save)).toBe(barTop)
        const layer = pinned(() => rectOf(0, viewport(), 0, window.innerWidth), 'fixed')
        const inLayer = document.createElement('button')
        inLayer.getBoundingClientRect = () => rectOf(barTop - 40, 30)
        layer.append(inLayer)
        document.elementsFromPoint = () => [layer, footer, document.body]
        expect(bottomInset(inLayer)).toBe(barTop)
        expect(isRevealed(inLayer)).toBe(true)
    })

    it("honours the root's scroll-padding-bottom in the decision, not only in the move", () => {
        withBar(76)
        document.documentElement.style.setProperty('scroll-padding-bottom', '140px')
        document.elementsFromPoint = () => [document.body]
        const target = placed(() => rectOf(viewport() - 120, 30))
        expect(freeBand(target).bottom).toBe(viewport() - 140)
        expect(isRevealed(target)).toBe(false)
    })

    it('names what still covers a target no scroll can move: the bar, a header or a footer', async () => {
        withBar(76)
        const barTop = viewport() - 76
        const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'fixed')
        const footer = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'fixed')
        document.elementsFromPoint = (_x: number, y: number) =>
            y < 64
                ? [header, document.body]
                : y >= barTop - 56 && y < barTop
                  ? [footer, document.body]
                  : [document.body]
        const stuck = (top: number) => {
            const el = placed(() => rectOf(top, 30))
            el.scrollIntoView = vi.fn()
            return el
        }
        expect(await reveal(stuck(10))).toEqual({ scrolled: true, coveredBy: 'header' })
        expect(await reveal(stuck(barTop - 40))).toEqual({ scrolled: true, coveredBy: 'footer' })
        expect(await reveal(stuck(viewport() - 40))).toEqual({ scrolled: true, coveredBy: 'bar' })
    })

    it('words each as the miss a script records', () => {
        expect(coveredMiss('bar')).toBe('under the tour bar')
        expect(coveredMiss('header')).toBe('under a fixed header')
        expect(coveredMiss('footer')).toBe('under a fixed footer')
    })

    /** `elementsFromPoint` over boxes that each own a span of rows, topmost first, then the page. */
    function rows(...spans: Array<[Element, number, number]>) {
        return (_x: number, y: number) => [
            ...spans.filter(([, from, to]) => y >= from && y < to).map(([el]) => el),
            document.body,
            document.documentElement,
        ]
    }

    it.each(['fixed', 'sticky'] as const)(
        'counts a %s banner and the taller header under it, both in the app root that holds the target',
        (position) => {
            withBar(76)
            const root = placed(() => rectOf(0, viewport(), 0, window.innerWidth))
            const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'fixed', root)
            const banner = pinned(() => rectOf(0, 32, 0, window.innerWidth), position, root)
            const target = document.createElement('button')
            target.getBoundingClientRect = () => rectOf(300, 30)
            root.append(target)
            document.elementsFromPoint = rows([banner, 0, 32], [header, 0, 64], [root, 0, viewport()])
            expect(topInset(target)).toBe(64)
        },
    )

    it('still counts a header under a portal that is outside the target’s layer', () => {
        withBar(76)
        const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'sticky')
        const portal = placed(() => rectOf(0, 20, 0, window.innerWidth)) // a plain box straight under the body
        const target = placed(() => rectOf(300, 30))
        document.elementsFromPoint = rows([portal, 0, 20], [header, 0, 64])
        expect(topInset(target)).toBe(64)
    })

    it('finds a footer that keeps a small gap above the bar, on the higher probe row', () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = pinned(() => rectOf(barTop - 66, 56, 0, window.innerWidth), 'fixed') // ends 10 px above the bar
        const target = placed(() => rectOf(300, 30))
        document.elementsFromPoint = rows([footer, barTop - 66, barTop - 10])
        expect(bottomInset(target)).toBe(barTop - 66)
    })

    it('keeps a target clear of a footer it is painted over, though the hole does not end there (safeinsights/sssb#745)', () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = placed(() => rectOf(barTop - 120, 120, 0, window.innerWidth))
        footer.style.position = 'fixed'
        // A menu portaled above the footer, ending in its band short of the rows the footer is probed on.
        const menu = placed(() => rectOf(barTop - 300, 230))
        document.elementsFromPoint = rows([menu, barTop - 300, barTop - 70], [footer, barTop - 120, barTop])
        // The reveal still moves the option clear of the footer: a press is never made where the footer lies.
        expect(bottomInset(menu)).toBe(barTop - 120)
        // The light does not dim the part of the menu painted over the footer.
        expect(holeFoot(menu)).toBe(Infinity)
    })

    it('does not count a sticky box that sticks to the top, as it passes the probe rows', () => {
        withBar(76)
        const barTop = viewport() - 76
        const heading = pinned(() => rectOf(barTop - 40, 40, 0, window.innerWidth), 'sticky')
        heading.style.top = '0px'
        const target = placed(() => rectOf(300, 30))
        document.elementsFromPoint = rows([heading, barTop - 40, barTop])
        expect(bottomInset(target)).toBe(barTop)
    })

    it('does not count a side panel half the viewport tall or more', () => {
        withBar(76)
        const panel = pinned(() => rectOf(viewport() / 3, viewport(), 0, window.innerWidth), 'fixed')
        const target = placed(() => rectOf(100, 30))
        document.elementsFromPoint = rows([panel, viewport() / 3, viewport()])
        expect(bottomInset(target)).toBe(viewport() - 76)
    })

    it("does not count a corner widget the target runs past, nor the kit's own Simulator pill", () => {
        withBar(76)
        const barTop = viewport() - 76
        // A launcher in the bottom corner, over the right end of a wide input.
        const launcher = pinned(() => rectOf(barTop - 56, 48, window.innerWidth - 80, 64), 'fixed')
        const wide = placed(() => rectOf(barTop - 40, 30, 100, window.innerWidth - 120))
        document.elementsFromPoint = rows([launcher, barTop - 56, barTop - 8])
        expect(bottomInset(wide)).toBe(barTop)
        // The Simulator pill sits on the bar, and over a narrow target beneath it: still not an app's footer.
        const pill = pinned(() => rectOf(barTop - 40, 40, window.innerWidth - 160, 140), 'fixed')
        pill.setAttribute('data-testid', 'simulator-pill')
        const narrow = placed(() => rectOf(barTop - 36, 30, window.innerWidth - 140, 60))
        document.elementsFromPoint = rows([pill, barTop - 40, barTop])
        expect(bottomInset(narrow)).toBe(barTop)
    })

    it('makes a second move when the first brings a sticky footer over the target, and then it is clear', async () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'sticky')
        footer.style.bottom = '76px'
        let top = 1200
        let stuck = false
        const target = placed(() => rectOf(top, 30))
        // Below the fold, the form's footer has not stuck yet: nothing at the probe rows.
        document.elementsFromPoint = (x, y) => (stuck ? rows([footer, barTop - 56, barTop])(x, y) : rows()(x, y))
        const margins: string[] = []
        target.scrollIntoView = (() => {
            margins.push(target.style.scrollMarginBottom)
            if (margins.length === 1) {
                top = barTop - 8 - 30 // nearest: just above the bar, where the footer now sticks over it
                stuck = true
            } else top = barTop - 56 - 8 - 30
        }) as typeof target.scrollIntoView
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        expect(margins).toEqual([`${76 + 8}px`, `${76 + 56 + 8}px`])
    })

    it('does not blame a header when there is none', async () => {
        withBar(76)
        document.elementsFromPoint = rows()
        const target = placed(() => rectOf(-200, 30))
        target.scrollIntoView = vi.fn()
        expect((await reveal(target)).coveredBy).not.toBe('header')
    })

    it("does not count a header under a modal's backdrop: the backdrop is part of the modal's layer", () => {
        withBar(76)
        const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'fixed')
        // A modal as Mantine builds it: a root holding a full-viewport backdrop and, beside it, a box (no pointer, so
        // never a hit) that holds the content.
        const modal = placed(() => rectOf(0, viewport(), 0, window.innerWidth))
        const backdrop = pinned(() => rectOf(0, viewport(), 0, window.innerWidth), 'fixed', modal)
        const inner = pinned(() => rectOf(0, viewport(), 0, window.innerWidth), 'fixed', modal)
        inner.style.pointerEvents = 'none'
        const close = document.createElement('button')
        close.getBoundingClientRect = () => rectOf(40, 28)
        inner.append(close)
        document.elementsFromPoint = rows([backdrop, 0, viewport()], [header, 0, 64])
        expect(topInset(close)).toBe(0)
        expect(isRevealed(close)).toBe(true)
    })

    it('counts a footer narrower than the target, or under one wider than the viewport, when it runs under most of it', () => {
        withBar(76)
        const barTop = viewport() - 76
        // A footer inset 16 px from each edge, over a full-bleed row.
        const inset = pinned(() => rectOf(barTop - 56, 56, 16, window.innerWidth - 32), 'fixed')
        const fullBleed = placed(() => rectOf(barTop - 40, 30, 0, window.innerWidth))
        document.elementsFromPoint = rows([inset, barTop - 56, barTop])
        expect(bottomInset(fullBleed)).toBe(barTop - 56)
        // A grid row wider than the viewport, under a full-width footer.
        const full = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'fixed')
        const wide = placed(() => rectOf(barTop - 40, 30, -2 * window.innerWidth, 6 * window.innerWidth))
        document.elementsFromPoint = rows([full, barTop - 56, barTop])
        expect(bottomInset(wide)).toBe(barTop - 56)
    })

    it('does not count a widget in the left corner over one end of a wide target, either', () => {
        withBar(76)
        const barTop = viewport() - 76
        const launcher = pinned(() => rectOf(barTop - 56, 48, 16, 64), 'fixed')
        const wide = placed(() => rectOf(barTop - 40, 30, 20, window.innerWidth - 40))
        document.elementsFromPoint = rows([launcher, barTop - 56, barTop - 8])
        expect(bottomInset(wide)).toBe(barTop)
    })

    it("does not count the Simulator's coachmark as a footer", () => {
        withBar(76)
        const barTop = viewport() - 76
        const mark = pinned(() => rectOf(barTop - 60, 60, 16, 260), 'fixed')
        mark.setAttribute('data-testid', 'simulator-coachmark')
        const narrow = placed(() => rectOf(barTop - 40, 30, 40, 100))
        document.elementsFromPoint = rows([mark, barTop - 60, barTop])
        expect(bottomInset(narrow)).toBe(barTop)
    })

    it('makes a second move when the first brings a header over the target, too', async () => {
        withBar(76)
        const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'sticky')
        let top = -800
        let stuck = false
        const target = placed(() => rectOf(top, 30))
        document.elementsFromPoint = (x, y) => (stuck ? rows([header, 0, 64])(x, y) : rows()(x, y))
        const margins: string[] = []
        target.scrollIntoView = (() => {
            margins.push(target.style.scrollMarginTop)
            if (margins.length === 1) {
                top = 8
                stuck = true
            } else top = 64 + 8
        }) as typeof target.scrollIntoView
        expect(await reveal(target)).toEqual({ scrolled: true, coveredBy: null })
        expect(margins).toEqual(['8px', `${64 + 8}px`])
    })

    it('makes one move only for a target the bar covers when no edge changed', async () => {
        withBar(76)
        document.elementsFromPoint = rows()
        const target = placed(() => rectOf(viewport() - 40, 40))
        const behaviors: Array<ScrollBehavior | undefined> = []
        target.scrollIntoView = ((options: ScrollIntoViewOptions) => {
            behaviors.push(options.behavior)
        }) as typeof target.scrollIntoView
        expect((await reveal(target)).coveredBy).toBe('bar')
        // One move: its smooth scroll never moved the target, so it ended in a jump (safeinsights/sssb#734), and no
        // second move followed.
        expect(behaviors).toEqual(['smooth', 'auto'])
    })

    it('counts a footer over a target with no width (an anchor), and still a header under a backdrop that is not its layer', () => {
        withBar(76)
        const barTop = viewport() - 76
        const footer = pinned(() => rectOf(barTop - 56, 56, 0, window.innerWidth), 'fixed')
        const anchor = placed(() => rectOf(barTop - 40, 20, 300, 0))
        document.elementsFromPoint = rows([footer, barTop - 56, barTop])
        expect(bottomInset(anchor)).toBe(barTop - 56)
        // A full-screen backdrop straight under the body, which the target is not in: the header under it still counts.
        const header = pinned(() => rectOf(0, 64, 0, window.innerWidth), 'fixed')
        const backdrop = pinned(() => rectOf(0, viewport(), 0, window.innerWidth), 'fixed')
        const target = placed(() => rectOf(300, 30))
        document.elementsFromPoint = rows([backdrop, 0, viewport()], [header, 0, 64])
        expect(topInset(target)).toBe(64)
    })
})
