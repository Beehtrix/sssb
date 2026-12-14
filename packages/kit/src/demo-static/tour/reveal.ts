import { driverSpeed, prefersReducedMotion, tourPace } from './pace'

/**
 * REVEAL: bring what a tour is about to touch or light into view, the least it takes (safeinsights/sssb#618, #634).
 *
 * The FREE BAND is the part of the viewport a viewer can see the app in: below whatever is pinned to the top edge above
 * the target (a fixed or sticky header, or `scroll-padding-top` on the root, whichever is deeper: `topInset`), and above
 * whatever is pinned to the bottom edge over it (the tour bar, an app's own fixed or sticky footer above the bar, or
 * `scroll-padding-bottom` on the root, whichever is highest: `bottomInset`, safeinsights/sssb#667). A pinned box counts
 * only where it is painted over the target's own layer: a header under a full-screen layer the target sits in hides
 * nothing of it. A target already inside the band does not scroll. Otherwise there is ONE move (`moveInto`), and a second
 * only when the first brought a pinned box over the target (a form's footer that sticks once the form is in view):
 * `scrollIntoView` with a temporary `scroll-margin` that keeps it clear of both edges, `block: 'nearest'` when it fits
 * the band and `'start'` when it is taller, and then a wait for the scroll to settle (once the target's rect has moved,
 * still for two frames, or `scrollend`, capped by the pace table's `scrollSettle`, real time). A smooth scroll that has
 * not moved the target within a start bound, or is still under way at the cap, ends in a jump to where it was going.
 *
 * A target still mostly hidden after its moves is COVERED (`RevealResult.coveredBy`), which the caller records as a miss
 * named for what covers it (`coveredMiss`): a viewer cannot see what the tour does there (a button stuck to the bottom
 * of the viewport cannot scroll clear of the bar). Mostly: less than half of it shows in the band (half the band, for one
 * taller than it), so a list whose last rows sit under the bar in a panel that cannot scroll further is still in view. A
 * press is held to the exact point it presses (`pointUnderBar`).
 *
 * A target that fits the band is in view when all of it is. One taller than the band is in view when its top is in the
 * band and it fills at least half of it: the reader starts at its top, and scrolling would move what they are reading.
 */

/** What still covers a target after its reveal: the tour bar, or an app's own fixed or sticky header or footer. */
export type RevealCover = 'bar' | 'header' | 'footer'

/**
 * What a reveal found. `scrolled`: whether it moved anything. `coveredBy`: what still covers the target after the move
 * (null when it is in view), which the caller records as a miss worded by `coveredMiss`.
 */
export interface RevealResult {
    scrolled: boolean
    coveredBy: RevealCover | null
}

/** The words of a miss for a covered target, as a script's report shows it: `#save (under a fixed footer)`. */
export function coveredMiss(by: RevealCover): string {
    if (by === 'header') return 'under a fixed header'
    if (by === 'footer') return 'under a fixed footer'
    return 'under the tour bar'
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

/** The viewport's width, less a pixel: the last column a probe can hit. */
function lastColumn(): number {
    return (window.innerWidth || document.documentElement.clientWidth) - 1
}

/**
 * Whether `hit` is the target's own layer showing at that point: it or an ancestor (short of the body and the root)
 * contains the target, and no BAR lies between them: a fixed or sticky box less than half the viewport tall.
 * `elementsFromPoint` answers topmost first, so every hit after such a one is painted under the target's layer, and hides
 * nothing of it. A bar on the way up (a banner in the same app root as the target, a toolbar pinned inside the target's
 * layer) is painted over the layer, and the hits under it still count. A pinned box half the viewport tall or more, on
 * the way up to an ancestor that holds the target, is part of the layer: a modal's backdrop, a sibling of the box that
 * holds the modal's content (which takes no pointer, so it is never a hit itself). The body and the root contain
 * everything, so they say nothing about layers.
 */
function inTargetsLayer(hit: Element, target: Element): boolean {
    const half = viewportHeight() / 2
    for (let node: Element | null = hit; node; node = node.parentElement) {
        if (node === document.body || node === document.documentElement) return false
        if (node.contains(target)) return true
        const position = getComputedStyle(node).position
        if ((position === 'fixed' || position === 'sticky') && node.getBoundingClientRect().height < half) return false
    }
    return false
}

/** The kit's own Simulator chrome (its pill, its coachmark and its panel), which a demo shows: never an app's footer. */
const SIMULATOR_CHROME =
    '[data-testid="simulator-pill"], [data-testid="simulator-coachmark"], [data-testid="simulator-panel"]'

/**
 * The app's fixed or sticky boxes at viewport row `y`, over the target's column (its left edge, middle and right edge),
 * painted over the target's own layer: each hit's chain of ancestors, past the tour's own layers and past every box that
 * contains the target, until a hit in the target's layer (`inTargetsLayer`). `keep` says which of them count.
 */
function pinnedOver(target: Element, y: number, keep: (box: DOMRect, node: Element) => boolean): DOMRect[] {
    if (typeof document.elementsFromPoint !== 'function') return []
    const rect = target.getBoundingClientRect()
    const xs = [rect.left + 4, rect.left + rect.width / 2, rect.right - 4].map((x) =>
        Math.min(Math.max(x, 0), lastColumn()),
    )
    const found: DOMRect[] = []
    const seen = new Set<Element>()
    for (const x of xs) {
        for (const hit of document.elementsFromPoint(x, y)) {
            if (isTourLayer(hit)) continue
            for (let node: Element | null = hit; node && node !== document.body; node = node.parentElement) {
                if (seen.has(node)) break
                seen.add(node)
                if (node.contains(target)) continue
                const position = getComputedStyle(node).position
                if (position !== 'fixed' && position !== 'sticky') continue
                const box = node.getBoundingClientRect()
                if (keep(box, node)) found.push(box)
            }
            if (inTargetsLayer(hit, target)) break
        }
    }
    return found
}

/**
 * How far down the top edge is covered above `target`: the deepest fixed or sticky box pinned to the top that spans the
 * target's column, painted over the target's layer (`pinnedOver`: a side panel half the viewport tall or more is not a
 * header, a header the target sits in does not hide it, and nor does one under a full-screen layer the target is in),
 * or the root's `scroll-padding-top` when an app sets one.
 */
export function topInset(target: Element): number {
    const height = viewportHeight()
    const headers = pinnedOver(target, 1, (box) => box.top <= 1 && box.height < height / 2)
    return Math.max(rootScrollPadding('top'), ...headers.map((box) => box.bottom))
}

/** How far above the bar's top the bottom edge is probed for an app's footer: just above it, and a little higher, for
 *  a footer that keeps a gap above the bar. */
const FOOTER_PROBES_PX = [1, 16]

/**
 * Where the bottom edge's cover starts above `target`, as a viewport y (safeinsights/sssb#667): the top of the tour bar
 * (the viewport's foot with none), raised to the top of the highest fixed or sticky box an app pins to the bottom over
 * the target's column, just above the bar (a footer at `--sssb-tour-clearance`, `bottom` not `auto` for a sticky one,
 * running under at least half the width that shows of the target; not one the target sits in, nor one under the
 * target's layer, nor a side panel, nor a corner widget, nor the kit's own Simulator chrome), and to the root's
 * `scroll-padding-bottom` when an app sets one. The bar's strip is not counted here: `freeBand` adds it.
 */
export function bottomInset(target: Element): number {
    const height = viewportHeight()
    const bar = barTop(false)
    const padding = rootScrollPadding('bottom')
    return Math.min(bar, padding > 0 ? height - padding : bar, footerTop(target))
}

/**
 * The top of the highest footer an app pins over `target` just above the tour bar (as `bottomInset` finds them), or
 * Infinity when there is none. The light's hole ends where `holeFoot` says, which starts from this.
 */
export function footerTop(target: Element): number {
    const height = viewportHeight()
    const bar = barTop(false)
    const rect = target.getBoundingClientRect()
    const tops = FOOTER_PROBES_PX.flatMap((above) => {
        const y = Math.max(0, bar - above)
        return pinnedOver(
            target,
            y,
            (box, node) =>
                box.top <= y &&
                box.bottom >= y &&
                box.height < height / 2 &&
                // A footer runs under at least half of what shows of the target: a box in a corner (a launcher, a
                // toast) over one end of a wide one does not.
                underHalf(box, rect) &&
                !node.closest(SIMULATOR_CHROME) &&
                (getComputedStyle(node).position === 'fixed' || pinnedToBottom(node)),
        ).map((box) => box.top)
    })
    return Math.min(Infinity, ...tops)
}

/**
 * Where the light's hole ends at the foot (safeinsights/sssb#745), so a tall target's hole does not take an app's footer
 * in: the top of the footer `footerTop` finds, or Infinity when there is none, or when the target is painted over it
 * where they meet (`paintedOverAt`). The reveal does not ask this: it keeps even such a target clear of the footer.
 */
export function holeFoot(target: Element): number {
    const rect = target.getBoundingClientRect()
    const top = footerTop(target)
    return top < rect.bottom && paintedOverAt(target, rect, Math.max(top, rect.top)) ? Infinity : top
}

/**
 * Whether `target` is painted over whatever is pinned at row `from` and below: its own layer is what shows one row in,
 * at the middle of what shows of it (a menu or a dialog portaled above an app's footer, ending in the footer's band, short
 * of the rows `footerTop` probes).
 */
function paintedOverAt(target: Element, rect: DOMRect, from: number): boolean {
    if (typeof document.elementsFromPoint !== 'function') return false
    const y = Math.min(from + 1, rect.bottom - 1)
    const x = Math.min(Math.max((Math.max(rect.left, 0) + Math.min(rect.right, lastColumn() + 1)) / 2, 0), lastColumn())
    const hit = document.elementsFromPoint(x, y).find((element) => !isTourLayer(element))
    return hit !== undefined && inTargetsLayer(hit, target)
}

/** Whether `box` runs under at least half of the width that shows of `rect` (clipped to the viewport). */
function underHalf(box: { left: number; right: number }, rect: { left: number; right: number }): boolean {
    const left = Math.max(rect.left, 0)
    const right = Math.min(rect.right, lastColumn() + 1)
    const shown = right - left
    if (shown < 0) return false
    // A target with no width (an anchor) is under the box when the box spans its point.
    if (shown === 0) return box.left <= left && box.right >= left
    return Math.min(box.right, right) - Math.max(box.left, left) >= shown / 2 - 0.5
}

/** Whether a sticky box sticks to the bottom: its `bottom` is set. One that sticks to the top is a header passing by. */
function pinnedToBottom(node: Element): boolean {
    const bottom = getComputedStyle(node).bottom
    return bottom !== '' && bottom !== 'auto'
}

/**
 * The free band: from below the header over `target` (`topInset`) to above what covers the bottom edge over it
 * (`bottomInset`: the bar, an app's footer above it, or the root's scroll padding), and above the bar's strip while it
 * shows.
 */
export function freeBand(target: Element): { top: number; bottom: number } {
    return { top: topInset(target), bottom: Math.min(barTop(true), bottomInset(target)) }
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

/** Whether `rect` is mostly hidden outside the band: less than half of it (or of the band, if it is taller) shows. */
function mostlyHidden(rect: { top: number; bottom: number }, band: { top: number; bottom: number }): boolean {
    const room = band.bottom - band.top
    const shows = Math.min(rect.bottom, band.bottom) - Math.max(rect.top, band.top)
    return shows < Math.min(rect.bottom - rect.top, room) / 2 - 0.5
}

/** How much of `rect` lies within the rows from `from` to `to`. */
function rowsOf(rect: { top: number; bottom: number }, from: number, to: number): number {
    return Math.max(0, Math.min(rect.bottom, to) - Math.max(rect.top, from))
}

/**
 * What covers `target`, as it is now, or null when enough of it shows (`mostlyHidden`). The band here leaves out the
 * bar's strip, which comes and goes with the step. What hides more of it names the cover: the header above the band;
 * below it, an app's footer (or the root's scroll padding) down to the bar's top, and the bar from there.
 */
function coverOf(target: Element): RevealCover | null {
    const rect = target.getBoundingClientRect()
    const top = topInset(target)
    const bottom = bottomInset(target)
    if (!mostlyHidden(rect, { top, bottom })) return null
    const bar = barTop(false)
    const header = rowsOf(rect, -Infinity, top)
    const footer = rowsOf(rect, bottom, bar)
    const underBar = rowsOf(rect, Math.max(bottom, bar), Infinity)
    if (top > 0.5 && header > footer && header > underBar) return 'header'
    return footer > underBar ? 'footer' : 'bar'
}

const nextFrame = () =>
    new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
        else setTimeout(resolve, 16)
    })

/**
 * How long, in real time, a smooth scroll may take to show its first movement (safeinsights/sssb#734). Chromium's shows
 * it on the second or third frame after the call: measured 2026-12-14 on the showcase's light-first step, about 25 ms
 * unthrottled, 50 ms at a 6x CPU throttle, 100 ms at 10x, 260 ms at 20x and 410 ms at 30x. A scroll that has not moved
 * by then is not waited for: the reveal jumps instead (`moveInto`).
 */
const SMOOTH_START_MS = 500

/** Where an element is, both ways: a reveal may move it only sideways. */
interface Spot {
    top: number
    left: number
}

function spotOf(target: Element): Spot {
    const rect = target.getBoundingClientRect()
    return { top: rect.top, left: rect.left }
}

const differs = (a: Spot, b: Spot) => Math.abs(a.top - b.top) >= 0.5 || Math.abs(a.left - b.left) >= 0.5

/**
 * Wait for a scroll to come to rest: the target's rect still for two frames, or `scrollend`, or the real-time cap. A
 * smooth scroll may not move the page for its first frames, so it counts as started only once the rect has moved: before
 * that, neither stillness nor a `scrollend` (which may be another scroll's) is rest. Answers false when the wait ended
 * with the scroll not at rest: it showed no movement within `SMOOTH_START_MS` (a smooth scroll that starts late on a
 * loaded machine, or one that cannot move the target), or the cap ran out with it still under way (a long smooth scroll
 * on a slow machine). True otherwise. `first` is where the target was before the scroll was asked for.
 */
async function settle(
    target: Element,
    smooth: boolean,
    hurry: () => boolean,
    first: Spot = spotOf(target),
): Promise<boolean> {
    const from = Date.now()
    const cap = from + tourPace().scrollSettle
    const at = () => spotOf(target)
    let moved = false
    const started = () => moved || !smooth
    let ended = false
    const onEnd = () => {
        // A short scroll can run to its end between two slow frames: the target has moved by its `scrollend`, though no
        // frame saw it move.
        if (!moved && differs(at(), first)) moved = true
        if (started()) ended = true
    }
    window.addEventListener('scrollend', onEnd, { capture: true })
    try {
        let last = first
        let still = 0
        while (!ended && Date.now() < cap) {
            // Hurried (Next fast-forwards the script) while a smooth scroll is under way: the caller jumps instead.
            if (hurry()) return true
            await nextFrame()
            const now = at()
            if (differs(now, first)) moved = true
            still = differs(now, last) ? 0 : still + 1
            last = now
            if (still >= 2 && started()) return true
            // No movement yet, this late: not at rest, so the caller jumps and judges where the move ends.
            if (!started() && Date.now() - from >= SMOOTH_START_MS) return false
        }
        return ended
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

/** A little air between the target and what it is kept clear of. */
const AIR_PX = 8

/**
 * One move of `el` into `band`: a temporary `scroll-margin` that keeps it clear of both edges, `scrollIntoView`, and a
 * wait for the scroll to settle. A hurry mid-scroll jumps to where the scroll was going. The app's own margins are put
 * back however it ends. Never throws: a page without a layout engine just does not move.
 */
async function moveInto(
    el: HTMLElement,
    height: number,
    band: { top: number; bottom: number },
    instant: boolean,
    hurry: () => boolean,
): Promise<void> {
    const styled = Boolean(el.style)
    const foot = viewportHeight() - band.bottom
    try {
        if (styled)
            holdMargins(
                el,
                `${Math.max(0, band.top - rootScrollPadding('top')) + AIR_PX}px`,
                `${Math.max(0, foot - rootScrollPadding('bottom')) + AIR_PX}px`,
            )
        const move = (behavior: ScrollBehavior) =>
            el.scrollIntoView({
                block: height <= band.bottom - band.top ? 'nearest' : 'start',
                inline: 'nearest',
                behavior,
            })
        // Where it was before a smooth move: one that has already moved it by the first frame has started. (A jump
        // is settled from where it lands.)
        const before = spotOf(el)
        move(instant ? 'auto' : 'smooth')
        const rested = await settle(el, !instant, hurry, instant ? undefined : before)
        // Hurried mid-scroll, not yet moving by the start bound (a smooth scroll that starts late on a loaded machine), or
        // still under way when the wait's cap ran out (a long smooth scroll on a slow machine): jump to where the scroll
        // was going, and settle that, so what is judged is where the move ends, not a frame of it or of the page before it.
        if (!instant && (hurry() || !rested)) {
            move('auto')
            await settle(el, false, () => false)
        }
    } catch {
        // no layout engine: nothing moved
    } finally {
        if (styled) releaseMargins(el)
    }
}

/**
 * Reveal `target`: no scroll when it is in view, one move otherwise (and a second when that move brought a pinned box
 * over it, `moveInto`), each settled before it answers. Answers whether it scrolled and what still covers it
 * (`RevealResult`). The tour's own layers (the bar's Simulator button) are always in
 * view. `instant` jumps rather than scrolls smoothly (the driver passes it while fast-forwarding a script). Never throws:
 * a page without a layout engine just answers that nothing moved.
 */
export async function reveal(target: Element, options: { instant?: () => boolean } = {}): Promise<RevealResult> {
    const rect = target.getBoundingClientRect()
    const hurry = options.instant ?? (() => false)
    if (isRevealed(target)) return { scrolled: false, coveredBy: null }
    if (inTourDialog(target)) {
        // Within its card only: the bar and the app's header are under the card, never over it.
        try {
            target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
            await settle(target, false, hurry)
        } catch {
            // no layout engine: nothing moved
        }
        return { scrolled: true, coveredBy: null }
    }
    // The move is sized by the two edges alone: an ancestor that clips the target moves with the scroll, so it
    // decides only whether the target is in view, never how far to scroll.
    const el = target as HTMLElement
    // Fast, a fast-forward, and a viewer who asked for less motion jump: a smooth scroll takes the browser's own time,
    // whatever the speed control says.
    const instant = hurry() || prefersReducedMotion() || driverSpeed() < 0.25
    const edges = { top: topInset(target), bottom: bottomInset(target) }
    await moveInto(el, rect.height, freeBand(target), instant, hurry)
    // The move can bring an edge's box into play: a form's sticky footer sticks once the form scrolls into view, over
    // the target the move just placed. One more move, sized by the band as it is now, clears it. The edges are compared
    // without the bar's strip, which comes and goes with the step.
    const top = topInset(target)
    const bottom = bottomInset(target)
    if (coverOf(target) && (bottom < edges.bottom - 0.5 || top > edges.top + 0.5))
        await moveInto(el, rect.height, freeBand(target), instant || hurry(), hurry)
    const coveredBy = coverOf(target)
    return { scrolled: true, coveredBy }
}
