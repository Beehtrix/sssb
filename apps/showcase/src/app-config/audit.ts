import type { AuditVerbGroups } from '@sssb/kit/core/audit-list'

/**
 * The APP's audit-action vocabulary (the seam side of packages/kit/src/db/audit.ts, ADR-0012). The framework's
 * writers take AuditAction = FrameworkAuditAction | AppAuditAction (a type-only seam import),
 * so a route can only record a verb the vocabulary names. A real adopter replaces these with its own
 * verbs; the mechanism (one append-only tenant-scoped INSERT) is unchanged.
 */
export type AppAuditAction =
    | 'ticket.created'
    | 'ticket.updated'
    | 'ticket.assigned'
    | 'ticket.deleted'
    | 'attachment.minted'
    | 'attachment.confirmed'
    | 'escalation.created'
    | 'escalation.accepted'
    | 'escalation.rejected'
    | 'escalation.cancelled'

/**
 * The desk's groups for the audit list's filter (safeinsights/sssb#473), labelled in `auditGroups.<id>`; SSSB's own
 * verbs keep SSSB's groups.
 */
export const auditVerbGroups = {
    tickets: ['ticket.created', 'ticket.updated', 'ticket.assigned', 'ticket.deleted'],
    attachments: ['attachment.minted', 'attachment.confirmed'],
    escalations: ['escalation.created', 'escalation.accepted', 'escalation.rejected', 'escalation.cancelled'],
} satisfies AuditVerbGroups<AppAuditAction>
