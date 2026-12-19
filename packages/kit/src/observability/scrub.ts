/**
 * Sentry event scrubbing (ADR-0010). Pure
 * TypeScript so it unit-tests without the SDK: strips cookies, auth headers, and query strings (the
 * `query_string` field and any query or fragment left on `request.url`) from error events before they leave the
 * process. It runs as `beforeSend`, which spans never pass through; what spans may carry is set by the SDK's
 * `dataCollection` and integrations (`adapters/sentry/baseline.ts`).
 */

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

// The machine-credential headers carry the webhook secret and service tokens (`@sssb/kit/service-auth/*`), as
// `authorization` does; `x-sssb-token` carries a person's API token (`@sssb/kit/server-lib/personal-tokens`).
const SENSITIVE_HEADERS = [
    'cookie',
    'authorization',
    'x-api-key',
    'x-sssb-webhook-secret',
    'x-sssb-service-token',
    'x-sssb-token',
]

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
                if (SENSITIVE_HEADERS.includes(header.toLowerCase())) delete scrubbable.request.headers[header]
            }
        }
    }
    if (scrubbable.user) {
        delete scrubbable.user.email
        delete scrubbable.user.ip_address
    }
    return event
}
