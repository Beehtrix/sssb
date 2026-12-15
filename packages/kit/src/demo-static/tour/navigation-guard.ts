/**
 * The browser's own moves while a tour runs (safeinsights/sssb#665): its Back and Forward, and an address edited within
 * the document. The shield keeps a viewer's clicks off the app; these are what it cannot reach. Each would move the page
 * under the bar and leave the bar on its step, so the guard holds the move and asks, as it does for a stray click.
 *
 * It listens to the Navigation API's `navigate` event (Chromium 102, Safari 26.2, Firefox 147: every current engine; read
 * 2026-12-13). A browser without it gives the engine no event, and the engine falls back on its location poll.
 *
 * What the guard judges, on each `navigate`:
 * - A reload passes: a host whose world lives in the page asks about that itself (`beforeunload`).
 * - The viewer's move (`userInitiated`: the browser's buttons, its keys, its address bar), and a traverse made while
 *   nothing of the tour is moving the page, is held when the browser lets the page cancel it, and reported as made when
 *   it does not. A traverse is cancelable only within the document and in the top frame, and, when the browser's own
 *   buttons made it, only with a user activation to consume (web-platform-tests PR 37460, "Allow the navigate event to
 *   cancel same-document main-frame traversals"). One to another document passes: it may yet not happen (a
 *   leave prompt answered "Stay"), and if it does, the page that loads takes the tour up from the resume marker.
 * - Everything else passes: the tour's own moves (an assign, a push or a replace, a synthetic click on a link) are never
 *   user-initiated, and a traverse the app makes while the ghost drives it (a "back" control of its own) is the tour's.
 *
 * The types are this module's own, structural, so the framework compiles under an adopter's DOM library whatever its
 * version: an older one has no `NavigateEvent`.
 */

/** The part of a `NavigateEvent` the guard reads. */
export interface NavigateEventLike {
    readonly navigationType: string
    readonly userInitiated: boolean
    readonly cancelable: boolean
    readonly destination: { readonly url: string; readonly key?: string | null; readonly sameDocument?: boolean }
    /** The file name a download asks for, where the move is one (a link with `download`); null otherwise. */
    readonly downloadRequest?: string | null
    preventDefault(): void
}

/** The part of the window's `navigation` the guard uses. */
export interface NavigationLike {
    addEventListener(type: 'navigate', listener: (event: NavigateEventLike) => void): void
    removeEventListener(type: 'navigate', listener: (event: NavigateEventLike) => void): void
    traverseTo?: (key: string) => unknown
    navigate?: (url: string, options: { history: 'push' | 'replace' }) => unknown
}

/** A move the guard held, as the viewer asked for it: what "Leave the tour" completes. */
export type HeldMove = { kind: 'traverse'; key: string; url: string } | { kind: 'url'; url: string; replace: boolean }

/** What the guard does with one `navigate`: hold it and ask, report it as made, or let it pass. */
export type NavigateVerdict = 'hold' | 'moved' | 'pass'

/** The window's Navigation API, where the browser has one. */
export function pageNavigation(): NavigationLike | undefined {
    if (typeof window === 'undefined') return undefined
    return (window as unknown as { navigation?: NavigationLike }).navigation
}

/**
 * Judge one `navigate` while a tour runs. `ownMoves`: the tour is moving the page itself now (a script drives, a replay or
 * a start runs), so a traverse the browser does not call the viewer's is the tour's.
 */
export function judgeNavigate(event: Omit<NavigateEventLike, 'preventDefault'>, ownMoves: boolean): NavigateVerdict {
    if (event.navigationType === 'reload') return 'pass'
    const viewers = event.userInitiated || (event.navigationType === 'traverse' && !ownMoves)
    if (!viewers) return 'pass'
    if (event.cancelable) return 'hold'
    // A move to another document the page cannot cancel may still not happen (a host's leave prompt answered "Stay"), and
    // if it does, this page goes with it: the page that loads, or comes back from the cache, takes the tour up.
    return event.destination.sameDocument === false ? 'pass' : 'moved'
}

/** The move a held event would have made. */
function heldMove(event: NavigateEventLike): HeldMove {
    const { url, key } = event.destination
    if (event.navigationType === 'traverse' && typeof key === 'string' && key !== '')
        return { kind: 'traverse', key, url }
    return { kind: 'url', url, replace: event.navigationType === 'replace' }
}

/**
 * Watch the browser's moves: a held one is cancelled and handed to `onHold`, one made anyway is reported to `onMoved`.
 * Answers the way to stop watching (a no-op where there is no Navigation API).
 */
export function watchNavigation(
    navigation: NavigationLike | undefined,
    handlers: { ownMoves: () => boolean; onHold: (move: HeldMove) => void; onMoved: () => void },
): () => void {
    if (!navigation) return () => undefined
    const onNavigate = (event: NavigateEventLike) => {
        const verdict = judgeNavigate(event, handlers.ownMoves())
        if (verdict === 'hold') {
            event.preventDefault()
            handlers.onHold(heldMove(event))
        } else if (verdict === 'moved') handlers.onMoved()
    }
    navigation.addEventListener('navigate', onNavigate)
    return () => navigation.removeEventListener('navigate', onNavigate)
}

/**
 * A navigation's result (`{ committed, finished }`): a move the browser then refuses (an entry gone, another move first)
 * rejects both, which is no error of the tour's.
 */
function quiet(result: unknown) {
    const { committed, finished } = (result ?? {}) as { committed?: unknown; finished?: unknown }
    for (const settled of [committed, finished]) if (settled instanceof Promise) settled.catch(() => undefined)
}

/**
 * Make a held move, once the tour has ended: the traverse to its entry, or the edited address. Not user-initiated, and
 * made after the guard has stopped watching, so nothing holds it again.
 */
export function completeMove(navigation: NavigationLike | undefined, move: HeldMove) {
    if (move.kind === 'traverse' && navigation?.traverseTo) {
        quiet(navigation.traverseTo(move.key))
        return
    }
    const replace = move.kind === 'url' && move.replace
    if (navigation?.navigate) {
        quiet(navigation.navigate(move.url, { history: replace ? 'replace' : 'push' }))
        return
    }
    if (replace) window.location.replace(move.url)
    else window.location.assign(move.url)
}
