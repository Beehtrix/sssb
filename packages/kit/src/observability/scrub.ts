/**
 * Sentry scrubbing (ADR-0010). Pure TypeScript so it unit-tests without the SDK. `scrubEvent` runs as `beforeSend` on
 * error events: it strips cookies, every request header not on {@link COLLECTED_HEADERS}, every query string and
 * fragment (the `query_string` field, `request.url`, and the URLs on the event's breadcrumbs), and the user's email,
 * IP and username. `scrubSpan` runs as `beforeSendSpan` on every span, which `beforeSend` never sees: it drops the same
 * headers from the span's `http.request.header.*` and `http.response.header.*` attributes, every query string and
 * fragment from its URLs, and the user's email, IP and name. `scrubSession` runs on `beforeSendSession`, which neither
 * sees: it drops the session's IP and the distinct id the SDK takes from the user's id, email or username.
 *
 * Query strings and fragments are dropped WHOLE, never filtered by parameter name, for the reason headers are
 * allowlisted: a credential's parameter is not always one SSSB names. SSSB's own are the invite link's
 * `__clerk_ticket`, the command-line login's `state` and `code_challenge` (which a sign-in's `returnTo` carries
 * nested), and a storage URL's signature; an app's are its own (safeinsights/sssb#1028). A secret in a URL's PATH is
 * not removed: SSSB puts none there, and an app must not either.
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
 * list.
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
    user?: { email?: string; ip_address?: string; username?: string }
    breadcrumbs?: { message?: unknown; data?: Record<string, unknown> }[]
    transaction?: unknown
    message?: unknown
    logentry?: { message?: unknown; formatted?: unknown }
    exception?: { values?: { value?: unknown }[] }
    contexts?: { nextjs?: { request_path?: unknown } }
    sdkProcessingMetadata?: { dynamicSamplingContext?: { transaction?: unknown } }
}

// The keys that hold a query string or a fragment on their own, on a span or in a breadcrumb's data: Sentry's
// conventions (`@sentry/conventions`) name `url.query`, `url.fragment`, `http.query`, `http.fragment`, and `query`
// with its per-parameter `query.<key>`.
const QUERY_KEY = /^(?:url\.query|url\.fragment|http\.query|http\.fragment|query|query\..+)$/
// The keys that always hold a URL, absolute or relative: a span's `url.full`, `http.url` and Next.js's raw
// `http.target`, and a breadcrumb's `url` (fetch, XHR, Node HTTP) and `from`/`to` (navigation).
const URL_KEY = /^(?:url\.full|http\.url|http\.target|url|from|to)$/
// A path or URL inside any other text, up to its query or fragment and then the rest of that word: a span's name or
// Next.js's `next.span_name` (`fetch GET https://bucket.test/k?X-Amz-Signature=s`), `sentry.segment.name`, `lcp.url`, a
// logged message. A word with no `/` before its `?` or `#` is left as written (`a ? b`, `C#`). The cut stops at
// whitespace and at a character no URL holds unencoded (`"`, `<`, `>`, a backtick), so the JSON or markup around a URL
// survives; a query with raw whitespace in it keeps what follows the whitespace.
const PATH_WITH_QUERY = /(\/[^\s?#"<>`]*)[?#][^\s"<>`]*/g

/** A URL without its query string or fragment. */
function withoutQuery(url: string): string {
    return url.split(/[?#]/)[0]!
}

/** Text with the query and fragment cut off every path or URL in it. */
export function withoutQueries(text: string): string {
    return text.replace(PATH_WITH_QUERY, '$1')
}

/**
 * A value with any URL in it cut at its query: the whole string under a URL key, else every path in it, through arrays
 * and plain objects (a console breadcrumb's `arguments`, `{ url }` logged beside a message) to a few levels down.
 */
function scrubUrlValue(key: string, value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return URL_KEY.test(key) ? withoutQuery(value) : withoutQueries(value)
    if (depth >= 5 || value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((item) => scrubUrlValue(key, item, depth + 1))
    if (Object.getPrototypeOf(value) !== Object.prototype) return value
    return Object.fromEntries(
        Object.entries(value)
            .filter(([inner]) => !QUERY_KEY.test(inner))
            .map(([inner, item]) => [inner, scrubUrlValue(inner, item, depth + 1)]),
    )
}

/** Generic over the SDK's event type so Sentry's beforeSend signatures typecheck unchanged. */
export function scrubEvent<T extends object>(event: T): T {
    const scrubbable = event as ScrubbableEvent
    if (scrubbable.request) {
        delete scrubbable.request.cookies
        delete scrubbable.request.query_string
        // Sentry 11's edge init builds `request.url` with its query, so a query string can arrive on the URL itself.
        if (typeof scrubbable.request.url === 'string') scrubbable.request.url = withoutQuery(scrubbable.request.url)
        if (scrubbable.request.headers) {
            for (const header of Object.keys(scrubbable.request.headers)) {
                if (!isCollectedHeader(header)) delete scrubbable.request.headers[header]
            }
        }
    }
    if (scrubbable.user) {
        delete scrubbable.user.email
        delete scrubbable.user.ip_address
        delete scrubbable.user.username
    }
    if (typeof scrubbable.transaction === 'string') scrubbable.transaction = withoutQueries(scrubbable.transaction)
    // An error's own text can hold a URL: Node's fetch throws `Failed to parse URL from /x?token=…`.
    if (typeof scrubbable.message === 'string') scrubbable.message = withoutQueries(scrubbable.message)
    for (const field of ['message', 'formatted'] as const) {
        const text = scrubbable.logentry?.[field]
        if (typeof text === 'string') scrubbable.logentry![field] = withoutQueries(text)
    }
    for (const exception of scrubbable.exception?.values ?? []) {
        if (typeof exception.value === 'string') exception.value = withoutQueries(exception.value)
    }
    for (const breadcrumb of scrubbable.breadcrumbs ?? []) {
        if (typeof breadcrumb.message === 'string') breadcrumb.message = withoutQueries(breadcrumb.message)
        if (breadcrumb.data) breadcrumb.data = scrubUrlData(breadcrumb.data)
    }
    // `captureRequestError`'s context (`@sentry/nextjs`), the request's path with its query.
    const nextjs = scrubbable.contexts?.nextjs
    if (typeof nextjs?.request_path === 'string') nextjs.request_path = withoutQuery(nextjs.request_path)
    // The trace context the event's envelope header is built from, after this runs (`createEventEnvelope`).
    const dsc = scrubbable.sdkProcessingMetadata?.dynamicSamplingContext
    if (dsc) scrubDsc(dsc)
    return event
}

/**
 * The trace context (DSC) the SDK builds for a trace: its `transaction`, the root span's name, goes in every envelope's
 * header and in the `baggage` header of every request the app makes, where neither `beforeSend` nor `beforeSendSpan`
 * reaches it. It runs on the client's `createDsc` hook, which the SDK emits as it builds one, and changes it in place.
 */
export function scrubDsc(dsc: object): void {
    const scrubbable = dsc as { transaction?: unknown }
    if (typeof scrubbable.transaction === 'string') scrubbable.transaction = withoutQueries(scrubbable.transaction)
}

/** Attributes or breadcrumb data without the query keys, and with every URL cut at its query. */
function scrubUrlData(data: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(data)
            .filter(([key]) => !QUERY_KEY.test(key))
            .map(([key, value]) => [key, scrubUrlValue(key, value)]),
    )
}

// OpenTelemetry's semantic conventions, as Sentry 11 writes them (`httpHeadersToSpanAttributes` and
// `commonSpanAttributes` in `@sentry/core`): `http.request.header.cookie`, `user.email`.
const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\.(.+)$/
const USER_ATTRIBUTES = ['user.email', 'user.ip_address', 'user.name']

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
    const { attributes, name } = span as { attributes?: Record<string, unknown>; name?: unknown }
    const scrubbed: Record<string, unknown> = { ...(span as Record<string, unknown>) }
    if (typeof name === 'string') scrubbed['name'] = withoutQueries(name)
    if (attributes) {
        const kept = Object.entries(attributes).filter(([key]) => {
            const header = HEADER_ATTRIBUTE.exec(key)?.[1]
            return !((header !== undefined && !isCollectedHeader(header)) || USER_ATTRIBUTES.includes(key))
        })
        scrubbed['attributes'] = scrubUrlData(Object.fromEntries(kept))
    }
    return scrubbed as T
}

/**
 * Generic over the SDK's session types (a `Session`, or the server's `SessionAggregates`). It runs on the client's
 * `beforeSendSession` hook, which the SDK emits just before it builds a session's envelope and whose return it ignores,
 * so it changes the session in place. A session's distinct id is the user's id, email or username, whichever the SDK
 * found first (`updateSession`, @sentry/core), so it goes with the IP.
 */
export function scrubSession(session: object): void {
    const scrubbable = session as { did?: unknown; ipAddress?: unknown; attrs?: { ip_address?: unknown } }
    delete scrubbable.did
    delete scrubbable.ipAddress
    if (scrubbable.attrs) delete scrubbable.attrs.ip_address
}
