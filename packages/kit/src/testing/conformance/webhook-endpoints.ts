import { appWebhookEventKinds } from '@sssb/app-config/webhooks'
import { expect } from 'vitest'
import type { AppScan } from '../../authz/app-exemptions'
import { WEBHOOK_ENDPOINTS_OFFERED } from '../../core/webhook-events'
import { scanOf } from './authz'
import type { CheckImpl } from './types'

/**
 * `webhook-endpoints` (safeinsights/sssb#1115): an app's outbound webhooks are not inert. Event kinds an app registers
 * are delivered only to endpoints a team has registered, so an app whose teams cannot register one sends nothing, and
 * no other gate notices: the 2026-12-20 agent trial built such an app, green. Two tests:
 *
 * - an app that registers event kinds of its own (`appWebhookEventKinds`, `@sssb/app-config/webhooks`) offers its teams
 *   endpoints: its webhooks seam does not export `webhookEndpoints = false`;
 * - an app that offers endpoints (`WEBHOOK_ENDPOINTS_OFFERED`, the seam's `webhookEndpoints` left out or `true`) mounts
 *   a route whose POST registers one: a handler under `src/app` whose path reaches the kit's `createEndpoint`
 *   (`@sssb/kit/db/webhooks`), as SSSB's `createWebhookEndpointPOST` (`@sssb/kit/server-lib/webhook-endpoint-handlers`)
 *   does, re-exported by one line. It reads the authorization scan's facts (`HandlerFacts.kitCalls`), so the call is
 *   known by the kit's file, never by its name, and a helper in another module of the app's that makes the call is not
 *   seen: call it in the route, or mount SSSB's handler.
 *
 * Not seen either: a registration made by a method other than POST, or by a Server Action. Under a fixed org source,
 * where SSSB's `WebhookEndpoint` rule admits no one, its handlers refuse everybody, so such an app registers through a
 * route of its own (authorizing on a subject of its own) or opts the check out.
 *
 * An app that means to offer no endpoints and registers no kinds of its own passes both: the framework's own
 * `job.status_changed` reaches nobody there. An app that registers kinds for another reason opts the check out with it.
 */
export const REGISTERS_ENDPOINT = 'src/db/webhooks.ts#createEndpoint'

/** The route files (app-relative) whose POST reaches the kit's `createEndpoint`. */
export function endpointRegistrationRoutes(scan: Pick<AppScan, 'routes'>): string[] {
    return scan.routes
        .filter((route) =>
            route.handlers.some(
                (handler) => handler.verb === 'POST' && handler.facts?.kitCalls?.has(REGISTERS_ENDPOINT),
            ),
        )
        .map((route) => route.rel)
}

/** The app's own kinds, read as a list of strings whatever its seam's literal type (an empty tuple, say). */
const appKinds: readonly string[] = appWebhookEventKinds

export const webhookEndpointsCheck: CheckImpl = {
    tests: {
        'an app that registers event kinds of its own offers its teams endpoints': () => {
            expect(
                appKinds.length === 0 || WEBHOOK_ENDPOINTS_OFFERED,
                `src/app-config/webhooks.ts registers event kinds (${appKinds.join(', ')}) and exports ` +
                    'webhookEndpoints = false, so no team can register an endpoint to receive them: remove that export ' +
                    "and mount SSSB's endpoint handlers (@sssb/kit/server-lib/webhook-endpoint-handlers, as " +
                    '/sssb:new-webhook-event says), take the kinds out, or opt this check out with a reason',
            ).toBe(true)
        },
        'an app that offers endpoints mounts a route that registers one': async (context) => {
            if (!WEBHOOK_ENDPOINTS_OFFERED) return
            const routes = endpointRegistrationRoutes(await scanOf(context))
            expect(
                routes.length,
                'the webhooks seam (src/app-config/webhooks.ts) offers teams outbound webhook endpoints (it does not ' +
                    'export webhookEndpoints = false), and no route under src/app registers one, so no team can: mount ' +
                    "SSSB's handlers, `export { webhookEndpointsGET as GET, createWebhookEndpointPOST as POST } from " +
                    "'@sssb/kit/server-lib/webhook-endpoint-handlers'` in src/app/api/webhook-endpoints/route.ts (and the " +
                    "[id] and webhook-deliveries routes the module's header lists), export webhookEndpoints = false, or " +
                    "opt this check out with a reason. Under a fixed org source SSSB's handlers admit no one: register " +
                    'through a POST route of your own that authorizes on a subject of yours and calls createEndpoint, or ' +
                    'opt out',
            ).toBeGreaterThan(0)
        },
    },
}
