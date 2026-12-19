/**
 * Sentry scrubbing (ADR-0010). Pure TypeScript so it unit-tests without the SDK. `scrubEvent` runs as `beforeSend` on
 * error events: it strips cookies, every request header not on {@link COLLECTED_HEADERS}, the user's email, IP and
 * username, and every query string and fragment anywhere in the event. `scrubSpan` runs as `beforeSendSpan` on every
 * span, which `beforeSend` never sees: it drops the same headers from the span's `http.request.header.*` and
 * `http.response.header.*` attributes, every query string and fragment from its name, attributes and links, and the
 * user's email, IP and name. `scrubTelemetry` does the same to a log or a metric (`beforeSendLog`, `beforeSendMetric`).
 * Client hooks reach what none of those callbacks sees (`adapters/sentry/hooks.ts`): `scrubEvent` again for every event,
 * which reaches one of another type than an error (feedback) and the SDK's internal exception event; `scrubSession` drops a session's IP and the distinct id the SDK takes from
 * the user's id, email or username; `scrubDsc` cuts the query off the trace context's `transaction`; and a root span's
 * live name is cut as it ends.
 *
 * A URL's user name and password (`scheme://user:password@host`) are removed wherever a query is cut, since a driver's
 * error text carries a connection string with its password.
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
    sdkProcessingMetadata?: { dynamicSamplingContext?: { transaction?: unknown } }
}

// The keys that hold a query string or a fragment on their own, on a span or in a breadcrumb's data: Sentry's
// conventions (`@sentry/conventions`) name `url.query`, `url.fragment`, `http.query`, `http.fragment`, and `query`
// with its per-parameter `query.<key>`.
const QUERY_KEY = /^(?:url\.query|url\.fragment|http\.query|http\.fragment|query|query\..+|query_string)$/
// The keys that always hold a URL, absolute or relative: a span's `url.full`, `http.url` and Next.js's raw
// `http.target`; an event's `request.url`; a breadcrumb's `url` (fetch, XHR, Node HTTP) and `from`/`to` (navigation);
// and a stack frame's `filename` and `abs_path`, which a browser sets to the page's own URL for an inline script.
const URL_KEY = /^(?:url\.full|http\.url|http\.target|url|from|to|filename|abs_path)$/
// A path or URL inside any other text, up to its query or fragment and then the rest of that word: a span's name or
// Next.js's `next.span_name` (`fetch GET https://bucket.test/k?X-Amz-Signature=s`), `sentry.segment.name`, `lcp.url`, a
// logged message, an error's text. A `?` or `#` with no `/` before it is cut only where an `=` follows it in the same
// word (below), so `a ? b`, `C#` and `why?` are left as written. The cut
// runs to the next whitespace, whatever is between: a query can hold a raw `"`, `<`, `>` or backtick (a non-browser
// client sends them), so stopping at one would leave what follows it; what is lost is the rest of a JSON or markup
// word around a URL. A query with raw whitespace in it keeps what follows the whitespace, and so does a path with
// whitespace in its last segment (`/a b?t=…`). One pass over each word, so a long string costs time in its length.
const WORD = /\S+/g

// A URL's user name and password (`postgres://app:<password>@db/app`, `https://u:p@h/`, `//u:p@h/`), any scheme: they
// sit in the authority, from a `//` to the first `/`, `?` or `#` after it, so the cut runs to the LAST `@` there (a
// password holding a raw `@` goes whole) and never past it. An `@` in a query or a path is no credential
// (`https://h?email=ann@x.test` keeps its host), nor an empty user name (`webpack://@scope/…`, `//@ts-check`). A raw
// `/`, `?` or `#` in a password is no valid URL (they are percent-encoded), and nothing can tell where such an authority
// ends, so what follows one is kept. The class stops at `/`, `?`, `#` and whitespace, so each `//` is scanned at most
// to the next of them: a long string costs time in its length.
const USERINFO = /\/\/[^/?#\s]+@/g
// What may precede a user name's `:` in one written with no `//` (`user:pass@host`): its own characters, never a quote,
// a bracket or the `=` of `url=…`, so those are kept.
const USER_CHAR = /[A-Za-z0-9._~%+-]/

/**
 * A word without a user name and password written with no `//` before them: a connection string as a Redis or MySQL
 * client takes it (`user:pass@proxy:8080`, `app:pass@tcp(db:3306)/app`), or `https:u:p@host`, which a URL parser reads
 * as credentials. Only where the word, up to its first `/`, `?` or `#`, holds a `:` before its last `@`: an address
 * (`ann@x.test`) has none, and `mailto:ann@x.test` is left as it is. From the user name's start (or the scheme's, for
 * `https:u:p@`) to that `@`. Found with `search`, `indexOf` and `lastIndexOf`, and one walk back over the user name.
 */
function withoutBareUserinfo(word: string): string {
    const end = word.search(/[/?#]/)
    const head = end < 0 ? word : word.slice(0, end)
    const at = head.lastIndexOf('@')
    const colon = head.indexOf(':')
    if (at < 0 || colon < 0 || colon > at) return word
    let start = colon
    while (start > 0 && USER_CHAR.test(word[start - 1]!)) start--
    if (word.slice(start, colon).toLowerCase() === 'mailto') return word
    return word.slice(0, start) + word.slice(at + 1)
}

function withoutUserinfo(text: string): string {
    return text.includes('@') ? text.replace(USERINFO, '//').replace(WORD, withoutBareUserinfo) : text
}

/** A URL without its user name and password, query string or fragment. */
function withoutQuery(url: string): string {
    return withoutUserinfo(url).split(/[?#]/)[0]!
}

/**
 * Text with the query and fragment cut off every path or URL in it, and a URL's user name and password removed: each
 * word, at its first `?` or `#` after a `/`, or at its first `?` or `#` with an `=` after it in the word (a query with
 * no path before it, `?t=…`, `invite?flag&t=…`, a bare `search`). Found with `indexOf` and `lastIndexOf`, never a
 * pattern that rescans the word from each `?`.
 */
export function withoutQueries(text: string): string {
    return text.replace(WORD, (found) => {
        const word = withoutUserinfo(found)
        const slash = word.indexOf('/')
        const afterSlash = slash < 0 ? -1 : word.slice(slash).search(/[?#]/)
        const mark = word.search(/[?#]/)
        const bare = mark >= 0 && word.lastIndexOf('=') > mark ? mark : -1
        const cuts = [afterSlash < 0 ? -1 : slash + afterSlash, bare].filter((at) => at >= 0)
        return cuts.length === 0 ? word : word.slice(0, Math.min(...cuts))
    })
}

// What the walk puts in place of a value it does not read: one deeper than `MAX_DEPTH`, or an object that is not a
// plain one (the SDK normalizes events to plain data first, so neither is expected).
const UNREAD = '[Filtered]'

// Deep enough for a stack frame's `filename` (`exception.values[].stacktrace.frames[].filename`), with room to spare.
const MAX_DEPTH = 12

/**
 * A value with any URL in it cut at its query: the whole string under a URL key, else every path in it, through arrays
 * and plain objects (a console breadcrumb's `arguments`, `{ url }` logged beside a message, a whole event), with the
 * query keys left out of every object.
 */
function scrubUrlValue(key: string, value: unknown, depth = 0): unknown {
    if (typeof value === 'string') return URL_KEY.test(key) ? withoutQuery(value) : withoutQueries(value)
    if (value === null || typeof value !== 'object') return value
    if (depth >= MAX_DEPTH) return UNREAD
    if (Array.isArray(value)) return value.map((item) => scrubUrlValue(key, item, depth + 1))
    if (Object.getPrototypeOf(value) !== Object.prototype) return UNREAD
    return Object.fromEntries(
        Object.entries(value)
            .filter(([inner]) => !QUERY_KEY.test(inner))
            .map(([inner, item]) => [inner, scrubUrlValue(inner, item, depth + 1)]),
    )
}

/**
 * Generic over the SDK's event type so Sentry's beforeSend signatures typecheck unchanged. After the fields it drops by
 * name, it walks EVERY string in the event (its message, exceptions and their stack frames, breadcrumbs, contexts, tags,
 * extra, the request), not a list of fields: three reviews in a row each found one more field that held a URL
 * (safeinsights/sssb#1028). `sdkProcessingMetadata`, which the SDK reads and never sends, is left out of the walk.
 */
export function scrubEvent<T extends object>(event: T): T {
    const scrubbable = event as ScrubbableEvent
    if (scrubbable.request) {
        delete scrubbable.request.cookies
        delete scrubbable.request.query_string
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
    const fields = event as Record<string, unknown>
    for (const key of Object.keys(fields)) {
        if (key === 'sdkProcessingMetadata') continue
        if (QUERY_KEY.test(key)) delete fields[key]
        else fields[key] = scrubUrlValue(key, fields[key])
    }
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
    // A link to another span carries attributes of its own.
    const links = (span as { links?: unknown }).links
    if (links !== undefined) scrubbed['links'] = scrubUrlValue('links', links)
    return scrubbed as T
}

/**
 * A log (`beforeSendLog`) or a metric (`beforeSendMetric`). Sentry 11.20 sends `Sentry.logger.*` and `Sentry.metrics.*`
 * with no switch to turn them on, and copies the user's id, email and name onto each whatever `dataCollection` says
 * (`captureLogEvent`, `captureMetric`, @sentry/core). Its message and attributes are walked as a span's are, and the
 * user's email, IP and name dropped. Builds a new one, as `scrubSpan` does.
 */
export function scrubTelemetry<T extends object>(item: T): T {
    const { message, attributes } = item as { message?: unknown; attributes?: Record<string, unknown> }
    const scrubbed: Record<string, unknown> = { ...(item as Record<string, unknown>) }
    // A parameterized log message is a `String` object; what is sent is its text.
    if (typeof message === 'string' || message instanceof String) scrubbed['message'] = withoutQueries(String(message))
    if (attributes) {
        const kept = Object.entries(attributes).filter(([key]) => !USER_ATTRIBUTES.includes(key))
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
