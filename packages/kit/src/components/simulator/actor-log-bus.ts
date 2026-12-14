import type { ActorLogEntry } from './actor-runtime'

/**
 * The ACTOR-LOG BUS: how the entries an actor's shell logs (./actor-shell.tsx) reach a running tour's actor card
 * (`showActor`, safeinsights/sssb#522) on either host, so the card shows the log the actor really wrote, never a story
 * about it.
 *
 * - On a host that mounts an actor inline (the static demo), shell and card share a document: a published entry goes
 *   straight to the subscribers.
 * - On a host that mounts each actor in a same-origin frame (the server's actor pages), the shell also posts each
 *   entry to its parent, addressed to its own origin. The parent hears it through the FRAME TRANSPORT
 *   (./actor-log-frames.ts), which such a host installs, and which takes only a message from a frame of its own (a
 *   window whose parent is this one), of that same origin (never an opaque `null` one), whose data has exactly the
 *   bus's shape, every field a string (an entry's `idle` a boolean).
 *
 * The bus also carries the tour's HOLD (safeinsights/sssb#624): the actors a running tour will show at work later, which
 * hold their autonomous ticks until their card is up, so the card sees the work from its start. The engine sets it
 * (`setTourHold`); a shell asks it before each autonomous tick (`heldByTour`) and hears it change (`watchTourHold`). In a
 * frame, a shell asks its parent for the hold when it starts watching, and takes only its parent's answers, of the same
 * origin, in exactly the bus's shape; the frame transport answers the ask and posts each hold the engine sets.
 *
 * So the frame's half is here, and the parent's half is the transport: a host that mounts actors inline (every static
 * demo) never installs it, and ships none of it (safeinsights/sssb#656). The frame's half stays here because a framed
 * actor's page is the app's own, and moving it would ask each app to install it there.
 *
 * Internal: the shell publishes, the tour engine subscribes, and the frame transport carries both across frames;
 * nothing else needs it.
 */

/** The messages' types: an entry a frame posts, the hold its parent posts, and a frame's ask for the hold. */
export const MESSAGE_TYPE = 'sssb-actor-log'
export const HOLD_TYPE = 'sssb-actor-hold'
export const HOLD_ASK_TYPE = 'sssb-actor-hold-ask'

type ActorLogListener = (actor: string, entry: ActorLogEntry) => void

const listeners = new Set<ActorLogListener>()

/** Hand one entry to this document's subscribers: the bus's own path, and the frame transport's for an entry it heard. */
export function deliverActorLog(actor: string, entry: ActorLogEntry) {
    for (const listener of [...listeners]) listener(actor, entry)
}

/** Publish one entry an actor logged: to this document's subscribers, and to the parent document when in a frame. */
export function publishActorLog(actor: string, entry: ActorLogEntry) {
    deliverActorLog(actor, entry)
    if (typeof window === 'undefined' || window.parent === window) return
    try {
        window.parent.postMessage({ type: MESSAGE_TYPE, actor, entry }, window.location.origin)
    } catch {
        // An opaque origin (`null`) cannot be addressed: the parent hears nothing, and its card waits.
    }
}

export function hasExactKeys(value: object, required: string[], optional: string[] = []): boolean {
    const keys = Object.keys(value)
    return (
        required.every((key) => keys.includes(key)) &&
        keys.every((key) => required.includes(key) || optional.includes(key))
    )
}

/** The longest field a message may carry: an actor's log line is short, and a card shows it whole. */
const MAX_FIELD = 500

/** A received field, cut to `MAX_FIELD`: a frame's message is never trusted for its size. */
export const bounded = (text: string) => (text.length > MAX_FIELD ? text.slice(0, MAX_FIELD) : text)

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

// The actors held now: the engine's own, or (in a frame) the last hold its parent posted.
let held: ReadonlySet<string> = new Set()
const holdWatchers = new Set<() => void>()

function holdChanged(next: ReadonlySet<string>) {
    const same = next.size === held.size && [...next].every((actor) => held.has(actor))
    held = next
    if (!same) for (const watcher of [...holdWatchers]) watcher()
}

const holdSetters = new Set<() => void>()

/** Hear every hold the engine sets, changed or not (the frame transport's call, which posts it to its frames). */
export function onTourHoldSet(listener: () => void): () => void {
    holdSetters.add(listener)
    return () => {
        holdSetters.delete(listener)
    }
}

/** The actors held now. */
export function tourHold(): string[] {
    return [...held]
}

/**
 * Set the actors the running tour holds (the engine's call): every actor its `showActor` actions will show later, less
 * the one whose card is up. Empty when no tour runs. Reaches this document's shells, and, through the frame transport
 * where a host installs it, its same-origin frames'.
 */
export function setTourHold(actors: Iterable<string>) {
    holdChanged(new Set(actors))
    for (const listener of [...holdSetters]) listener()
}

/** Whether a running tour holds `actor` now: its shell skips its autonomous ticks while it does. */
export function heldByTour(actor: string): boolean {
    return held.has(actor)
}

/**
 * Hear the tour's hold change (a shell's call). In a frame, each watcher listens to the parent's hold and asks it for the
 * current one. Returns the unsubscribe.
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

/**
 * Hear every entry an actor logs from now on, in this document, or in a same-origin frame where the host installs the
 * frame transport. Returns the unsubscribe.
 */
export function subscribeActorLog(listener: ActorLogListener): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}
