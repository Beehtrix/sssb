import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'
import { mapPortError } from '@sssb/kit/server-lib/route-respond'

/**
 * What this app's route handlers answer with: the cross-site guard, then the port errors as HTTP (SSSB's
 * `mapPortError`: sign-in, second factor, forbidden, not found, a lost race, an invalid payload, an unavailable
 * database or model). Add an error of your own in `mapPortErrors`, before the kit's.
 *
 * Runs the cross-site guard (`refuseCrossSite`) before anything else. A person's session is a cookie the browser sends
 * by itself, and a page on a sibling subdomain can make it send a POST with that cookie and a `text/plain` body, which
 * needs no preflight, so the request would run as the person. A cross-site or non-JSON mutation is refused (403 or
 * 415) before `fn` runs. Every cookie-authenticated route gets that by calling withPortErrors with its request.
 *
 * A route that only re-exports a handler SSSB's kit declares (`@sssb/kit/server-lib/personal-data-handlers`) does
 * not go through this file: it answers through the kit's own `withPortErrors`.
 *
 * A request's JSON body as a plain object (a 400 otherwise) is `readJsonObject`, and a path segment that must name a
 * row (a 404 otherwise) `requireUuidParam`, both from `@sssb/kit/server-lib/route-respond`: SSSB's own, so a bad body
 * or id is answered as `mapPortError` expects.
 */
export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
    const refused = refuseCrossSite(request)
    if (refused) return refused
    return mapPortErrors(fn)
}

async function mapPortErrors(fn: () => Promise<Response>): Promise<Response> {
    try {
        return await fn()
    } catch (error) {
        const answer = mapPortError(error)
        if (answer) return answer
        throw error
    }
}
