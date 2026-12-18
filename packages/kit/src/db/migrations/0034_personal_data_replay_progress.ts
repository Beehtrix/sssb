import { Kysely, sql } from 'kysely'

/**
 * The replay's progress across ticks (safeinsights/sssb#401). The replay after a backup restore
 * (../../server-lib/personal-data-replay.ts) has to read every value of a tenant that could name a person before it can
 * replay any entry of the tenant's erasure log, and in a large tenant that read takes longer than one tick's window.
 * Before this it started again from the beginning on every tick, so it could never finish. These two tables keep how far
 * it got, so each tick goes on from there.
 *
 * ── `personal_data_replay_scans` ────────────────────────────────────────────────────────────────────────────────
 * One row per tenant with a replay under way: UNIQUE `tenant_id`.
 *
 * - `plan`: a digest of the reads the scan makes, in order (each table, column and how it is paged), so a scan resumed
 *   under another inventory starts again rather than going on in the wrong column.
 * - `read_index`: the read the scan is in, counted from 0; `after_sealed`: the last key it read there, sealed (below),
 *   or null at the start of a read. A key is a row's id, or, in a table whose primary key is not `id` alone, a value,
 *   which can be a person's address: so it is never stored in the clear.
 * - `done`: every read finished for every target the table holds. Reset when a target is added, since what was read
 *   before was not matched against it.
 *
 * ── `personal_data_replay_targets` ──────────────────────────────────────────────────────────────────────────────
 * One row per stale entry the replay has read from the log and verified: UNIQUE `(tenant_id, request_id)`.
 *
 * - `entry`: the entry as the log holds it, keyed hashes, pseudonym and MAC (nothing in the clear), so the scan knows
 *   what to look for and the entry's replay need not read the store again. Its MAC is checked again before it is used.
 * - `found_sealed`: what the scan matched to the entry's hashes so far (the person's id and addresses), sealed, or null
 *   before anything matched.
 *
 * Its tenant references the scan's row and cascades, so deleting a tenant's scan deletes its targets. A target goes
 * once its entry has been replayed, and the scan with its tenant's last target.
 *
 * SEALED. AES-256-GCM under a key derived from `ERASURE_LOG_KEY`, bound to the tenant and the row it is in
 * (`sealReplayValue`, ../../server-lib/erasure-log.ts). So neither table holds a person's id or address in the clear,
 * as the log does not: the person's erasure has nothing to remove from them, and a row a crash leaves behind holds
 * nothing anyone without the key can read.
 *
 * Both are TENANT-scoped by the standard policy, FORCED, and `app_user` gets SELECT, INSERT, UPDATE and DELETE: the
 * replay runs as `app_user` inside `withTenant`. They name the objects they touch (the order-independence rule in
 * ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('personal_data_replay_scans')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('tenant_id', 'uuid', (col) => col.notNull().unique().references('tenants.id'))
        .addColumn('plan', 'text', (col) => col.notNull())
        .addColumn('read_index', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('after_sealed', 'text')
        .addColumn('done', 'boolean', (col) => col.notNull().defaultTo(false))
        .addColumn('started_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addCheckConstraint('personal_data_replay_scans_read_index_check', sql`read_index >= 0`)
        .execute()

    await db.schema
        .createTable('personal_data_replay_targets')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('tenant_id', 'uuid', (col) =>
            col.notNull().references('personal_data_replay_scans.tenant_id').onDelete('cascade'),
        )
        .addColumn('request_id', 'uuid', (col) => col.notNull())
        .addColumn('entry', 'jsonb', (col) => col.notNull())
        .addColumn('found_sealed', 'text')
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addUniqueConstraint('personal_data_replay_targets_request_unique', ['tenant_id', 'request_id'])
        .execute()

    for (const table of ['personal_data_replay_scans', 'personal_data_replay_targets']) {
        await sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ${sql.table(table)} TO app_user`.execute(db)
        await sql`ALTER TABLE ${sql.table(table)} ENABLE ROW LEVEL SECURITY`.execute(db)
        await sql`ALTER TABLE ${sql.table(table)} FORCE ROW LEVEL SECURITY`.execute(db)
        // NULLIF: unset tenant context must mean zero rows, never a cast error (see ADR-0002 spike findings).
        await sql`
            CREATE POLICY tenant_isolation ON ${sql.table(table)}
            FOR ALL
            USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        `.execute(db)
    }
}

export async function down(db: Kysely<any>): Promise<void> {
    await db.schema.dropTable('personal_data_replay_targets').execute()
    await db.schema.dropTable('personal_data_replay_scans').execute()
}
