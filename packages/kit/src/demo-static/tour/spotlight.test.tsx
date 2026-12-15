import { MantineProvider } from '@mantine/core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setDriverSpeed } from './pace'
import {
    holePath,
    isCovered,
    judgeLooks,
    lightSettleCapMs,
    lightSettled,
    lightTarget,
    mayGlide,
    releaseLight,
    SpotlightScrim,
    useSpotlight,
} from './spotlight'

/**
 * The light (safeinsights/sssb#616): one dim with a hole that follows its target, never restyling it, fading between
 * targets and gliding only between close ones in view. happy-dom has no layout, so every element says where it is.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function rectOf(top: number, left: number, height = 40, width = 200): DOMRect {
    return {
        top,
        left,
        bottom: top + height,
        right: left + width,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
    } as DOMRect
}

function placed(
    where: () => DOMRect,
    attrs: Record<string, string> = {},
    parent: Element = document.body,
): HTMLElement {
    const el = document.createElement('div')
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
    el.getBoundingClientRect = where
    parent.append(el)
    return el
}

const scrim = () => document.querySelector<HTMLElement>('[data-testid="tour-spotlight"]')!
const halo = () => document.querySelector<HTMLElement>('[data-testid="tour-spotlight-halo"]')!

let root: Root | null = null
const originalElementsFromPoint = document.elementsFromPoint
const originalGetAnimations = document.getAnimations

async function mountScrim() {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <MantineProvider>
                <SpotlightScrim lit />
            </MantineProvider>,
        )
    })
}

async function until(done: () => boolean, ms = 3_000) {
    const deadline = Date.now() + ms
    while (!done() && Date.now() < deadline) await act(() => sleep(10))
}

beforeEach(() => {
    // Nothing covers anything unless a test says so.
    document.elementsFromPoint = () => []
})

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
    document.elementsFromPoint = originalElementsFromPoint
    document.getAnimations = originalGetAnimations
    setDriverSpeed(1)
})

describe('the hole', () => {
    it('is the whole page less a rounded rect at the target', () => {
        const path = holePath({ left: 10, top: 20, width: 100, height: 50 })
        expect(path.startsWith('path(evenodd, "M-10 -10H100000V100000H-10Z M20 20H100')).toBe(true)
        // A rect smaller than twice the radius takes the radius it has room for.
        expect(holePath({ left: 0, top: 0, width: 8, height: 8 })).toContain('A4 4 0 0 1')
    })

    it('follows the target as it moves, and never restyles it', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        let top = 120
        const target = placed(() => rectOf(top, 40))
        const before = target.getAttribute('style')
        const light = lightTarget(target, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(scrim().style.visibility).toBe('visible')
        // The hole is the target's rect, padded by 6px.
        expect(scrim().style.clipPath).toContain('M44 114')
        top = 300
        await until(() => scrim().style.clipPath.includes('M44 294'))
        expect(scrim().style.clipPath).toContain('M44 294')
        expect(halo().style.transform).toBe('translate(34px, 294px)')
        // Nothing lifted, nothing repositioned: the target is exactly as the app left it.
        expect(target.getAttribute('style')).toBe(before)
        expect(scrim().style.background).toContain('var(--sssb-tour-scrim, rgba(16,30,42,0.66))')

        await act(async () => releaseLight(light))
        await until(() => scrim().style.visibility === 'hidden')
        expect(scrim().style.visibility).toBe('hidden')
        expect(target.getAttribute('style')).toBe(before)
    })

    it("ends at the top of an app's footer pinned over a tall target, which stays dimmed (safeinsights/sssb#745)", async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const foot = window.innerHeight - 60
        // A footer stuck to the foot of the viewport, and a card taller than the room above it, its top in view.
        const footer = placed(() => rectOf(foot, 0, 60, window.innerWidth))
        footer.style.position = 'fixed'
        const target = placed(() => rectOf(10, 60, 900))
        target.scrollIntoView = vi.fn()
        document.elementsFromPoint = (_x: number, y: number) => (y >= foot ? [footer, target] : [target])
        lightTarget(target, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        // From 6px above the card down to the footer's top, not 6px below the card's foot.
        expect(halo().style.transform).toBe('translate(54px, 4px)')
        expect(halo().style.height).toBe(`${foot - 4}px`)
        expect(scrim().style.clipPath).toContain(`V${foot - 10}`)
    })

    it('keeps its padded foot for a target painted over the footer, that ends in its band (a portaled menu)', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const foot = window.innerHeight - 60
        const footer = placed(() => rectOf(foot, 0, 60, window.innerWidth))
        footer.style.position = 'fixed'
        const menu = placed(() => rectOf(10, 60, foot + 30 - 10))
        menu.scrollIntoView = vi.fn()
        // The menu is over the footer down to its own foot; the rows the footer is probed on are below it.
        document.elementsFromPoint = (_x: number, y: number) =>
            y < foot ? [menu] : y < foot + 30 ? [menu, footer] : [footer]
        lightTarget(menu, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(halo().style.height).toBe(`${foot + 30 - 10 + 12}px`)
    })

    it('keeps its whole hole for a target wholly under the footer, never a line across it', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const foot = window.innerHeight - 60
        const footer = placed(() => rectOf(foot, 0, 60, window.innerWidth))
        footer.style.position = 'fixed'
        const target = placed(() => rectOf(foot + 10, 60, 20))
        target.scrollIntoView = vi.fn()
        document.elementsFromPoint = (_x: number, y: number) => (y >= foot ? [footer, target] : [])
        lightTarget(target, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(halo().style.height).toBe('32px')
    })

    it('ends at a footer that appears while the target stays put, once it looks again', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const foot = window.innerHeight - 60
        const target = placed(() => rectOf(10, 60, 900))
        target.scrollIntoView = vi.fn()
        document.elementsFromPoint = () => [target]
        lightTarget(target, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(halo().style.height).toBe('912px')
        const footer = placed(() => rectOf(foot, 0, 60, window.innerWidth))
        footer.style.position = 'fixed'
        document.elementsFromPoint = (_x: number, y: number) => (y >= foot ? [footer, target] : [target])
        await until(() => halo().style.height === `${foot - 4}px`, 1_000)
        expect(halo().style.height).toBe(`${foot - 4}px`)
    })

    it('keeps its padded foot when no footer is pinned over the target', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const target = placed(() => rectOf(100, 60, 200))
        lightTarget(target, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(halo().style.height).toBe('212px')
    })

    it("keeps its padded foot for a target in the tour's own layers, which are painted over an app's footer", async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const foot = window.innerHeight - 60
        const footer = placed(() => rectOf(foot, 0, 60, window.innerWidth))
        footer.style.position = 'fixed'
        const card = placed(() => rectOf(0, 0, window.innerHeight, window.innerWidth), { 'data-tour-control': '' })
        const target = placed(() => rectOf(10, 60, 900), {}, card)
        target.scrollIntoView = vi.fn()
        document.elementsFromPoint = (_x: number, y: number) => (y >= foot ? [target, footer] : [target])
        lightTarget(target, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(halo().style.height).toBe('912px')
    })

    it('cancels the halo when the light moves on', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const cancels: Array<ReturnType<typeof vi.fn>> = []
        const animate = vi.spyOn(halo(), 'animate').mockImplementation(() => {
            const cancel = vi.fn()
            cancels.push(cancel)
            return { cancel, finished: new Promise(() => undefined) } as unknown as Animation
        })
        const first = lightTarget(
            placed(() => rectOf(100, 40)),
            () => undefined,
        )
        await until(() => scrim().getAttribute('data-shown') === 'true')
        expect(animate).toHaveBeenCalledTimes(1)
        await act(async () => releaseLight(first))
        await until(() => scrim().style.visibility === 'hidden')
        expect(cancels[0]).toHaveBeenCalled()
    })

    it('a later light is not put out by an earlier one releasing', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const first = lightTarget(
            placed(() => rectOf(100, 40)),
            () => undefined,
        )
        lightTarget(
            placed(() => rectOf(400, 40)),
            () => undefined,
        )
        releaseLight(first)
        await until(() => scrim().style.clipPath.includes('M34 394'))
        expect(scrim().getAttribute('data-shown')).toBe('true')
    })

    it('shows again when the same element is lit at the same rect after a release, with no fade (safeinsights/sssb#666)', async () => {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes('reduce'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        try {
            await mountScrim()
            const target = placed(() => rectOf(120, 40))
            const first = lightTarget(target, () => undefined)
            await until(() => scrim().getAttribute('data-shown') === 'true')
            expect(scrim().style.visibility).toBe('visible')

            await act(async () => releaseLight(first))
            await until(() => scrim().style.visibility === 'hidden')
            expect(scrim().style.visibility).toBe('hidden')
            expect(scrim().hasAttribute('data-shown')).toBe(false)

            // The same node, in the same place: the path and opacity are what was drawn before the light went out.
            lightTarget(target, () => undefined)
            await until(() => scrim().getAttribute('data-shown') === 'true')
            expect(scrim().getAttribute('data-shown')).toBe('true')
            expect(scrim().style.visibility).toBe('visible')
            expect(halo().style.visibility).toBe('visible')
        } finally {
            window.matchMedia = original
        }
    })
})

describe('the motion between two targets', () => {
    /** Light `a`, then `b`, sampling the dim's opacity every few ms until it is shown on `b`. */
    async function sampleMove(a: HTMLElement, b: HTMLElement) {
        await mountScrim()
        lightTarget(a, () => undefined)
        await until(() => scrim().getAttribute('data-shown') === 'true')
        const opacities: number[] = []
        const paths: string[] = []
        const bHole = holePath({
            left: b.getBoundingClientRect().left - 6,
            top: b.getBoundingClientRect().top - 6,
            width: b.getBoundingClientRect().width + 12,
            height: b.getBoundingClientRect().height + 12,
        })
        lightTarget(b, () => undefined)
        const deadline = Date.now() + 3_000
        while (Date.now() < deadline) {
            await act(() => sleep(8))
            opacities.push(Number(scrim().style.opacity))
            paths.push(scrim().style.clipPath)
            if (scrim().style.clipPath === bHole && scrim().getAttribute('data-shown') === 'true') break
        }
        return { opacities, paths, bHole }
    }

    it('glides between two close targets in view: the dim never lifts, and the hole passes between them', async () => {
        const a = placed(() => rectOf(100, 40))
        const b = placed(() => rectOf(220, 40))
        expect(mayGlide(a, b)).toBe(true)
        const { opacities, paths, bHole } = await sampleMove(a, b)
        expect(Math.min(...opacities)).toBe(1)
        expect(paths.at(-1)).toBe(bHole)
        // At least one frame between the two holes.
        expect(paths.some((path) => !path.includes('M50 94') && path !== bHole)).toBe(true)
    })

    it('fades between two targets far apart: out, then in on the new one', async () => {
        const a = placed(() => rectOf(20, 20, 40, 100))
        const b = placed(() => rectOf(650, 880, 40, 100))
        expect(mayGlide(a, b)).toBe(false)
        const { opacities, paths, bHole } = await sampleMove(a, b)
        // Down to (nearly) clear: a hidden dim is not painted again, so the last opacity sampled may be a frame short of 0.
        expect(Math.min(...opacities)).toBeLessThan(0.1)
        expect(paths.at(-1)).toBe(bHole)
        // Never a hole between the two: it is on one target or the other.
        const aHole = holePath({ left: 14, top: 14, width: 112, height: 52 })
        expect(paths.every((path) => path === aHole || path === bHole)).toBe(true)
    })

    it('fades when the new target needs a scroll, however close', async () => {
        const a = placed(() => rectOf(700, 40))
        const b = placed(() => rectOf(790, 40)) // below the viewport's foot
        expect(mayGlide(a, b)).toBe(false)
    })

    it('does not glide with reduced motion', () => {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes('reduce'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        try {
            expect(
                mayGlide(
                    placed(() => rectOf(100, 40)),
                    placed(() => rectOf(220, 40)),
                ),
            ).toBe(false)
        } finally {
            window.matchMedia = original
        }
    })
})

describe('the covered check', () => {
    it('passes the target and what is inside it, and an ancestor only for a target hit testing passes through', () => {
        const parent = placed(() => rectOf(100, 40, 200, 400))
        const target = placed(() => rectOf(120, 60), {}, parent)
        const inside = document.createElement('span')
        target.append(inside)
        document.elementsFromPoint = () => [inside, target, parent, document.body]
        expect(isCovered(target)).toBe(false)
        // The parent answering at the target's middle: its own overlay (a ::after) is over the target...
        document.elementsFromPoint = () => [parent, document.body]
        expect(isCovered(target)).toBe(true)
        // ...unless the target takes no pointer, and the parent answers for it.
        target.style.pointerEvents = 'none'
        expect(isCovered(target)).toBe(false)
    })

    it('skips the tour’s own layers, and fails what the app puts over the target', () => {
        const target = placed(() => rectOf(120, 60))
        const shield = placed(() => rectOf(0, 0, 768, 1024), { 'data-testid': 'tour-shield' })
        const modal = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [shield, target, document.body]
        expect(isCovered(target)).toBe(false)
        document.elementsFromPoint = () => [shield, modal, target, document.body]
        expect(isCovered(target)).toBe(true)
    })

    it('does not count a frame beside the target (its sibling controls stay lit), and does count one over it', () => {
        const row = placed(() => rectOf(100, 0, 300, 1000))
        const frame = document.createElement('iframe')
        frame.srcdoc = '' // srcdoc: happy-dom refuses to load a frame from a URL (about:blank too), with an unlabelled error
        frame.setAttribute('inert', '')
        frame.getBoundingClientRect = () => rectOf(100, 0, 300, 600)
        row.append(frame)
        const button = placed(() => rectOf(200, 700, 40, 120), {}, row)
        // A hit test over the rects: the last-placed box on top, as in document order with no z-index.
        const boxes = [row, frame, button]
        document.elementsFromPoint = (x: number, y: number) =>
            boxes
                .filter((box) => {
                    const r = box.getBoundingClientRect()
                    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
                })
                .reverse()
        expect(isCovered(button)).toBe(false)
        // The frame laid over the button instead: that is covered.
        frame.getBoundingClientRect = () => rectOf(100, 0, 300, 1000)
        boxes.splice(0, 3, row, button, frame)
        expect(isCovered(button)).toBe(true)
    })

    it('keeps the light out of a target that renders nothing, and reports it hidden', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const nav = placed(() => rectOf(0, 0, 0, 0))
        nav.style.display = 'none'
        const target = placed(() => rectOf(0, 0, 0, 0), {}, nav)
        const report = vi.fn()
        lightTarget(target, report)
        await until(() => report.mock.calls.length > 0)
        expect(report).toHaveBeenCalledWith('hidden')
        expect(scrim().style.visibility).toBe('hidden')
    })

    it('reports a target with visibility: hidden, too', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        target.style.visibility = 'hidden'
        const report = vi.fn()
        lightTarget(target, report)
        await until(() => report.mock.calls.length > 0)
        expect(report).toHaveBeenCalledWith('hidden')
    })

    it('reports a covered target once the hole is up on it', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        const cover = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [cover, target]
        const report = vi.fn()
        lightTarget(target, report)
        await until(() => report.mock.calls.length > 0)
        expect(report).toHaveBeenCalledWith('covered')
    })

    /** The app's motion on `element` while `moving()` (an exit's transition): what `document.getAnimations()` lists. */
    function moves(element: Element, moving: () => boolean) {
        document.getAnimations = () =>
            moving()
                ? [
                      {
                          playState: 'running',
                          effect: { target: element, getComputedTiming: () => ({ endTime: 230 }) },
                          finished: new Promise(() => undefined),
                      } as unknown as Animation,
                  ]
                : []
    }

    it("looks again while a dialog's exit still covers the target, and reports nothing once it lifts (safeinsights/sssb#767)", async () => {
        // A Back replay reaches the step's light a few ms after the Next that closed a dialog: its overlay fades out over
        // the target for a couple of hundred ms (a Mantine Modal's exit), then leaves the page.
        setDriverSpeed(0.001)
        await mountScrim()
        const target = placed(() => rectOf(120, 60), { 'data-testid': 'lit' })
        const overlay = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => (overlay.isConnected ? [overlay, target] : [target])
        moves(overlay, () => overlay.isConnected)
        setTimeout(() => overlay.remove(), 250)
        const report = vi.fn()
        lightTarget(target, report)
        const settled = lightSettled('[data-testid="lit"]', lightSettleCapMs())
        let done = false
        void settled.then(() => {
            done = true
        })
        await until(() => done || report.mock.calls.length > 0)
        // It settled, and only once the dialog had gone: a light-first step's script goes on with the target in view.
        expect(report).not.toHaveBeenCalled()
        expect(done).toBe(true)
        expect(overlay.isConnected).toBe(false)
    })

    it('reports a target the app keeps covered within a few frames when nothing moves, and within the cap when it does', async () => {
        setDriverSpeed(0.001)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        const cover = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [cover, target]
        const report = vi.fn()
        let startedAt = Date.now()
        lightTarget(target, report)
        await until(() => report.mock.calls.length > 0, 2_000)
        expect(report).toHaveBeenCalledWith('covered')
        expect(Date.now() - startedAt).toBeLessThan(300)

        // A cover the app keeps moving (a motion that never seems to end) is judged at the cap.
        moves(cover, () => true)
        const again = vi.fn()
        startedAt = Date.now()
        lightTarget(target, again)
        await until(() => again.mock.calls.length > 0, 2_000)
        expect(again).toHaveBeenCalledWith('covered')
        expect(again).toHaveBeenCalledTimes(1)
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(450)
    })

    it("reports nothing for a light put out while the app's motion still covers its target", async () => {
        setDriverSpeed(0.001)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        const overlay = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [overlay, target]
        moves(overlay, () => true)
        const report = vi.fn()
        const asked = lightTarget(target, report)
        await act(() => sleep(100))
        releaseLight(asked)
        await act(() => sleep(700))
        expect(report).not.toHaveBeenCalled()
    })

    it('judges a light put out mid-look at once, and reports a target still covered with nothing moving', async () => {
        // Next pressed while the light still looks: its advance must not change the page before the verdict.
        setDriverSpeed(0.001)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        const cover = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [cover, target]
        let moving = true
        moves(cover, () => moving)
        const report = vi.fn()
        const asked = lightTarget(target, report)
        await act(() => sleep(100))
        expect(report).not.toHaveBeenCalled()
        moving = false
        releaseLight(asked)
        expect(report).toHaveBeenCalledWith('covered')
        await act(() => sleep(200))
        expect(report).toHaveBeenCalledTimes(1)
    })

    it('judges a look under way when asked (a run ending), once, and never while the app still moves', async () => {
        setDriverSpeed(0.001)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        const cover = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [cover, target]
        let moving = true
        moves(cover, () => moving)
        const report = vi.fn()
        lightTarget(target, report)
        await act(() => sleep(100))
        // Still moving: the cover is on its way out, so no verdict.
        judgeLooks()
        expect(report).not.toHaveBeenCalled()

        const again = vi.fn()
        lightTarget(target, again)
        await act(() => sleep(100))
        moving = false
        judgeLooks()
        expect(again).toHaveBeenCalledWith('covered')
        await act(() => sleep(700))
        expect(again).toHaveBeenCalledTimes(1)
        expect(report).not.toHaveBeenCalled()
    })
})

describe('what keeps a lit target from view (safeinsights/sssb#667)', () => {
    it("names an app's fixed header, not the tour bar, when it covers the target", async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const header = placed(() => rectOf(0, 0, 64, 1024))
        header.style.position = 'fixed'
        const target = placed(() => rectOf(10, 60, 30))
        target.scrollIntoView = vi.fn()
        document.elementsFromPoint = (_x: number, y: number) => (y < 64 ? [header] : [target])
        const report = vi.fn()
        lightTarget(target, report)
        await until(() => report.mock.calls.length > 0)
        expect(report).toHaveBeenCalledWith('under a fixed header')
        expect(report).toHaveBeenCalledTimes(1)
    })
})

describe('the light settles (safeinsights/sssb#668)', () => {
    /** Whether a promise has resolved yet. */
    function tracked(promise: Promise<void>) {
        const state = { done: false }
        void promise.then(() => {
            state.done = true
        })
        return state
    }

    it('settles only once the reveal has come to rest and the light is in: not while its scroll is under way', async () => {
        setDriverSpeed(0.5)
        await mountScrim()
        placed(() => rectOf(window.innerHeight - 76, 0, 76, 1024), { 'data-testid': 'tour-bar' })
        // A smooth scroll that glides from 1600 to 300 over 300 ms, frame by frame.
        let since = 0
        const topNow = () => (since ? Math.max(300, 1600 - ((Date.now() - since) * 1300) / 300) : 1600)
        const target = placed(() => rectOf(topNow(), 60), { 'data-testid': 'gliding' })
        target.scrollIntoView = (() => {
            since = Date.now()
        }) as typeof target.scrollIntoView
        document.elementsFromPoint = () => [target]
        // Frames at a screen's pace: happy-dom runs them back to back, where a gliding target looks still between two.
        const frame = window.requestAnimationFrame
        window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
            setTimeout(() => callback(performance.now()), 16)) as unknown as typeof window.requestAnimationFrame
        try {
            const report = vi.fn()
            const settled = tracked(lightSettled('[data-testid="gliding"]', 10_000))
            lightTarget(target, report)
            await act(() => sleep(150))
            expect(settled.done).toBe(false)
            await until(() => settled.done)
            expect(settled.done).toBe(true)
            expect(topNow()).toBe(300)
            expect(scrim().getAttribute('data-shown')).not.toBeNull()
            expect(report).not.toHaveBeenCalled()
        } finally {
            window.requestAnimationFrame = frame
        }
    })

    it('answers at once for a light already settled on its target', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const target = placed(() => rectOf(120, 60), { 'data-testid': 'lit' })
        document.elementsFromPoint = () => [target]
        const first = tracked(lightSettled('[data-testid="lit"]', 10_000))
        lightTarget(target, vi.fn())
        await until(() => first.done)
        const again = tracked(lightSettled('[data-testid="lit"]', 10_000))
        await act(() => sleep(0))
        expect(again.done).toBe(true)
    })

    it('settles once the light is on an element that the selector matches', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        // The light settles on an element the selector matches.
        const lit = placed(() => rectOf(120, 60), { 'data-testid': 'form' })
        document.elementsFromPoint = () => [lit]
        const settled = tracked(lightSettled('[data-testid="form"]', 10_000))
        lightTarget(lit, vi.fn())
        await until(() => settled.done)
        expect(settled.done).toBe(true)
    })

    it('gives up at its cap when the light never settles', async () => {
        setDriverSpeed(1)
        await mountScrim()
        const slow = placed(() => rectOf(1600, 60), { 'data-testid': 'slow' })
        slow.scrollIntoView = vi.fn() // never lands in view
        const started = Date.now()
        const settled = tracked(lightSettled('[data-testid="slow"]', 200))
        lightTarget(slow, vi.fn())
        await act(() => sleep(100))
        expect(settled.done).toBe(false)
        await until(() => settled.done)
        expect(Date.now() - started).toBeGreaterThanOrEqual(190)
        expect(Date.now() - started).toBeLessThan(1_000)
    })

    it("does not answer at once for a light still on its way, nor for one settled on another of the selector's matches", async () => {
        setDriverSpeed(1)
        await mountScrim()
        // Two rows the selector matches: the light settled on the second, but the selector finds the first.
        const first = placed(() => rectOf(1600, 60), { class: 'row' })
        first.scrollIntoView = vi.fn() // never lands in view: its light never settles
        const second = placed(() => rectOf(120, 60), { class: 'row' })
        document.elementsFromPoint = () => [second]
        const onNoMatch = tracked(lightSettled('[data-testid="none"]', 10_000))
        lightTarget(second, vi.fn())
        await until(() => scrim().getAttribute('data-shown') !== null)
        await act(() => sleep(400))
        const other = tracked(lightSettled('.row', 150))
        await act(() => sleep(0))
        expect(other.done).toBe(false)
        // And one still revealing its target: not settled, so no answer yet.
        lightTarget(first, vi.fn())
        const onWay = tracked(lightSettled('.row', 150))
        await act(() => sleep(0))
        expect(onWay.done).toBe(false)
        expect(onNoMatch.done).toBe(false)
    })

    it('matches nothing for a selector the browser refuses, and so waits out its cap', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const target = placed(() => rectOf(120, 60))
        document.elementsFromPoint = () => [target]
        const settled = tracked(lightSettled('[[not a selector', 150))
        lightTarget(target, vi.fn())
        await act(() => sleep(80))
        expect(settled.done).toBe(false)
        await until(() => settled.done)
        expect(settled.done).toBe(true)
    })

    it('settles on a target found hidden, with its miss', async () => {
        setDriverSpeed(0.02)
        await mountScrim()
        const target = placed(() => rectOf(0, 0, 0, 0), { 'data-testid': 'gone' })
        target.style.display = 'none'
        const report = vi.fn()
        const settled = tracked(lightSettled('[data-testid="gone"]', 10_000))
        lightTarget(target, report)
        await until(() => settled.done)
        expect(settled.done).toBe(true)
        expect(report).toHaveBeenCalledWith('hidden')
    })

    it("is not settled after 100 ms with no scrim to show the light, and the cap is the light's own waits summed", async () => {
        const target = placed(() => rectOf(120, 60), { 'data-testid': 'unshown' })
        const settled = tracked(lightSettled('[data-testid="unshown"]', 300))
        lightTarget(target, vi.fn())
        await act(() => sleep(100))
        expect(settled.done).toBe(false)
        setDriverSpeed(1)
        // The light's wait for its target (1.5 s), its fade out and in (180 ms each), two scroll settles (1.2 s each), and
        // its looks at a target the app's motion covers (0.5 s, #767).
        expect(lightSettleCapMs()).toBe(1_500 + 2 * 180 + 2 * 1_200 + 500)
    })
})

describe('useSpotlight', () => {
    it('reports a miss as the step the light was asked for, even once the story has moved on (safeinsights/sssb#767)', async () => {
        setDriverSpeed(0.001)
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        // The engine's step, which moves on while the same light stays asked for (two steps that light one selector).
        let step = 4
        const misses: string[] = []
        const missFor = () => {
            const at = step
            return (miss: { target: string }) => void misses.push(`${at}: ${miss.target}`)
        }
        function Lit() {
            useSpotlight({ spotlight: '[data-testid="lit"]', touring: true, missFor })
            return <SpotlightScrim lit />
        }
        const target = placed(() => rectOf(120, 60), { 'data-testid': 'lit' })
        const cover = placed(() => rectOf(0, 0, 768, 1024))
        document.elementsFromPoint = () => [cover, target]
        // The app keeps the cover moving: the light judges it at its cap, after the step has moved on.
        document.getAnimations = () => [
            {
                playState: 'running',
                effect: { target: cover, getComputedTiming: () => ({ endTime: 230 }) },
                finished: new Promise(() => undefined),
            } as unknown as Animation,
        ]
        const container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(
                <MantineProvider>
                    <Lit />
                </MantineProvider>,
            )
        })
        await act(() => sleep(200))
        step = 5
        await until(() => misses.length > 0, 4_000)
        expect(misses).toEqual(['4: [data-testid="lit"] (covered)'])
    })

    it('finds its target again when the app replaces the lit node, without a second miss', async () => {
        setDriverSpeed(0.02)
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const misses: string[] = []
        // Stable, as the engine's is: the effect then runs once, and only its own poll can find the new node.
        const addMiss = (miss: { target: string }) => void misses.push(miss.target)
        const missFor = () => addMiss
        function Lit() {
            useSpotlight({ spotlight: '[data-testid="lit"]', touring: true, missFor })
            return <SpotlightScrim lit />
        }
        const container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
        // A detached node has no box, as in a browser.
        const first: HTMLElement = placed(() => (first.isConnected ? rectOf(120, 40) : rectOf(0, 0, 0, 0)), {
            'data-testid': 'lit',
        })
        await act(async () => {
            root!.render(
                <MantineProvider>
                    <Lit />
                </MantineProvider>,
            )
        })
        await until(() => scrim().style.clipPath.includes('M44 114'))
        expect(scrim().style.clipPath).toContain('M44 114')
        // A keyed re-render: the node goes, and a new one with the same hook arrives somewhere else.
        first.remove()
        placed(() => rectOf(300, 40), { 'data-testid': 'lit' })
        await until(() => scrim().style.clipPath.includes('M44 294'))
        expect(scrim().style.clipPath).toContain('M44 294')
        expect(misses).toEqual([])
    })
})
