import {
    AuthRequiredError,
    DatabaseUnavailableError,
    ForbiddenError,
    LastAdminError,
    LlmUnavailableError,
    NotFoundError,
    PreconditionFailedError,
    DemoWorldFullError,
    SecondFactorRequiredError,
    SecondFactorStepUpError,
    stepUpBody,
} from '../ports/errors'
import { refuseCrossSite } from './cross-site'

/**
 * What a route handler SSSB's kit declares answers with (safeinsights/sssb#472): the cross-site guard first, then the
 * port errors as HTTP, as the app guide specifies them for an app's own `src/app/api/respond.ts`. A route that
 * re-exports a kit handler (`@sssb/kit/server-lib/personal-data-handlers`, `personal-data-operator-handlers`) gets
 * this mapping, not the app's: anything an app added to its own `withPortErrors` (logging, a mapping of its own errors)
 * does not run there.
 *
 * Server-only in practice (a route imports it), though nothing here reads the adapter registry.
 */

/**
 * Runs the cross-site guard (`refuseCrossSite`, `./cross-site.ts`) before anything else, then `fn`, answering the port
 * errors it throws as HTTP (`mapPortError`). The guard's two lines open the function, which is what the authorization
 * scan reads through the import to accept a mutating handler that opens with `return withPortErrors(request, …)`
 * (`@sssb/kit/authz/route-scan`, `HandlerFacts.reachesCrossSiteGuard`).
 */
export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
    const refused = refuseCrossSite(request)
    if (refused) return refused
    try {
        return await fn()
    } catch (error) {
        const answer = mapPortError(error)
        if (answer) return answer
        throw error
    }
}

/**
 * The answer to a port error (`@sssb/kit/ports/errors`), or to a body `readJsonObject` refused, or undefined for
 * anything else, which the caller rethrows. An app's own `withPortErrors` can map its own errors first, then call this.
 *
 * Order matters where one class extends another: `SecondFactorRequiredError` is an `AuthRequiredError` (a session
 * that lacks the second factor the deployment requires: the client sends the person to the security page, not to sign
 * in), and `SecondFactorStepUpError` is a `ForbiddenError` (the client asks for a code and tries again).
 */
export function mapPortError(error: unknown): Response | undefined {
    const found = ANSWERS.find(({ type }) => error instanceof type)
    return found?.respond(error as never)
}

/**
 * A request body that is not what the handler reads: answered 400 `{ error: 'invalid-payload' }` by `mapPortError`.
 * Declared before `ANSWERS`, which reads it when the module loads.
 */
class InvalidPayloadError extends Error {
    constructor() {
        super('invalid-payload')
        this.name = 'InvalidPayloadError'
    }
}

interface Answer {
    readonly type: abstract new (...args: never[]) => Error
    readonly respond: (error: never) => Response
}

const answer = <E extends Error>(
    type: abstract new (...args: never[]) => E,
    respond: (error: E) => Response,
): Answer => ({
    type,
    respond,
})

/** A refusal the client may retry later, after the provider's or our own `Retry-After`: logged, never a 500. */
function retryLater(
    error: { reason: string; message: string; retryAfterSeconds: number },
    code: 'database-unavailable' | 'llm-unavailable',
): Response {
    console.warn(`${code.replace('-', ' ')} (${error.reason}): ${error.message}`)
    return Response.json(
        { error: code, reason: error.reason },
        { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
    )
}

/** In order: the first that matches answers (a subclass before the class it extends). */
const ANSWERS: readonly Answer[] = [
    answer(SecondFactorRequiredError, () => Response.json({ error: 'second-factor-required' }, { status: 401 })),
    answer(AuthRequiredError, () => Response.json({ error: 'unauthorized' }, { status: 401 })),
    answer(SecondFactorStepUpError, (error) => Response.json(stepUpBody(error), { status: 403 })),
    answer(ForbiddenError, () => Response.json({ error: 'forbidden' }, { status: 403 })),
    answer(NotFoundError, () => Response.json({ error: 'not found' }, { status: 404 })),
    // A change to a team that would leave it with no admin (a subclass of the next, so it comes first).
    answer(LastAdminError, () => Response.json({ error: 'last-admin' }, { status: 409 })),
    // A request function that found the thing in another state than it needs (a race lost, a second click).
    answer(PreconditionFailedError, () => Response.json({ error: 'conflict' }, { status: 409 })),
    answer(InvalidPayloadError, () => Response.json({ error: 'invalid-payload' }, { status: 400 })),
    // A hosted demo's world at its size bound (safeinsights/sssb#829): writes wait for a reset.
    answer(DemoWorldFullError, () => Response.json({ error: 'demo-world-full' }, { status: 507 })),
    // It may serve soon (a paused database waking, say). Repeat a GET by itself; a write may have happened.
    answer(DatabaseUnavailableError, (error) => retryLater(error, 'database-unavailable')),
    // The model provider's rate limit, its overload, or a call that outran its deadline.
    answer(LlmUnavailableError, (error) => retryLater(error, 'llm-unavailable')),
]

/**
 * The request's JSON body as a plain object, or a 400 (`InvalidPayloadError`, through `withPortErrors` or
 * `mapPortError`): a body that does not parse, or parses to `null`, an array or a scalar, is the client's mistake,
 * never a 500. Its fields are still `unknown`: check each one's type before using it.
 */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
    // A body that does not parse reads as `undefined`, which is no object either.
    const body: unknown = await request.json().catch(() => undefined)
    if (!isPlainObject(body)) throw new InvalidPayloadError()
    return body
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Postgres's own id shape (`gen_random_uuid()`), which every table's id has. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A path segment that must name a row: returned as it is when it can be one, otherwise `NotFoundError` (a 404). An id
 * that cannot be one would reach a `uuid` column as a cast error inside the query (a 500, and a probe signal). Not a
 * string at all (a catch-all segment `[...id]` hands an array) is a 404 too.
 */
export function requireUuidParam(id: unknown): string {
    if (typeof id !== 'string' || !UUID.test(id)) throw new NotFoundError()
    return id
}

/**
 * A 405 for a request whose method the handler was not written for, or null. A kit handler is mounted by name
 * (`export { askForOwnCopyPOST as POST } from …`), and the authorization scan judges it under the verb it is exported
 * as: a mutation mounted as `GET` would pass it and skip the cross-site guard, which lets every read through. So each
 * handler refuses any other method first. A `GET` handler also takes `HEAD`, which Next answers by calling the exported
 * `GET` (`autoImplementMethods`, `next/dist/server/route-modules/app-route/helpers/auto-implement-methods.js`).
 */
export function refuseOtherMethod(
    request: Request,
    verb: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
): Response | null {
    const allowed = verb === 'GET' ? ['GET', 'HEAD'] : [verb]
    if (allowed.includes(request.method)) return null
    return Response.json({ error: 'method-not-allowed' }, { status: 405, headers: { allow: allowed.join(', ') } })
}
