import { driverSpeed, tourPace } from './pace'

/**
 * REVEAL: bring what a tour is about to touch or light into view, the least it takes (safeinsights/sssb#618, #634).
 *
 * The FREE BAND is the part of the viewport a viewer can see the app in: below whatever is pinned to the top edge above
 * the target (a fixed or sticky header, or `scroll-padding-top` on the root, whichever is deeper), and above the tour
 * bar. A target already inside the band does not scroll. Otherwise there is ONE move: `scrollIntoView` with a temporary
 * `scroll-margin` that keeps it clear of the header and the bar, `block: 'nearest'` when it fits the band and `'start'`
 * when it is taller, and then a wait for the scroll to settle (the target's rect still for two frames, or `scrollend`,
 * capped by the pace table's `scrollSettle`, real time).
 *
 * A target the bar still mostly covers after that move is UNDER THE BAR, which the caller records as a miss: a viewer
 * cannot see what the tour does there (a footer stuck to the bottom of the viewport cannot scroll clear of it). Mostly:
 * less than half of it shows in the band (half the band, for one taller than it), so a list whose last rows sit under
 * the bar in a panel that cannot scroll further is still in view. A press is held to the exact point it presses
 * (`pointUnderBar`).
 *
 * A target that fits the band is in view when all of it is. One taller than the band is in view when its top is in the
 * band and it fills at least half of it: the reader starts at its top, and scrolling would move what they are reading.
 */

/** What a reveal found: whether it scrolled, and whether the bar still covers the target. */
export interface RevealResult {
    scrolled: boolean
    underBar: boolean
}

/** The tour's own layers: never a header, never what covers a target. Matched by the test ids they already carry. */
const TOUR_LAYERS = [
    '[data-testid="tour-shield"]',
    '[data-testid="tour-spotlight"]',
    '[data-testid="tour-spotlight-halo"]',
    '[data-testid="tour-bar"]',
    '[data-testid="tour-report"]',
    '[data-tour-control]',
    '#sssb-tour-cursor',
].join(', ')

/** Whether an element is part of the tour's overlay rather than the app. */
export function isTourLayer(element: Element): boolean {
    return element.closest(TOUR_LAYERS) !== null
}

/** A rect with no area has no layout (a hidden element, or a DOM without a layout engine): nothing to reveal. */
function laidOut(rect: DOMRect): boolean {
    return rect.width > 0 || rect.height > 0
}

function viewportHeight(): number {
    return window.innerHeight || document.documentElement.clientHeight
}

/** The top of the tour bar, in viewport coordinates: the band's bottom. The viewport's foot when no bar is up. */
export function barTop(): number {
    const bar = document.querySelector('[data-testid="tour-bar"]')
    if (!bar) return viewportHeight()
    const rect = bar.getBoundingClientRect()
    return laidOut(rect) ? rect.top : viewportHeight()
}

/** Whether a viewport point is under the tour bar. */
export function pointUnderBar(x: number, y: number): boolean {
    const bar = document.querySelector('[data-testid="tour-bar"]')
    if (!bar) return false
    const rect = bar.getBoundingClientRect()
    return laidOut(rect) && y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right
}

function rootScrollPadding(side: 'top' | 'bottom'): number {
    try {
        const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`scroll-padding-${side}`))
        return Number.isFinite(value) && value > 0 ? value : 0
    } catch {
        return 0
    }
}

/**
 * How far down the top edge is covered above `target`: the deepest fixed or sticky box pinned to the top that spans the
 * target's column (a side panel the full height of the viewport is not a header, and a header the target sits in does
 * not hide it), or the root's `scroll-padding-top` when an app sets one.
 */
export function topInset(target: Element): number {
    let inset = rootScrollPadding('top')
    if (typeof document.elementsFromPoint !== 'function') return inset
    const rect = target.getBoundingClientRect()
    const height = viewportHeight()
    const xs = [rect.left + 4, rect.left + rect.width / 2, rect.right - 4].map((x) =>
        Math.min(Math.max(x, 0), (window.innerWidth || document.documentElement.clientWidth) - 1),
    )
    const seen = new Set<Element>()
    for (const x of xs) {
        for (const hit of document.elementsFromPoint(x, 1)) {
            if (isTourLayer(hit)) continue
            for (let node: Element | null = hit; node && node !== document.body; node = node.parentElement) {
                if (seen.has(node)) break
                seen.add(node)
                if (node.contains(target)) continue
                const position = getComputedStyle(node).position
                if (position !== 'fixed' && position !== 'sticky') continue
                const box = node.getBoundingClientRect()
                if (box.top > 1 || box.height >= height / 2) continue
                inset = Math.max(inset, box.bottom)
            }
        }
    }
    return inset
}

/** The free band: from below the header over `target` to the top of the bar. */
export function freeBand(target: Element): { top: number; bottom: number } {
    return { top: topInset(target), bottom: barTop() }
}

/** Whether `rect` is in view within `band` (see the header for a target taller than the band). */
export function inBand(rect: { top: number; bottom: number }, band: { top: number; bottom: number }): boolean {
    const room = band.bottom - band.top
    const height = rect.bottom - rect.top
    if (height <= room) return rect.top >= band.top - 0.5 && rect.bottom <= band.bottom + 0.5
    return rect.top >= band.top - 0.5 && band.bottom - rect.top >= room / 2
}

/** Whether `target` is in view now, needing no scroll. A target with no layout is: there is nothing to move. */
export function isRevealed(target: Element): boolean {
    const rect = target.getBoundingClientRect()
    return !laidOut(rect) || inBand(rect, freeBand(target))
}

/** Whether the bar mostly covers `rect`, given the band: less than half of it (or of the band, if it is taller) shows. */
export function coveredByBar(rect: { top: number; bottom: number }, band: { top: number; bottom: number }): boolean {
    const room = band.bottom - band.top
    const shows = Math.min(rect.bottom, band.bottom) - Math.max(rect.top, band.top)
    return shows < Math.min(rect.bottom - rect.top, room) / 2 - 0.5
}

const nextFrame = () =>
    new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
        else setTimeout(resolve, 16)
    })

/** Wait for a scroll to come to rest: the target's rect still for two frames, or `scrollend`, or the real-time cap. */
async function settle(target: Element): Promise<void> {
    const cap = Date.now() + tourPace().scrollSettle
    let ended = false
    const onEnd = () => {
        ended = true
    }
    window.addEventListener('scrollend', onEnd, { capture: true, once: true })
    try {
        let last = target.getBoundingClientRect().top
        let still = 0
        while (!ended && Date.now() < cap) {
            await nextFrame()
            const top = target.getBoundingClientRect().top
            still = Math.abs(top - last) < 0.5 ? still + 1 : 0
            last = top
            if (still >= 2) return
        }
    } finally {
        window.removeEventListener('scrollend', onEnd, { capture: true })
    }
}

function prefersReducedMotion(): boolean {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** A little air between the target and what it is kept clear of. */
const AIR_PX = 8

/**
 * Reveal `target`: no scroll when it is in the band, one move otherwise, then wait for that move to settle. Answers
 * whether it scrolled and whether the bar still covers it. Never throws: a page without a layout engine just answers
 * that nothing moved.
 */
export async function reveal(target: Element): Promise<RevealResult> {
    const rect = target.getBoundingClientRect()
    if (!laidOut(rect)) return { scrolled: false, underBar: false }
    const band = freeBand(target)
    if (inBand(rect, band)) return { scrolled: false, underBar: false }
    const el = target as HTMLElement
    const previous = el.style ? { top: el.style.scrollMarginTop, bottom: el.style.scrollMarginBottom } : null
    const foot = viewportHeight() - band.bottom
    try {
        if (previous) {
            el.style.scrollMarginTop = `${Math.max(0, band.top - rootScrollPadding('top')) + AIR_PX}px`
            el.style.scrollMarginBottom = `${Math.max(0, foot - rootScrollPadding('bottom')) + AIR_PX}px`
        }
        // Fast (and a viewer who asked for less motion) jumps: a smooth scroll takes the browser's own time, whatever
        // the speed control says.
        const instant = prefersReducedMotion() || driverSpeed() < 0.25
        el.scrollIntoView({
            block: rect.height <= band.bottom - band.top ? 'nearest' : 'start',
            inline: 'nearest',
            behavior: instant ? 'auto' : 'smooth',
        })
        await settle(target)
    } catch {
        // no layout engine: nothing moved
    } finally {
        if (previous) {
            el.style.scrollMarginTop = previous.top
            el.style.scrollMarginBottom = previous.bottom
        }
    }
    const after = target.getBoundingClientRect()
    return { scrolled: true, underBar: coveredByBar(after, freeBand(target)) }
}
