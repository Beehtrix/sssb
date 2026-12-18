import { InvalidTransitionError } from '@sssb/kit/core/state-machine'
import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'
import { mapPortError } from '@sssb/kit/server-lib/route-respond'

/**
 * Maps port errors to HTTP for route handlers (SSSB's `mapPortError`). A rejected state-machine hop
 * (InvalidTransitionError) becomes 409 `{ error: 'invalid-transition', from, to }` — the SAME body SSSB's `withServiceCaller`
 * (`@sssb/kit/server-lib/service-caller`) returns — so a product mutation that lost a lifecycle race (e.g. accepting
 * an already-decided escalation, or a PATCH that asks a ticket for a hop its machine forbids) reports
 * it identically.
 *
 * Runs the cross-site guard (`refuseCrossSite`) before anything else. A person's session is a cookie the browser sends
 * by itself, and a page on a sibling subdomain can make it send a POST with that cookie and a `text/plain` body, which
 * needs no preflight, so the request would run as the person. A cross-site or non-JSON mutation is refused (403 or
 * 415) before `fn` runs. Every cookie-authenticated route gets that by calling withPortErrors with its request.
 */
export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
    const refused = refuseCrossSite(request)
    if (refused) return refused
    return mapPortErrors(fn)
}

/**
 * The error mapping of withPortErrors with no cross-site guard, for the app's machine wrappers (`withWebhookSecret`,
 * `withMailgunSignature`): their callers send no cookie, and Mailgun posts a form. SSSB's `withServiceCaller`
 * (`@sssb/kit/server-lib/service-caller`) maps its own.
 */
export async function mapPortErrors(fn: () => Promise<Response>): Promise<Response> {
    try {
        return await fn()
    } catch (error) {
        if (error instanceof InvalidTransitionError) {
            return Response.json({ error: 'invalid-transition', from: error.from, to: error.to }, { status: 409 })
        }
        const answer = mapPortError(error)
        if (answer) return answer
        throw error
    }
}

/**
 * A request's JSON body as a plain object (a 400 otherwise), and a path segment that must name a row (a 404
 * otherwise): SSSB's own, so a bad body or id is answered as `mapPortError` expects.
 */
export { readJsonObject, requireUuidParam } from '@sssb/kit/server-lib/route-respond'

/** Postgres's own id shape (`gen_random_uuid()`), which every table's id has. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * True when `value` can be a row id. An id that cannot be one is bound to a `uuid` column as a cast
 * error inside the query (a 500, and a probe signal), so routes check the shape first: a path id that is
 * not a uuid is a 404 (no such row; see requireUuidParam), a body id a 400.
 */
export function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value)
}
