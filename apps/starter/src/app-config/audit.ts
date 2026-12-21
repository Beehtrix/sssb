/**
 * The APP's audit-action vocabulary (the seam side of @sssb/kit/db/audit.ts). The framework records its own verbs
 * (invites, agreement acceptances, webhook lifecycle) whatever this union holds; `item.created` is the app's, written
 * by the Items route in the transaction that adds the row.
 *
 * Adding a verb is one union member here plus the `recordAuditEventIn` call in the transaction that makes the change,
 * and its label in every catalog, nested by its dots: `visit.created` is `auditActions.visit.created`, as
 * `{ "auditActions": { "visit": { "created": "…" } } }` (the conformance suite fails a verb with none).
 */
export type AppAuditAction = 'item.created'
