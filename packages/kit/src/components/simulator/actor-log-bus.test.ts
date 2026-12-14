import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    deliverActorLog,
    heldByTour,
    onTourHoldSet,
    publishActorLog,
    setTourHold,
    subscribeActorLog,
    tourHold,
    watchTourHold,
} from './actor-log-bus'

/**
 * The actor-log bus: an actor's shell publishes each entry it logs, and a tour's actor card hears it in the same
 * document. A shell in a frame also posts each entry to its parent, and asks it for the tour's hold. The parent's half,
 * hearing frames and posting the hold to them, is the frame transport's (./actor-log-frames.test.ts).
 */

const offs: Array<() => void> = []
afterEach(() => {
    for (const off of offs.splice(0)) off()
    setTourHold([])
})

function listen() {
    const heard = vi.fn()
    offs.push(subscribeActorLog(heard))
    return heard
}

/** A frame this window holds: what a child frame's `window` looks like from here. */
const childFrame = { parent: window } as unknown as Window

/** A message as a frame's `postMessage` delivers it to this window. */
function post(data: unknown, origin = window.location.origin, source: MessageEventSource | null = childFrame) {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source }))
}

const entry = { at: '2026-12-11T10:00:00.000Z', line: 'POST /api/service/jobs/claim → 200', note: 'Claimed a job' }

describe('the actor-log bus', () => {
    it('delivers an entry published in this document, and nothing after the unsubscribe', () => {
        const heard = vi.fn()
        const off = subscribeActorLog(heard)
        publishActorLog('fixture-actor', entry)
        off()
        publishActorLog('fixture-actor', entry)
        expect(heard).toHaveBeenCalledExactlyOnceWith('fixture-actor', entry)
    })

    it("hears no frame by itself: the frame transport is a host's to install (./actor-log-frames.ts)", () => {
        const heard = listen()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        expect(heard).not.toHaveBeenCalled()
    })

    it('hands an entry delivered by the frame transport to every subscriber', () => {
        const first = listen()
        const second = listen()
        deliverActorLog('fixture-actor', entry)
        expect(first).toHaveBeenCalledExactlyOnceWith('fixture-actor', entry)
        expect(second).toHaveBeenCalledExactlyOnceWith('fixture-actor', entry)
    })

    it('posts each entry to its parent, at its own origin, when it runs in a frame', () => {
        const parent = { postMessage: vi.fn() }
        const own = Object.getOwnPropertyDescriptor(window, 'parent')
        Object.defineProperty(window, 'parent', { value: parent, configurable: true })
        try {
            publishActorLog('fixture-actor', entry)
        } finally {
            if (own) Object.defineProperty(window, 'parent', own)
            else delete (window as { parent?: unknown }).parent
        }
        expect(window.parent).toBe(window)
        expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith(
            { type: 'sssb-actor-log', actor: 'fixture-actor', entry },
            window.location.origin,
        )
    })
})

describe("the tour's hold (safeinsights/sssb#624)", () => {
    it('holds the actors the engine names, and tells a watcher only when that changes', () => {
        const changed = vi.fn()
        offs.push(watchTourHold(changed))
        setTourHold(['fixture-actor'])
        expect(heldByTour('fixture-actor')).toBe(true)
        expect(heldByTour('fixture-other')).toBe(false)
        setTourHold(['fixture-actor'])
        expect(changed).toHaveBeenCalledTimes(1)
        setTourHold([])
        expect(heldByTour('fixture-actor')).toBe(false)
        expect(changed).toHaveBeenCalledTimes(2)
    })

    it('tells the frame transport of every hold the engine sets, changed or not, and hands it the hold now', () => {
        const set = vi.fn()
        offs.push(onTourHoldSet(set))
        setTourHold(['fixture-actor'])
        setTourHold(['fixture-actor'])
        expect(set).toHaveBeenCalledTimes(2)
        expect(tourHold()).toEqual(['fixture-actor'])
    })

    it('answers no frame that asks for the hold by itself', () => {
        setTourHold(['fixture-actor'])
        const frame = { parent: window, postMessage: vi.fn() } as unknown as Window
        post({ type: 'sssb-actor-hold-ask' }, window.location.origin, frame)
        expect(frame.postMessage).not.toHaveBeenCalled()
    })

    it('in a frame, asks its parent for the hold and takes only its parent’s answer, in the exact shape', () => {
        const parent = { postMessage: vi.fn() }
        const own = Object.getOwnPropertyDescriptor(window, 'parent')
        Object.defineProperty(window, 'parent', { value: parent, configurable: true })
        try {
            const changed = vi.fn()
            const off = watchTourHold(changed)
            expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith(
                { type: 'sssb-actor-hold-ask' },
                window.location.origin,
            )
            const fromParent = (data: unknown, origin = window.location.origin, source: unknown = parent) =>
                window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window }))
            fromParent({ type: 'sssb-actor-hold', actors: ['fixture-actor'] }, 'https://elsewhere.example.test')
            fromParent({ type: 'sssb-actor-hold', actors: ['fixture-actor'] }, window.location.origin, childFrame)
            fromParent({ type: 'sssb-actor-hold', actors: [7] })
            fromParent({ type: 'sssb-actor-hold', actors: 'fixture-actor' })
            fromParent({ type: 'sssb-actor-hold', actors: Array.from({ length: 51 }, () => 'a') })
            fromParent({ type: 'sssb-actor-hold', actors: ['fixture-actor'], extra: true })
            expect(heldByTour('fixture-actor')).toBe(false)
            fromParent({ type: 'sssb-actor-hold', actors: ['fixture-actor'] })
            expect(heldByTour('fixture-actor')).toBe(true)
            expect(changed).toHaveBeenCalledTimes(1)
            off()
            // No longer watching: the parent's next hold is not heard.
            fromParent({ type: 'sssb-actor-hold', actors: [] })
            expect(heldByTour('fixture-actor')).toBe(true)
        } finally {
            if (own) Object.defineProperty(window, 'parent', own)
            else delete (window as { parent?: unknown }).parent
        }
    })
})
