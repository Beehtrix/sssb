import { createHash, randomUUID } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import type { DbPort } from '../ports/db'
import { databaseReplayStore } from '../service-auth/replay-store'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import type { DB } from './schema'

/**
 * The inbound webhook verifiers' shared replay store (migration 0035, safeinsights/sssb#205), on every engine and pass
 * the proof suite runs on: pglite, `pg` and the Data API, as a superuser and as a non-superuser owner.
 *
 * - `app_user` holds no privilege on `webhook_replay_claims`, PUBLIC's included, and a request transaction (switched to
 *   `app_user`) can neither read nor write it; row-level security is enabled on it all the same.
 * - Two stores built apart, as two server instances build theirs, over one database: a key one claims the other is
 *   refused, both at once claim it once, a release frees it for either, a lapsed claim is taken again, and a fresh
 *   store's first claim prunes the lapsed rows. They run on `appDb`, the connection the server runs as (the owner, in
 *   the owner pass).
 * - The table holds the key's SHA-256, never the key, and refuses any other shape.
 */
export const webhookReplayProofs: RlsProofSuite = async (context) => {
    const { appDb, expect } = context
    const stamp = `${Date.now()}-${randomUUID()}`
    const digest = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex')
    const held = async (key: string) =>
        (await appDb.selectFrom('webhook_replay_claims').select('key').where('key', '=', digest(key)).execute()).length

    // ---- app_user is kept out ----
    const privileges = await sql<{ granted: boolean; secured: boolean }>`
        SELECT has_table_privilege('app_user', 'public.webhook_replay_claims',
                   'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS granted,
               (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.webhook_replay_claims'::regclass) AS secured
    `.execute(appDb)
    expect(privileges.rows[0]?.granted).toBe(false)
    expect(privileges.rows[0]?.secured).toBe(true)
    for (const statement of [
        sql`SELECT count(*) FROM webhook_replay_claims`,
        sql`INSERT INTO webhook_replay_claims (key, expires_at) VALUES (${digest(`app-user-${stamp}`)}, now())`,
        sql`DELETE FROM webhook_replay_claims`,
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

    // ---- two server instances over one database ----
    const instance = (): ReturnType<typeof databaseReplayStore> => databaseReplayStore(ownerPort(context, appDb))
    const one = instance()
    const two = instance()
    const later = Date.now() + 10 * 60_000

    const first = `first-${stamp}`
    expect(await one.claim(first, later)).toBe(true)
    expect(await two.claim(first, later)).toBe(false)
    expect(await one.claim(first, later)).toBe(false)
    expect(await held(first)).toBe(1)
    // Stored as its digest, never as the key itself.
    const asWritten = await appDb.selectFrom('webhook_replay_claims').select('key').where('key', '=', first).execute()
    expect(asWritten.length).toBe(0)

    // Both at once: one answer true, whichever instance it was.
    for (let pair = 0; pair < 5; pair++) {
        const key = `race-${pair}-${stamp}`
        const answers = await Promise.all([one.claim(key, later), two.claim(key, later)])
        expect(answers.filter(Boolean).length).toBe(1)
    }

    // A release frees the key for either instance.
    await two.release(first)
    expect(await held(first)).toBe(0)
    expect(await two.claim(first, later)).toBe(true)
    expect(await one.claim(first, later)).toBe(false)

    // A lapsed claim (an hour past, well beyond any skew between this clock and the database's) is taken again.
    const lapsed = `lapsed-${stamp}`
    expect(await one.claim(lapsed, Date.now() - 60 * 60_000)).toBe(true)
    expect(await two.claim(lapsed, later)).toBe(true)
    expect(await one.claim(lapsed, later)).toBe(false)

    // A fresh store prunes the lapsed claims on its first claim, and keeps the held ones.
    const stale = digest(`stale-${stamp}`)
    await appDb
        .insertInto('webhook_replay_claims')
        .values({ key: stale, expires_at: new Date(Date.now() - 60 * 60_000) })
        .execute()
    expect(await instance().claim(`pruner-${stamp}`, later)).toBe(true)
    const staleLeft = await appDb.selectFrom('webhook_replay_claims').select('key').where('key', '=', stale).execute()
    expect(staleLeft.length).toBe(0)
    expect(await held(first)).toBe(1)

    // The CHECK: a key that is not a lowercase hex SHA-256 is refused, as the owner writes it.
    for (const key of [first, digest(first).toUpperCase(), `${digest(first)}0`]) {
        const outcome = await appDb
            .insertInto('webhook_replay_claims')
            .values({ key, expires_at: new Date(later) })
            .execute()
            .then(
                () => 'inserted',
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            )
        expect(/webhook_replay_claims_key_check/.test(outcome)).toBe(true)
    }

    // Leave nothing of this run behind: a contract run may reuse a live database.
    await appDb
        .deleteFrom('webhook_replay_claims')
        .where(
            'key',
            'in',
            [first, lapsed, `pruner-${stamp}`, ...[0, 1, 2, 3, 4].map((pair) => `race-${pair}-${stamp}`)].map(digest),
        )
        .execute()
}

/** `appDb` behind the port, as the server's own adapter presents the connection it runs as. */
function ownerPort(context: RlsProofContext, appDb: Kysely<DB>): DbPort {
    return { ...context.dbPort, getDb: () => appDb }
}
