/**
 * The command-line login's request, as the browser carries it (safeinsights/sssb#108, phase 2): what an app's CLI puts
 * in the approval page's address, and the rules the page and the server both hold it to. Pure, so the approval screen
 * and the server judge one request alike.
 *
 * The flow is OAuth's for a native app (RFC 8252) with PKCE (RFC 7636, `S256` only):
 *
 * 1. The CLI listens on a loopback address, makes a random `code_verifier` and its `code_challenge`
 *    (`base64url(sha256(verifier))`), and opens the app's approval page with the challenge, its loopback
 *    `redirect_uri`, a random `state` and a `label` for the token.
 * 2. The person, signed in, approves; the server stores a one-time code bound to the challenge, the redirect, the
 *    person and their team, and the page sends the browser to the redirect with `code` and `state`.
 * 3. The CLI checks `state` and trades `code` and `code_verifier` for a personal API token.
 */

/** The query parameters the approval page reads. */
const CLI_LOGIN_PARAMS = {
    redirectUri: 'redirect_uri',
    codeChallenge: 'code_challenge',
    codeChallengeMethod: 'code_challenge_method',
    state: 'state',
    label: 'label',
} as const

/** The one challenge method SSSB takes: `plain` would hand the verifier to whoever reads the address. */
const CLI_LOGIN_CHALLENGE_METHOD = 'S256'

/** A `S256` challenge: base64url of a SHA-256, unpadded, 43 characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
/** A verifier: 43 to 128 of RFC 7636's unreserved characters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
/** A state: 1 to 128 unreserved characters, enough for a random value and nothing to smuggle. */
const STATE = /^[A-Za-z0-9._~-]{1,128}$/
/**
 * A redirect's path: `/`, or segments of unreserved characters each starting with a letter, digit, `_`, `~` or `-`,
 * with an optional trailing slash. So no empty segment (`//evil.example/`, which a local server on the port may read as
 * another host and redirect to, query and all) and no `.` or `..` segment.
 */
const PATH = /^(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*\/?$/

/** Whether `value` is a well-formed `S256` code challenge. */
export function isCliLoginChallenge(value: unknown): value is string {
    return typeof value === 'string' && CHALLENGE.test(value)
}

/** Whether `value` is a well-formed PKCE code verifier. */
export function isCliLoginVerifier(value: unknown): value is string {
    return typeof value === 'string' && VERIFIER.test(value)
}

/** Whether `value` is a well-formed `state`. */
export function isCliLoginState(value: unknown): value is string {
    return typeof value === 'string' && STATE.test(value)
}

/**
 * The redirect as SSSB stores and compares it, or null when it is not a loopback redirect (RFC 8252 7.3): `http`, the
 * host the literal `127.0.0.1` or `[::1]` (never `localhost`, which a hosts file or a resolver may point elsewhere), an
 * explicit port, a path of non-empty segments of unreserved characters (no `//`, `.` or `..`), and no user, password,
 * query or fragment. The text must already be
 * in that form (no case or default port to normalise): the trade compares it with the approved one exactly, so the
 * redirect the code goes to is the one the person approved, and no other site is ever a destination.
 */
export function loopbackRedirect(value: unknown): string | null {
    if (typeof value !== 'string' || value.length > 200) return null
    const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([0-9]{1,5})(\/[^?#]*)$/.exec(value)
    if (!match) return null
    const port = Number(match[2])
    if (port < 1 || port > 65535 || String(port) !== match[2] || match[3] === '' || !PATH.test(match[3]!)) return null
    return value
}

/**
 * The loopback redirect carrying `params` in its query: what the page sends the browser to. Only for a redirect
 * {@link loopbackRedirect} accepted.
 */
export function loopbackRedirectWith(redirectUri: string, params: Record<string, string>): string {
    if (loopbackRedirect(redirectUri) === null) throw new Error('loopbackRedirectWith: not a loopback redirect')
    return `${redirectUri}?${new URLSearchParams(params).toString()}`
}

/** A command-line login request the approval page may show. */
export interface CliLoginRequest {
    redirectUri: string
    codeChallenge: string
    state: string
    /** What the CLI suggests calling the token; the person may change it. Empty when none. */
    label: string
}

/**
 * The request in the approval page's query, or why it cannot be shown: `invalid-redirect` (nothing may be sent
 * anywhere then, not even a refusal), else `invalid-request` (the redirect is a loopback one, so the page may tell
 * the CLI it was refused).
 */
export function cliLoginRequestFrom(params: URLSearchParams):
    | { ok: true; request: CliLoginRequest }
    | { ok: false; error: 'invalid-redirect' }
    | {
          ok: false
          error: 'invalid-request'
          redirectUri: string
          state: string | null
      } {
    const redirectUri = loopbackRedirect(params.get(CLI_LOGIN_PARAMS.redirectUri))
    if (redirectUri === null) return { ok: false, error: 'invalid-redirect' }
    const state = params.get(CLI_LOGIN_PARAMS.state)
    const codeChallenge = params.get(CLI_LOGIN_PARAMS.codeChallenge)
    const method = params.get(CLI_LOGIN_PARAMS.codeChallengeMethod)
    if (!isCliLoginState(state) || !isCliLoginChallenge(codeChallenge) || method !== CLI_LOGIN_CHALLENGE_METHOD) {
        return { ok: false, error: 'invalid-request', redirectUri, state: isCliLoginState(state) ? state : null }
    }
    const label = (params.get(CLI_LOGIN_PARAMS.label) ?? '').slice(0, 100)
    return { ok: true, request: { redirectUri, codeChallenge, state, label } }
}
