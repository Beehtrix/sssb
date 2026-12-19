import { createHash } from 'node:crypto'
import { authSettings } from '../adapters/auth-tenancy'
import { deploymentServerTimeoutMs } from '../adapters/server-timeout'
import type { Credential } from '../core/abilities'
import { SERVER_TIMEOUT_DEFAULT_MS } from '../core/server-timeout'
import {
    type InboundReceivedDetail,
    isSenderAuthenticated,
    normalizeEmailAddress,
    normalizeInboundBody,
    parseInboundRecipient,
    type SenderVerdict,
} from '../core/inbound-email'
import { recordAuditEventIn } from '../db/audit'
import { currentInstant } from '../db/family'
import { orgIdentityForSlug } from '../db/org-lookup'
import {
    claimInboundRun,
    type FiledInboundEmail,
    insertInboundEmail,
    resolveInboundOrg,
    setInboundStatus,
    setInboundStatusIfReceived,
    type ResolvedInboundOrg,
} from '../db/inbound-email'
import type { AuthPort } from '../ports/auth'
import { authInTenant } from '../server-lib/auth-in-tenant'
import type { Alongside, DbPort } from '../ports/db'
import { type InboundHandlerResult, inboundHandlers } from './handlers'

/**
 * THE inbound-email intake — the single function BOTH entry points feed: the real Mailgun
 * webhook route (after signature verification) and the fake Simulator "compose inbound" route (simulated-mode
 * gated, no signature — the honest mechanism; it calls this directly rather than spoofing a signature).
 *
 * Pipeline: parse the recipient → resolve its tenant, then its org within that tenant → file a 'received' row →
 * run the address's handler inside its tenant → record the final status. The FILE-then-run order keeps
 * the message durable even if the handler throws.
 *
 * FAULT ISOLATION / POISON MESSAGES. A handler THROW is caught here → status 'failed', the row KEPT, and
 * the caller returns 200. Mailgun retries a non-2xx for hours, so a permanently-broken (poison) message
 * must never surface as a 5xx or it retries forever — the failure is recorded, not re-raised. Genuine
 * INFRASTRUCTURE failures before the handler runs (the row insert itself throwing) DO propagate → a real 500 → an
 * appropriate Mailgun retry. See the decision log.
 *
 * ONE MESSAGE, ONE RUN (safeinsights/sssb#324). A provider redelivers what it thinks failed: after a 5xx, a timeout, a
 * response it never saw. So once the handler has been called, nothing here rejects: a failure to record its outcome is
 * logged and the outcome returned (the caller 200s), since a retry would run the handler again. And a delivery that
 * carries the message's `Message-Id` (`IntakeInput.messageId`) is filed once per recipient (`inboundMessageKey`,
 * migration 0032), and the handler is called only by the delivery that claims the run (`claimInboundRun`, stamping
 * `handler_started_at`) just before calling it. A redelivery finds the first delivery's row and answers:
 *  - the outcome it recorded, running nothing;
 *  - for an address with no handler, `unmatched`, recorded if the first delivery had not;
 *  - for an unclaimed row (the first delivery died, or lost its answer, after filing it), the run, claimed and made
 *    here, since no handler has been called;
 *  - for a run claimed under `INBOUND_RUN_IN_FLIGHT_MS` ago (more under a longer server limit) and not recorded, `InboundRunInFlightError`: it may be
 *    running now, so the provider is to come back later;
 *  - for one claimed longer ago and never recorded, `failed` (`outcome-unknown`), for a person: the handler may have run.
 * A delivery with no `Message-Id` is filed, and its handler run, every time, as before.
 *
 * UNRESOLVED TENANT. The address names its tenant (`<tenant>.<org>+<handler>@`, @sssb/kit/core/inbound-email), and
 * the org is looked up in that tenant alone (`resolveInboundOrg`), so mail is never filed with another tenant's team,
 * nor left unresolved because another tenant holds the slug (safeinsights/sssb#211), and the handler's `ctx.auth`
 * names the team in that tenant too (`authInTenant`, safeinsights/sssb#802). The single-tenant shape (`<org>+<handler>@`) names the tenant a fixed
 * tenancy configures, else the deployment's only tenant, and nothing once it has two (with a warning in the log). If
 * the recipient doesn't parse, or names no tenant or team that exists, intake returns an unstored 'unmatched' outcome
 * (the caller still 200s): it files no row, even for a tenant that exists, since an unknown team's mail belongs to no
 * one there. `org_id` is NULLable for an event that belongs to a tenant but no team (a deliverability event, when one
 * is built).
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

/** Whether this process has logged an address with no tenant part that named no team (once is enough to act on). */
let warnedTenantless = false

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
    /**
     * The message's `Message-Id` header, as the provider posts it (for Mailgun, `mailgunMessageId(form)`,
     * @sssb/kit/service-auth/mailgun): what tells a redelivery from a new message. Absent, null or blank, the message
     * is filed and its handler run on every delivery.
     */
    messageId?: string | null
}

export interface IntakeOutcome {
    stored: boolean
    id: string | null
    status: 'handled' | 'unmatched' | 'failed'
    handler: string | null
    reason?: string
    /** On 'handled': the row the handler created, when its result named one (InboundHandlerResult). */
    subjectId?: string | null
    /**
     * This delivery ran no handler because another delivery of the message (same recipient, same `Message-Id`) filed or
     * ran it: usually a redelivery, or a delivery that lost the run's claim to one. `id`, `status`, `handler` and
     * `reason` are that row's as it stood; `subjectId` is not kept, so there is none.
     */
    duplicate?: true
}

/**
 * What names one message to one address across deliveries (`inbound_emails.message_key`, migration 0032): the SHA-256,
 * in hex, of the recipient as intake files it, the `Message-Id` trimmed, the sender's address as the message claims it
 * (normalized, as intake files it) and whether the provider authenticated that sender. Null when there is no
 * `Message-Id`. A provider's redelivery posts the same message, so it carries the same four. The recipient is in it
 * because a delivery to each of two intake addresses an email was sent to can carry the same `Message-Id`; the sender
 * and the verdict because anyone can write a `Message-Id`: a forged copy (unauthenticated) never takes the key of the
 * authenticated message it copies, so it cannot have that message taken for its redelivery and not run, and a message
 * from another sender is never answered with a first delivery's outcome.
 *
 * A digest, so the column holds no address and fits the index whatever the sender wrote; it is not salted, so whoever
 * holds the original email can compute it. A sender who reuses a `Message-Id` (or someone who can send as them) still
 * has the later message to the same address taken for a redelivery and not run. Unique per tenant only.
 */
export function inboundMessageKey(
    toEmail: string,
    messageId: string | null | undefined,
    sender: { from: string; authenticated: boolean },
): string | null {
    const id = messageId?.trim()
    if (!id) return null
    return createHash('sha256')
        .update(`${toEmail}\n${id}\n${sender.from}\n${sender.authenticated ? 'authenticated' : 'unauthenticated'}`)
        .digest('hex')
}

/** A redelivery's answer: what its first delivery recorded, the handler not run. */
function redelivered(row: FiledInboundEmail, status: IntakeOutcome['status']): IntakeOutcome {
    return {
        stored: true,
        id: row.id,
        status,
        handler: row.handler,
        ...(row.error === null ? {} : { reason: row.error }),
        duplicate: true,
    }
}

/** A thrown value as text, without throwing itself (an object with no `toString`, or one that throws). */
function describeThrown(error: unknown): string {
    try {
        return error instanceof Error ? String(error.message) : String(error)
    } catch {
        return 'unprintable error'
    }
}

/** A recorded row's status as an outcome: `handled` and `unmatched` as they are, anything else `failed`. */
function outcomeStatus(status: string): IntakeOutcome['status'] {
    return status === 'handled' || status === 'unmatched' ? status : 'failed'
}

const OUTCOME_UNKNOWN =
    'outcome unknown: its handler was called and no outcome was recorded; a redelivery did not run it again'

/**
 * How long after a delivery claimed a handler's run another delivery takes it to be still running, under a server
 * with `SssbApp`'s default limit of 30 seconds: two minutes, past the server's limit with 90 seconds' room for the
 * clocks of the server and the database to differ. Under a longer limit it is that limit plus the same room
 * (`inboundRunInFlightMs`, safeinsights/sssb#951). A handler that runs longer (on a host with no such limit) can be
 * failed `outcome-unknown` by a redelivery while it runs, and then record its own outcome over that, leaving both audit
 * rows: keep handlers inside it.
 */
export const INBOUND_RUN_IN_FLIGHT_MS = 120_000

/**
 * How long a claimed run is taken to be still running under a server whose limit is `serverTimeoutMs`: two minutes
 * (`INBOUND_RUN_IN_FLIGHT_MS`), or the limit plus 90 seconds when that is longer, so a run a longer limit lets go on is
 * never taken for lost while its invocation can still be running it.
 */
export function inboundRunInFlightMs(serverTimeoutMs: number): number {
    return Math.max(INBOUND_RUN_IN_FLIGHT_MS, serverTimeoutMs + INBOUND_CLOCK_ROOM_MS)
}

/** The room `inboundRunInFlightMs` leaves past the server's limit: what two minutes leaves past 30 seconds. */
const INBOUND_CLOCK_ROOM_MS = INBOUND_RUN_IN_FLIGHT_MS - SERVER_TIMEOUT_DEFAULT_MS

/**
 * Thrown by `intakeInboundEmail` for a delivery that finds another delivery of the same message running its handler
 * now (claimed under `INBOUND_RUN_IN_FLIGHT_MS` ago, its outcome not yet recorded). It ran nothing and recorded nothing:
 * answer it with a 503, so the provider delivers the message again later and finds its outcome recorded, or the run
 * lost (then filed `failed`, `outcome-unknown`, for a person). Answering it 200 would leave a row whose run then dies
 * `received` with no one told.
 */
export class InboundRunInFlightError extends Error {
    readonly emailId: string
    constructor(emailId: string) {
        super(`inbound email ${emailId}: another delivery is running its handler`)
        this.name = 'InboundRunInFlightError'
        this.emailId = emailId
    }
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
    const { tenancy } = authSettings()
    const org = await resolveInboundOrg(db, parsed, {
        fixedTenantSlug: tenancy.kind === 'single' ? tenancy.tenantSlug : null,
    })
    // The handler's `ctx.org` comes from orgIdentityForSlug, the one producer of an OrgIdentity, inside the
    // tenant just resolved: a second indexed read, so no code here pairs an id with a slug by hand.
    const identity = org ? await orgIdentityForSlug(db, org.tenantId, org.orgSlug) : null
    if (!org || !identity) {
        if (parsed.tenantSlug === null && !warnedTenantless) {
            // Said once per process, without the address, since anyone can mail one: an operator who handed out the
            // single-tenant shape learns that such mail can reach no one (a second tenant, or a team that does not exist).
            warnedTenantless = true
            console.warn(
                'SSSB inbound email: an address with no tenant part (<org>+<handler>@) named no team, because the ' +
                    'deployment has two or more tenants or the team does not exist; addresses that name the tenant ' +
                    '(<tenant>.<org>+<handler>@, formatInboundRecipient) reach their team however many tenants there are',
            )
        }
        return {
            stored: false,
            id: null,
            status: 'unmatched',
            handler: null,
            reason: `org not resolved: ${[parsed.tenantSlug, parsed.orgSlug].filter(Boolean).join('.')}`,
        }
    }

    // An own entry only: `<tenant>.<org>+constructor@…` must not find Object.prototype's `constructor`.
    const handler = Object.hasOwn(inboundHandlers, parsed.handler) ? (inboundHandlers[parsed.handler] ?? null) : null
    const noHandler = {
        update: { status: 'unmatched', handler: null, error: `no handler: ${parsed.handler}` },
        audit: auditReceived(db, org, SYSTEM_ACTOR, { outcome: 'unmatched', cause: 'no-handler' }),
    } as const

    // File the durable 'received' row first (infra failure here propagates → real 500 → Mailgun retry: no handler
    // has run yet).
    const filed = await insertInboundEmail(db, {
        tenantId: org.tenantId,
        orgId: org.orgId,
        fromEmail: claimedFrom,
        toEmail,
        subject,
        bodyText,
        bodyHtml: input.bodyHtml ?? null,
        messageKey: inboundMessageKey(toEmail, input.messageId, {
            from: claimedFrom,
            authenticated: senderAuthenticated,
        }),
    })

    // Another delivery holds the run (it claimed it) and this one runs nothing. Recorded: answer that. Claimed moments
    // ago: it is running now, so come back later (`InboundRunInFlightError`). Claimed longer ago and never recorded:
    // its handler may have run and its delivery is gone, so fail the row for a person (`outcome-unknown`), unless it has
    // been recorded meanwhile, which is then the answer.
    const heldElsewhere = async (row: FiledInboundEmail, handlerSlug: string): Promise<IntakeOutcome> => {
        if (row.status !== 'received') return redelivered(row, outcomeStatus(row.status))
        const startedAt = row.handlerStartedAt === null ? Number.NaN : Date.parse(row.handlerStartedAt)
        if (currentInstant().getTime() - startedAt < inboundRunInFlightMs(deploymentServerTimeoutMs())) {
            throw new InboundRunInFlightError(row.id)
        }
        const marked = await setInboundStatusIfReceived(
            db,
            org.tenantId,
            row.id,
            { status: 'failed', handler: handlerSlug, error: OUTCOME_UNKNOWN },
            auditReceived(db, org, SYSTEM_ACTOR, { outcome: 'failed', cause: 'outcome-unknown' }),
        )
        // The run that was lost may have done its work or none of it, and nothing tells a person but the row: say so
        // where an operator alerts, once (only the delivery that marked it).
        if (marked.changed) {
            console.error(
                `SSSB inbound email: ${row.id} ran its handler, and its outcome was never recorded (outcome-unknown)`,
            )
        }
        return redelivered(marked.row, outcomeStatus(marked.row.status))
    }

    if (!filed.filed) {
        // A redelivery. A failure from here on, before a handler is called, may propagate: none has run.
        if (filed.status !== 'received') return redelivered(filed, outcomeStatus(filed.status))
        if (!handler) {
            // No handler to have run: record what the first delivery would have, unless it has meanwhile.
            const marked = await setInboundStatusIfReceived(
                db,
                org.tenantId,
                filed.id,
                noHandler.update,
                noHandler.audit,
            )
            return redelivered(marked.row, outcomeStatus(marked.row.status))
        }
        if (filed.handlerStartedAt !== null) return heldElsewhere(filed, parsed.handler)
        // Filed, and no delivery has called its handler (the first died, or lost its answer, after filing it): this one
        // may run it, if it wins the claim below.
    }

    const { id } = filed
    if (!handler) {
        // Conditional, as a redelivery's is, so the two never both record it.
        const marked = await setInboundStatusIfReceived(db, org.tenantId, id, noHandler.update, noHandler.audit)
        if (!marked.changed) return redelivered(marked.row, outcomeStatus(marked.row.status))
        return { stored: true, id, status: 'unmatched', handler: null, reason: `no handler: ${parsed.handler}` }
    }

    // The run is claimed just before the handler is called, so of two deliveries only one calls it. One that loses the
    // claim runs nothing, and is answered by `heldElsewhere`.
    const claim = await claimInboundRun(db, org.tenantId, id)
    if (!claim.claimed) return heldElsewhere(claim.row, parsed.handler)

    // From here the handler has been called, so nothing rejects: a 5xx would have the provider deliver the message
    // again. A handler THROW is a poison message, recorded 'failed'; SSSB's own recording failing after the handler
    // returned is recorded too, and never blamed on the handler (`intake-threw`). If even that cannot be recorded, it is
    // logged, and the row stays `received`, claimed, until a redelivery past the in-flight window fails it
    // (`outcome-unknown`).
    let result: InboundHandlerResult
    try {
        result = await handler({
            db,
            // The address's tenant names the team (safeinsights/sssb#802), so a handler's `ctx.auth.listMembers(orgSlug)`
            // reads this tenant's team where another tenant holds the slug too.
            auth: authInTenant(auth, { tenantId: org.tenantId }),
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
    } catch (error) {
        return recordFailure(db, org, id, parsed.handler, error, 'handler-threw')
    }
    try {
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
        return recordFailure(db, org, id, parsed.handler, error, 'intake-threw')
    }
}

/**
 * Records a run that failed, the handler's throw or intake's own recording after it returned, as 'failed', keeping the
 * row, and returns the outcome. Never rejects: when even this cannot be recorded, it logs and returns the outcome all
 * the same (the module header says why).
 */
async function recordFailure(
    db: DbPort,
    org: ResolvedInboundOrg,
    id: string,
    handler: string,
    error: unknown,
    cause: 'handler-threw' | 'intake-threw',
): Promise<IntakeOutcome> {
    const message = describeThrown(error)
    try {
        await setInboundStatus(
            db,
            org.tenantId,
            id,
            { status: 'failed', handler, error: message },
            auditReceived(db, org, SYSTEM_ACTOR, { outcome: 'failed', cause }),
        )
    } catch (recording) {
        // The row id and the error's name only: a handler's message may name the sender.
        const name =
            recording instanceof Error && typeof recording.name === 'string' ? recording.name : typeof recording
        console.error(
            `SSSB inbound email: ${id} ran its handler, and its outcome could not be recorded (${name}); it stays received`,
        )
    }
    return { stored: true, id, status: 'failed', handler, reason: message }
}
