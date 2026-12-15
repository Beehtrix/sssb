import { randomBytes } from 'node:crypto'
import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { requireRecentSecondFactor } from '@sssb/kit/server-lib/second-factor'
import { isWebhookEventKind, type WebhookEventKind } from '@sssb/kit/core/webhook-events'
import { recordAuditEventIn } from '@sssb/kit/db/audit'
import { createEndpoint, listEndpointsForOrg } from '@sssb/kit/db/webhooks'
import { checkWebhookTarget } from '@sssb/kit/server-lib/webhook-dispatch'
import { resolveOrgContext } from '../org-context'
import { readJsonObject, withPortErrors } from '../respond'

/**
 * Outbound webhook endpoints for the active org, managed by an org admin. Every mutation is
 * authorize()-gated (WebhookEndpoint: create = canManageOrg && sameOrg — registering an egress URL is
 * an administrative act). The list never returns the shared secret; POST returns it ONCE (the caller
 * shows it once and it is not retrievable again — house-simple, plaintext at rest; see decision log).
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const resolved = await resolveOrgContext(user)
        if (resolved instanceof Response) return resolved
        const { tenantId, orgId } = resolved
        // A read is authorized as a write is: being placed in an org is not membership of it (a signed-in person
        // with the role `none` has no standing there), so the session's org alone never decides what it may read.
        authorize(user, orgId, 'read', { type: 'WebhookEndpoint', orgId })
        const endpoints = await listEndpointsForOrg(db, tenantId, orgId)
        return Response.json({ endpoints })
    })
}

export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { url, eventKinds } = await readJsonObject(request)

        // Validate the URL is a real http(s) endpoint, and the kinds are a non-empty subset of the registry.
        if (typeof url !== 'string' || !isHttpUrl(url)) {
            return Response.json({ error: 'invalid-url' }, { status: 400 })
        }
        if (!Array.isArray(eventKinds) || eventKinds.length === 0 || !eventKinds.every(isWebhookEventKind)) {
            return Response.json({ error: 'invalid-event-kinds' }, { status: 400 })
        }
        const kinds = [...new Set(eventKinds as WebhookEventKind[])]

        const resolved = await resolveOrgContext(user)
        if (resolved instanceof Response) return resolved
        const { tenantId, orgId } = resolved

        authorize(user, orgId, 'create', { type: 'WebhookEndpoint', orgId })
        // The worked example of a step-up (safeinsights/sssb#421): this mints a signing secret, and an egress URL, that
        // outlive the session, so where the deployment requires a second factor of this person it asks for a recent one.
        if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })
        // A delivery goes only to a public address (safeinsights/sssb#330): a host with none (a private, loopback or
        // link-local one, or a name that does not resolve) is refused here, and again at every delivery. After authorize, since resolving
        // the host is a lookup keyed by the request's input.
        const refusedTarget = await checkWebhookTarget(url)
        if (refusedTarget) return Response.json({ error: refusedTarget }, { status: 400 })

        // Server-generated shared secret, shown once. node:crypto is a node builtin (not a vendor SDK),
        // so it's allowed outside packages/kit/src/adapters — the service-auth/storage precedent.
        const secret = `whsec_${randomBytes(24).toString('hex')}`
        const { id } = await createEndpoint(
            db,
            {
                tenantId,
                orgId,
                url,
                eventKinds: kinds,
                secret,
                createdBy: user.id,
            },
            (trx, endpoint) =>
                recordAuditEventIn(db, trx, {
                    orgId,
                    actorUserId: user.id,
                    action: 'webhook-endpoint.created',
                    subjectType: 'WebhookEndpoint',
                    subjectId: endpoint.id,
                }),
        )
        return Response.json({ id, secret }, { status: 201 })
    })
}

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value)
        return url.protocol === 'http:' || url.protocol === 'https:'
    } catch {
        return false
    }
}
