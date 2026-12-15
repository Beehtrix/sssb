import type { Credential } from '../core/abilities'
import type { OrgIdentity } from '../db/org-lookup'
import type { AuthPort } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { appInboundHandlers } from '@sssb/app-config/inbound-email'

/**
 * The inbound-email handler registry — shaped like the job handler map in
 * src/app-config/jobs.ts, but keyed by an OPEN
 * string handler slug rather than an exhaustive union: adding email handlers is instance work (the
 * "more email handlers" member of an already-demonstrated class), so the registry is a plain
 * Record<string, InboundHandler>. The recipient address `<tenant-slug>.<org-slug>+<handler>@domain` names the slug;
 * intake looks it up here. A slug with no entry files the message 'unmatched' (handler NULL).
 */

/** What a running handler is given: the ports it may touch plus the resolved tenant/org + the message. */
export interface InboundContext {
    db: DbPort
    auth: AuthPort
    tenantId: string
    orgId: string
    orgSlug: string
    /** The same org as `orgId` + `orgSlug`, as one value from `orgIdentityForSlug`'s one row, read in the
     *  tenant intake resolved: what `abilityActorFromCredential` takes, so a handler cannot pair one org's
     *  id with another's slug. */
    org: OrgIdentity
    /**
     * The sender's address, normalized (lowercased, display name stripped), ONLY when the `From` header names one plain
     * address and the mail provider verified a DKIM signature made by exactly its domain (`senderAuthenticated`,
     * `isSenderAuthenticated` in @sssb/kit/core/inbound-email); null otherwise. The one address to
     * match a person by: anyone can write any `From` header, and a provider's webhook signature does not vouch for it.
     */
    fromEmail: string | null
    /**
     * The `From` address as the message claims it, normalized (or, when no address can be read from it, the raw value
     * trimmed and lowercased), authenticated or not: for a record, never for identity.
     */
    claimedFrom: string
    /** Whether `fromEmail` is set: one plain `From` address, and a passing DKIM signature by exactly its domain. */
    senderAuthenticated: boolean
    subject: string
    /** Normalized plain-text body (quoted reply chain stripped — packages/kit/src/core/inbound-email.ts). */
    bodyText: string
    /**
     * The inbound_emails row id this handler is processing. One message to one address is one row however often the
     * provider delivers it, when the delivery carries its `Message-Id` (`IntakeInput.messageId`), and intake runs its
     * handler at most once: so this is the key for a side effect the handler must not repeat, as a job's `ctx.firstJobId` is.
     */
    emailId: string
}

/**
 * A handler either PRODUCED its effect ('handled', naming the actor to attribute the audit event to) or
 * DECLINED ('unmatched', with a reason — e.g. the sender is not a team member). A THROW is a third,
 * separate outcome intake catches → 'failed' (the row is kept, the webhook still 200s). Handlers own
 * their own domain audit event, with the same verb the equivalent product route would record; intake
 * records the `inbound-email.received` intake event on top.
 *
 * `subjectId` is optional: the id of the row the handler created (the ticket an email opened), when it
 * created one. Intake passes it through on its outcome, which is how a demo preset's `inbound` step can
 * name what the email produced (`as`, @sssb/kit/core/presets.ts) for a later step to act on.
 */
export type InboundHandlerResult =
    | {
          status: 'handled'
          actorUserId: string
          /**
           * The credential the actor acted with, for the intake's `inbound-email.received` row: the email
           * itself when the handler matched a member (`auditActorOf(actor)` gives both fields). Omitted or
           * null, the row records none, which is right for a synthetic or system actor.
           */
          credential?: Credential | null
          subjectId?: string
      }
    | { status: 'unmatched'; reason: string }

export type InboundHandler = (ctx: InboundContext) => Promise<InboundHandlerResult>

/** One handler per slug, composed like jobHandlers: framework handlers (none today) spread beside the
 *  app's registrations from the ADR-0012 seam. The slug is the `+tag` in `<tenant>.<org>+<slug>@domain`. */
export const inboundHandlers: Record<string, InboundHandler> = {
    ...appInboundHandlers,
}
