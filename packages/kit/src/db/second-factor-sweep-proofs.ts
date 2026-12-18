import { sql, type Kysely } from 'kysely'
import { runSecondFactorSweep } from '../server-lib/second-factor-sweep'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import type { DB } from './schema'

/**
 * The one-time second-factor sweep's progress (migration 0036, safeinsights/sssb#956), on every engine and pass the
 * proof suite runs on: pglite, `pg` and the Data API, as a superuser and as a non-superuser owner.
 *
 * - `app_user` holds no privilege on `second_factor_sweep`, PUBLIC's included, and a request transaction (switched to
 *   `app_user`) can neither read nor write it; row-level security is enabled on it all the same.
 * - It holds one row at most, and no negative offset.
 * - The sweep, over the connection the server runs as (the owner, in the owner pass), saves its offset, goes on from it
 *   on the next run, and once done is not run again.
 *
 * What writes runs inside a transaction that is rolled back: a contract run may reuse a live database, whose sweep must
 * be left where it was.
 */
export const secondFactorSweepProofs: RlsProofSuite = async (context) => {
    const { appDb, expect } = context

    // ---- app_user is kept out ----
    const privileges = await sql<{ granted: boolean; secured: boolean }>`
        SELECT has_table_privilege('app_user', 'public.second_factor_sweep',
                   'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS granted,
               (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.second_factor_sweep'::regclass) AS secured
    `.execute(appDb)
    expect(privileges.rows[0]?.granted).toBe(false)
    expect(privileges.rows[0]?.secured).toBe(true)
    for (const statement of [
        sql`SELECT count(*) FROM second_factor_sweep`,
        sql`INSERT INTO second_factor_sweep (next_offset) VALUES (0)`,
        sql`UPDATE second_factor_sweep SET next_offset = 0`,
        sql`DELETE FROM second_factor_sweep`,
    ]) {
        const refused = await appDb
            .transaction()
            .execute(async (trx) => {
                await sql`SET LOCAL ROLE app_user`.execute(trx)
                await statement.execute(trx)
                return 'ran'
            })
            .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
        expect(/permission denied/i.test(refused)).toBe(true)
    }

    // ---- the constraints, and the sweep's progress, as the owner writes them, rolled back ----
    const ROLLBACK = new Error('rolled back on purpose')
    const outcome = await appDb
        .transaction()
        .execute(async (trx) => {
            await trx.deleteFrom('second_factor_sweep').execute()
            await constraints(trx, expect)
            await progress(context, trx, expect)
            throw ROLLBACK
        })
        .catch((error: unknown) => error)
    expect(outcome).toBe(ROLLBACK)
}

/** One row at most, and no negative offset. Each refused statement runs in a savepoint, so the transaction goes on. */
async function constraints(trx: Kysely<DB>, expect: RlsProofContext['expect']): Promise<void> {
    await trx.insertInto('second_factor_sweep').values({ next_offset: 0 }).execute()
    for (const [statement, name] of [
        [sql`INSERT INTO second_factor_sweep (id, next_offset) VALUES (false, 0)`, 'second_factor_sweep_singleton'],
        [sql`INSERT INTO second_factor_sweep (id, next_offset) VALUES (true, 0)`, 'second_factor_sweep_pkey'],
        [sql`UPDATE second_factor_sweep SET next_offset = -1`, 'second_factor_sweep_offset_check'],
    ] as const) {
        await sql`SAVEPOINT refused`.execute(trx)
        const refusal = await statement.execute(trx).then(
            () => 'ran',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        )
        await sql`ROLLBACK TO SAVEPOINT refused`.execute(trx)
        expect(refusal.includes(name)).toBe(true)
    }
    await trx.deleteFrom('second_factor_sweep').execute()
}

/** The sweep over the owner's connection: an offset saved, the next run going on from it, and none once done. */
async function progress(context: RlsProofContext, trx: Kysely<DB>, expect: RlsProofContext['expect']): Promise<void> {
    const port = { ...context.dbPort, getDb: () => trx }
    const offsets: number[] = []
    // Five users; the first run's time runs out after two.
    const auth = (budget: number) => {
        let left = budget
        return {
            async sweepSecondFactorsSeen({ offset, limit }: { offset: number; limit: number }) {
                offsets.push(offset)
                const users = Math.max(0, Math.min(limit, 5 - offset))
                const read = Math.min(users, left)
                left -= read
                return { read, recorded: read, last: read === users && users < limit }
            },
        }
    }
    let now = 0
    const clock = () => now
    const first = await runSecondFactorSweep(port, auth(2), { deadline: 1, clock })
    expect(first?.read).toBe(2)
    expect(first?.done).toBe(false)
    const second = await runSecondFactorSweep(port, auth(10), { deadline: 1, clock })
    expect(second?.read).toBe(3)
    expect(second?.done).toBe(true)
    expect(offsets.join(',')).toBe('0,2')
    now = 0
    expect(await runSecondFactorSweep(port, auth(10), { deadline: 1, clock })).toBe(null)
    const row = await trx.selectFrom('second_factor_sweep').select(['next_offset', 'done_at']).executeTakeFirst()
    expect(row?.next_offset).toBe(5)
    expect(row?.done_at instanceof Date).toBe(true)
}
