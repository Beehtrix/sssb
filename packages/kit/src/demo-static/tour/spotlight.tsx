'use client'

import { Box } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { TourMiss } from './contracts'
import { appMotions, cancellable, nextFrame, PAGE_REST_CAP_MS, STILL_LOOKS } from './driver'
import { motionMs, prefersReducedMotion, tourPace } from './pace'
import { coveredMiss, holeFoot, isRevealed, isTourLayer, type RevealCover, reveal } from './reveal'
import { colorAlpha, resolvedTourToken, tourToken } from './tokens'

/**
 * The SPOTLIGHT: what a step's `spotlight` selector does to the page (safeinsights/sssb#616).
 *
 * `useSpotlight` is the engine's effect: it finds the target and asks for it to be lit. `SpotlightScrim` is the light
 * itself, ONE element the overlay keeps mounted while a tour runs: a dim over the whole page with a hole cut where the
 * target is (`clip-path`), and a halo, the hole's own ring, around it. The hole follows the target's live rect every
 * frame, and ends at the top of a footer the app pins over it (safeinsights/sssb#745): a target taller than the room
 * above the footer is lit only where it shows, and the footer stays dimmed. A target painted over the footer, or wholly
 * under it, keeps its whole hole. Nothing about the app is restyled and nothing is lifted, so a target inside a stacking
 * context of its own (a modal, a sticky header, a transformed card) is never under the dim: the dim simply is not there.
 *
 * MOTION. Moving the light from one target to the next FADES: the hole fades out, the new target is revealed (./reveal.ts:
 * scrolled to only if it needs to be, and settled), and the hole fades in on it, so no frame shows a flash and none shows
 * a hole sliding across the page. It GLIDES instead (the hole travels from one target to the other) only when all three
 * hold: the new target needs no scroll, both targets are in view, and their centres are no more than a third of the
 * viewport's diagonal apart. A light that has already faded out (the step between them ran a script, or an advance that
 * changed the page) always fades in. The fade is about 180 ms and the glide about 300 ms, both scaled by the speed
 * control; with reduced motion there is neither, and the light just moves.
 *
 * Once the hole is up on its target it checks that the viewer can see it: the first element at the target's middle,
 * past the tour's own layers, must be the target or inside it; one of its ancestors counts only for a target that takes
 * no pointer (`pointer-events: none`, or inert), which hit testing passes through. Anything else covers it (an ancestor's
 * own overlay, a `::after`, included), which is a miss (`… (covered)`), and so is a target still covered after its
 * reveal, named for what covers it (`… (under the tour bar)`, `… (under a fixed header)`, `… (under a fixed footer)`:
 * ./reveal.ts, `coveredMiss`).
 */

/** How long the spotlight effect waits for its target before calling it a miss. */
const SPOTLIGHT_TIMEOUT_MS = 1_500
const SPOTLIGHT_POLL_MS = 60

/** The fade, out and in, and the glide, at presentation speed. */
const FADE_MS = 180
const GLIDE_MS = 300
/** The farthest apart two targets' centres may be for the light to glide between them, as a share of the diagonal. */
const GLIDE_REACH = 1 / 3
/** The room between the target and the hole's edge, and the hole's corner radius. */
const HOLE_PAD = 6
const HOLE_RADIUS = 10

/** What is asked to be lit: the target, and where the light reports what kept the viewer from seeing it. */
interface LightRequest {
    target: HTMLElement
    report: (why: string) => void
    /** Asked for because the app replaced the lit node: the light moves to the new one where it stands. */
    replaces?: boolean
    /** The light has SETTLED on this request (`lightSettled`): revealed, faded in and checked, or found hidden. */
    settled?: boolean
}

// ONE light per page, as there is one driver (safeinsights/sssb#516): the engine holding the driver lights, and the scrim
// the overlay mounts shows it.
let request: LightRequest | null = null
const listeners = new Set<() => void>()

/** Who waits for the light to settle on what a selector matches (`lightSettled`). */
const settleWaiters = new Set<{ selector: string; resolve: () => void }>()

/**
 * Whether `element` is what `selector` finds now: its first match, as the light's own poll lights (`useSpotlight`), not
 * any match. A selector the browser refuses finds nothing.
 */
function found(element: Element, selector: string): boolean {
    try {
        return document.querySelector(selector) === element
    } catch {
        return false
    }
}

function setRequest(next: LightRequest | null) {
    // A light put out or moved on while it was still looking at a covered target is judged now, before whatever put it
    // out (Next's advance) changes the page under it.
    for (const look of [...looking]) if (look.asked !== next) look.judge()
    request = next
    for (const listener of listeners) listener()
}

/** The light is done with `asked`: it is revealed, in, and checked (or found hidden). Whoever waits on it goes on. */
function settle(asked: LightRequest) {
    asked.settled = true
    for (const waiter of settleWaiters) if (found(asked.target, waiter.selector)) waiter.resolve()
}

/**
 * The light has given up on `selector`: nothing it matches came within its wait, which is the step's miss. Whoever waits
 * for the light to settle on it goes on now, with that verdict, rather than at their cap (safeinsights/sssb#920). A
 * target found and then lost is not given up on (the light waits for its new node), so a wait on it still ends at the cap.
 */
function giveUp(selector: string) {
    for (const waiter of [...settleWaiters]) if (waiter.selector === selector) waiter.resolve()
}

/** Ask for `target` to be lit. Answers the request, so only its owner can put it out. */
export function lightTarget(target: HTMLElement, report: (why: string) => void, replaces = false): LightRequest {
    const mine = { target, report, replaces }
    setRequest(mine)
    return mine
}

/**
 * Resolves once the light has SETTLED on what `selector` finds (its first match, safeinsights/sssb#668): its reveal has
 * scrolled the target into view and that scroll has come to rest (./reveal.ts), the light has faded in on it, and its
 * check has run, with its looks at a target the app's motion covers (or it found the target hidden), or the light has
 * given up on the selector (nothing it matches came: the miss). Resolves at once when the light has already settled on it, and after
 * `capMs` whatever happens: a light that never settles (no scrim shows it, its target never comes) holds nobody up for longer,
 * and the waiter is then forgotten. Keyed by selector, not element, so a target the app replaces before the light first
 * finds it is still waited for. A step that lights before its script waits on this, so the script's first reveal never
 * cancels the light's smooth scroll (`goto` in ./use-tours.tsx). Never rejects.
 */
export function lightSettled(selector: string, capMs: number): Promise<void> {
    if (request?.settled && found(request.target, selector)) return Promise.resolve()
    return new Promise((resolve) => {
        const waiter = {
            selector,
            resolve: () => {
                clearTimeout(timer)
                settleWaiters.delete(waiter)
                resolve()
            },
        }
        const timer = setTimeout(waiter.resolve, capMs)
        settleWaiters.add(waiter)
    })
}

/**
 * How long a caller waits for `lightSettled` at most: the light's own wait for its target, its fade out and in, two
 * reveals' scroll settles (a reveal may make a second move, ./reveal.ts), and its looks at a target the app's motion
 * covers (`lookAgain`); all but the fades are real time.
 */
export function lightSettleCapMs(): number {
    return SPOTLIGHT_TIMEOUT_MS + 2 * motionMs(FADE_MS) + 2 * tourPace().scrollSettle + PAGE_REST_CAP_MS
}

/**
 * The element the light is on now, while it is in the page: the one the step's selector first matched when it lit, which
 * the light keeps while it stays connected, though another element may since match first. Null when nothing is lit.
 */
export function litTarget(): HTMLElement | null {
    return request?.target.isConnected ? request.target : null
}

/** Put a light out, if it is still the one lit (a later request is not this one's to put out). */
export function releaseLight(mine: LightRequest) {
    if (request === mine) setRequest(null)
}

/**
 * Light the step's target. Answers whether it is lit (asked for: the scrim then fades the light in). The light is asked
 * for only once the target is actually there, so a stale selector never leaves the page dimmed with nothing lit — and it
 * is recorded as a miss, because a spotlight that stopped pointing at anything is exactly the rot this gate exists to
 * catch.
 */
export function useSpotlight({
    spotlight,
    touring,
    missFor,
}: {
    spotlight: string | null
    touring: boolean
    /**
     * A reporter bound to the step the engine is on now. The light takes one as it is asked for and keeps it, so what it
     * reports after the story has moved on (a covered target's last look, safeinsights/sssb#767) is that step's miss.
     */
    missFor: () => (miss: TourMiss) => void
}): boolean {
    const [spotlit, setSpotlit] = useState(false)

    useEffect(() => {
        if (!spotlight || !touring) {
            // Syncing an external system (the light this effect owns) back to "nothing lit" — the legitimate case the
            // set-state-in-effect rule carves out.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setSpotlit(false)
            return
        }
        let mine: LightRequest | null = null
        let found = false
        const deadline = Date.now() + SPOTLIGHT_TIMEOUT_MS
        const reportFor = () => {
            const addMiss = missFor()
            return (why: string) => addMiss({ action: 'spotlight', target: `${spotlight} (${why})` })
        }
        const poll = setInterval(() => {
            // Lit, the poll goes on watching: an app that replaces the lit node (a keyed re-render on a refetch) gets the
            // light on its new one, never a hole sized to a detached element.
            if (mine?.target.isConnected) return
            const el = document.querySelector<HTMLElement>(spotlight)
            if (!el) {
                // Gone after it was lit: the light goes out until the new node arrives (no second miss).
                if (mine) {
                    releaseLight(mine)
                    mine = null
                    setSpotlit(false)
                } else if (!found && Date.now() > deadline) {
                    clearInterval(poll)
                    missFor()({ action: 'spotlight', target: spotlight })
                    giveUp(spotlight)
                }
                return
            }
            // A replaced node takes over the light where it stands (no fade, no scroll): the new request supersedes the old.
            mine = lightTarget(el, reportFor(), found && mine !== null)
            found = true
            setSpotlit(true)
        }, SPOTLIGHT_POLL_MS)
        return () => {
            clearInterval(poll)
            if (mine) releaseLight(mine)
            setSpotlit(false)
        }
    }, [missFor, spotlight, touring])

    return spotlit
}

interface Rect {
    left: number
    top: number
    width: number
    height: number
}

/** How long a target that stays put keeps the footer found over it before the light looks again. */
const FOOTER_RECHECK_MS = 250

/** The footer last found over each target (`holeFoot`), with the rect it was found for and when. */
const footers = new WeakMap<Element, { key: string; at: number; top: number }>()

/**
 * The top of the footer an app pins over `el` (`holeFoot`; Infinity with none, and for the tour's own layers): looked
 * up again when the target moves or resizes, and every `FOOTER_RECHECK_MS` while it stays put. The lookup hit-tests the
 * page, so the hole's frame loop runs it only on those frames, not on every one.
 */
function footerOver(el: Element, r: DOMRect): number {
    // The tour's own controls (a card's content, the bar) are painted over every app's footer.
    if (isTourLayer(el)) return Infinity
    const key = `${r.top}|${r.left}|${r.width}|${r.height}`
    const now = performance.now()
    const held = footers.get(el)
    if (held && held.key === key && now - held.at < FOOTER_RECHECK_MS) return held.top
    const top = holeFoot(el)
    footers.set(el, { key, at: now, top })
    return top
}

const holeOf = (el: Element): Rect => {
    const r = el.getBoundingClientRect()
    const top = r.top - HOLE_PAD
    const foot = footerOver(el, r)
    // A target wholly under the footer keeps its whole hole: cut to nothing, the halo would be a line across the footer.
    const bottom = foot > top ? Math.min(r.bottom + HOLE_PAD, foot) : r.bottom + HOLE_PAD
    return { left: r.left - HOLE_PAD, top, width: r.width + HOLE_PAD * 2, height: bottom - top }
}

const n = (value: number) => Math.round(value * 10) / 10

/** The dim's shape: the whole page, less a rounded hole at `rect` (even-odd, so the inner path cuts the outer). */
export function holePath(rect: Rect): string {
    const { left: x, top: y, width: w, height: h } = rect
    const r = Math.max(0, Math.min(HOLE_RADIUS, w / 2, h / 2))
    const inner =
        `M${n(x + r)} ${n(y)}H${n(x + w - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + w)} ${n(y + r)}` +
        `V${n(y + h - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + w - r)} ${n(y + h)}` +
        `H${n(x + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y + h - r)}` +
        `V${n(y + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}Z`
    return `path(evenodd, "M-10 -10H100000V100000H-10Z ${inner}")`
}

const centre = (rect: Rect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })

/** Whether the light may glide from `from` to `to` (see the header): both in view, no scroll needed, and close. */
export function mayGlide(from: Element, to: Element): boolean {
    if (!from.isConnected || prefersReducedMotion()) return false
    const a = from.getBoundingClientRect()
    const b = to.getBoundingClientRect()
    if (a.width + a.height === 0 || b.width + b.height === 0) return false
    if (!isRevealed(from) || !isRevealed(to)) return false
    const p = centre(a)
    const q = centre(b)
    const diagonal = Math.hypot(window.innerWidth, window.innerHeight)
    return Math.hypot(p.x - q.x, p.y - q.y) <= diagonal * GLIDE_REACH
}

/**
 * Whether something of the app covers `target` at its middle: the first element there past the tour's own layers is not
 * the target or inside it (nor, for a target hit testing passes through, one of its ancestors). False where there is no
 * layout to ask.
 */
export function isCovered(target: Element): boolean {
    if (typeof document.elementsFromPoint !== 'function') return false
    const r = target.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return false
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1)
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1)
    const first = document.elementsFromPoint(x, y).find((element) => !isTourLayer(element))
    if (!first) return false
    if (target.contains(first)) return false
    return !(first.contains(target) && passesHits(target))
}

/** Whether hit testing passes through `target`, so an ancestor answers for it. */
function passesHits(target: Element): boolean {
    if (target.closest('[inert]')) return true
    try {
        return getComputedStyle(target).pointerEvents === 'none'
    } catch {
        return false
    }
}

/** Whether `target` renders nothing: it, or an ancestor, is `display: none`, or it is `visibility: hidden`. */
function rendersNothing(target: Element): boolean {
    try {
        if (getComputedStyle(target).visibility === 'hidden') return true
        for (let node: Element | null = target; node; node = node.parentElement)
            if (getComputedStyle(node).display === 'none') return true
    } catch {
        // no styles to ask: it is not known to be hidden
    }
    return false
}

const ease = (t: number) => 1 - (1 - t) ** 3

const frame = () =>
    new Promise<void>((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
        else setTimeout(resolve, 16)
    })

/** The looks still under way at covered targets (`lookAgain`), which `judgeLooks` ends at once. */
const looking = new Set<{ asked: LightRequest; judge: () => void }>()

/**
 * End every look still under way at a covered target, now (safeinsights/sssb#767), by `lookAgain`'s rule. The engine
 * calls it as a run ends, before it takes the report, and as another starts, before it clears the misses: the light goes
 * with the tour, and a look cut short there would otherwise end with no verdict.
 */
export function judgeLooks() {
    for (const look of [...looking]) look.judge()
}

/**
 * A lit target that something of the app's covers: is the cover on its way out (safeinsights/sssb#767)? A dialog the
 * Next before closed keeps its overlay over the page through its exit (a Mantine Modal's, about 230 ms), and a Back
 * replay reaches the next step's light within it. So the light looks again every frame until `STILL_LOOKS` looks in a row
 * find nothing of the app's moving (`appMotions`, what a replay's `pageAtRest` waits for), `PAGE_REST_CAP_MS` at most,
 * and a target still covered then is the miss. A look cut short (the light put out or moved on, the run ending) is
 * judged at that moment, and counts the target covered only if nothing of the app's moves then. One whose cover is
 * still moving at the cap is reported: an exit that long is not waited for.
 */
async function lookAgain(asked: LightRequest, alive: () => boolean): Promise<void> {
    let over = false
    const look = {
        asked,
        judge: () => {
            if (over) return
            over = true
            if (isCovered(asked.target) && appMotions().length === 0) asked.report('covered')
        },
    }
    looking.add(look)
    const until = performance.now() + PAGE_REST_CAP_MS
    let still = 0
    try {
        for (;;) {
            still = appMotions().length > 0 ? 0 : still + 1
            if (still >= STILL_LOOKS || performance.now() >= until) {
                over = true
                asked.report('covered')
                return
            }
            await nextFrame()
            if (over || !alive() || !isCovered(asked.target)) return
        }
    } finally {
        over = true
        looking.delete(look)
    }
}

/** Keyframes take literal values, never a `var()`: the halo token is read as the browser computes it on the target. */
function haloKeyframes(target: Element): Keyframe[] {
    const color = resolvedTourToken('halo', target)
    const glow = (ring: number, ringPercent: number, blur: number, spread: number, glowPercent: number) =>
        `0 0 0 ${ring}px ${colorAlpha(color, ringPercent)}, 0 0 ${blur}px ${spread}px ${colorAlpha(color, glowPercent)}`
    return [
        { boxShadow: glow(4, 75, 50, 8, 35) },
        { boxShadow: glow(9, 50, 60, 14, 22) },
        { boxShadow: glow(4, 75, 50, 8, 35) },
    ]
}

/**
 * The light: the dim with its hole, and the halo around the hole. Mounted for as long as a tour runs; hidden while
 * nothing is lit. Pointer-events off: it dims, it never intercepts. The shield above it takes a viewer's clicks, and one
 * on the step's advance target counts as Next.
 */
export function SpotlightScrim({ lit }: { lit: boolean }) {
    const scrimRef = useRef<HTMLDivElement | null>(null)
    const haloRef = useRef<HTMLDivElement | null>(null)

    useEffect(() => {
        const scrim = scrimRef.current
        const halo = haloRef.current
        if (!scrim || !halo) return
        let alive = true
        // What the hole is on, and what it shows: its opacity, and the glide under way (from where, since when).
        let holeTarget: Element | null = null
        let opacity = 0
        let glide: { from: Rect; start: number; ms: number } | null = null
        // Where the hole was last drawn: a glide starts from there, so one that overtakes another carries on from its frame.
        let shownRect: Rect | null = null
        let drawn = ''
        let pulse: Animation | undefined
        // Bumped by every change of request: a sequence a later one overtook stops at its next step.
        let generation = 0

        const paint = () => {
            if (!holeTarget || opacity === 0) {
                // Forget what was drawn: the next paint at the same path and opacity must still make the light visible again.
                drawn = ''
                if (scrim.style.visibility !== 'hidden') {
                    scrim.style.visibility = 'hidden'
                    halo.style.visibility = 'hidden'
                    scrim.removeAttribute('data-shown')
                }
                return
            }
            let rect = holeOf(holeTarget)
            if (glide) {
                const t = glide.ms <= 0 ? 1 : Math.min(1, (performance.now() - glide.start) / glide.ms)
                const k = ease(t)
                const from = glide.from
                rect = {
                    left: from.left + (rect.left - from.left) * k,
                    top: from.top + (rect.top - from.top) * k,
                    width: from.width + (rect.width - from.width) * k,
                    height: from.height + (rect.height - from.height) * k,
                }
                if (t >= 1) glide = null
            }
            shownRect = rect
            const path = holePath(rect)
            const key = `${path}|${opacity}`
            if (key === drawn) return
            drawn = key
            scrim.style.visibility = 'visible'
            halo.style.visibility = 'visible'
            scrim.style.clipPath = path
            scrim.style.opacity = String(opacity)
            halo.style.opacity = String(opacity)
            halo.style.transform = `translate(${n(rect.left)}px, ${n(rect.top)}px)`
            halo.style.width = `${n(rect.width)}px`
            halo.style.height = `${n(rect.height)}px`
            if (opacity === 1) scrim.setAttribute('data-shown', 'true')
            else scrim.removeAttribute('data-shown')
        }

        // The frame loop: the hole follows its target's live rect, whatever moves it (a scroll, a layout change).
        let raf = 0
        const loop = () => {
            if (!alive) return
            paint()
            raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(loop) : 0
        }
        loop()

        /** Tween the opacity to `to` over the fade, scaled by how far it has to go. False when overtaken. */
        const fadeTo = async (to: number, mine: number): Promise<boolean> => {
            const from = opacity
            const ms = motionMs(FADE_MS) * Math.abs(to - from)
            const start = performance.now()
            while (ms > 0 && alive && mine === generation) {
                const t = Math.min(1, (performance.now() - start) / ms)
                opacity = from + (to - from) * t
                paint()
                if (t >= 1) break
                await frame()
            }
            if (!alive || mine !== generation) return false
            opacity = to
            paint()
            return true
        }

        const setHalo = (target: Element | null) => {
            pulse?.cancel()
            pulse = undefined
            if (!target || prefersReducedMotion() || typeof halo.animate !== 'function') return
            pulse = cancellable(halo.animate(haloKeyframes(target), { duration: 1500, iterations: Infinity }))
        }

        /**
         * Once the hole is up on its target: can the viewer see it? Something of the app's over it may be on its way out
         * (a dialog's exit): the check looks again (`lookAgain`), and the light settles once the target shows, or with the
         * miss. A cover the reveal named (the bar, a fixed header or footer) is the layout's, and the reveal has judged it
         * already.
         */
        const check = async (asked: LightRequest, coveredBy: RevealCover | null) => {
            if (request !== asked) return
            if (coveredBy) asked.report(coveredMiss(coveredBy))
            else if (isCovered(asked.target)) await lookAgain(asked, () => alive)
            if (alive && request === asked) settle(asked)
        }

        const follow = async () => {
            const mine = (generation += 1)
            const asked = request
            if (!asked) {
                // The light goes out: fade, then let go of the target.
                if (await fadeTo(0, mine)) {
                    holeTarget = null
                    setHalo(null)
                }
                return
            }
            const target = asked.target
            // A target that renders nothing (`display: none`, a responsive twin that is hidden) has nowhere to put a hole:
            // the light stays out, and the viewer cannot see it, which is a miss.
            if (rendersNothing(target)) {
                if (opacity > 0 && !(await fadeTo(0, mine))) return
                holeTarget = null
                setHalo(null)
                if (request === asked) {
                    asked.report('hidden')
                    settle(asked)
                }
                return
            }
            if (holeTarget === target) {
                if (await fadeTo(1, mine)) void check(asked, null)
                return
            }
            // The app replaced the lit node (a keyed re-render): the hole moves to the new one where it stands, with no
            // fade and no scroll, since the viewer is already looking there.
            if (asked.replaces && holeTarget && !holeTarget.isConnected && opacity > 0) {
                glide = null
                holeTarget = target
                setHalo(target)
                if (await fadeTo(1, mine)) void check(asked, null)
                return
            }
            // Still showing the last target (lit, or fading out) and close by: travel there.
            if (holeTarget && opacity > 0 && motionMs(GLIDE_MS) > 0 && mayGlide(holeTarget, target)) {
                glide = { from: shownRect ?? holeOf(holeTarget), start: performance.now(), ms: motionMs(GLIDE_MS) }
                holeTarget = target
                setHalo(target)
                if (!(await fadeTo(1, mine))) return
                while (glide && alive && mine === generation) await frame()
                if (alive && mine === generation) void check(asked, null)
                return
            }
            // Otherwise: out, reveal, in.
            if (opacity > 0 && !(await fadeTo(0, mine))) return
            holeTarget = null
            setHalo(null)
            const { coveredBy } = await reveal(target)
            if (!alive || mine !== generation) return
            glide = null
            holeTarget = target
            setHalo(target)
            if (await fadeTo(1, mine)) void check(asked, coveredBy)
        }

        void follow()
        const onRequest = () => void follow()
        listeners.add(onRequest)
        return () => {
            alive = false
            listeners.delete(onRequest)
            if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
            pulse?.cancel()
        }
    }, [])

    return (
        <>
            <Box
                ref={scrimRef}
                data-testid="tour-spotlight"
                data-lit={lit ? 'true' : undefined}
                aria-hidden
                style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 1100,
                    background: tourToken('scrim'),
                    pointerEvents: 'none',
                    visibility: 'hidden',
                    opacity: 0,
                }}
            />
            <Box
                ref={haloRef}
                data-testid="tour-spotlight-halo"
                aria-hidden
                style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    zIndex: 1100,
                    borderRadius: HOLE_RADIUS,
                    boxShadow: `0 0 0 4px ${colorAlpha(tourToken('halo'), 75)}`,
                    pointerEvents: 'none',
                    visibility: 'hidden',
                    opacity: 0,
                }}
            />
        </>
    )
}
