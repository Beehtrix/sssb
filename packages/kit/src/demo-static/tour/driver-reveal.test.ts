import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TourMiss } from './contracts'
import { CURSOR_ID, runScript } from './driver'
import { setDriverSpeed } from './pace'
import { reveal } from './reveal'

/**
 * The driver's looks again at a covered target (`revealFor`): a page still laying itself out may scroll the target clear a
 * moment later, so a target the bar covers is looked at again before it is a miss. Since a smooth reveal that cannot move
 * its target waits for its scroll to start before it jumps (safeinsights/sssb#748), only the first look is smooth: the
 * others jump, so a target that stays covered does not wait that out four more times.
 */

vi.mock('./reveal', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./reveal')>()
    return { ...actual, reveal: vi.fn(actual.reveal) }
})

function rectOf(top: number, height = 40, left = 100, width = 200): DOMRect {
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

function placed(where: () => DOMRect, attrs: Record<string, string> = {}, tag = 'button'): HTMLElement {
    const el = document.createElement(tag)
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
    el.getBoundingClientRect = where
    document.body.append(el)
    return el
}

afterEach(() => {
    document.body.replaceChildren()
    setDriverSpeed(1)
    vi.mocked(reveal).mockClear()
})

describe('the looks again at a covered target', () => {
    it('makes the first look as the speed has it, and the others jump', async () => {
        setDriverSpeed(1)
        placed(() => rectOf(window.innerHeight - 76, 76, 0, window.innerWidth), { 'data-testid': 'tour-bar' }, 'aside')
        placed(() => rectOf(0, 0, 0, 0), { id: CURSOR_ID }, 'div')
        const target = placed(() => rectOf(window.innerHeight - 50), { id: 'foot' })
        target.scrollIntoView = vi.fn()
        const misses: TourMiss[] = []
        await runScript([['click', '#foot']], (miss) => misses.push(miss))
        expect(misses).toEqual([{ action: 'click', target: '#foot (under the tour bar)' }])
        const looks = vi.mocked(reveal).mock.calls.map(([, options]) => options?.instant?.() ?? false)
        expect(looks).toEqual([false, true, true, true, true])
    }, 15_000)
})
