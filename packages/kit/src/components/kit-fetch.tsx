'use client'

import { Alert } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useSyncExternalStore } from 'react'

/**
 * A client `fetch` that acts on the framework's error answers (safeinsights/sssb#947, #449), for an app's glue to call in
 * place of `fetch`:
 *
 * - A read (a GET or HEAD, or a write the caller marks `repeatable: true`) that fails the way a waking database or a busy
 *   gateway fails is asked again: a 503 `{ error: 'database-unavailable' }`, a 502, a 504, a 408, a network failure (twice
 *   in a row at most, and not at all while the browser says it is offline), or an attempt that takes more than 32
 *   seconds (`attemptTimeoutMs`, past the 30 a server function may run), which is aborted, the next attempt being let
 *   run twice as long. It waits the answer's
 *   `Retry-After` (a back-off where there is none) between attempts, for up to 70 seconds in all, then answers the last
 *   response, or throws the last failure. A write not marked repeatable is sent once and never cut short, since the
 *   kit's routes say a write that failed may have happened. While a read has taken 3 seconds or more, answered or not
 *   (a first read can hang inside the server's own wait for a resuming database, and then succeed), it shows
 *   {@link WakingNotice}, until it ends.
 * - 401 `{ error: 'second-factor-required' }`: the session has not passed the second factor the deployment requires of
 *   it, so it sends the browser to the security page, with `returnTo` the page the person is on.
 * - Any other 401 (`unauthorized`): to sign in, with `returnTo`. A session short only of its second factor can answer a
 *   `fetch` with `unauthorized` in real mode (the identity provider's short-lived token, not refreshed for a `fetch`), and
 *   the sign-in page sends such a person on to the security page.
 *
 * It answers the response either way, so the caller's own handling stays as it was; on a 401 the page is already being
 * left. Nothing is sent anywhere from the security or sign-in page itself, and a second 401 within 30 seconds sends
 * nobody to the same place again (sign-in sent them straight back), so neither can loop. The 70 seconds count the whole
 * call, its requests included (no attempt is allowed past them); no wait is shorter than a second; and the call's
 * `signal` ends an attempt or a wait at once, with no retry.
 */

/** How long, in all, a request waits for a database that is waking: an Aurora resume after a long pause can take 30 s or more. */
const KIT_FETCH_MAX_WAIT_MS = 70_000
/** How long a request waits before the notice says the database may be waking. */
const KIT_FETCH_WAKING_AFTER_MS = 3_000
/**
 * The longest the first attempt of a read may take before it is aborted and asked again: above the 30 seconds a server
 * function may run by default (and the 25-second deadline of a model call inside one), so under that limit the cut ends
 * only an attempt the server can no longer answer. A deployment may raise the limit (`params.server.timeoutSeconds`, up
 * to 180), and then a slow read it would have answered is cut; the next attempt may run twice as long, so such a read is
 * cut once, not again and again, each repeat doubling the server's work (safeinsights/sssb#1014).
 */
const KIT_FETCH_ATTEMPT_TIMEOUT_MS = 32_000
/**
 * How many times in a row a read is asked again after a network failure, an attempt that got no answer at all (not one
 * the cut ended): a blip mends in that, and the server behind a waking database answers rather than drops the
 * connection, so a third in a row is thrown, after two of the back-off's waits (1 and 2 seconds on a read that met
 * nothing else first) rather than at the cap. While the browser says it is offline (`navigator.onLine`), none is asked
 * again.
 */
const NETWORK_RETRIES = 2
/** Too little of the cap to start another attempt with: the last outcome is answered instead. */
const MIN_ATTEMPT_MS = 500
/** The statuses a read is asked again after, besides a 503 `database-unavailable`: a gateway's, and a request timeout. */
const RETRIED_STATUSES = new Set([408, 502, 504])

/** The waits between attempts when an answer gives no `Retry-After`, the last repeated. */
const BACK_OFF_MS = [1_000, 2_000, 4_000, 8_000] as const
/** The least wait between attempts, whatever `Retry-After` says (a `0` would ask again at once, again and again). */
const MIN_WAIT_MS = 1_000
/** How long after sending a person to sign in or to the security page another 401 does not send them again. */
const BOUNCE_GUARD_MS = 30_000
const BOUNCE_KEY = 'sssb:kit-fetch:left-for'

const SAFE_METHODS = new Set(['GET', 'HEAD'])

export interface KitFetchOptions {
    /** The page's locale, for the security and sign-in paths. */
    readonly locale: string
    /**
     * A write that is safe to send again after any failure a read is asked again after (it changes nothing twice); a GET
     * or HEAD always is. A write whose body is a stream is sent once whatever this says.
     */
    readonly repeatable?: boolean | undefined
    /**
     * The longest the first attempt of a read may take before it is aborted and asked again (32 s); each attempt after a
     * cut may take twice as long as the one before, within the cap. Above 0: NaN, zero or less is a RangeError, for a
     * call it applies to (a read, or a repeatable write).
     */
    readonly attemptTimeoutMs?: number | undefined
    /** Overrides, for tests: the most to wait in all, when the notice shows, how to wait, and how to leave the page. */
    readonly maxWaitMs?: number | undefined
    readonly wakingAfterMs?: number | undefined
    readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined
    readonly navigate?: ((path: string) => void) | undefined
    readonly now?: (() => number) | undefined
}

/** Waits `ms`, or rejects with the signal's reason as soon as it is aborted. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason as Error)
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
        }, ms)
        const onAbort = () => {
            clearTimeout(timer)
            reject(signal?.reason as Error)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
    })
}

/**
 * Whether this page sent the person to `target` within the last {@link BOUNCE_GUARD_MS}: a page that a 401 sent to sign
 * in, and that sign-in sent straight back (a session the page sees as signed in, a route that refuses it anyway), would
 * otherwise be sent again by its next call, for ever. The first send is recorded; a second within the window is not
 * made, and the caller is answered the 401.
 */
function bouncedRecently(target: string, now: number): boolean {
    try {
        const last = JSON.parse(window.sessionStorage.getItem(BOUNCE_KEY) ?? 'null') as {
            path?: string
            at?: number
        } | null
        const recent =
            last !== null && last.path === target && typeof last.at === 'number' && now - last.at < BOUNCE_GUARD_MS
        if (!recent) window.sessionStorage.setItem(BOUNCE_KEY, JSON.stringify({ path: target, at: now }))
        return recent
    } catch {
        return false
    }
}

/** The `error` field of a JSON answer, or undefined; the response itself stays unread for the caller. */
async function errorCodeOf(response: Response): Promise<unknown> {
    try {
        const body: unknown = await response.clone().json()
        return typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
    } catch {
        return undefined
    }
}

/**
 * Whether a 503 is the database waking: its body says `database-unavailable`. A HEAD's answer has no body, so there the
 * status with a `Retry-After` decides.
 */
async function waking(response: Response, method: string): Promise<boolean> {
    if (method === 'HEAD') return response.headers.has('retry-after')
    return (await errorCodeOf(response)) === 'database-unavailable'
}

/** Whether a read's answer is worth asking again: a waking database's 503, a gateway's 502 or 504, a 408. */
async function retried(response: Response, method: string): Promise<boolean> {
    if (RETRIED_STATUSES.has(response.status)) return true
    return response.status === 503 && (await waking(response, method))
}

/** `Retry-After` in milliseconds, when it is a number of seconds; an HTTP date or nothing is undefined. */
function retryAfterMs(response: Response): number | undefined {
    const value = response.headers.get('retry-after')
    if (value === null || !/^\d+$/.test(value.trim())) return undefined
    return Number(value.trim()) * 1_000
}

// The notice's state, shared by every request in the page: how many are waiting past the notice's threshold.
let waiting = 0
const listeners = new Set<() => void>()
function setWaiting(delta: number) {
    waiting = Math.max(0, waiting + delta)
    for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
}
const waitingNow = () => waiting > 0
const noneWaiting = () => false

/** The page the person is on, as a same-origin path, for `returnTo`. */
function currentPath(): string {
    return `${window.location.pathname}${window.location.search}`
}

/** Where a 401 sends the person, or null where they already are (the security or sign-in page). */
function refusalTarget(code: unknown, locale: string): string | null {
    const here = window.location.pathname
    const security = `/${locale}/security`
    const signIn = `/${locale}/signin`
    if (here === security || here === signIn) return null
    const returnTo = encodeURIComponent(currentPath())
    return `${code === 'second-factor-required' ? security : signIn}?returnTo=${returnTo}`
}

/** What one attempt came to: an answer, with what lets go of its hold on the caller's signal, or a failure. */
type Outcome =
    | { response: Response; release: () => void; failure?: undefined; cut?: undefined }
    | { response?: undefined; release?: undefined; failure: unknown; cut: boolean }

const keep = () => undefined

/**
 * `AbortSignal.any`, where the browser has it (Chrome 116, Firefox 124, Safari 17.4), called on `AbortSignal` itself: an
 * implementation may need it as `this`.
 */
const anySignal = (signals: AbortSignal[]): AbortSignal | undefined => {
    const signalClass = AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }
    return typeof signalClass.any === 'function' ? signalClass.any(signals) : undefined
}

/**
 * The signal an attempt's `fetch` is given: the caller's and the attempt's own cut, either ending it, through the body's
 * download too. With `AbortSignal.any` nothing is added to the caller's signal. Without it the caller's abort is
 * forwarded by a listener that `release` removes, which the call does for every attempt but the one it answers (whose
 * body the caller's abort must still end): one listener per call stays on the caller's signal, not one per attempt.
 */
function attemptSignal(
    signal: AbortSignal | undefined,
    controller: AbortController,
): { signal: AbortSignal; release: () => void } {
    if (signal === undefined) return { signal: controller.signal, release: keep }
    const either = anySignal([signal, controller.signal])
    if (either !== undefined) return { signal: either, release: keep }
    const onAbort = () => controller.abort(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    return { signal: controller.signal, release: () => signal.removeEventListener('abort', onAbort) }
}

/**
 * One attempt: `fetch`, for a read cut at `timeoutMs` by an abort of its own, and ended at once by the caller's signal.
 * A failure the caller did not ask for comes back as `failure`, with `cut` saying whether it was the cut rather than a
 * network failure; the caller's abort is thrown.
 */
async function attemptOnce(
    input: string,
    init: RequestInit | undefined,
    signal: AbortSignal | undefined,
    timeoutMs: number | undefined,
): Promise<Outcome> {
    if (timeoutMs === undefined) return { response: await fetch(input, init), release: keep }
    if (signal?.aborted) throw signal.reason as Error
    const controller = new AbortController()
    let cut = false
    const timer = setTimeout(() => {
        cut = true
        controller.abort(new DOMException('kitFetch: the attempt took too long', 'TimeoutError'))
    }, timeoutMs)
    const joined = attemptSignal(signal, controller)
    try {
        return { response: await fetch(input, { ...init, signal: joined.signal }), release: joined.release }
    } catch (error) {
        joined.release()
        if (signal?.aborted) throw error
        return { failure: error, cut }
    } finally {
        clearTimeout(timer)
    }
}

/** Whether the browser says it has no network: a failure then is not one to ride out. */
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false

/** `fetch`, acting on the framework's 503 and 401 answers as this module says. */
export async function kitFetch(
    input: string,
    init: RequestInit | undefined,
    options: KitFetchOptions,
): Promise<Response> {
    const method = (init?.method ?? 'GET').toUpperCase()
    // A body that is a stream can be sent once only, so such a write is never asked again.
    const streamed = typeof ReadableStream !== 'undefined' && init?.body instanceof ReadableStream
    const repeatable = SAFE_METHODS.has(method) || (options.repeatable === true && !streamed)
    // Headers that no retry can mend fail here, at once, rather than as a failure to ride out.
    if (init?.headers !== undefined) new Headers(init.headers)
    const maxWaitMs = options.maxWaitMs ?? KIT_FETCH_MAX_WAIT_MS
    const sleep = options.sleep ?? abortableSleep
    const now = options.now ?? Date.now
    const signal = init?.signal ?? undefined
    // The cap counts the whole call, its requests included (a connection to a resuming database can hang for seconds
    // before it is refused), and the sleeps too, for a clock a test does not move.
    const deadline = now() + maxWaitMs
    const attemptTimeoutMs = options.attemptTimeoutMs ?? KIT_FETCH_ATTEMPT_TIMEOUT_MS
    // NaN, zero or a negative number would be a timer of no time (`Math.max` of NaN is NaN), cutting every attempt. Only
    // where there are attempts to cut: a write sent once never uses it.
    if (repeatable && !(attemptTimeoutMs > 0)) {
        throw new RangeError(
            `kitFetch: attemptTimeoutMs must be a number of milliseconds above 0 (got ${attemptTimeoutMs})`,
        )
    }
    let waited = 0
    let attempt = 0
    /** Attempts cut so far: each doubles the next one's cut. */
    let cuts = 0
    /** Network failures in a row (no answer at all, not a cut). */
    let networkFailures = 0
    let shown = false
    let last: Outcome | undefined
    /** The response the call answers, whose body is the caller's; any other it held is let go when it ends. */
    let answered: Response | undefined
    // A read shows the notice once it has taken the threshold, answered or not; a write sent once shows none.
    const notice = repeatable
        ? setTimeout(() => {
              shown = true
              setWaiting(1)
          }, options.wakingAfterMs ?? KIT_FETCH_WAKING_AFTER_MS)
        : undefined
    try {
        for (;;) {
            // No attempt runs past the cap: the last one gets what is left of it, and with too little left (a sleep that
            // woke late) the last outcome is answered instead of a cut that is all but certain.
            const left = deadline - now()
            if (last !== undefined && left < MIN_ATTEMPT_MS) {
                if (last.response === undefined) throw last.failure
                answered = last.response
                return answered
            }
            // A slow read the server would have answered is cut once at most at the first timeout: the next attempt may
            // take twice as long, and so on, within what is left of the cap.
            const outcome = await attemptOnce(
                input,
                init,
                signal,
                repeatable ? Math.max(MIN_ATTEMPT_MS, Math.min(attemptTimeoutMs * 2 ** cuts, left)) : undefined,
            )
            // A newer outcome replaces the one asked again: its response is not read, so its body is let go (the clone a
            // 503 was judged by included), and so is its hold on the caller's signal. Kept until now, since the call may
            // still answer it (a cap all but spent).
            const replaced = last
            last = undefined
            replaced?.release?.()
            await replaced?.response?.body?.cancel().catch(() => undefined)
            const { response, failure, cut } = outcome
            if (response === undefined) {
                if (!repeatable) throw failure
                if (cut) {
                    cuts++
                    networkFailures = 0
                } else {
                    // No answer at all: while the browser says it is offline, or after it happened twice more in a
                    // row, it is not a database waking, and waiting out the cap would only delay the error.
                    networkFailures++
                    if (offline() || networkFailures > NETWORK_RETRIES) throw failure
                }
            } else if (response.status === 401) {
                const target = refusalTarget(await errorCodeOf(response), options.locale)
                if (target !== null && !bouncedRecently(target, now())) {
                    ;(options.navigate ?? ((path: string) => window.location.assign(path)))(target)
                }
                return response
            } else if (!repeatable || !(await retried(response, method))) {
                return response
            } else {
                // An answer, even one asked again, says the connection works.
                networkFailures = 0
            }
            const delay = Math.max(
                MIN_WAIT_MS,
                (response && retryAfterMs(response)) ?? BACK_OFF_MS[Math.min(attempt, BACK_OFF_MS.length - 1)]!,
            )
            if (waited + delay > maxWaitMs || now() + delay > deadline) {
                if (response === undefined) throw failure
                return response
            }
            // Held, unread, through the wait: the call answers it if the cap runs out before another attempt.
            last = outcome
            await sleep(delay, signal)
            waited += delay
            attempt++
        }
    } finally {
        // Ended with another outcome (an abort during the wait, a wait that failed): the response it held is let go, and
        // its listener on the caller's signal too, where an abort has not already taken it off.
        if (last?.response !== undefined && last.response !== answered) {
            last.release()
            await last.response.body?.cancel().catch(() => undefined)
        }
        if (notice !== undefined) clearTimeout(notice)
        if (shown) setWaiting(-1)
    }
}

/**
 * {@link kitFetch} with the page's locale, for an app's `'use client'` glue: `const fetchJson = useKitFetch()`, then
 * `fetchJson('/api/items')`, or `fetchJson('/api/items', init, { repeatable: true })` for a write that is safe to repeat.
 */
export function useKitFetch(): (
    input: string,
    init?: RequestInit,
    options?: { repeatable?: boolean; attemptTimeoutMs?: number },
) => Promise<Response> {
    const locale = useLocale()
    return useCallback(
        (input: string, init?: RequestInit, options?: { repeatable?: boolean; attemptTimeoutMs?: number }) =>
            kitFetch(input, init, {
                locale,
                repeatable: options?.repeatable,
                attemptTimeoutMs: options?.attemptTimeoutMs,
            }),
        [locale],
    )
}

/**
 * Says the database may be waking while a read through {@link kitFetch} has taken 3 seconds or more, and nothing
 * otherwise. Render it once, where every signed-in page shows it (the app's frame glue).
 */
export function WakingNotice() {
    const t = useTranslations('shell')
    const show = useSyncExternalStore(subscribe, waitingNow, noneWaiting)
    if (!show) return null
    return (
        <Alert
            role="status"
            aria-live="polite"
            color="blue"
            data-testid="waking-notice"
            style={{ position: 'fixed', insetInline: 16, bottom: 16, zIndex: 400 }}
        >
            {t('waking')}
        </Alert>
    )
}
