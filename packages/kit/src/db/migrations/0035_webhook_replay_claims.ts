import { Kysely, sql } from 'kysely'

/**
 * The inbound webhook verifiers' shared replay store (safeinsights/sssb#205). Mailgun's token guard and the Standard
 * Webhooks claim each refuse a signed request seen before, inside the window its signature stays fresh. They kept that
 * memory in the process, and a deployment runs the server on Lambda, where every concurrent execution environment has
 * memory of its own: a captured request sent several times at once reached several environments and ran its handler in
 * each. This table is the memory they share (../../service-auth/replay-store.ts, `databaseReplayStore`).
 *
 * - `key`: the SHA-256, in lowercase hex, of the verifier's claim key (which names the verifier, the sender and the
 *   message). A digest, so a key is one size whatever the sender put in its id, and the table holds nothing a sender
 *   wrote. The CHECK holds it to that shape.
 * - `expires_at`: the moment the claim lapses, past the moment its signature stops verifying. A claim is made by
 *   `INSERT … ON CONFLICT (key) DO UPDATE … WHERE expires_at < now()`, so a held key is refused and a lapsed one is
 *   taken again, atomically. The index serves the prune, which deletes lapsed claims.
 *
 * NOT TENANT-SCOPED, AND NOT `app_user`'s. A webhook is verified before anything says which tenant it is for (intake
 * reads the tenant from the verified message), so no tenant transaction could make the claim. The store writes through
 * the raw handle, the database owner the server connects as (`SssbApp` gives the server and the migrator one
 * database secret: packages/cdk/src/sssb-app.js), as SSSB's own infrastructure. `app_user` is
 * granted nothing here, so every request transaction is kept out of it and the RLS coverage check, which reads what
 * `app_user` can reach, has nothing to judge: no row-level security exemption is added. Row-level security is enabled
 * with no policy all the same, so a grant someone adds later still shows `app_user` no row. PUBLIC is revoked
 * explicitly, whatever default privileges a server set. The framework's proofs hold all of this
 * (../webhook-replay-proofs.ts).
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('webhook_replay_claims')
        .addColumn('key', 'text', (col) => col.primaryKey())
        .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
        .addCheckConstraint('webhook_replay_claims_key_check', sql`key ~ '^[0-9a-f]{64}$'`)
        .execute()
    await db.schema
        .createIndex('webhook_replay_claims_expires_at_idx')
        .on('webhook_replay_claims')
        .column('expires_at')
        .execute()
    await sql`REVOKE ALL ON webhook_replay_claims FROM PUBLIC`.execute(db)
    await sql`ALTER TABLE webhook_replay_claims ENABLE ROW LEVEL SECURITY`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await db.schema.dropTable('webhook_replay_claims').execute()
}
