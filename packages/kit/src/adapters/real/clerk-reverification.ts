/**
 * Whether the Clerk instance asks for reverification (docs/decisions/2026-12-18-second-factor-guard-removed.md in SSSB's
 * repository). A step-up (`requireRecentSecondFactor`) proves only that the session passed a second factor recently;
 * that the factor is the person's own is Clerk's to keep. Clerk asks a session for a recent check of its strongest
 * factor before it adds or removes a second factor, a passkey, an email address or an external account, but only where
 * the instance has reverification on: Clerk's changelog (2025-03-31) says it is on for new applications, and that an
 * existing one activates it on the dashboard's Updates page. With it off, someone holding a stolen session can add their
 * own authenticator app and pass every step-up.
 *
 * So the real auth adapter reads the instance's Frontend API environment (`GET https://<frontend API>/v1/environment`,
 * the publishable key naming the host) once per server process, and logs an error when it says
 * `auth_config.reverification` is not `true`: `SSSB auth: Clerk reverification is off` (alert on it). It refuses
 * nothing, since a server must not stop answering because Clerk's API did not, and a read that fails is a warning only under
 * `NODE_ENV=production` with a production key (`pk_live_`): a development instance may refuse a request without its
 * browser token. The
 * cutover row `auth-second-factor` is the go-live check.
 */

/** How long the read may take before it is given up. */
const READ_TIMEOUT_MS = 5_000

/** The log line an operator alerts on. */
export const REVERIFICATION_OFF =
    'SSSB auth: Clerk reverification is off on this instance, so a stolen session can add its own authenticator app ' +
    "and pass every step-up. Activate it on Clerk's dashboard (Updates page; an older application may not have it), " +
    'then walk cutover row auth-second-factor'

/** The Frontend API host a publishable key names (`pk_test_` or `pk_live_`, then base64 of `<host>$`), or null. */
export function frontendApiOf(publishableKey: string | undefined): string | null {
    const match = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(publishableKey ?? '')
    if (!match) return null
    let decoded: string
    try {
        decoded = Buffer.from(match[1]!, 'base64').toString('utf8')
    } catch {
        return null
    }
    if (!decoded.endsWith('$')) return null
    const host = decoded.slice(0, -1)
    return /^[a-z0-9.-]+(?::\d+)?$/i.test(host) ? host : null
}

/** What an environment answer says: `on`, `off` (anything but `true`), or `unreadable` (not the shape Clerk sends). */
export function reverificationIn(body: unknown): 'on' | 'off' | 'unreadable' {
    if (body === null || typeof body !== 'object') return 'unreadable'
    const config = (body as { auth_config?: unknown }).auth_config
    if (config === null || typeof config !== 'object') return 'unreadable'
    return (config as { reverification?: unknown }).reverification === true ? 'on' : 'off'
}

/** What the check asks of its surroundings. */
export interface ReverificationCheckDeps {
    readonly publishableKey: string | undefined
    readonly production: boolean
    readonly fetch: typeof fetch
    readonly error: (message: string) => void
    readonly warn: (message: string) => void
}

/** Reads the instance's setting and logs what an operator must know; never throws. Answers what it found. */
export async function checkClerkReverification(deps: ReverificationCheckDeps): Promise<'on' | 'off' | 'unknown'> {
    const unknown = (why: string): 'unknown' => {
        if (deps.production) deps.warn(`SSSB auth: could not read whether Clerk reverification is on (${why})`)
        return 'unknown'
    }
    const host = frontendApiOf(deps.publishableKey)
    if (!host) return unknown('no readable publishable key')
    let response: Response
    try {
        response = await deps.fetch(`https://${host}/v1/environment`, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        })
    } catch (error) {
        return unknown(error instanceof Error ? error.name : 'no answer')
    }
    if (!response.ok) return unknown(`HTTP ${response.status}`)
    const found = reverificationIn(await response.json().catch(() => null))
    if (found === 'unreadable') return unknown('an answer it could not read')
    if (found === 'off') deps.error(REVERIFICATION_OFF)
    return found
}

let checked: Promise<unknown> | undefined

/** Runs the check once per process, in the background (the real auth adapter calls it on its first read). */
export function checkClerkReverificationOnce(): void {
    checked ??= checkClerkReverification({
        publishableKey: process.env['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY'],
        // A development instance (`pk_test_`) wants its browser token, so a failed read says nothing there.
        production:
            process.env.NODE_ENV === 'production' &&
            (process.env['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY'] ?? '').startsWith('pk_live_'),
        fetch: globalThis.fetch,
        error: (message) => console.error(message),
        warn: (message) => console.warn(message),
    })
}
