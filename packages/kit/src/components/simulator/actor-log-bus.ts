import type { ActorLogEntry } from './actor-runtime'

/**
 * The ACTOR-LOG BUS: how the entries an actor's shell logs (./actor-shell.tsx) reach a running tour's actor card
 * (`showActor`, safeinsights/sssb#522) on either host, so the card shows the log the actor really wrote, never a story
 * about it.
 *
 * - On a host that mounts an actor inline (the static demo), shell and card share a document: a published entry goes
 *   straight to the subscribers.
 * - On a host that mounts each actor in a same-origin frame (the server's actor pages), the shell also posts each
 *   entry to its parent, addressed to its own origin. The parent hears only a message from a frame of its own (a window
 *   whose parent is this one), of that same origin (never an opaque `null` one), whose data has exactly the bus's shape,
 *   every field a string.
 *
 * The bus also carries the tour's HOLD (safeinsights/sssb#624): the actors a running tour will show at work later, which
 * hold their autonomous ticks until their card is up, so the card sees the work from its start. The engine sets it
 * (`setTourHold`); a shell asks it before each autonomous tick (`heldByTour`) and hears it change (`watchTourHold`). In a
 * frame, the parent posts the hold to its same-origin frames whenever it changes, and a frame asks for it when its shell
 * starts watching; each side takes only the other's messages, of the same origin, in exactly the bus's shapes.
 *
 * Internal: the shell publishes and the tour engine subscribes; nothing else needs it.
 */

const MESSAGE_TYPE = 'sssb-actor-log'
const HOLD_TYPE = 'sssb-actor-hold'
const HOLD_ASK_TYPE = 'sssb-actor-hold-ask'

type ActorLogListener = (actor: string, entry: ActorLogEntry) => void

const listeners = new Set<ActorLogListener>()

function deliver(actor: string, entry: ActorLogEntry) {
    for (const listener of [...listeners]) listener(actor, entry)
}

/** Publish one entry an actor logged: to this document's subscribers, and to the parent document when in a frame. */
export function publishActorLog(actor: string, entry: ActorLogEntry) {
    deliver(actor, entry)
    if (typeof window === 'undefined' || window.parent === window) return
    try {
        window.parent.postMessage({ type: MESSAGE_TYPE, actor, entry }, window.location.origin)
    } catch {
        // An opaque origin (`null`) cannot be addressed: the parent hears nothing, and its card waits.
    }
}

function hasExactKeys(value: object, required: string[], optional: string[] = []): boolean {
    const keys = Object.keys(value)
    return (
        required.every((key) => keys.includes(key)) &&
        keys.every((key) => required.includes(key) || optional.includes(key))
    )
}

/** The longest field a message may carry: an actor's log line is short, and a card shows it whole. */
const MAX_FIELD = 500

/** A received field, cut to `MAX_FIELD`: a frame's message is never trusted for its size. */
const bounded = (text: string) => (text.length > MAX_FIELD ? text.slice(0, MAX_FIELD) : text)

/** The bus's message, or null for anything else: the exact shape, every field a string, each cut to its bound. */
function readMessage(data: unknown): { actor: string; entry: ActorLogEntry } | null {
    if (typeof data !== 'object' || data === null || !hasExactKeys(data, ['type', 'actor', 'entry'])) return null
    const message = data as { type: unknown; actor: unknown; entry: unknown }
    if (message.type !== MESSAGE_TYPE || typeof message.actor !== 'string') return null
    const entry = message.entry
    if (typeof entry !== 'object' || entry === null || !hasExactKeys(entry, ['at', 'line'], ['note', 'job', 'idle']))
        return null
    const { at, line, note, job, idle } = entry as {
        at: unknown
        line: unknown
        note?: unknown
        job?: unknown
        idle?: unknown
    }
    if (typeof at !== 'string' || typeof line !== 'string') return null
    if (note !== undefined && typeof note !== 'string') return null
    if (job !== undefined && typeof job !== 'string') return null
    if (idle !== undefined && typeof idle !== 'boolean') return null
    const kept: ActorLogEntry = {
        at: bounded(at),
        line: bounded(line),
        ...(note === undefined ? {} : { note: bounded(note) }),
        ...(job === undefined ? {} : { job: bounded(job) }),
        ...(idle === undefined ? {} : { idle }),
    }
    return { actor: bounded(message.actor), entry: kept }
}

/** Whether a message came from a frame this window holds directly: never this window itself, nor anyone else's. */
function fromChildFrame(source: MessageEventSource | null): boolean {
    if (source === null || source === window || typeof source !== 'object' || !('parent' in source)) return false
    try {
        return source.parent === window
    } catch {
        return false
    }
}

/** The most actors a hold message may name: a tour shows a handful. */
const MAX_HELD = 50

/** The hold message's actors, or null for anything else: the exact shape, a short array of bounded strings. */
function readHold(data: unknown): string[] | null {
    if (typeof data !== 'object' || data === null || !hasExactKeys(data, ['type', 'actors'])) return null
    const message = data as { type: unknown; actors: unknown }
    if (message.type !== HOLD_TYPE || !Array.isArray(message.actors) || message.actors.length > MAX_HELD) return null
    const actors: unknown[] = message.actors
    if (!actors.every((actor): actor is string => typeof actor === 'string')) return null
    return actors.map(bounded)
}

function isHoldAsk(data: unknown): boolean {
    return (
        typeof data === 'object' &&
        data !== null &&
        hasExactKeys(data, ['type']) &&
        (data as { type: unknown }).type === HOLD_ASK_TYPE
    )
}

// The actors held now: the engine's own, or (in a frame) the last hold its parent posted.
let held: ReadonlySet<string> = new Set()
const holdWatchers = new Set<() => void>()

function holdChanged(next: ReadonlySet<string>) {
    const same = next.size === held.size && [...next].every((actor) => held.has(actor))
    held = next
    if (!same) for (const watcher of [...holdWatchers]) watcher()
}

/** Post the hold to every frame this document holds (each answers only for its own origin). */
function postHold(target?: MessageEventSource) {
    if (typeof window === 'undefined') return
    const message = { type: HOLD_TYPE, actors: [...held] }
    const frames = target ? [target] : [...document.querySelectorAll('iframe')].map((frame) => frame.contentWindow)
    for (const frame of frames) {
        try {
            ;(frame as Window | null)?.postMessage(message, window.location.origin)
        } catch {
            // a frame of another origin, or one going away: it is not ours to hold
        }
    }
}

let answering = false

/** Answer a same-origin child frame that asks for the hold (its shell has just started watching). */
function answerAsks() {
    if (answering || typeof window === 'undefined') return
    answering = true
    window.addEventListener('message', (event: MessageEvent) => {
        if (event.origin === 'null' || event.origin !== window.location.origin) return
        if (!fromChildFrame(event.source) || !isHoldAsk(event.data) || !event.source) return
        postHold(event.source)
    })
}

/**
 * Set the actors the running tour holds (the engine's call): every actor its `showActor` actions will show later, less
 * the one whose card is up. Empty when no tour runs. Reaches this document's shells, and its same-origin frames'.
 */
export function setTourHold(actors: Iterable<string>) {
    answerAsks()
    holdChanged(new Set(actors))
    postHold()
}

/** Whether a running tour holds `actor` now: its shell skips its autonomous ticks while it does. */
export function heldByTour(actor: string): boolean {
    return held.has(actor)
}

/**
 * Hear the tour's hold change (a shell's call). In a frame, the first watcher starts listening to the parent's hold and
 * asks it for the current one. Returns the unsubscribe.
 */
export function watchTourHold(watcher: () => void): () => void {
    holdWatchers.add(watcher)
    let stop = () => {}
    if (typeof window !== 'undefined' && window.parent !== window) {
        const onMessage = (event: MessageEvent) => {
            if (event.origin === 'null' || event.origin !== window.location.origin) return
            if (event.source !== window.parent) return
            const actors = readHold(event.data)
            if (actors) holdChanged(new Set(actors))
        }
        window.addEventListener('message', onMessage)
        stop = () => window.removeEventListener('message', onMessage)
        try {
            window.parent.postMessage({ type: HOLD_ASK_TYPE }, window.location.origin)
        } catch {
            // an opaque origin: no parent to ask, and nothing holds this actor
        }
    }
    return () => {
        holdWatchers.delete(watcher)
        stop()
    }
}

/** Hear every entry an actor logs from now on, in this document or a same-origin frame. Returns the unsubscribe. */
export function subscribeActorLog(listener: ActorLogListener): () => void {
    listeners.add(listener)
    const onMessage = (event: MessageEvent) => {
        if (event.origin === 'null' || event.origin !== window.location.origin) return
        if (!fromChildFrame(event.source)) return
        const message = readMessage(event.data)
        if (message) listener(message.actor, message.entry)
    }
    window.addEventListener('message', onMessage)
    return () => {
        listeners.delete(listener)
        window.removeEventListener('message', onMessage)
    }
}
