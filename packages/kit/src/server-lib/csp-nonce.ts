import { headers } from 'next/headers'

/**
 * The Content-Security-Policy nonce an app's proxy set for this request (safeinsights/sssb#453), for the locale layout to
 * hand to what renders a script of its own: `RealAuthProviders` (`@sssb/kit/adapters/real/providers`, Clerk's script
 * and its preload) and Mantine's `ColorSchemeScript`. Undefined when the app sends no policy with a nonce, which changes
 * nothing.
 *
 * It reads the request's `x-nonce` header, the convention Next's own guide to a nonce uses, else the `'nonce-…'` source
 * of the request's `Content-Security-Policy` (its `script-src`, else its `default-src`), which is where Next reads the
 * nonce it puts on its own scripts. A client could send either itself, so `withAuthProxy` (`@sssb/kit/adapters/proxy`)
 * deletes both before the app's proxy runs, and an app that sends a policy sets them again. SSSB's
 * recipe `docs/recipes/csp.md` sets both. Only a base64 or base64url value is answered, so nothing else reaches an
 * attribute.
 *
 * It reads one request header and nothing else, so a page or layout may call it without authorizing (the authorization
 * scan's page allow-list names it); a page may not read `headers()` itself, whose Cookie and Authorization carry the
 * session.
 */
export async function cspNonce(): Promise<string | undefined> {
    return nonceFromRequestHeaders(await headers())
}

/** A nonce as CSP writes one: base64 or base64url, padding included. A browser accepts nothing else as a nonce. */
const NONCE = /^[A-Za-z0-9+/_-]+={0,2}$/

/** At most this long: a nonce is a few dozen characters, and nothing longer is put in an attribute. */
const MAX_NONCE_LENGTH = 256

function valid(value: string | null | undefined): string | undefined {
    if (!value || value.length > MAX_NONCE_LENGTH || !NONCE.test(value)) return undefined
    return value
}

/** `cspNonce`'s answer from a request's headers. */
export function nonceFromRequestHeaders(requestHeaders: Pick<Headers, 'get'>): string | undefined {
    const header = requestHeaders.get('x-nonce')
    if (header !== null) return valid(header.trim())
    return nonceFromPolicy(requestHeaders.get('content-security-policy') ?? '')
}

/** The nonce source of a policy's `script-src`, else its `default-src` (the fallback a browser uses), else undefined. */
export function nonceFromPolicy(policy: string): string | undefined {
    const directives = new Map<string, string[]>()
    for (const directive of policy.split(';')) {
        const [name, ...sources] = directive.trim().split(/\s+/)
        // The first of a directive repeated is the one a browser applies.
        if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), sources)
    }
    const sources = directives.get('script-src') ?? directives.get('default-src') ?? []
    for (const source of sources) {
        const found = /^'nonce-(.+)'$/i.exec(source)
        if (found) return valid(found[1])
    }
    return undefined
}
