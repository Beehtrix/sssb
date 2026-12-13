import type { Credential } from '../core/abilities'
import {
    type InboundReceivedDetail,
    isSenderAuthenticated,
    normalizeEmailAddress,
    normalizeInboundBody,
    parseInboundRecipient,
    type SenderVerdict,
} from '../core/inbound-email'
import { recordAuditEventIn } from '../db/audit'
import { orgIdentityForSlug } from '../db/org-lookup'
import {
    insertInboundEmail,
    resolveOrgBySlugGlobally,
    setInboundStatus,
    type ResolvedInboundOrg,
} from '../db/inbound-email'
import type { AuthPort } from '../ports/auth'
import type { Alongside, DbPort } from '../ports/db'
import { inboundHandlers } from './handlers'

/**
 * THE inbound-email intake — the single function BOTH entry points feed: the real Mailgun
 * webhook route (after signature verification) and the fake Simulator "compose inbound" route (simulated-mode
 * gated, no signature — the honest mechanism; it calls this directly rather than spoofing a signature).
 *
 * Pipeline: parse the recipient → resolve the org (and thus tenant) globally → file a 'received' row →
 * run the address's handler inside its tenant → record the final status. The FILE-then-run order keeps
 * the message durable even if the handler throws.
 *
 * FAULT ISOLATION / POISON MESSAGES. A handler THROW is caught here → status 'failed', the row KEPT, and
 * the caller returns 200. Mailgun retries a non-2xx for hours, so a permanently-broken (poison) message
 * must never surface as a 5xx or it retries forever — the failure is recorded, not re-raised. Genuine
 * INFRASTRUCTURE failures (the row insert itself throwing) DO propagate → a real 500 → an appropriate
 * Mailgun retry. See the decision log.
 *
 * UNRESOLVED TENANT. If the recipient doesn't parse, or its org slug resolves to zero/multiple orgs,
 * there is no tenant to anchor an RLS row under — the single-domain template has no domain→tenant map —
 * so intake returns an unstored 'unmatched' outcome (the caller still 200s). A real MULTI-domain instance
 * resolves the tenant from the domain and CAN file such a row with org_id NULL (why the column is
 * NULLable). Recorded honestly in the decision log.
 *
 * SENDER AUTHENTICATION. The provider's webhook signature proves only that the provider posted the message. Who wrote
 * it rests on the provider's DKIM verdict (`IntakeInput.senderVerdict`): the handler's `ctx.fromEmail`, the one address
 * it may match a person by, is the `From` address only when the header names one plain address and a passing DKIM
 * signature's domain is exactly its domain (`isSenderAuthenticated`, @sssb/kit/core/inbound-email), and null otherwise.
 * `ctx.claimedFrom` is what the message says, for a record or a reply, never for identity. The row keeps the claimed
 * address.
 *
 * AUDIT. Every STORED row records an `inbound-email.received` event (subject 'InboundEmail'), in the transaction that
 * writes its final status; an app's
 * handler additionally records its own domain verb, so what it produced appears in the audit trail exactly as
 * a UI-created one would. The event's `detail` says why the email was filed as it was
 * (`InboundReceivedDetail`, @sssb/kit/core/inbound-email): handled, no handler, declined by its handler, the
 * handler threw, or intake's own recording threw after the handler returned. Never the handler's
 * free-text reason, which names the sender.
 */

const SYSTEM_ACTOR = 'system:inbound-email'

export interface IntakeInput {
    to: string
    /**
     * The message's `From` header, the address a DKIM signature covers. Never the envelope sender (Mailgun's
     * `sender`), which no signature covers, and never one in place of the other.
     */
    from: string
    /**
     * What the mail provider verified about the author (`SenderVerdict`, @sssb/kit/core/inbound-email): for Mailgun,
     * `mailgunSenderVerdict(form)` (@sssb/kit/service-auth/mailgun). Required, so that every entry point decides; null
     * is no verdict, and the sender is then unauthenticated: the handler gets no `fromEmail` to match a person by.
     */
    senderVerdict: SenderVerdict | null
    subject: string
    bodyText: string
    bodyHtml?: string | null
}

export interface IntakeOutcome {
    stored: boolean
    id: string | null
    status: 'handled' | 'unmatched' | 'failed'
    handler: string | null
    reason?: string
    /** On 'handled': the row the handler created, when its result named one (InboundHandlerResult). */
    subjectId?: string | null
}

/** The `inbound-email.received` event, written alongside the row's final status (`setInboundStatus`). */
function auditReceived(
    db: DbPort,
    org: ResolvedInboundOrg,
    actorUserId: string,
    detail: InboundReceivedDetail,
    credential: Credential | null = null,
): Alongside<{ id: string }> {
    return (trx, email) =>
        recordAuditEventIn(db, trx, {
            orgId: org.orgId,
            actorUserId,
            // The credential is the one the HANDLER reports for the actor it matched (the email, for a member).
            // Nothing is inferred from the actor id: a row the SYSTEM actor writes (no handler, an unmatched or
            // refused sender, a handler that threw), or one for a synthetic actor a handler names, records
            // none, like SSSB's other `system:*` writers.
            credential,
            action: 'inbound-email.received',
            subjectType: 'InboundEmail',
            subjectId: email.id,
            detail,
        })
}

export async function intakeInboundEmail(db: DbPort, auth: AuthPort, input: IntakeInput): Promise<IntakeOutcome> {
    const claimedFrom = normalizeEmailAddress(input.from) || input.from.trim().toLowerCase()
    // Only a plain address can be authenticated (`plainFromAddress`): not two addresses, a malformed one, a display
    // name that is not plain, or one that normalizing reads otherwise than by lowercasing it. Authenticated, it is the
    // address normalized, which is `claimedFrom`.
    const senderAuthenticated = isSenderAuthenticated(input.from, input.senderVerdict)
    const toEmail = normalizeEmailAddress(input.to) || input.to.trim().toLowerCase()
    const subject = input.subject ?? ''
    const bodyText = normalizeInboundBody(input.bodyText ?? '')

    const parsed = parseInboundRecipient(input.to)
    if (!parsed) {
        return { stored: false, id: null, status: 'unmatched', handler: null, reason: 'unparseable recipient' }
    }
    const org = await resolveOrgBySlugGlobally(db, parsed.orgSlug)
    // The handler's `ctx.org` comes from orgIdentityForSlug, the one producer of an OrgIdentity, inside the
    // tenant just resolved: a second indexed read, so no code here pairs an id with a slug by hand.
    const identity = org ? await orgIdentityForSlug(db, org.tenantId, org.orgSlug) : null
    if (!org || !identity) {
        return {
            stored: false,
            id: null,
            status: 'unmatched',
            handler: null,
            reason: `org not resolved: ${parsed.orgSlug}`,
        }
    }

    // File the durable 'received' row first (infra failure here propagates → real 500 → Mailgun retry).
    const { id } = await insertInboundEmail(db, {
        tenantId: org.tenantId,
        orgId: org.orgId,
        fromEmail: claimedFrom,
        toEmail,
        subject,
        bodyText,
        bodyHtml: input.bodyHtml ?? null,
    })

    // An own entry only: `<org>+constructor@…` must not find Object.prototype's `constructor`.
    const handler = Object.hasOwn(inboundHandlers, parsed.handler) ? (inboundHandlers[parsed.handler] ?? null) : null
    if (!handler) {
        await setInboundStatus(
            db,
            org.tenantId,
            id,
            { status: 'unmatched', handler: null, error: `no handler: ${parsed.handler}` },
            auditReceived(db, org, SYSTEM_ACTOR, { outcome: 'unmatched', cause: 'no-handler' }),
        )
        return { stored: true, id, status: 'unmatched', handler: null, reason: `no handler: ${parsed.handler}` }
    }

    // The catch below keeps a poison message from becoming a 5xx (and a retry that would run the handler
    // again). It also catches SSSB's own recording after the handler returned, which the audit row must
    // not blame on the handler.
    let handlerReturned = false
    try {
        const result = await handler({
            db,
            auth,
            tenantId: org.tenantId,
            orgId: org.orgId,
            orgSlug: org.orgSlug,
            org: identity,
            fromEmail: senderAuthenticated ? claimedFrom : null,
            claimedFrom,
            senderAuthenticated,
            subject,
            bodyText,
            emailId: id,
        })
        handlerReturned = true
        if (result.status === 'handled') {
            await setInboundStatus(
                db,
                org.tenantId,
                id,
                { status: 'handled', handler: parsed.handler, error: null },
                auditReceived(db, org, result.actorUserId, { outcome: 'handled' }, result.credential ?? null),
            )
            return { stored: true, id, status: 'handled', handler: parsed.handler, subjectId: result.subjectId ?? null }
        }
        await setInboundStatus(
            db,
            org.tenantId,
            id,
            { status: 'unmatched', handler: parsed.handler, error: result.reason },
            auditReceived(db, org, SYSTEM_ACTOR, { outcome: 'unmatched', cause: 'declined' }),
        )
        return { stored: true, id, status: 'unmatched', handler: parsed.handler, reason: result.reason }
    } catch (error) {
        // Poison-message isolation: record 'failed', keep the row, do NOT re-raise (the caller 200s).
        const message = error instanceof Error ? error.message : String(error)
        await setInboundStatus(
            db,
            org.tenantId,
            id,
            { status: 'failed', handler: parsed.handler, error: message },
            auditReceived(db, org, SYSTEM_ACTOR, {
                outcome: 'failed',
                cause: handlerReturned ? 'intake-threw' : 'handler-threw',
            }),
        )
        return { stored: true, id, status: 'failed', handler: parsed.handler, reason: message }
    }
}
