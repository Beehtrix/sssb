import { Kysely, sql } from 'kysely'

/**
 * The one-time sweep's progress (safeinsights/sssb#956). A step-up refuses a session that began before a second factor
 * now on the account was first seen (safeinsights/sssb#806). The real auth adapter records the factors it sees in each
 * account's private metadata, and an account it had never read was stamped by the first request that read it, inside
 * a session, which was then refused however fresh. The sweep records, once, every account that has factors and no
 * record, outside any session, from the scheduled tick (../../server-lib/second-factor-sweep.ts). A session begun after
 * the sweep reached its account then passes.
 *
 * One row, a singleton (`id` is `true`, held there by the CHECK):
 *
 * - `next_offset`: how many of the identity provider's users, oldest first, the sweep has read. It is an offset, never a
 *   person's id, so the table names nobody. A user deleted mid-sweep moves the later ones back, and one of them may be
 *   skipped; a skipped account is stamped when it is first read, as before.
 * - `done_at`: when the sweep read the last page, or null while it runs. Once set, the tick never sweeps again.
 * - `updated_at`: when a tick last moved it.
 *
 * NOT TENANT-SCOPED, AND NOT `app_user`'s, as `webhook_replay_claims` (0035): the identity provider's users belong to no
 * tenant, and the tick writes this through the raw handle, the database owner the server connects as. `app_user` is
 * granted nothing, PUBLIC is revoked, and row-level security is enabled with no policy. The framework's proofs hold it
 * (../second-factor-sweep-proofs.ts).
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('second_factor_sweep')
        .addColumn('id', 'boolean', (col) => col.primaryKey().defaultTo(true))
        .addColumn('next_offset', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('done_at', 'timestamptz')
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addCheckConstraint('second_factor_sweep_singleton', sql`id`)
        .addCheckConstraint('second_factor_sweep_offset_check', sql`next_offset >= 0`)
        .execute()
    await sql`REVOKE ALL ON second_factor_sweep FROM PUBLIC`.execute(db)
    await sql`ALTER TABLE second_factor_sweep ENABLE ROW LEVEL SECURITY`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await db.schema.dropTable('second_factor_sweep').execute()
}
