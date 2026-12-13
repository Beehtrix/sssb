import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFollowEnd } from './follow-end'

/**
 * `useFollowEnd` (safeinsights/sssb#675): a log that scrolls to its newest line while the viewer is at the end of it, stops
 * while they have scrolled up to read, and follows again once they are back at the end. happy-dom has no layout, so the
 * box says how tall it is and how far it has scrolled, and its `scrollTo` is a spy.
 */

const HEIGHT = 100
let root: Root | null = null
let box: HTMLElement
let scrollTo: ReturnType<typeof vi.fn>
const originalMatchMedia = window.matchMedia

function Log({ count, tag = 'div' }: { count: number | string; tag?: 'div' | 'section' }) {
    const ref = useRef<HTMLElement | null>(null)
    useFollowEnd(ref, count)
    const Tag = tag
    return <Tag ref={ref as never} data-testid="log" />
}

async function render(count: number | string) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    if (!root) {
        const container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
    }
    await act(async () => root!.render(<Log count={count} />))
    box = document.querySelector<HTMLElement>('[data-testid="log"]')!
}

/** Say how tall the content is now: `lines` of 20 px in a box 100 px tall, scrolled to `top`. */
function layout(lines: number, top: number) {
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: lines * 20 })
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: HEIGHT })
    box.scrollTop = top
}

async function scrolledTo(top: number) {
    box.scrollTop = top
    await act(async () => {
        box.dispatchEvent(new Event('scroll'))
    })
}

function reducedMotion(reduce: boolean) {
    window.matchMedia = ((query: string) => ({
        matches: reduce && query.includes('reduce'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia
}

async function mount(count: number | string) {
    await render(count)
    scrollTo = vi.fn()
    box.scrollTo = scrollTo as unknown as typeof box.scrollTo
}

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
    window.matchMedia = originalMatchMedia
})

describe('useFollowEnd', () => {
    it('scrolls to the end on a new entry while the viewer is at the end', async () => {
        reducedMotion(false)
        await mount(1)
        layout(10, 100)
        await scrolledTo(100) // 200 px of content in a box of 100: this is its end
        layout(11, 100)
        await render(2)
        expect(scrollTo).toHaveBeenCalledWith({ top: 11 * 20, behavior: 'smooth' })
    })

    it('follows from the start, before the viewer has scrolled at all', async () => {
        reducedMotion(false)
        await mount(0)
        layout(6, 0)
        await render(1)
        expect(scrollTo).toHaveBeenCalledTimes(1)
    })

    it('stays put on a new entry once the viewer has scrolled up, and follows again when they are back at the end', async () => {
        reducedMotion(false)
        await mount(1)
        layout(10, 50)
        await scrolledTo(50) // 200 px of content in a box of 100: its end is 100, so this is up from it
        layout(11, 50)
        await render(2)
        expect(scrollTo).not.toHaveBeenCalled()

        // Back at the end of what is there now.
        await scrolledTo(11 * 20 - HEIGHT)
        layout(12, 11 * 20 - HEIGHT)
        await render(3)
        expect(scrollTo).toHaveBeenCalledTimes(1)
    })

    it('scrolls at once with reduced motion', async () => {
        reducedMotion(true)
        await mount(0)
        layout(6, 0)
        await render(1)
        expect(scrollTo).toHaveBeenCalledWith({ top: 6 * 20, behavior: 'auto' })
    })

    it('does not take its own smooth scroll for the viewer leaving the end', async () => {
        reducedMotion(false)
        await mount(0)
        layout(6, 0)
        await render(1)
        // The browser reports the scroll on its way to the end: short of it, and not the viewer's doing.
        await scrolledTo(10)
        layout(7, 10)
        await render(2)
        expect(scrollTo).toHaveBeenCalledTimes(2)
    })

    it.each(['wheel', 'touchstart', 'pointerdown', 'keydown'])(
        'takes %s mid-scroll for the viewer leaving the end',
        async (input) => {
            reducedMotion(false)
            await mount(0)
            layout(6, 0)
            await render(1)
            await act(async () => {
                box.dispatchEvent(new Event(input))
            })
            await scrolledTo(10)
            layout(7, 10)
            await render(2)
            expect(scrollTo).toHaveBeenCalledTimes(1)
        },
    )

    it('follows a log that keeps a fixed number of lines, whose count does not change', async () => {
        reducedMotion(false)
        await mount('3|a')
        layout(6, 0)
        await render('3|b')
        expect(scrollTo).toHaveBeenCalledTimes(1)
    })

    it('takes its listeners off when it unmounts', async () => {
        reducedMotion(false)
        await mount(0)
        const remove = vi.spyOn(box, 'removeEventListener')
        await act(async () => root?.unmount())
        root = null
        expect(remove.mock.calls.map(([type]) => type).sort()).toEqual(
            ['keydown', 'pointerdown', 'scroll', 'touchstart', 'wheel'].sort(),
        )
    })

    it('listens to a box the app draws anew, as it did the one it replaced', async () => {
        reducedMotion(false)
        await mount(0)
        const first = box
        await act(async () => root!.render(<Log count={0} tag="section" />))
        box = document.querySelector<HTMLElement>('[data-testid="log"]')!
        expect(box).not.toBe(first)
        scrollTo = vi.fn()
        box.scrollTo = scrollTo as unknown as typeof box.scrollTo
        layout(10, 100)
        await scrolledTo(50) // up from the end of the new box
        layout(11, 50)
        await render(1)
        expect(scrollTo).not.toHaveBeenCalled()
    })

    it('shows the end at once when the box opens on lines that are already there', async () => {
        reducedMotion(false)
        const spy = vi.fn()
        const original = HTMLElement.prototype.scrollTo
        HTMLElement.prototype.scrollTo = spy as unknown as typeof original
        try {
            await render(4)
            expect(spy).toHaveBeenCalledTimes(1)
            expect(spy).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
        } finally {
            HTMLElement.prototype.scrollTo = original
        }
    })

    it('does nothing for a count that did not grow', async () => {
        reducedMotion(false)
        await mount(3)
        layout(6, 0)
        await render(3)
        expect(scrollTo).not.toHaveBeenCalled()
    })
})
