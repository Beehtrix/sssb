import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTourHold, subscribeActorLog } from './actor-log-bus'
import { installActorLogFrames } from './actor-log-frames'

/**
 * The actor-log bus's frame transport, the parent's half: a host that mounts actors in same-origin frames installs it,
 * and then hears each entry a frame of its own posts, and tells its frames the tour's hold. A message from anywhere
 * else, or of any other shape, is never an entry and never an ask.
 */

const offs: Array<() => void> = []
let uninstall: () => void = () => {}
beforeEach(() => {
    uninstall = installActorLogFrames()
})
afterEach(() => {
    for (const off of offs.splice(0)) off()
    uninstall()
    setTourHold([])
    document.body.replaceChildren()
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

describe('the frame transport: entries from frames', () => {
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

    it('hears nothing once uninstalled', () => {
        const heard = listen()
        uninstall()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        expect(heard).not.toHaveBeenCalled()
    })

    it('delivers each entry once, however many times a host installs it, until the last uninstall', () => {
        const heard = listen()
        const second = installActorLogFrames()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        second()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        second()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        expect(heard).toHaveBeenCalledTimes(3)
        uninstall()
        post({ type: 'sssb-actor-log', actor: 'fixture-actor', entry })
        expect(heard).toHaveBeenCalledTimes(3)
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

describe("the frame transport: the tour's hold (safeinsights/sssb#624)", () => {
    /** An iframe in this document, with a stand-in window whose `postMessage` is watched (the test DOM gives none). */
    function frameInPage() {
        const iframe = document.createElement('iframe')
        iframe.srcdoc = '' // srcdoc: happy-dom refuses to load a frame from a URL (about:blank too), with an unlabelled error
        const postMessage = vi.fn()
        Object.defineProperty(iframe, 'contentWindow', { value: { postMessage } })
        document.body.append(iframe)
        return postMessage
    }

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

    it("posts each hold the engine sets to every frame in the page, at the page's own origin", () => {
        const first = frameInPage()
        const second = frameInPage()
        setTourHold(['fixture-actor'])
        setTourHold(['fixture-actor'])
        const hold = [{ type: 'sssb-actor-hold', actors: ['fixture-actor'] }, window.location.origin]
        expect(first.mock.calls).toEqual([hold, hold])
        expect(second.mock.calls).toEqual([hold, hold])
    })

    it('posts the hold set before it was installed, as it installs, and none once uninstalled', () => {
        uninstall()
        const frame = frameInPage()
        setTourHold(['fixture-actor'])
        expect(frame).not.toHaveBeenCalled()
        uninstall = installActorLogFrames()
        expect(frame).toHaveBeenCalledExactlyOnceWith(
            { type: 'sssb-actor-hold', actors: ['fixture-actor'] },
            window.location.origin,
        )
        uninstall()
        setTourHold([])
        expect(frame).toHaveBeenCalledTimes(1)
    })
})
