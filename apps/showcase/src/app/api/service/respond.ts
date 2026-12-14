import { db } from '@sssb/kit/adapters/index'
import { abilityActorFromService } from '@sssb/kit/authz/authorize'
import type { MachineActor } from '@sssb/kit/core/abilities'
import { AuthRequiredError } from '@sssb/kit/ports/errors'
import { type ServiceCallerOptions, type ServiceIdentity, verifyServiceCaller } from '@sssb/kit/service-auth/verify'
import { mapPortErrors } from '../respond'

/**
 * Wraps a service-caller route handler. Verifies the M2M JWT FIRST — a failed verify is an opaque
 * 401 `{ error: 'unauthorized' }`, never a hint about which check failed — then runs the handler
 * inside mapPortErrors, whose mappings include the one these callers care about: a rejected
 * state-machine hop (InvalidTransitionError) becomes 409 `{ error: 'invalid-transition', from, to }`
 * so the caller learns the job already moved on. The verified identity is threaded into the handler
 * as ctx.identity, and the machine actor built from it (SSSB's `abilityActorFromService`) as ctx.actor:
 * a mutating service handler passes that actor to `authorize(...)` like any other route, which is why
 * these routes have no exemption from the authorization scan.
 *
 * `options` are SSSB's, handed to `verifyServiceCaller` as they are: `allowNoAudience: true` on the one route a caller
 * that sends no audience needs (its key named for it by an operator; every other route refuses its tokens), and
 * `maxTokenAge` to hold this route's callers to a shorter age than SSSB's. Fixed in the route's code, never read from
 * the request.
 *
 * These routes ship in REAL builds (unlike /api/simulator/*). Never add `export const runtime =
 * 'edge'`: verification uses node:crypto and the db adapter uses node fs/net.
 *
 * P defaults to a SegmentParams-compatible shape so both dynamic ([id]) and static service routes
 * satisfy Next's route-handler type check; dynamic routes pass their params type explicitly.
 */
export function withServiceCaller<P = Record<string, string>>(
    handler: (ctx: {
        identity: ServiceIdentity
        actor: MachineActor
        request: Request
        params: P
    }) => Promise<Response>,
    options?: ServiceCallerOptions,
): (request: Request, context: { params: Promise<P> }) => Promise<Response> {
    return async (request, context) => {
        let identity: ServiceIdentity
        try {
            identity = await verifyServiceCaller(db, request, options)
        } catch (error) {
            if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
            throw error
        }
        const params = (await context?.params) as P
        // mapPortErrors already maps InvalidTransitionError → the 409 body described above.
        return mapPortErrors(() => handler({ identity, actor: abilityActorFromService(identity), request, params }))
    }
}
