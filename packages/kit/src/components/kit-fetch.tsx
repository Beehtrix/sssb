'use client'

import { Alert } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useSyncExternalStore } from 'react'

/**
 * A client `fetch` that acts on the framework's error answers (safeinsights/sssb#947, #449), for an app's glue to call in
 * place of `fetch`:
 *
 * - A read (a GET or HEAD, or a write the caller marks `repeatable: true`) that fails the way a waking database or a busy
 *   gateway fails is asked again: a 503 `{ error: 'database-unavailable' }`, a 502, a 504, a 408, a network failure, or
 *   an attempt that takes more than 32 seconds (`attemptTimeoutMs`, past the 30 a server function may run), which is aborted. It waits the answer's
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
 * The longest one attempt of a read may take before it is aborted and asked again: above the 30 seconds a server
 * function may run (and the 25-second deadline of a model call inside one), so the cut only ever ends an attempt the
 * server can no longer answer, never a slow one it would have.
 */
const KIT_FETCH_ATTEMPT_TIMEOUT_MS = 32_000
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
    /** The longest one attempt of a read may take before it is aborted and asked again (32 s). */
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

/**
 * One attempt: `fetch`, for a read cut at `timeoutMs` by an abort of its own, and ended at once by the caller's signal.
 * A failure the caller did not ask for (a network error, the cut) comes back as `failure`; the caller's abort is thrown.
 */
async function attemptOnce(
    input: string,
    init: RequestInit | undefined,
    signal: AbortSignal | undefined,
    timeoutMs: number | undefined,
): Promise<{ response: Response; failure?: undefined } | { response?: undefined; failure: unknown }> {
    if (timeoutMs === undefined) return { response: await fetch(input, init) }
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal?.reason)
    if (signal?.aborted) throw signal.reason as Error
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(
        () => controller.abort(new DOMException('kitFetch: the attempt took too long', 'TimeoutError')),
        timeoutMs,
    )
    try {
        // The caller's abort stays forwarded once headers arrive, so it still ends the body's download.
        return { response: await fetch(input, { ...init, signal: controller.signal }) }
    } catch (error) {
        signal?.removeEventListener('abort', onAbort)
        if (signal?.aborted) throw error
        return { failure: error }
    } finally {
        clearTimeout(timer)
    }
}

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
    let waited = 0
    let attempt = 0
    let shown = false
    let last: { response: Response; failure?: undefined } | { response?: undefined; failure: unknown } | undefined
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
            const outcome = await attemptOnce(
                input,
                init,
                signal,
                repeatable ? Math.max(MIN_ATTEMPT_MS, Math.min(attemptTimeoutMs, left)) : undefined,
            )
            // A newer outcome replaces the one asked again: its response is not read, so its body is let go (the clone a
            // 503 was judged by included). Kept until now, since the call may still answer it (a cap all but spent).
            const replaced = last?.response
            last = undefined
            await replaced?.body?.cancel().catch(() => undefined)
            const { response, failure } = outcome
            if (response === undefined) {
                if (!repeatable) throw failure
            } else if (response.status === 401) {
                const target = refusalTarget(await errorCodeOf(response), options.locale)
                if (target !== null && !bouncedRecently(target, now())) {
                    ;(options.navigate ?? ((path: string) => window.location.assign(path)))(target)
                }
                return response
            } else if (!repeatable || !(await retried(response, method))) return response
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
        // Ended with another outcome (an abort during the wait, say): the response it held is let go.
        if (last?.response !== undefined && last.response !== answered)
            await last.response.body?.cancel().catch(() => undefined)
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
