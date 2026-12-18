'use client'

import { Alert } from '@mantine/core'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useSyncExternalStore } from 'react'

/**
 * A client `fetch` that acts on the framework's error answers (safeinsights/sssb#947, #449), for an app's glue to call in
 * place of `fetch`:
 *
 * - 503 `{ error: 'database-unavailable' }` (a paused database resuming, say): it waits the answer's `Retry-After` (a
 *   back-off where there is none) and asks again, for up to 70 seconds in all, then answers the last 503. It repeats a
 *   GET or HEAD by itself; a write only when the caller passes `repeatable: true`, since the kit's routes say a write
 *   that answered 503 may have happened. After 3 seconds of waiting it shows {@link WakingNotice}, until it is answered.
 * - 401 `{ error: 'second-factor-required' }`: the session has not passed the second factor the deployment requires of
 *   it, so it sends the browser to the security page, with `returnTo` the page the person is on.
 * - Any other 401 (`unauthorized`): to sign in, with `returnTo`. A session short only of its second factor can answer a
 *   `fetch` with `unauthorized` in real mode (the identity provider's short-lived token, not refreshed for a `fetch`), and
 *   the sign-in page sends such a person on to the security page.
 *
 * It answers the response either way, so the caller's own handling stays as it was; on a 401 the page is already being
 * left. Nothing is sent anywhere from the security or sign-in page itself, so a call made there cannot loop.
 */

/** How long, in all, a request waits for a database that is waking: an Aurora resume after a long pause can take 30 s or more. */
export const KIT_FETCH_MAX_WAIT_MS = 70_000
/** How long a request waits before the notice says the database may be waking. */
export const KIT_FETCH_WAKING_AFTER_MS = 3_000

/** The waits between attempts when an answer gives no `Retry-After`, the last repeated. */
const BACK_OFF_MS = [1_000, 2_000, 4_000, 8_000] as const

const SAFE_METHODS = new Set(['GET', 'HEAD'])

export interface KitFetchOptions {
    /** The page's locale, for the security and sign-in paths. */
    readonly locale: string
    /** A write that is safe to send again after a 503 (it changes nothing twice). A GET or HEAD always is. */
    readonly repeatable?: boolean | undefined
    /** Overrides, for tests: the most to wait in all, when the notice shows, how to wait, and how to leave the page. */
    readonly maxWaitMs?: number | undefined
    readonly wakingAfterMs?: number | undefined
    readonly sleep?: ((ms: number) => Promise<void>) | undefined
    readonly navigate?: ((path: string) => void) | undefined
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

/** `fetch`, acting on the framework's 503 and 401 answers as this module says. */
export async function kitFetch(
    input: string,
    init: RequestInit | undefined,
    options: KitFetchOptions,
): Promise<Response> {
    const method = (init?.method ?? 'GET').toUpperCase()
    const repeatable = SAFE_METHODS.has(method) || options.repeatable === true
    const maxWaitMs = options.maxWaitMs ?? KIT_FETCH_MAX_WAIT_MS
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    let waited = 0
    let attempt = 0
    let notice: ReturnType<typeof setTimeout> | undefined
    let shown = false
    try {
        for (;;) {
            const response = await fetch(input, init)
            if (response.status === 401) {
                const target = refusalTarget(await errorCodeOf(response), options.locale)
                if (target !== null) (options.navigate ?? ((path: string) => window.location.assign(path)))(target)
                return response
            }
            if (response.status !== 503 || !repeatable || (await errorCodeOf(response)) !== 'database-unavailable') {
                return response
            }
            const delay = retryAfterMs(response) ?? BACK_OFF_MS[Math.min(attempt, BACK_OFF_MS.length - 1)]!
            if (waited + delay > maxWaitMs) return response
            if (notice === undefined && !shown) {
                notice = setTimeout(
                    () => {
                        shown = true
                        setWaiting(1)
                    },
                    Math.max(0, (options.wakingAfterMs ?? KIT_FETCH_WAKING_AFTER_MS) - waited),
                )
            }
            await sleep(delay)
            waited += delay
            attempt++
        }
    } finally {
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
    options?: { repeatable?: boolean },
) => Promise<Response> {
    const locale = useLocale()
    return useCallback(
        (input: string, init?: RequestInit, options?: { repeatable?: boolean }) =>
            kitFetch(input, init, { locale, repeatable: options?.repeatable }),
        [locale],
    )
}

/**
 * Says the database may be waking while a request through {@link kitFetch} has waited 3 seconds or more, and nothing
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
