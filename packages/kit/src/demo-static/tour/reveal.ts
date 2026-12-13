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

/** The tour's fixed chrome, always in view: the bar (its Simulator button), the report. A dialog's content is not: it can
 *  scroll inside its card. */
const TOUR_CHROME = '[data-testid="tour-bar"], [data-testid="tour-report"]'

/** Inside one of the tour's own dialogs (the cast switcher, a card): it scrolls within the card, never the page. */
const inTourDialog = (target: Element) => target.closest('[data-tour-control]') !== null

/** A rect with no area has no layout (a hidden element, or a DOM without a layout engine): nothing to reveal. */
function laidOut(rect: DOMRect): boolean {
    return rect.width > 0 || rect.height > 0
}

function viewportHeight(): number {
    return window.innerHeight || document.documentElement.clientHeight
}

/**
 * The tour bar's box, with (`strip`) or without the strip above it while it shows (the derail hint, an author's misses),
 * which overlays the page too. A reveal keeps clear of the strip, but only the bar makes a miss or refuses a press: the
 * strip comes and goes with the step. Null when no bar is up, or it has no layout.
 */
function barBox(strip: boolean): { top: number; bottom: number; left: number; right: number } | null {
    const bar = document.querySelector('[data-testid="tour-bar"]')
    if (!bar) return null
    const rect = bar.getBoundingClientRect()
    if (!laidOut(rect)) return null
    const above = strip ? bar.querySelector('[data-testid="tour-strip"]')?.getBoundingClientRect() : undefined
    const top = above && laidOut(above) ? Math.min(rect.top, above.top) : rect.top
    return { top, bottom: rect.bottom, left: rect.left, right: rect.right }
}

/** The top of the tour bar (and of its strip, with `strip`), in viewport coordinates. The viewport's foot with no bar. */
function barTop(strip: boolean): number {
    return barBox(strip)?.top ?? viewportHeight()
}

/** Whether a viewport point is under the tour bar. */
export function pointUnderBar(x: number, y: number): boolean {
    const box = barBox(false)
    return box !== null && y >= box.top && y <= box.bottom && x >= box.left && x <= box.right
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

/** The free band: from below the header over `target` to the top of the bar, and of its strip while it shows. */
export function freeBand(target: Element): { top: number; bottom: number } {
    return { top: topInset(target), bottom: barTop(true) }
}

interface Clip {
    top: number
    bottom: number
    left: number
    right: number
}

/**
 * What of the viewport `target` can show through: the viewport, cut down by each ancestor that clips its overflow (a
 * scroll box, the Simulator panel's list), at its padding box. A target scrolled out of a scroll box, or off to the
 * side of one, is not in view however much of the viewport it sits in.
 */
function clipOf(target: Element): Clip {
    const clip: Clip = {
        top: 0,
        bottom: viewportHeight(),
        left: 0,
        right: window.innerWidth || document.documentElement.clientWidth,
    }
    try {
        // A fixed target is clipped by nothing above it but the viewport.
        if (getComputedStyle(target).position === 'fixed') return clip
    } catch {
        return clip
    }
    for (let node = target.parentElement; node && node !== document.body; node = node.parentElement) {
        let style: CSSStyleDeclaration
        try {
            style = getComputedStyle(node)
        } catch {
            break
        }
        // Each axis only where it clips: `overflow-x: clip` with `overflow-y: visible` hides nothing above or below.
        narrow(clip, node, clips(style.overflowX), clips(style.overflowY))
        // A fixed box is clipped by nothing above it but the viewport.
        if (style.position === 'fixed') break
    }
    return clip
}

/** Whether an `overflow` value clips what overflows: anything but `visible`. An unset value (happy-dom computes none
 *  from the `overflow` shorthand) does not clip. */
const clips = (value: string) =>
    value === 'auto' || value === 'scroll' || value === 'hidden' || value === 'clip' || value === 'overlay'

function narrow(clip: Clip, node: Element, x: boolean, y: boolean) {
    if (!x && !y) return
    const box = node.getBoundingClientRect()
    if (!laidOut(box)) return
    const el = node as HTMLElement
    if (y) {
        const top = box.top + (el.clientTop || 0)
        clip.top = Math.max(clip.top, top)
        clip.bottom = Math.min(clip.bottom, el.clientHeight ? top + el.clientHeight : box.bottom)
    }
    if (x) {
        const left = box.left + (el.clientLeft || 0)
        clip.left = Math.max(clip.left, left)
        clip.right = Math.min(clip.right, el.clientWidth ? left + el.clientWidth : box.right)
    }
}

/** The band `target` can be seen in: the free band, cut down by what clips it. */
function visibleBand(target: Element): { band: { top: number; bottom: number }; clip: Clip } {
    const free = freeBand(target)
    const clip = clipOf(target)
    return { band: { top: Math.max(free.top, clip.top), bottom: Math.min(free.bottom, clip.bottom) }, clip }
}

/** Whether `rect` is across, left to right, what clips it: all of it, or for one wider than the clip, its start. */
function acrossClip(rect: { left: number; right: number }, clip: Clip): boolean {
    if (rect.right - rect.left > clip.right - clip.left) return rect.left <= clip.left + 0.5 && rect.right > clip.left
    return rect.left >= clip.left - 0.5 && rect.right <= clip.right + 0.5
}

/** Whether `target`, as it is now, needs no scroll: in its visible band, and across its clip. */
function inView(target: Element, rect: DOMRect): boolean {
    const { band, clip } = visibleBand(target)
    return inBand(rect, band) && acrossClip(rect, clip)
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
    if (!laidOut(rect) || target.closest(TOUR_CHROME)) return true
    return inTourDialog(target) ? inClip(target, rect) : inView(target, rect)
}

/** Whether `rect` shows through what clips it, with no band: a tour dialog's content, above the app and its header. */
function inClip(target: Element, rect: DOMRect): boolean {
    const clip = clipOf(target)
    return inBand(rect, clip) && acrossClip(rect, clip)
}

/** Whether the bar mostly covers `rect`, given the band: less than half of it (or of the band, if it is taller) shows. */
function coveredByBar(rect: { top: number; bottom: number }, band: { top: number; bottom: number }): boolean {
    const room = band.bottom - band.top
    const shows = Math.min(rect.bottom, band.bottom) - Math.max(rect.top, band.top)
    return shows < Math.min(rect.bottom - rect.top, room) / 2 - 0.5
}

const nextFrame = () =>
    new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
        else setTimeout(resolve, 16)
    })

/** How long a smooth scroll may take to show its first movement before a still rect counts as rest. */
const SMOOTH_START_MS = 150

/**
 * Wait for a scroll to come to rest: the target's rect still for two frames, or `scrollend`, or the real-time cap. A
 * smooth scroll may not move the page for its first frames, so until the rect has moved (or `SMOOTH_START_MS` has gone
 * by) neither stillness nor a `scrollend` (which may be another scroll's) counts.
 */
async function settle(target: Element, smooth: boolean, hurry: () => boolean): Promise<void> {
    const from = Date.now()
    const cap = from + tourPace().scrollSettle
    // Where it is, both ways: a reveal may move it only sideways.
    const at = () => {
        const rect = target.getBoundingClientRect()
        return { top: rect.top, left: rect.left }
    }
    const differs = (a: { top: number; left: number }, b: { top: number; left: number }) =>
        Math.abs(a.top - b.top) >= 0.5 || Math.abs(a.left - b.left) >= 0.5
    const first = at()
    let moved = false
    const started = () => moved || !smooth || Date.now() - from >= SMOOTH_START_MS
    let ended = false
    const onEnd = () => {
        if (started()) ended = true
    }
    window.addEventListener('scrollend', onEnd, { capture: true })
    try {
        let last = first
        let still = 0
        while (!ended && Date.now() < cap) {
            // Hurried (Next fast-forwards the script) while a smooth scroll is under way: the caller jumps instead.
            if (hurry()) return
            await nextFrame()
            const now = at()
            if (differs(now, first)) moved = true
            still = differs(now, last) ? 0 : still + 1
            last = now
            if (still >= 2 && started()) return
        }
    } finally {
        window.removeEventListener('scrollend', onEnd, { capture: true })
    }
}

/**
 * The app's own inline `scroll-margin` on an element some reveal is moving, kept once however many reveals overlap (the
 * light's and the driver's, on one target), and put back when the last of them ends: the app's DOM is left as it was.
 */
const margins = new WeakMap<HTMLElement, { top: string; bottom: string; count: number }>()

function holdMargins(el: HTMLElement, top: string, bottom: string) {
    const held = margins.get(el)
    if (held) held.count += 1
    else margins.set(el, { top: el.style.scrollMarginTop, bottom: el.style.scrollMarginBottom, count: 1 })
    el.style.scrollMarginTop = top
    el.style.scrollMarginBottom = bottom
}

function releaseMargins(el: HTMLElement) {
    const held = margins.get(el)
    if (!held) return
    held.count -= 1
    if (held.count > 0) return
    margins.delete(el)
    el.style.scrollMarginTop = held.top
    el.style.scrollMarginBottom = held.bottom
}

function prefersReducedMotion(): boolean {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** A little air between the target and what it is kept clear of. */
const AIR_PX = 8

/**
 * Reveal `target`: no scroll when it is in view, one move otherwise, then wait for that move to settle. Answers whether
 * it scrolled and whether the bar still covers it. The tour's own layers (the bar's Simulator button) are always in
 * view. `instant` jumps rather than scrolls smoothly (the driver passes it while fast-forwarding a script). Never throws:
 * a page without a layout engine just answers that nothing moved.
 */
export async function reveal(target: Element, options: { instant?: () => boolean } = {}): Promise<RevealResult> {
    const rect = target.getBoundingClientRect()
    const hurry = options.instant ?? (() => false)
    if (isRevealed(target)) return { scrolled: false, underBar: false }
    if (inTourDialog(target)) {
        // Within its card only: the bar and the app's header are under the card, never over it.
        try {
            target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
            await settle(target, false, hurry)
        } catch {
            // no layout engine: nothing moved
        }
        return { scrolled: true, underBar: false }
    }
    // The move is sized by the header and the bar alone: an ancestor that clips the target moves with the scroll, so it
    // decides only whether the target is in view, never how far to scroll.
    const band = freeBand(target)
    const el = target as HTMLElement
    const styled = Boolean(el.style)
    const foot = viewportHeight() - barTop(true)
    // Fast, a fast-forward, and a viewer who asked for less motion jump: a smooth scroll takes the browser's own time,
    // whatever the speed control says.
    const instant = hurry() || prefersReducedMotion() || driverSpeed() < 0.25
    try {
        if (styled)
            holdMargins(
                el,
                `${Math.max(0, band.top - rootScrollPadding('top')) + AIR_PX}px`,
                `${Math.max(0, foot - rootScrollPadding('bottom')) + AIR_PX}px`,
            )
        const move = (behavior: ScrollBehavior) =>
            el.scrollIntoView({
                block: rect.height <= band.bottom - band.top ? 'nearest' : 'start',
                inline: 'nearest',
                behavior,
            })
        move(instant ? 'auto' : 'smooth')
        await settle(target, !instant, hurry)
        // Hurried mid-scroll: jump to where the scroll was going, and settle that.
        if (!instant && hurry()) {
            move('auto')
            await settle(target, false, () => false)
        }
    } catch {
        // no layout engine: nothing moved
    } finally {
        if (styled) releaseMargins(el)
    }
    const after = target.getBoundingClientRect()
    return { scrolled: true, underBar: coveredByBar(after, { top: topInset(target), bottom: barTop(false) }) }
}
