import { afterEach, describe, expect, it, vi } from 'vitest'
import { setDriverSpeed } from './pace'
import { freeBand, inBand, isRevealed, pointUnderBar, reveal, topInset } from './reveal'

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
        expect(await reveal(target)).toEqual({ scrolled: false, underBar: false })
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
        expect(await reveal(target)).toEqual({ scrolled: true, underBar: false })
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
        expect(await reveal(target)).toEqual({ scrolled: true, underBar: false })
        expect(block).toBe('start')
    })

    it('answers under the bar for a target stuck to the foot of the viewport', async () => {
        withBar(76)
        // A sticky footer: no scroll moves it.
        const target = placed(() => rectOf(viewport() - 40, 40))
        target.scrollIntoView = vi.fn()
        expect(await reveal(target)).toEqual({ scrolled: true, underBar: true })
    })

    it('does not count a list whose last rows the bar covers, when most of it shows', async () => {
        withBar(76)
        // A list in a panel that cannot scroll further: its foot is under the bar, three quarters of it shows.
        const list = placed(() => rectOf(viewport() - 76 - 300, 400))
        list.scrollIntoView = vi.fn()
        expect(await reveal(list)).toEqual({ scrolled: true, underBar: false })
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
        expect(await reveal(button)).toEqual({ scrolled: false, underBar: false })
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
        expect(await reveal(row)).toEqual({ scrolled: true, underBar: false })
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
        expect(await reveal(list)).toEqual({ scrolled: true, underBar: false })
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
        expect(await reveal(tile)).toEqual({ scrolled: true, underBar: false })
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
        expect(await reveal(target, { instant: () => hurried })).toEqual({ scrolled: true, underBar: false })
        expect(behaviors).toEqual(['smooth', 'auto'])
        expect(Date.now() - started).toBeLessThan(1_000)
    })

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
        expect(await reveal(target)).toEqual({ scrolled: true, underBar: false })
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
        expect(await reveal(target)).toEqual({ scrolled: false, underBar: false })
        expect(scroll).not.toHaveBeenCalled()
    })
})
