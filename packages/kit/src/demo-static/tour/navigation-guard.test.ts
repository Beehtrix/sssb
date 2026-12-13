import { describe, expect, it, vi } from 'vitest'
import {
    completeMove,
    judgeNavigate,
    type NavigateEventLike,
    type NavigationLike,
    watchNavigation,
} from './navigation-guard'

/**
 * The browser's own moves while a tour runs (safeinsights/sssb#665), against a fake `navigation` object: a traverse is
 * held and asked about, a script's push passes, a reload passes, and a move the browser will not let the page cancel is
 * reported as made.
 */

type Listener = (event: NavigateEventLike) => void

/** A `navigation` object with one `navigate` listener at a time, and its two ways to move watched. */
function fakeNavigation() {
    const listeners = new Set<Listener>()
    const navigation = {
        addEventListener: (_type: 'navigate', listener: Listener) => void listeners.add(listener),
        removeEventListener: (_type: 'navigate', listener: Listener) => void listeners.delete(listener),
        traverseTo: vi.fn(),
        navigate: vi.fn(),
    } satisfies NavigationLike
    /** Fire a `navigate` event; answers whether the guard cancelled it. */
    const fire = (init: Partial<Omit<NavigateEventLike, 'preventDefault'>>) => {
        let prevented = false
        const event: NavigateEventLike = {
            navigationType: 'push',
            userInitiated: false,
            cancelable: true,
            destination: { url: 'https://demo.example.test/#/elsewhere', key: null },
            ...init,
            preventDefault: () => {
                prevented = true
            },
        }
        for (const listener of listeners) listener(event)
        return prevented
    }
    return { navigation, fire, listeners }
}

const back = { url: 'https://demo.example.test/#/before', key: 'entry-1' }

describe('judgeNavigate', () => {
    it("holds the viewer's traverse when the browser lets the page cancel it, and calls it made when it does not", () => {
        const viewers = { navigationType: 'traverse', userInitiated: true, destination: back }
        expect(judgeNavigate({ ...viewers, cancelable: true }, false)).toBe('hold')
        expect(judgeNavigate({ ...viewers, cancelable: false }, false)).toBe('moved')
        // Mid-script too: the browser's Back during a long `type` is the viewer's.
        expect(judgeNavigate({ ...viewers, cancelable: true }, true)).toBe('hold')
    })

    it("lets the tour's own moves pass: a script's push or replace, and a traverse the app makes under the ghost", () => {
        const own = { userInitiated: false, cancelable: true, destination: back }
        expect(judgeNavigate({ ...own, navigationType: 'push' }, true)).toBe('pass')
        expect(judgeNavigate({ ...own, navigationType: 'replace' }, false)).toBe('pass')
        expect(judgeNavigate({ ...own, navigationType: 'traverse' }, true)).toBe('pass')
    })

    it('holds a traverse made while nothing of the tour is moving the page, whoever the browser says made it', () => {
        expect(
            judgeNavigate(
                { navigationType: 'traverse', userInitiated: false, cancelable: true, destination: back },
                false,
            ),
        ).toBe('hold')
    })

    it('lets a move to another document it cannot cancel pass: the page may stay ("Stay"), or go and take the tour up', () => {
        const away = { ...back, sameDocument: false }
        expect(
            judgeNavigate(
                { navigationType: 'traverse', userInitiated: true, cancelable: false, destination: away },
                false,
            ),
        ).toBe('pass')
    })

    it('holds an address edit within the document, and lets a reload pass (the host asks about that itself)', () => {
        const edit = { userInitiated: true, cancelable: true, destination: back }
        expect(judgeNavigate({ ...edit, navigationType: 'push' }, false)).toBe('hold')
        expect(judgeNavigate({ ...edit, navigationType: 'reload' }, false)).toBe('pass')
    })
})

describe('watchNavigation', () => {
    it('cancels a held traverse and hands the guard the move to complete, keyed by its history entry', () => {
        const { navigation, fire } = fakeNavigation()
        const onHold = vi.fn()
        const onMoved = vi.fn()
        watchNavigation(navigation, { ownMoves: () => false, onHold, onMoved })
        expect(fire({ navigationType: 'traverse', userInitiated: true, destination: back })).toBe(true)
        expect(onHold).toHaveBeenCalledWith({ kind: 'traverse', key: 'entry-1', url: back.url })
        expect(onMoved).not.toHaveBeenCalled()
    })

    it("lets a script's push pass untouched", () => {
        const { navigation, fire } = fakeNavigation()
        const onHold = vi.fn()
        const onMoved = vi.fn()
        watchNavigation(navigation, { ownMoves: () => true, onHold, onMoved })
        expect(fire({ navigationType: 'push', userInitiated: false })).toBe(false)
        expect(onHold).not.toHaveBeenCalled()
        expect(onMoved).not.toHaveBeenCalled()
    })

    it('lets a reload pass untouched', () => {
        const { navigation, fire } = fakeNavigation()
        const onHold = vi.fn()
        watchNavigation(navigation, { ownMoves: () => false, onHold, onMoved: vi.fn() })
        expect(fire({ navigationType: 'reload', userInitiated: true })).toBe(false)
        expect(onHold).not.toHaveBeenCalled()
    })

    it('reports a traverse it could not cancel as made, so the engine stops what it was doing', () => {
        const { navigation, fire } = fakeNavigation()
        const onHold = vi.fn()
        const onMoved = vi.fn()
        watchNavigation(navigation, { ownMoves: () => true, onHold, onMoved })
        expect(fire({ navigationType: 'traverse', userInitiated: true, cancelable: false, destination: back })).toBe(
            false,
        )
        expect(onMoved).toHaveBeenCalledTimes(1)
        expect(onHold).not.toHaveBeenCalled()
    })

    it('holds an address edit as a move to a URL, kept as a push or a replace', () => {
        const { navigation, fire } = fakeNavigation()
        const onHold = vi.fn()
        watchNavigation(navigation, { ownMoves: () => false, onHold, onMoved: vi.fn() })
        fire({ navigationType: 'replace', userInitiated: true, destination: { url: back.url, key: null } })
        expect(onHold).toHaveBeenCalledWith({ kind: 'url', url: back.url, replace: true })
    })

    it('stops listening when told to, and does nothing on a browser without the Navigation API', () => {
        const { navigation, fire, listeners } = fakeNavigation()
        const onHold = vi.fn()
        const stop = watchNavigation(navigation, { ownMoves: () => false, onHold, onMoved: vi.fn() })
        stop()
        expect(listeners.size).toBe(0)
        expect(fire({ navigationType: 'traverse', userInitiated: true, destination: back })).toBe(false)
        expect(onHold).not.toHaveBeenCalled()
        expect(() => watchNavigation(undefined, { ownMoves: () => false, onHold, onMoved: vi.fn() })()).not.toThrow()
    })
})

describe('completeMove', () => {
    it('makes the traverse the viewer asked for, by its key', () => {
        const { navigation } = fakeNavigation()
        completeMove(navigation, { kind: 'traverse', key: 'entry-1', url: back.url })
        expect(navigation.traverseTo).toHaveBeenCalledWith('entry-1')
    })

    it('goes to an edited address, as a push or a replace', () => {
        const { navigation } = fakeNavigation()
        completeMove(navigation, { kind: 'url', url: back.url, replace: false })
        expect(navigation.navigate).toHaveBeenCalledWith(back.url, { history: 'push' })
        completeMove(navigation, { kind: 'url', url: back.url, replace: true })
        expect(navigation.navigate).toHaveBeenLastCalledWith(back.url, { history: 'replace' })
    })
})
