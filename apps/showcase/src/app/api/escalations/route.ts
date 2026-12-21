import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { recordAuditEventIn } from '@sssb/kit/db/audit'
import { createEscalation, listEscalations } from '@/domain/db/escalations'
import { listOrgsInTenant, orgForId, orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { enqueueWebhookEventIn } from '@sssb/kit/db/webhooks'
import { notifyAdmins } from '@sssb/kit/server-lib/notify'
import { makeNotifyDeps } from '@sssb/kit/server-lib/notify-deps'
import { resolveOrgContext } from '../org-context'
import { readJsonObject, withPortErrors } from '../respond'

/**
 * Escalations — one desk handing work to another team. Like tickets, every row is tenant-scoped by RLS;
 * UNLIKE tickets, the org filter is TWO-SIDED: an escalation is visible to BOTH the desk that raised it
 * and the team it was handed to (an app-level `requester = X OR responder = X`, ADR-0004 /
 * migration 1002). The list also returns the tenant's OTHER teams as escalation targets — you cannot
 * escalate to yourself.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const resolved = await resolveOrgContext(user)
        if (resolved instanceof Response) return resolved
        const { tenantId, orgId: activeOrgId } = resolved
        // A read is authorized as a write is: being placed in an org is not membership of it (a signed-in person
        // with the role `none` has no standing there), so the session's org alone never decides what it may read.
        authorize(user, activeOrgId, 'read', { type: 'Escalation', requesterOrgId: activeOrgId })

        const { sent, received } = await listEscalations(db, tenantId, activeOrgId)
        const targets = (await listOrgsInTenant(db, tenantId))
            .filter((org) => org.id !== activeOrgId)
            .map((org) => ({ slug: org.slug, name: org.name }))
        return Response.json({ sent, received, targets })
    })
}

export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        const { responderOrgSlug, subject, body } = await readJsonObject(request)
        if (
            typeof responderOrgSlug !== 'string' ||
            !responderOrgSlug ||
            typeof subject !== 'string' ||
            !subject.trim() ||
            typeof body !== 'string' ||
            !body.trim()
        ) {
            return Response.json({ error: 'invalid-request' }, { status: 400 })
        }
        const resolved = await resolveOrgContext(user)
        if (resolved instanceof Response) return resolved
        const { tenantId, orgId: requesterOrgId } = resolved
        // A self-directed request is rejected here first (the table CHECK is only the backstop). Compare
        // BOTH the slug and the resolved id so a caller can't slip past by naming their own org.
        if (responderOrgSlug === user.orgSlug) return Response.json({ error: 'self-request' }, { status: 400 })
        // Authorized once before the responder is looked up: the create rule reads only the requester side, so a
        // person who may not raise an escalation is refused whether or not the slug they name is an org, and cannot
        // use this route to learn which orgs exist (safeinsights/sssb#137).
        authorize(user, requesterOrgId, 'create', { type: 'Escalation', requesterOrgId, responderOrgId: null })
        const responderOrgId = await orgIdForSlug(db, tenantId, responderOrgSlug)
        if (!responderOrgId) return Response.json({ error: 'unknown responder org' }, { status: 404 })
        if (responderOrgId === requesterOrgId) return Response.json({ error: 'self-request' }, { status: 400 })

        // Authorization choke point: only a non-restricted member of the REQUESTER
        // side may raise a request. Enforced with the real resolved org ids — never a slug anchor.
        authorize(user, requesterOrgId, 'create', { type: 'Escalation', requesterOrgId, responderOrgId })

        const { id } = await createEscalation(
            db,
            {
                tenantId,
                requesterOrgId,
                responderOrgId,
                createdByUserId: user.id,
                subject: subject.trim(),
                body: body.trim(),
            },
            async (trx, escalation) => {
                // Audit trail: recorded against the requester side — the org that took the action.
                await recordAuditEventIn(db, trx, {
                    orgId: requesterOrgId,
                    actorUserId: user.id,
                    action: 'escalation.created',
                    subjectType: 'Escalation',
                    subjectId: escalation.id,
                })
                // Outbound webhook: queued to the requester org's endpoints, the org that acted, in the transaction that
                // creates the escalation (safeinsights/sssb#1116): a failed enqueue rolls the creation back, so a retry
                // cannot make it twice.
                await enqueueWebhookEventIn(db, trx, {
                    orgId: requesterOrgId,
                    kind: 'escalation.created',
                    payload: { escalationId: escalation.id, subject: subject.trim(), requesterOrgId, responderOrgId },
                })
            },
        )
        // Notification fan-out: tell the TARGET (responder) team's admins a request landed —
        // the demo's headline flow (the other team's bell rises). Notification is org-scoped to the
        // responder org (the recipients' team); after the commit, unlike the audit row and the webhook event, which are the creation's transaction's.
        const responderMembers = await auth.listMembers(responderOrgSlug, { tenantId })
        const requesterOrg = await orgForId(db, requesterOrgId)
        await notifyAdmins(await makeNotifyDeps(), {
            members: responderMembers,
            tenantId,
            orgId: responderOrgId,
            kind: 'escalation.received',
            payload: {
                escalationId: id,
                subject: subject.trim(),
                requesterOrgName: requesterOrg?.name ?? user.orgSlug,
            },
        })
        return Response.json({ id }, { status: 201 })
    })
}
