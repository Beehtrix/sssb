import { db } from '../adapters/index'
import { abilityActorFromService } from '../authz/authorize'
import type { MachineActor } from '../core/abilities'
import { InvalidTransitionError } from '../core/state-machine'
import { AuthRequiredError } from '../ports/errors'
import { type ServiceCallerOptions, type ServiceIdentity, verifyServiceCaller } from '../service-auth/verify'
import { mapPortError } from './route-respond'

/** What a service route's handler is handed: the caller it verified, the machine actor built from it, the request. */
export interface ServiceCallerContext<P> {
    /** The verified key's identity: its tenant, its org and the key. */
    identity: ServiceIdentity
    /** The machine actor `abilityActorFromService` builds from `identity`: what the handler passes to `authorize`. */
    actor: MachineActor
    request: Request
    params: P
}

/**
 * Wraps a route under `src/app/api/service/` whose caller is a machine holding a service key (safeinsights/sssb#942).
 * Mount it as the handler itself: `export const POST = withServiceCaller(async ({ actor, identity }) => …)`.
 *
 * - It verifies the caller first, with `verifyServiceCaller` over SSSB's database. Every failure (no token, a bad
 *   signature, an unknown, revoked or misplaced key, a token too old or naming another audience) is the same opaque 401
 *   `{ error: 'unauthorized' }`, never a hint about which check failed.
 * - It hands the handler the verified `identity` and the machine `actor` built from it. A handler passes that `actor`
 *   to `authorize(...)` like any other route: a service route has no exemption from the authorization scan, which
 *   requires the route to BE this call and recognises this wrapper by the file it resolves to, never by its name.
 * - It answers what the handler throws as HTTP: a refused state-machine hop (`InvalidTransitionError`) as 409
 *   `{ error: 'invalid-transition', from, to }`, so the caller learns the thing moved on, then the port errors as
 *   `mapPortError` answers them, as it does a port error while the key is read (the database unavailable: 503). Anything
 *   else is rethrown, a 500: an option that cannot be a limit (`maxTokenAge: NaN`) fails the route loudly.
 * - It runs no cross-site guard: a machine sends no cookie.
 *
 * `options` are handed to `verifyServiceCaller` as they are: `allowNoAudience: true` on the routes a caller that sends
 * no audience needs (its key named for it by an operator), and `maxTokenAge` to hold this route's callers to a
 * shorter age than SSSB's. Fix them in the route's code, never from the request.
 *
 * Node runtime only: verification uses `node:crypto` and the database adapter Node's network. `P` is the route's
 * params; a dynamic route names its own (`withServiceCaller<{ id: string }>(…)`).
 */
export function withServiceCaller<P = Record<string, string>>(
    handler: (ctx: ServiceCallerContext<P>) => Promise<Response>,
    options?: ServiceCallerOptions,
): (request: Request, context: { params: Promise<P> }) => Promise<Response> {
    return async (request, context) => {
        let identity: ServiceIdentity
        try {
            identity = await verifyServiceCaller(db, request, options)
        } catch (error) {
            if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
            // The database unavailable while reading the key: 503 with `Retry-After`, as anywhere else.
            const answer = mapPortError(error)
            if (answer) return answer
            throw error
        }
        try {
            const params = (await context?.params) as P
            return await handler({ identity, actor: abilityActorFromService(identity), request, params })
        } catch (error) {
            if (error instanceof InvalidTransitionError) {
                return Response.json({ error: 'invalid-transition', from: error.from, to: error.to }, { status: 409 })
            }
            const answer = mapPortError(error)
            if (answer) return answer
            throw error
        }
    }
}
