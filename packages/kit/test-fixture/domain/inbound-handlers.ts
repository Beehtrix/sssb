import { abilityActorFromCredential } from '@sssb/kit/authz/authorize'
import { defineAbilitiesFor } from '@sssb/kit/core/abilities'
import { auditActorOf, recordAuditEventIn } from '@sssb/kit/db/audit'
import type { InboundContext, InboundHandlerResult } from '@sssb/kit/inbound-email/handlers'
import { insertDocket } from './dockets'

/**
 * The fixture's ONE inbound-email handler, registered under the slug `support` — so the recipient
 * `<tenant-slug>.<org-slug>+support@<domain>` opens a docket. `inbound-email/intake.test.ts` drives the framework
 * intake through it, which is why the slug is fixed rather than arbitrary.
 *
 * SENDER MATCHING + POSTURE (the same closed posture the template teaches): the sender's address is
 * matched against the org's ACTIVE members via the auth port, and the matched member becomes a PERSON
 * actor whose credential is this email (`abilityActorFromCredential` re-reads their standing). They
 * must pass the SAME ability check a product route would enforce (`can('create', Docket)`), so a
 * `restricted` member whom the ability model denies in the UI is refused here too. An unmatched or
 * unauthorized sender does not open a docket; the message is filed 'unmatched'.
 */
export const supportHandler = async (ctx: InboundContext): Promise<InboundHandlerResult> => {
    // Only an authenticated sender is matched: `fromEmail` is null unless the From header names one plain address
    // and the provider verified a DKIM signature by exactly its domain. Anyone can write any From header.
    if (ctx.fromEmail === null) {
        return { status: 'unmatched', reason: `sender ${ctx.claimedFrom} is not authenticated` }
    }
    const fromEmail = ctx.fromEmail
    const members = await ctx.auth.listMembers(ctx.orgSlug)
    const sender = members.find((m) => m.status === 'active' && m.email.toLowerCase() === fromEmail)
    if (!sender) {
        return { status: 'unmatched', reason: `sender ${fromEmail} is not a member of ${ctx.orgSlug}` }
    }

    const actor = await abilityActorFromCredential(ctx.auth, {
        userId: sender.id,
        org: ctx.org,
        credential: { kind: 'inbound-email', id: ctx.emailId },
    })
    if (!actor) {
        return { status: 'unmatched', reason: `sender ${fromEmail} is not a member of ${ctx.orgSlug}` }
    }
    if (!defineAbilitiesFor(actor).can('create', { type: 'Docket', orgId: ctx.orgId })) {
        return { status: 'unmatched', reason: `sender ${fromEmail} may not open dockets in ${ctx.orgSlug}` }
    }

    const label = ctx.subject.trim()
    const body = ctx.bodyText.trim()
    if (!label && !body) return { status: 'unmatched', reason: 'empty email (no subject or body)' }

    const docket = await insertDocket(
        ctx.db,
        {
            tenantId: ctx.tenantId,
            orgId: ctx.orgId,
            label: label || body.slice(0, 80),
            body: body || label,
            createdByUserId: sender.id,
        },
        (trx, opened) =>
            recordAuditEventIn(ctx.db, trx, {
                orgId: ctx.orgId,
                ...auditActorOf(actor),
                action: 'docket.created',
                subjectType: 'Docket',
                subjectId: opened.id,
            }),
    )
    return { status: 'handled', ...auditActorOf(actor), subjectId: docket.id }
}
