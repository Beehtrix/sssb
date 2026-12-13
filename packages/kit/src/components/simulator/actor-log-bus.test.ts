import { afterEach, describe, expect, it, vi } from 'vitest'
import { heldByTour, publishActorLog, setTourHold, subscribeActorLog, watchTourHold } from './actor-log-bus'

/**
 * The actor-log bus: an actor's shell publishes each entry it logs, and a tour's actor card hears it, in the same
 * document or from a same-origin frame. A message from anywhere else, or of any other shape, is never an entry.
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

    it("hears an entry a frame of this page's own origin posts", () => {
        expect(window.location.origin).not.toBe('null')
        const heard = listen()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry: { at: entry.at, line: entry.line } })
        expect(heard.mock.calls).toEqual([
            ['fixture-actor', entry],
            ['fixture-actor', { at: entry.at, line: entry.line }],
        ])
    })

    it('cuts every field a frame posts to its bound', () => {
        const heard = listen()
        const long = 'x'.repeat(10_000)
        post({ type: 'sssb-actor-log', actor: long, entry: { at: long, line: long, note: long } })
        const [actor, received] = heard.mock.calls[0] as [string, { at: string; line: string; note: string }]
        expect([actor, received.at, received.line, received.note].map((field) => field.length)).toEqual([
            500, 500, 500, 500,
        ])
    })

    it('refuses a message that is not from a frame of its own: none, this window itself, or a frame elsewhere', () => {
        const heard = listen()
        const message = { type: 'sssb-actor-log', actor: 'fixture-actor', entry }
        post(message, window.location.origin, null)
        post(message, window.location.origin, window)
        post(message, window.location.origin, { parent: {} } as unknown as Window)
        expect(heard).not.toHaveBeenCalled()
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

    it('refuses a message from another origin, or from an opaque one', () => {
        const heard = listen()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry }, 'https://elsewhere.example.test')
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry }, 'null')
        expect(heard).not.toHaveBeenCalled()
    })

    it("hears an entry's job and idle tags from a frame, and refuses them of any other type", () => {
        const heard = listen()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry: { ...entry, job: 'j1' } })
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry: { at: entry.at, line: entry.line, idle: true } })
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry: { ...entry, job: 7 } })
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry: { ...entry, idle: 'yes' } })
        expect(heard.mock.calls).toEqual([
            ['fixture-actor', { ...entry, job: 'j1' }],
            ['fixture-actor', { at: entry.at, line: entry.line, idle: true }],
        ])
    })

    it('refuses a message of any other shape', () => {
        const heard = listen()
        const foreign: unknown[] = [
            null,
            'sssb-actor-log',
            { type: 'app-mail-link', actor: 'fixture-actor', entry },
            { type: 'sssb-actor-log', actor: 7, entry },
            { type: 'sssb-actor-log', actor: 'fixture-actor' },
            { type: 'sssb-actor-log', actor: 'fixture-actor', entry, extra: true },
            { type: 'sssb-actor-log', actor: 'fixture-actor', entry: { ...entry, html: '<b>x</b>' } },
            { type: 'sssb-actor-log', actor: 'fixture-actor', entry: { at: entry.at } },
            { type: 'sssb-actor-log', actor: 'fixture-actor', entry: { at: entry.at, line: 42 } },
            { type: 'sssb-actor-log', actor: 'fixture-actor', entry: { ...entry, note: { text: 'x' } } },
        ]
        for (const data of foreign) post(data)
        expect(heard).not.toHaveBeenCalled()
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

    it('answers a same-origin frame that asks for the hold, and no one else', () => {
        setTourHold(['fixture-actor'])
        const frame = { parent: window, postMessage: vi.fn() } as unknown as Window
        const stranger = { parent: {}, postMessage: vi.fn() } as unknown as Window
        post({ type: 'sssb-actor-hold-ask' }, window.location.origin, frame)
        post({ type: 'sssb-actor-hold-ask' }, 'https://elsewhere.example.test', frame)
        post({ type: 'sssb-actor-hold-ask', extra: 1 }, window.location.origin, frame)
        post({ type: 'sssb-actor-hold-ask' }, window.location.origin, stranger)
        expect(frame.postMessage).toHaveBeenCalledExactlyOnceWith(
            { type: 'sssb-actor-hold', actors: ['fixture-actor'] },
            window.location.origin,
        )
        expect(stranger.postMessage).not.toHaveBeenCalled()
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
