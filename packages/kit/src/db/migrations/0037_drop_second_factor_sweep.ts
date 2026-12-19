import { Kysely, sql } from 'kysely'

/**
 * Drops `second_factor_sweep` (0036), the progress of a one-time sweep that recorded every Clerk account's second
 * factors in its private metadata. SSSB no longer keeps such a record. Whether a factor added to an account is the
 * person's own is left to the identity provider: Clerk asks a session for a recent check of its strongest factor before
 * it adds or removes one (its reverification; cutover row `auth-second-factor`). Nothing reads or writes the table any
 * more; `docs/decisions/2026-12-18-second-factor-guard-removed.md` in SSSB's repository says why.
 *
 * 0036 stays registered: a database that ran it records it, and the migrator refuses a list that has lost a migration
 * it ran. On a fresh database 0036 creates the table and this drops it. `IF EXISTS`, so either path ends the same.
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`DROP TABLE IF EXISTS second_factor_sweep`.execute(db)
}

/** Puts back the empty table 0036 made, so 0036's own `down` still finds it. */
export async function down(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('second_factor_sweep')
        .ifNotExists()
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
