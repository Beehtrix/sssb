/**
 * Sentry scrubbing (ADR-0010). Pure TypeScript so it unit-tests without the SDK. `scrubEvent` runs as `beforeSend` on
 * error events: it strips cookies, query strings (the `query_string` field and any query or fragment left on
 * `request.url`), every request header not on {@link COLLECTED_HEADERS}, and the user's email and IP. `scrubSpan` runs
 * as `beforeSendSpan` on every span, which `beforeSend` never sees: it drops the same headers from the span's
 * `http.request.header.*` and `http.response.header.*` attributes, and the user's email and IP.
 *
 * Headers are ALLOWLISTED, by exact name, because a credential's header is not always one SSSB names: an app's
 * `PersonCredentialVerifier` picks its own (`x-acme-pat`), and a provider signs its webhooks in a header of its own.
 * Sentry 11 replaces the value of a header whose name holds `auth`, `token`, `secret`, `key` or a few other snippets
 * with `[Filtered]` (`SENSITIVE_KEY_SNIPPETS` in `@sentry/core`), which covers every credential header SSSB itself defines
 * (`cookie` is dropped outright, the baseline's `cookies` being `false`), but not those (safeinsights/sssb#992).
 */

/**
 * The headers Sentry may keep, request or response: content negotiation, caching, the fetch metadata, Next.js's
 * navigation markers, and the client. Nothing here carries a credential, an address, or a URL that could hold a query
 * (so not `referer`, `location` or `next-url`), or a name the baseline's own deny list already filters (`x-forwarded-*`).
 * A header is dropped unless it is here; adding one is a privacy decision (ADR-0010), and `scrub.test.ts` pins this
 * list. Query strings elsewhere on a span or a breadcrumb are not this module's yet (safeinsights/sssb#1028).
 */
export const COLLECTED_HEADERS: readonly string[] = Object.freeze([
    'accept',
    'accept-encoding',
    'accept-language',
    'age',
    'cache-control',
    'content-encoding',
    'content-language',
    'content-length',
    'content-type',
    'etag',
    'expires',
    'host',
    'if-modified-since',
    'if-none-match',
    'last-modified',
    'next-action',
    'next-router-prefetch',
    'origin',
    'pragma',
    'rsc',
    'sec-fetch-dest',
    'sec-fetch-mode',
    'sec-fetch-site',
    'user-agent',
    'vary',
])

const COLLECTED = new Set(COLLECTED_HEADERS)

function isCollectedHeader(name: string): boolean {
    return COLLECTED.has(name.toLowerCase())
}

interface ScrubbableRequest {
    cookies?: unknown
    headers?: Record<string, string>
    query_string?: unknown
    url?: unknown
}

interface ScrubbableEvent {
    request?: ScrubbableRequest
    user?: { email?: string; ip_address?: string }
}

/** Generic over the SDK's event type so Sentry's beforeSend signatures typecheck unchanged. */
export function scrubEvent<T extends object>(event: T): T {
    const scrubbable = event as ScrubbableEvent
    if (scrubbable.request) {
        delete scrubbable.request.cookies
        delete scrubbable.request.query_string
        // Sentry 11's edge init builds `request.url` with its query, so a query string can arrive on the URL itself.
        if (typeof scrubbable.request.url === 'string') scrubbable.request.url = scrubbable.request.url.split(/[?#]/)[0]
        if (scrubbable.request.headers) {
            for (const header of Object.keys(scrubbable.request.headers)) {
                if (!isCollectedHeader(header)) delete scrubbable.request.headers[header]
            }
        }
    }
    if (scrubbable.user) {
        delete scrubbable.user.email
        delete scrubbable.user.ip_address
    }
    return event
}

// OpenTelemetry's semantic conventions, as Sentry 11 writes them (`httpHeadersToSpanAttributes` and
// `commonSpanAttributes` in `@sentry/core`): `http.request.header.cookie`, `user.email`.
const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\.(.+)$/
const USER_ATTRIBUTES = ['user.email', 'user.ip_address']

/**
 * Generic over the SDK's span type so Sentry's beforeSendSpan signature typechecks unchanged. It reads the streamed
 * span's `attributes`, the shape Sentry 11 passes a `beforeSendSpan` that is not wrapped in `withStaticSpan`, under
 * `traceLifecycle: 'stream'`, which the baseline sets; `baseline.test.ts` pins both.
 *
 * It builds a new span rather than deleting in place: a `beforeSendSpan` that throws makes the SDK send the span it was
 * given, unscrubbed (`applyBeforeSendSpanCallback`, @sentry/core), and a frozen attributes object would make a delete
 * throw in strict mode.
 */
export function scrubSpan<T extends object>(span: T): T {
    const attributes = (span as { attributes?: Record<string, unknown> }).attributes
    if (!attributes) return span
    const kept = Object.entries(attributes).filter(([key]) => {
        const header = HEADER_ATTRIBUTE.exec(key)?.[1]
        return !((header !== undefined && !isCollectedHeader(header)) || USER_ATTRIBUTES.includes(key))
    })
    return { ...span, attributes: Object.fromEntries(kept) }
}
