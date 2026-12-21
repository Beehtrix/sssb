import { randomBytes } from 'node:crypto'
import { auth, db } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { clampKeysetLimit } from '../core/keyset'
import { isWebhookEventKind, type WebhookEventKind } from '../core/webhook-events'
import { webhookHttpUrl } from '../core/webhook-url'
import { recordAuditEventIn } from '../db/audit'
import { parseDbKeysetCursor } from '../db/keyset'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import {
    DELIVERY_PAGE_LIMIT,
    createEndpoint,
    deleteEndpoint,
    endpointForOrg,
    listDeliveriesForOrg,
    listEndpointsForOrg,
    setEndpointEnabled,
} from '../db/webhooks'
import type { AuthUser } from '../ports/auth'
import { NotFoundError } from '../ports/errors'
import { readJsonObject, refuseOtherMethod, requireUuidParam, withPortErrors } from './route-respond'
import { requireRecentSecondFactor } from './second-factor'
import { checkWebhookTarget } from './webhook-dispatch'

/**
 * Outbound webhook endpoints' route handlers (safeinsights/sssb#1115), shipped in the kit so an app mounts each with one
 * line, as it mounts team management's and personal data's:
 *
 *     // src/app/api/webhook-endpoints/route.ts
 *     export { webhookEndpointsGET as GET, createWebhookEndpointPOST as POST } from '@sssb/kit/server-lib/webhook-endpoint-handlers'
 *     // src/app/api/webhook-endpoints/[id]/route.ts
 *     export { updateWebhookEndpointPATCH as PATCH, deleteWebhookEndpointDELETE as DELETE } from '@sssb/kit/server-lib/webhook-endpoint-handlers'
 *     // src/app/api/webhook-deliveries/route.ts
 *     export { webhookDeliveriesGET as GET } from '@sssb/kit/server-lib/webhook-endpoint-handlers'
 *
 * | handler                       | mount at                                | does                                            |
 * | ----------------------------- | --------------------------------------- | ----------------------------------------------- |
 * | `webhookEndpointsGET`         | `src/app/api/webhook-endpoints`         | the team's endpoints, newest first, no secret   |
 * | `createWebhookEndpointPOST`   | `src/app/api/webhook-endpoints`         | register `{ url, eventKinds }`; secret once     |
 * | `updateWebhookEndpointPATCH`  | `src/app/api/webhook-endpoints/[id]`    | turn one on or off `{ enabled }`                |
 * | `deleteWebhookEndpointDELETE` | `src/app/api/webhook-endpoints/[id]`    | remove one, and its deliveries with it          |
 * | `webhookDeliveriesGET`        | `src/app/api/webhook-deliveries`        | a page of the endpoints' deliveries, newest first |
 *
 * `useWebhookEndpoints` (`@sssb/kit/components/webhook-endpoints-card`) calls them at these paths, for
 * `WebhookEndpointsCard` and `WebhookDeliveriesCard` on the team page. Each acts in the session's ACTIVE team, never one
 * the request names, and is judged by the authorization scan here, in the kit's source, by the rules it judges a route
 * by: it opens with `withPortErrors(request, …)` (the cross-site guard), refuses another method (405), resolves the
 * caller with `auth.requireUser()` (a session: a token never manages endpoints), and calls `authorize(...)` on the
 * `WebhookEndpoint` subject on its own path, after the kit's session-keyed lookups that give it the team and before
 * it reads the request's body, id or query or any endpoint or delivery: the team's managers (admin, staff) only, for a
 * read as for a change, since an endpoint's URL may carry its receiver's credential. A handler that acts on one
 * endpoint authorizes on the team first, then looks the endpoint up in it, so another team's endpoint and a missing one
 * are the same 404 and no id can be probed.
 *
 * Registering an endpoint mints a signing secret and an egress URL that outlive the session, so it asks for a recent
 * second factor (ten minutes) where the deployment requires one of the caller, after it authorizes; and it refuses a
 * target with no public address (`checkWebhookTarget`) with a 400, as every delivery does again. Every change writes its
 * audit row in its own transaction (`webhook-endpoint.created`, `.enabled`, `.disabled`, `.deleted`).
 */

/** How recent a second factor, in minutes, registering an endpoint asks of the caller, as an invitation does. */
const ENDPOINT_STEP_UP_MINUTES = 10

/** Every handler acts through the caller's session (`auth.requireUser()`), so its audit rows say so. */
const SESSION = { kind: 'session', id: null } as const

/** The `[id]` segment of the routes that act on one endpoint. */
type IdParams = { params: Promise<{ id: string }> }

/** The session's active team's tenant and org ids, or a 404 for a person in no team. */
async function activeTeam(user: AuthUser): Promise<{ tenantId: string; orgId: string }> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    const orgId = tenantId && user.orgSlug !== '' ? await orgIdForSlug(db, tenantId, user.orgSlug) : null
    if (!tenantId || !orgId) throw new NotFoundError()
    return { tenantId, orgId }
}

/** The endpoint must be one of the active team's: a foreign or missing id is the same 404. */
async function requireTeamEndpoint(team: { tenantId: string; orgId: string }, endpointId: string): Promise<void> {
    if (!(await endpointForOrg(db, team.tenantId, team.orgId, endpointId))) throw new NotFoundError()
}

/** The body's event kinds, when they are a non-empty list of registered kinds, without repeats; else null. */
function eventKindsOf(body: Record<string, unknown>): WebhookEventKind[] | null {
    const kinds = body['eventKinds']
    if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every(isWebhookEventKind)) return null
    return [...new Set(kinds as WebhookEventKind[])]
}

/**
 * The active team's endpoints (mount as `GET` at `src/app/api/webhook-endpoints/route.ts`), newest first:
 * `{ endpoints: EndpointView[] }` (`@sssb/kit/db/webhooks`). Never an endpoint's secret.
 */
export async function webhookEndpointsGET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const team = await activeTeam(user)
        authorize(user, team.orgId, 'read', { type: 'WebhookEndpoint', orgId: team.orgId })
        return Response.json({ endpoints: await listEndpointsForOrg(db, team.tenantId, team.orgId) })
    })
}

/**
 * Registers `{ url, eventKinds }` for the active team (mount as `POST` at `src/app/api/webhook-endpoints/route.ts`):
 * 201 `{ id, secret }`, the signing secret shown this once and never again. 400 `invalid-event-kinds` for a list that
 * is empty or names a kind the app does not register, `invalid-url` for anything but an http(s) URL, and
 * `no-public-address` for a host a delivery may not reach.
 */
export async function createWebhookEndpointPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const team = await activeTeam(user)
        authorize(user, team.orgId, 'create', { type: 'WebhookEndpoint', orgId: team.orgId })
        const body = await readJsonObject(request)
        const url = typeof body['url'] === 'string' ? body['url'].trim() : ''
        const eventKinds = eventKindsOf(body)
        if (!eventKinds) return Response.json({ error: 'invalid-event-kinds' }, { status: 400 })
        // What the URL alone shows is answered before the step-up, so a typo never costs a second factor.
        if (!webhookHttpUrl(url)) return Response.json({ error: 'invalid-url' }, { status: 400 })
        if (await auth.secondFactorCoversPerson?.())
            requireRecentSecondFactor(user, { maxAgeMinutes: ENDPOINT_STEP_UP_MINUTES })
        // A delivery goes only to a public address (safeinsights/sssb#330): checked after authorize, since resolving the
        // host is a lookup keyed by the request's input, and again at every delivery.
        const refusedTarget = await checkWebhookTarget(url)
        if (refusedTarget) return Response.json({ error: refusedTarget }, { status: 400 })
        // Server-generated, shown once: nothing reads it back but the drain, which signs with it.
        const secret = `whsec_${randomBytes(24).toString('hex')}`
        const { id } = await createEndpoint(
            db,
            { tenantId: team.tenantId, orgId: team.orgId, url, eventKinds, secret, createdBy: user.id },
            (trx, endpoint) =>
                recordAuditEventIn(db, trx, {
                    orgId: team.orgId,
                    actorUserId: user.id,
                    credential: SESSION,
                    action: 'webhook-endpoint.created',
                    subjectType: 'WebhookEndpoint',
                    subjectId: endpoint.id,
                }),
        )
        return Response.json({ id, secret }, { status: 201 })
    })
}

/**
 * Turns one of the active team's endpoints on or off, `{ enabled }` (mount as `PATCH` at
 * `src/app/api/webhook-endpoints/[id]/route.ts`): `{ id, enabled }`. A turned-off endpoint's queued deliveries die at
 * their next attempt, and it is sent nothing new.
 */
export async function updateWebhookEndpointPATCH(request: Request, context: IdParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'PATCH')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const team = await activeTeam(user)
        authorize(user, team.orgId, 'update', { type: 'WebhookEndpoint', orgId: team.orgId })
        const id = requireUuidParam((await context.params).id)
        const { enabled } = await readJsonObject(request)
        if (typeof enabled !== 'boolean') return Response.json({ error: 'invalid-request' }, { status: 400 })
        await requireTeamEndpoint(team, id)
        await setEndpointEnabled(db, team.tenantId, id, enabled, (trx) =>
            recordAuditEventIn(db, trx, {
                orgId: team.orgId,
                actorUserId: user.id,
                credential: SESSION,
                action: enabled ? 'webhook-endpoint.enabled' : 'webhook-endpoint.disabled',
                subjectType: 'WebhookEndpoint',
                subjectId: id,
            }),
        )
        return Response.json({ id, enabled })
    })
}

/**
 * Removes one of the active team's endpoints, and its deliveries with it (mount as `DELETE` at
 * `src/app/api/webhook-endpoints/[id]/route.ts`): `{ id }`. The audit trail keeps what was delivered.
 */
export async function deleteWebhookEndpointDELETE(request: Request, context: IdParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'DELETE')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const team = await activeTeam(user)
        authorize(user, team.orgId, 'delete', { type: 'WebhookEndpoint', orgId: team.orgId })
        const id = requireUuidParam((await context.params).id)
        await requireTeamEndpoint(team, id)
        await deleteEndpoint(db, team.tenantId, id, (trx) =>
            recordAuditEventIn(db, trx, {
                orgId: team.orgId,
                actorUserId: user.id,
                credential: SESSION,
                action: 'webhook-endpoint.deleted',
                subjectType: 'WebhookEndpoint',
                subjectId: id,
            }),
        )
        return Response.json({ id })
    })
}

/**
 * A page of the active team's deliveries (mount as `GET` at `src/app/api/webhook-deliveries/route.ts`), newest first:
 * `{ deliveries: DeliveryView[], nextCursor }` (`@sssb/kit/db/webhooks`), for `?cursor=` (a `nextCursor`; 400
 * `invalid-cursor` for one the pager cannot read) and `?limit=` (clamped to 50). Never a payload or a secret.
 */
export async function webhookDeliveriesGET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const team = await activeTeam(user)
        authorize(user, team.orgId, 'read', { type: 'WebhookEndpoint', orgId: team.orgId })
        const query = new URL(request.url).searchParams
        const cursor = parseDbKeysetCursor(query.get('cursor'))
        if (cursor.kind === 'invalid') return Response.json({ error: 'invalid-cursor' }, { status: 400 })
        const page = await listDeliveriesForOrg(db, {
            tenantId: team.tenantId,
            orgId: team.orgId,
            after: cursor.position ?? null,
            limit: clampKeysetLimit(query.get('limit'), DELIVERY_PAGE_LIMIT),
        })
        return Response.json({ deliveries: page.rows, nextCursor: page.nextCursor })
    })
}
