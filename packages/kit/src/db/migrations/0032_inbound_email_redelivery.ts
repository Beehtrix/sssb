import { Kysely } from 'kysely'

/**
 * One inbound message is filed once (safeinsights/sssb#324). A provider redelivers a message it thinks failed: after a
 * 5xx, after a timeout, after a response it never saw. Before this, each delivery filed a new row and ran the address's
 * handler again, so one email could open two tickets.
 *
 * `message_key` names the message across deliveries: the SHA-256, in hex, of the recipient address intake files it
 * under, the message's `Message-Id` header, the sender's address as claimed and whether the provider authenticated it
 * (`inboundMessageKey`, ../../inbound-email/intake.ts, which says why each is in it). NULL when the
 * delivery carried no `Message-Id`, and such a message is filed on every delivery, as before.
 *
 * - The recipient is in the key because one email addressed to two of a team's intake addresses can reach intake as two
 *   deliveries carrying the same `Message-Id`: two messages to two handlers, not one redelivered.
 * - A digest, not the header itself: a `Message-Id` is text its sender wrote, which may name their mailbox, and is of
 *   any length. A digest holds no address (the erasure leaves it alone, the person's copy of their data leaves it out)
 *   and always fits the index. It is not salted: whoever holds the original email can compute it and so find that
 *   message's row, which an erasure keeps (blanked) so that a late redelivery is still answered rather than filed
 *   again.
 * - UNIQUE `(tenant_id, message_key)`. Postgres counts NULLs as distinct, so rows with no key never collide. Intake
 *   inserts with `ON CONFLICT DO NOTHING` on it, and a delivery whose insert files nothing is a redelivery.
 * - `handler_started_at`: when intake called the address's handler, stamped by a compare-and-set just before the call
 *   (`claimInboundRun`). NULL on a `received` row means no handler ran, so a redelivery claims the row and runs it (the
 *   first delivery died, or lost its answer, after filing the row); set, the handler may have run, so a redelivery
 *   runs nothing and fails the row for a person. Rows from before this migration keep NULL.
 * - No grant changes: `app_user` already INSERTs, SELECTs and UPDATEs the table (0012), and nothing updates the key.
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema.alterTable('inbound_emails').addColumn('message_key', 'text').execute()
    await db.schema.alterTable('inbound_emails').addColumn('handler_started_at', 'timestamptz').execute()
    await db.schema
        .createIndex('inbound_emails_tenant_message_key_idx')
        .unique()
        .on('inbound_emails')
        .columns(['tenant_id', 'message_key'])
        .execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropIndex('inbound_emails_tenant_message_key_idx').execute()
    await db.schema.alterTable('inbound_emails').dropColumn('handler_started_at').execute()
    await db.schema.alterTable('inbound_emails').dropColumn('message_key').execute()
}
