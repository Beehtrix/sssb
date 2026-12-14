import type { ActorLogEntry } from './actor-runtime'
import {
    bounded,
    deliverActorLog,
    HOLD_ASK_TYPE,
    HOLD_TYPE,
    hasExactKeys,
    MESSAGE_TYPE,
    onTourHoldSet,
    tourHold,
} from './actor-log-bus'

/**
 * THE ACTOR-LOG BUS'S FRAME TRANSPORT, the parent's half (./actor-log-bus.ts has the bus and the frame's half). A host
 * that mounts each actor in a same-origin frame installs it once (the server's Simulator host does), and then:
 *
 * - each entry a frame of its own posts reaches this document's subscribers, as if published here;
 * - each hold the engine sets is posted to every frame in the page, and a frame that asks for the hold is answered.
 *
 * It takes only a message from a frame this window holds directly (a window whose parent is this one), of this page's
 * own origin (never an opaque `null` one), whose data has exactly the bus's shape, every field a string (an entry's
 * `idle` a boolean) and each string cut to its bound: a frame's message is never trusted for its shape or its size.
 *
 * A host that mounts actors inline (every static demo) has no frames to hear, so it never installs this, and none of it
 * reaches its bundle (safeinsights/sssb#656).
 */

/** The bus's entry message, or null for anything else: the exact shape, each field its type, each string cut to its bound. */
function readEntry(data: unknown): { actor: string; entry: ActorLogEntry } | null {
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

function isHoldAsk(data: unknown): boolean {
    return (
        typeof data === 'object' &&
        data !== null &&
        hasExactKeys(data, ['type']) &&
        (data as { type: unknown }).type === HOLD_ASK_TYPE
    )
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

/** Post the hold to `target`, or to every frame in this document (each answers only for its own origin). */
function postHold(target?: MessageEventSource) {
    const message = { type: HOLD_TYPE, actors: tourHold() }
    const frames = target ? [target] : [...document.querySelectorAll('iframe')].map((frame) => frame.contentWindow)
    for (const frame of frames) {
        try {
            ;(frame as Window | null)?.postMessage(message, window.location.origin)
        } catch {
            // a frame of another origin, or one going away: it is not ours to hold
        }
    }
}

function onMessage(event: MessageEvent) {
    if (event.origin === 'null' || event.origin !== window.location.origin) return
    if (!fromChildFrame(event.source)) return
    if (isHoldAsk(event.data)) {
        if (event.source) postHold(event.source)
        return
    }
    const message = readEntry(event.data)
    if (message) deliverActorLog(message.actor, message.entry)
}

let installs = 0
let stopHold: () => void = () => {}

/**
 * Install the frame transport in this document (a host's call, once it mounts actors in frames), and post the hold the
 * engine has set so far to the frames already here. Installing again only counts: the transport runs once, until the
 * last uninstall. Returns the uninstall. Does nothing outside a browser.
 */
export function installActorLogFrames(): () => void {
    if (typeof window === 'undefined') return () => {}
    installs += 1
    if (installs === 1) {
        window.addEventListener('message', onMessage)
        stopHold = onTourHoldSet(() => postHold())
        postHold()
    }
    let done = false
    return () => {
        if (done) return
        done = true
        installs -= 1
        if (installs > 0) return
        window.removeEventListener('message', onMessage)
        stopHold()
    }
}
