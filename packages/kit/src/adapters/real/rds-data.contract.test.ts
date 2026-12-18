import { randomUUID } from 'node:crypto'
import { CommitTransactionCommand, ExecuteStatementCommand } from '@aws-sdk/client-rds-data'
import { AbortedTransactionError, PostgresIntrospector, sql, type Kysely } from 'kysely'
import { Migrator } from 'kysely/migration'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { runRlsProofs } from '../../db/rls-proof-runner'
import type { DB } from '../../db/schema'
import type { DbPort } from '../../ports/db'
import { EMULATED_ARNS, runDataApiOwnerPass } from './contract-data-api'
import { CONTRACT_SSL, startContractServer, type ContractServer } from './contract-postgres'
import { createRealDb } from './db'
import { createRealDataApiDb } from './db-data-api'
import { RdsDataDatabaseError, RdsDataUnsupportedError } from './rds-data-codec'
import { RdsDataIntrospector } from './rds-data-dialect'
import { RdsDataEmulator, type EmulatedCall } from './rds-data-emulator'

/**
 * SSSB's proofs THROUGH the RDS Data API driver (ADR-0002, addendum 2026-11-16): the dialect in
 * ./rds-data-dialect.ts, talking to ./rds-data-emulator.ts, which runs every call on real Postgres with
 * the Data API's documented semantics — and its strictness, which is what the four negative controls at
 * the bottom prove. What this cannot prove is AWS's own wire format; the `data-api` cutover row does that.
 *
 * Its own database, `sssb_data_api_contract`, migrated THROUGH the dialect (so the migrator's
 * one-transaction run is part of what passes), beside SSSB's `pg` contract run (./db.contract.test.ts).
 *
 * The contract runner (`@sssb/kit/testing/contract`) runs the full proof suite and the owner pass through this
 * transport over every app's own tables (./contract-data-api.ts, shared with the owner pass below); the rest of this
 * file is the transport's own behaviour, proven once, over the fixture.
 */

const DATABASE = 'sssb_data_api_contract'
/** A second, empty database: two migrators race on it to prove the migration lock. */
const LOCK_DATABASE = 'sssb_data_api_lock'
const { resourceArn: RESOURCE_ARN, secretArn: SECRET_ARN } = EMULATED_ARNS

let server: ContractServer
let emulator: RdsDataEmulator
let dataApi: DbPort
let viaPg: DbPort
let migrationCalls: EmulatedCall[] = []
let databaseUrl: (name: string) => string

beforeAll(async () => {
    // CONTRACT_DATABASE_URL's server in CI, otherwise an embedded-postgres of its own
    // (./contract-postgres.ts, which every contract suite shares).
    server = await startContractServer('sssb-data-api')
    const serverUrl = server.url
    // The lock database must start empty every run (a reused live server would otherwise hand it over
    // already migrated, and the race below would prove nothing).
    await server.recreateDatabase(LOCK_DATABASE)
    await server.createDatabase(DATABASE)

    const base = serverUrl
    databaseUrl = (name: string) => {
        const url = new URL(base)
        url.pathname = `/${name}`
        return url.toString()
    }
    const url = new URL(databaseUrl(DATABASE))
    emulator = new RdsDataEmulator(url.toString())
    dataApi = createRealDataApiDb({
        resourceArn: RESOURCE_ARN,
        secretArn: SECRET_ARN,
        database: DATABASE,
        client: emulator,
    })
    await dataApi.migrateToLatest()
    migrationCalls = [...emulator.calls]
    viaPg = createRealDb(url.toString(), CONTRACT_SSL)
}, 120_000)

afterAll(async () => {
    await dataApi?.getDb().destroy()
    await viaPg?.getDb().destroy()
    await emulator?.close()
    await server?.stop()
})

const db = (): Kysely<DB> => dataApi.getDb()

/** The calls made by `fn`, as `operation` names (and SQL heads, for statements). */
async function callsDuring(fn: () => Promise<unknown>): Promise<typeof emulator.calls> {
    const from = emulator.calls.length
    await fn().catch(() => undefined)
    return emulator.calls.slice(from)
}

describe('SSSB on the RDS Data API driver (contract, through the emulator)', () => {
    test('the migrator ran every migration in ONE Data API transaction, holding a transaction-scoped lock', () => {
        const operations = migrationCalls.map((call) => call.operation)
        expect(operations.filter((op) => op === 'BeginTransaction')).toHaveLength(1)
        expect(operations.at(-1)).toBe('CommitTransaction')
        const transactionId = migrationCalls[0]!.transactionId
        expect(migrationCalls.every((call) => call.transactionId === transactionId)).toBe(true)
        // Kysely's own lock is a session-level pg_advisory_lock on a separate connection, which the Data
        // API's connection reset would drop at once; here the lock is transaction-scoped and comes FIRST.
        expect(migrationCalls[1]!.sql).toMatch(/pg_advisory_xact_lock/)
        const locks = migrationCalls.filter((call) => /advisory/.test(call.sql ?? ''))
        expect(locks.every((call) => /pg_advisory_xact_lock/.test(call.sql!))).toBe(true)
    })

    test('two migrators racing on an empty database are serialised by that lock', async () => {
        const racers = [
            new RdsDataEmulator(databaseUrl(LOCK_DATABASE)),
            new RdsDataEmulator(databaseUrl(LOCK_DATABASE)),
        ]
        const ports = racers.map((client) =>
            createRealDataApiDb({ resourceArn: RESOURCE_ARN, secretArn: SECRET_ARN, database: LOCK_DATABASE, client }),
        )
        try {
            await Promise.all(ports.map((port) => port.migrateToLatest()))
            const duplicates = await sql<{ name: string }>`
                select name from kysely_migration group by name having count(*) > 1`.execute(ports[0]!.getDb())
            expect(duplicates.rows).toEqual([])
        } finally {
            for (const port of ports) await port.getDb().destroy()
            for (const racer of racers) await racer.close()
        }
    })

    test('the full RLS proof suite passes through the Data API', async () => {
        await runRlsProofs(db(), expect)
    })

    test('a non-superuser owner migrates, and switches to app_user inside withTenant, through the Data API', async () => {
        // The same pass the contract runner (@sssb/kit/testing/contract) runs over every app's tables, here over
        // the fixture's (./contract-data-api.ts holds it, with what it asserts about the owner's Data API calls).
        await runDataApiOwnerPass(server)
    })

    test('withTenant is ONE transaction: the role and the tenant reach every statement until Commit', async () => {
        const [tenant] = await db()
            .insertInto('tenants')
            .values({ slug: `guc-${Date.now()}`, name: 'GUC proof' })
            .returning('id')
            .execute()
        let seen: { role: string; tenant: string }[] = []
        // Warm the dialect's parameter-type cache, so what is counted below is withTenant's own cost.
        await dataApi.withTenant(tenant!.id, async () => undefined)
        const calls = await callsDuring(async () => {
            seen = await dataApi.withTenant(tenant!.id, async (trx) => {
                const first = await sql<{
                    role: string
                    tenant: string
                }>`select current_user as role, current_setting('app.current_tenant', true) as tenant`.execute(trx)
                const second = await sql<{
                    role: string
                    tenant: string
                }>`select current_user as role, current_setting('app.current_tenant', true) as tenant`.execute(trx)
                return [first.rows[0]!, second.rows[0]!]
            })
        })
        expect(seen).toEqual([
            { role: 'app_user', tenant: tenant!.id },
            { role: 'app_user', tenant: tenant!.id },
        ])
        const transactionIds = new Set(
            calls.filter((c) => c.operation === 'ExecuteStatement').map((c) => c.transactionId),
        )
        expect(calls[0]!.operation).toBe('BeginTransaction')
        expect(calls.at(-1)!.operation).toBe('CommitTransaction')
        expect([...transactionIds]).toEqual([calls[0]!.transactionId])
        // Begin, ONE statement setting both the role and the tenant, the two selects, Commit: every Data API
        // statement is an HTTPS call, so the setup is one call, not two (with-tenant.ts).
        expect(calls.map((c) => c.operation)).toEqual([
            'BeginTransaction',
            'ExecuteStatement',
            'ExecuteStatement',
            'ExecuteStatement',
            'CommitTransaction',
        ])

        // ...and none of it outlives the transaction: the next call is back to the migration user,
        // with no tenant set (an unset custom GUC reads as NULL, or '' once a session has ever set it).
        const after = await sql<{ role: string; tenant: string | null }>`
            select current_user as role, current_setting('app.current_tenant', true) as tenant`.execute(db())
        expect(after.rows[0]!.role).not.toBe('app_user')
        expect(['', null]).toContain(after.rows[0]!.tenant)
    })

    test("the team-schedule reconcile gives each of a tenant's teams one schedule, once, through the Data API", async () => {
        const suffix = randomUUID().slice(0, 8)
        const [tenant] = await db()
            .insertInto('tenants')
            .values({ slug: `team-schedules-${suffix}`, name: 'Team schedules' })
            .returning('id')
            .execute()
        const orgs = await db()
            .insertInto('organizations')
            .values([0, 1].map((i) => ({ tenant_id: tenant!.id, slug: `team-schedules-${suffix}-${i}`, name: `${i}` })))
            .returning('id')
            .execute()
        const kind = `fixture-sweep-${suffix}`
        const entries = [{ kind, spec: { type: 'interval', everyMinutes: 30 } as const }]
        const now = new Date(Date.UTC(2031, 0, 1, 0, 10))
        const { reconcileTeamSchedules } = await import('../../db/schedules')
        const made = await dataApi.withTenant(tenant!.id, (trx) =>
            reconcileTeamSchedules(trx, tenant!.id, now, entries),
        )
        const again = await dataApi.withTenant(tenant!.id, (trx) =>
            reconcileTeamSchedules(trx, tenant!.id, now, entries),
        )
        expect([made, again]).toEqual([2, 0])
        const rows = await db()
            .selectFrom('job_schedules')
            .select(['org_id', 'spec', 'next_run_at'])
            .where('kind', '=', kind)
            .execute()
        expect(rows.map((row) => row.org_id).sort()).toEqual(orgs.map((org) => org.id).sort())
        expect(rows.every((row) => new Date(row.next_run_at).toISOString() === '2031-01-01T00:40:00.000Z')).toBe(true)
        expect(rows[0]!.spec).toEqual(entries[0]!.spec)
    })

    test('a throw inside a transaction rolls the Data API transaction back, and its writes with it', async () => {
        const calls = await callsDuring(() =>
            dataApi.withTenant('00000000-0000-0000-0000-000000000000', async (trx) => {
                await sql`select 1`.execute(trx)
                throw new Error('boom')
            }),
        )
        expect(calls[0]!.operation).toBe('BeginTransaction')
        expect(calls.at(-1)!.operation).toBe('RollbackTransaction')

        const inside = `rollback-trx-${Date.now()}`
        await expect(
            db()
                .transaction()
                .execute(async (trx) => {
                    await trx.insertInto('tenants').values({ slug: inside, name: 'rolled back' }).execute()
                    throw new Error('boom')
                }),
        ).rejects.toThrow('boom')
        const rows = await db().selectFrom('tenants').select('id').where('slug', '=', inside).execute()
        expect(rows).toEqual([])
    })

    test('an EXPLAIN of a parameterised statement is typed by the statement it explains', async () => {
        // PREPARE refuses EXPLAIN, so the describe step asks about the statement alone. Outside a transaction
        // a failed describe throws; inside one it would abort the transaction.
        const plan =
            await sql`explain select * from tenants where id = ${'00000000-0000-0000-0000-000000000000'}`.execute(db())
        expect(plan.rows.length).toBeGreaterThan(0)

        // EXPLAIN ANALYZE runs its statement, so it goes inside a transaction that is then rolled back.
        const slug = `explained-${Date.now()}`
        await expect(
            db()
                .transaction()
                .execute(async (trx) => {
                    await sql`/* tag */ explain analyse insert into tenants (slug, name) values (${slug}, ${'explained'})`.execute(
                        trx,
                    )
                    const seen = await trx.selectFrom('tenants').select('name').where('slug', '=', slug).execute()
                    expect(seen).toEqual([{ name: 'explained' }])
                    throw new Error('undo')
                }),
        ).rejects.toThrow('undo')
        const rows = await db().selectFrom('tenants').select('id').where('slug', '=', slug).execute()
        expect(rows).toEqual([])
    })

    test('a cached parameter type expires, so a schema change stops being answered with the old type', async () => {
        // The accepted limit (ADR-0002's addendum): within the cache's lifetime a type change is silent. A
        // date column turned timestamptz keeps receiving midnight through a warm cache, where pg (and an
        // expired cache) stores the instant.
        await sql`drop table if exists data_api_retype`.execute(viaPg.getDb())
        await sql`create table data_api_retype (k text primary key, v date)`.execute(viaPg.getDb())
        const expiring = createRealDataApiDb({
            resourceArn: RESOURCE_ARN,
            secretArn: SECRET_ARN,
            database: DATABASE,
            client: emulator,
            typeCacheTtlMs: 0,
        })
        const write = (port: DbPort, k: string) =>
            sql`insert into data_api_retype (k, v) values (${k}, ${'2026-11-16T15:30:00Z'})`.execute(port.getDb())
        try {
            for (const [k, port] of [
                ['warm-before', dataApi],
                ['expiring-before', expiring],
            ] as const) {
                await write(port, k)
            }
            await sql`alter table data_api_retype alter column v type timestamptz`.execute(viaPg.getDb())
            for (const [k, port] of [
                ['pg', viaPg],
                ['warm', dataApi],
                ['expiring', expiring],
            ] as const) {
                await write(port, k)
            }
            const stored = await sql<{ k: string; v: Date }>`
                select k, v from data_api_retype where k in ('pg', 'warm', 'expiring')`.execute(viaPg.getDb())
            const at = Object.fromEntries(stored.rows.map((row) => [row.k, row.v.toISOString()]))
            expect(at['pg']).toBe('2026-11-16T15:30:00.000Z')
            expect(at['expiring']).toBe(at['pg'])
            expect(at['warm']).not.toBe(at['pg'])
        } finally {
            await expiring.getDb().destroy()
        }
    })

    test('a commit the Data API does not confirm is not reported as committed', async () => {
        // The transaction's fate is CommitTransaction's answer, not the call's success.
        for (const [status, expected] of [
            ['Rollback Complete', AbortedTransactionError],
            [undefined, Error],
        ] as const) {
            const lying = createRealDataApiDb({
                resourceArn: RESOURCE_ARN,
                secretArn: SECRET_ARN,
                database: DATABASE,
                client: {
                    send: async (command) => {
                        const answer = await emulator.send(command)
                        return command instanceof CommitTransactionCommand
                            ? { ...(answer as object), transactionStatus: status }
                            : answer
                    },
                },
            })
            try {
                const outcome = await lying
                    .getDb()
                    .transaction()
                    .execute(async (trx) => {
                        await sql`select 1`.execute(trx)
                    })
                    .then(
                        () => 'reported as committed',
                        (e: unknown) => e,
                    )
                expect(outcome, String(status)).toBeInstanceOf(expected)
                expect(String(outcome), String(status)).toMatch(
                    status ? /aborted|rolled back/i : /Transaction Committed/,
                )
            } finally {
                await lying.getDb().destroy()
            }
        }
    })

    test('a parameterised statement outside a transaction asks Postgres for its types once, then reuses them', async () => {
        // A query shape no other test compiles, so its first run is a guaranteed cache miss.
        const shape = (n: number) =>
            db()
                .selectFrom('tenants')
                .select(sql<string>`id`.as('cache_probe'))
                .where('slug', '=', `cache-probe-${n}`)
                .execute()
        const first = await callsDuring(() => shape(1))
        const second = await callsDuring(() => shape(2))
        expect(first.map((c) => c.operation)).toEqual([
            'BeginTransaction',
            'ExecuteStatement', // PREPARE
            'ExecuteStatement', // read pg_prepared_statements
            'ExecuteStatement', // DEALLOCATE
            'RollbackTransaction',
            'ExecuteStatement', // the statement itself, autocommitted
        ])
        expect(second.map((c) => c.operation)).toEqual(['ExecuteStatement'])
    })

    test('what the Data API cannot do fails loudly instead of silently', async () => {
        await expect(sql`SET ROLE app_user`.execute(db())).rejects.toBeInstanceOf(RdsDataUnsupportedError)
        await expect(sql`select set_config('app.current_tenant', 'x', false)`.execute(db())).rejects.toBeInstanceOf(
            RdsDataUnsupportedError,
        )
        await expect(sql`BEGIN`.execute(db())).rejects.toBeInstanceOf(RdsDataUnsupportedError)
        await expect(async () => {
            for await (const row of db().selectFrom('tenants').selectAll().stream()) void row
        }).rejects.toBeInstanceOf(RdsDataUnsupportedError)
        await expect(sql`select repeat('x', 1100000) as big`.execute(db())).rejects.toThrow(/response size limit/)
    })

    test('a commit that fails keeps its own error, code and all, instead of a rollback complaint', async () => {
        await sql`drop table if exists data_api_deferred`.execute(viaPg.getDb())
        await sql`create table data_api_deferred (
            k text, constraint data_api_deferred_k unique (k) deferrable initially deferred)`.execute(viaPg.getDb())
        const error = await db()
            .transaction()
            .execute(async (trx) => {
                await sql`insert into data_api_deferred values ('same'), ('same')`.execute(trx)
            })
            .then(
                () => null,
                (e: unknown) => e,
            )
        expect(error).toBeInstanceOf(RdsDataDatabaseError)
        expect((error as RdsDataDatabaseError).code).toBe('23505')
        expect((error as RdsDataDatabaseError).constraint).toBe('data_api_deferred_k')
    })

    test('a transaction whose statement failed is reported as aborted, not committed, as on pg', async () => {
        for (const [label, port] of [
            ['pg', viaPg],
            ['data-api', dataApi],
        ] as const) {
            const slug = `aborted-${label}-${Date.now()}`
            const outcome = await port
                .getDb()
                .transaction()
                .execute(async (trx) => {
                    await trx.insertInto('tenants').values({ slug, name: 'lost' }).execute()
                    // caught and carried on: Postgres has aborted the transaction all the same
                    await trx
                        .insertInto('tenants')
                        .values({ slug, name: 'duplicate' })
                        .execute()
                        .catch(() => undefined)
                })
                .then(
                    () => 'reported as committed',
                    (e: unknown) => e,
                )
            expect(outcome, label).toBeInstanceOf(AbortedTransactionError)
            const rows = await db().selectFrom('tenants').select('id').where('slug', '=', slug).execute()
            expect(rows, label).toEqual([])
        }
    })

    test('rolling back to a savepoint recovers the transaction, and the rest of it commits', async () => {
        const slug = `savepoint-${Date.now()}`
        const trx = await db().startTransaction().execute()
        await trx.insertInto('tenants').values({ slug, name: 'kept' }).execute()
        const atSavepoint = await trx.savepoint('before_duplicate').execute()
        await atSavepoint
            .insertInto('tenants')
            .values({ slug, name: 'duplicate' })
            .execute()
            .catch(() => undefined)
        const recovered = await atSavepoint.rollbackToSavepoint('before_duplicate').execute()
        await recovered.commit().execute()
        const rows = await db().selectFrom('tenants').select('name').where('slug', '=', slug).execute()
        expect(rows).toEqual([{ name: 'kept' }])
    })

    test('withTenant’s role and tenant are transaction-local in their own right, not only reset away', async () => {
        // One connection, never reset: whatever outlives a transaction would be seen by the next call. The
        // documented DISCARD ALL would hide a session-level set_config, so this run turns it off.
        const sticky = new RdsDataEmulator(databaseUrl(DATABASE), { resetConnections: false, maxConnections: 1 })
        const port = createRealDataApiDb({
            resourceArn: RESOURCE_ARN,
            secretArn: SECRET_ARN,
            database: DATABASE,
            client: sticky,
        })
        try {
            const [tenant] = await port
                .getDb()
                .insertInto('tenants')
                .values({ slug: `sticky-${Date.now()}`, name: 'sticky' })
                .returning('id')
                .execute()
            await port.withTenant(tenant!.id, async (trx) => {
                await sql`select 1`.execute(trx)
            })
            const after = await sql<{ role: string; tenant: string | null }>`
                select current_user as role, current_setting('app.current_tenant', true) as tenant`.execute(
                port.getDb(),
            )
            expect(after.rows[0]!.role).not.toBe('app_user')
            expect(['', null]).toContain(after.rows[0]!.tenant)
        } finally {
            await port.getDb().destroy()
            await sticky.close()
        }
    })

    test('a Migrator handed the plain db is refused rather than run with a lock that is gone at once', async () => {
        const { error } = await new Migrator({
            db: db(),
            provider: { getMigrations: async () => ({}) },
        }).migrateToLatest()
        expect(error).toBeInstanceOf(RdsDataUnsupportedError)
    })

    test('a unique violation carries code 23505 and its constraint, as node-postgres errors do', async () => {
        const slug = `dup-${Date.now()}`
        await db().insertInto('tenants').values({ slug, name: 'first' }).execute()
        const error = await db()
            .insertInto('tenants')
            .values({ slug, name: 'second' })
            .execute()
            .then(
                () => null,
                (e: unknown) => e,
            )
        expect(error).toBeInstanceOf(RdsDataDatabaseError)
        expect((error as RdsDataDatabaseError).code).toBe('23505')
        expect((error as RdsDataDatabaseError).constraint).toBe('tenants_slug_key')
    })

    test('every column type SSSB uses is written and read back exactly as through the pg transport', async () => {
        await sql`drop table if exists data_api_parity`.execute(viaPg.getDb())
        await sql`drop domain if exists data_api_code3`.execute(viaPg.getDb())
        await sql`drop domain if exists data_api_short`.execute(viaPg.getDb())
        await sql`create domain data_api_code3 as char(3)`.execute(viaPg.getDb())
        await sql`create domain data_api_short as varchar(3) check (value <> 'bad')`.execute(viaPg.getDb())
        await sql`
            create table data_api_parity (
                k text primary key, u uuid, t text, j jsonb, ja jsonb, ts timestamptz, d date, da date[],
                ta text[], ua uuid[], i int4, big int8, n numeric, f float8, b boolean, by bytea, nothing uuid,
                ch char(3), bi bit(4), cha char(3)[], dc data_api_code3, ds data_api_short
            )`.execute(viaPg.getDb())
        const values = {
            u: '6f1f4f6e-6b1a-4c1e-9d4b-3a1f2c3d4e5f',
            t: 'it\'s "quoted", with a \\ backslash and a :colon',
            j: JSON.stringify({ a: 1, nested: { list: [1, 'two', null] } }),
            ja: JSON.stringify(['x', 2]),
            ts: new Date('2026-11-16T23:04:05.678Z'),
            d: '2026-10-03',
            da: ['2026-10-03', '2026-10-04'],
            ta: ['plain', 'with,comma', 'with "quote"', null],
            ua: ['6f1f4f6e-6b1a-4c1e-9d4b-3a1f2c3d4e5f'],
            i: 42,
            big: '9007199254740993',
            n: '12345.6789',
            f: 1.5,
            b: true,
            by: Buffer.from([0, 1, 2, 255]),
            nothing: null,
            // Postgres prints the inferred type of these as `character` and `bit`, which a CAST reads as
            // length 1: these three catch a value silently truncated on the way in.
            ch: 'abc',
            bi: '1010',
            cha: ['xyz', 'ab'],
            // ...and these two, through a domain walked down to that same base type. They fit, so they do not
            // catch the walk itself going missing: the too-long test below does.
            dc: 'abc',
            ds: 'xyz',
        }
        const insert = (port: DbPort, k: string) =>
            sql`insert into data_api_parity values (${k}, ${values.u}, ${values.t}, ${values.j}, ${values.ja},
                ${values.ts}, ${values.d}, ${values.da}, ${values.ta}, ${values.ua}, ${values.i}, ${values.big},
                ${values.n}, ${values.f}, ${values.b}, ${values.by}, ${values.nothing}, ${values.ch}, ${values.bi},
                ${values.cha}, ${values.dc}, ${values.ds})`.execute(port.getDb())
        await insert(dataApi, 'written-via-data-api')
        await insert(viaPg, 'written-via-pg')

        // A `char(n)` column, or an array of them, comes back as text: the emulator refuses a result with one, as the
        // Data API refuses a `"char"` and, by inference, these (the test after this one). So what is compared for `ch`,
        // `cha` and `dc` is what was stored, and the write path is what they exercise.
        const read = (port: DbPort) =>
            sql<Record<string, unknown>>`
                select k, u, t, j, ja, ts, d, da, ta, ua, i, big, n, f, b, by, nothing, ch::text as ch, bi, cha::text[] as cha,
                    dc::text as dc, ds, (select count(*) from data_api_parity) as total
                from data_api_parity where u = ${values.u} and t = any(${[values.t, 'other']}) and ch = ${values.ch}
                order by k`.execute(port.getDb())
        const fromDataApi = (await read(dataApi)).rows
        const fromPg = (await read(viaPg)).rows
        // READS: both transports return the same two rows identically.
        expect(fromDataApi).toHaveLength(2)
        expect(fromDataApi).toEqual(fromPg)
        // WRITES: the row the Data API wrote is the row pg wrote — so a value encoded wrongly on the way IN
        // (which both transports would then read back the same wrong way) cannot pass.
        const withoutKey = (row: Record<string, unknown>) =>
            Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'k'))
        expect(withoutKey(fromPg[0]!)).toEqual(withoutKey(fromPg[1]!))
    })

    test('a result with a CHAR column ("char", char(n), their arrays) is refused whole, rows or none, and a text cast reads', async () => {
        // The emulator's REFUSED_RESULT_TYPES: `"char"` (refused live), and `char(n)` and the arrays of both (inferred).
        for (const query of [
            sql`select 'r'::"char" as kind`,
            sql`select 'abc'::char(3) as code`,
            sql`select array['ab']::char(3)[] as codes`,
            sql`select array_agg(relkind) as kinds from pg_class`,
            sql`select relkind from pg_class where false`,
            sql`select ch from data_api_parity`,
        ]) {
            await expect(query.execute(db())).rejects.toMatchObject({
                name: 'UnsupportedResultException',
                message: 'The result contains the unsupported data type "CHAR"',
            })
        }
        const { rows } = await sql<{ kind: string; code: string }>`
            select 'r'::"char"::text as kind, 'abc'::char(3)::text as code`.execute(db())
        expect(rows).toEqual([{ kind: 'r', code: 'abc' }])
    })

    test("the Data API's introspector reads what Kysely's reads on pg, without a column the Data API refuses", async () => {
        // Kysely's own Postgres introspector over the Data API is refused (pg_class.relkind is a "char"), and its
        // Migrator introspects before anything else: the dialect's introspector is the one it gets.
        await expect(new PostgresIntrospector(db()).getTables()).rejects.toMatchObject({
            name: 'UnsupportedResultException',
        })
        expect(db().introspection).toBeInstanceOf(RdsDataIntrospector)
        for (const options of [undefined, { withInternalKyselyTables: true }]) {
            const viaDataApi = await db().introspection.getTables(options)
            expect(viaDataApi.length, 'tables to compare').toBeGreaterThan(0)
            expect(viaDataApi).toStrictEqual(await new PostgresIntrospector(viaPg.getDb()).getTables(options))
        }
        expect(await db().introspection.getSchemas()).toStrictEqual(await viaPg.getDb().introspection.getSchemas())
    })

    test('an instant before year 1 or after year 9999 is stored, as node-postgres stores it, not refused', async () => {
        // Compared with the instant itself, not with the pg transport's read: node-postgres sends a Date in the
        // process's local time, and for an ancient date a local zone's mean-time offset (Denver's is -06:59:56) is not
        // a whole number of minutes, so pg itself shifts it outside UTC. Lambda runs in UTC, where the two agree.
        for (const year of [-43, 0, 10000]) {
            const at = new Date(Date.UTC(2000, 2, 15, 12, 0, 0))
            at.setUTCFullYear(year)
            const { rows } = await sql<{ at: Date; bc: boolean }>`
                select ${at}::timestamptz as at, (${at}::timestamptz)::text like '% BC' as bc`.execute(dataApi.getDb())
            expect(rows[0]?.at.getTime(), String(year)).toBe(at.getTime())
            expect(rows[0]?.bc, String(year)).toBe(year < 1)
        }
    })

    test('an array of a type node-postgres does not parse (an enum created after the emulator first read pg_type) reads as on pg', async () => {
        await sql`drop table if exists data_api_moods`.execute(viaPg.getDb())
        await sql`drop type if exists data_api_mood`.execute(viaPg.getDb())
        await sql`create type data_api_mood as enum ('happy', 'sad', 'with space')`.execute(viaPg.getDb())
        await sql`create table data_api_moods (k int primary key, one data_api_mood, many data_api_mood[])`.execute(
            viaPg.getDb(),
        )
        await sql`insert into data_api_moods values (1, 'sad', '{happy,sad,"with space",NULL}')`.execute(viaPg.getDb())
        const read = (port: DbPort) => sql`select one, many from data_api_moods`.execute(port.getDb())
        const [fromDataApi] = (await read(dataApi)).rows
        const [fromPg] = (await read(viaPg)).rows
        expect(fromPg).toEqual({ one: 'sad', many: '{happy,sad,"with space",NULL}' })
        expect(fromDataApi).toEqual(fromPg)
        // The emulator names the new type as PgJDBC would, rather than `unknown` from a pg_type read before it existed.
        const answer = (await emulator.send(
            new ExecuteStatementCommand({
                resourceArn: RESOURCE_ARN,
                secretArn: SECRET_ARN,
                database: DATABASE,
                sql: 'select many from data_api_moods',
                includeResultMetadata: true,
            }),
        )) as { columnMetadata?: { typeName?: string }[] }
        expect(answer.columnMetadata?.[0]?.typeName).toBe('_data_api_mood')
    })

    test('a value too long for a domain is refused on both transports, never truncated', async () => {
        // data_api_parity and its domains exist: the parity test above created them.
        for (const [label, port] of [
            ['pg', viaPg],
            ['data-api', dataApi],
        ] as const) {
            // Refused for the same reason on both: the length, or the domain's CHECK. Any refusal would not do,
            // since a Data API call can fail for reasons of its own.
            for (const [column, value, reason] of [
                ['dc', 'abcd', /value too long for type character\(3\)/],
                ['ds', 'wxyz', /value too long for type character varying\(3\)/],
                ['ds', 'bad', /violates check constraint "data_api_short_check"/],
            ] as const) {
                const outcome =
                    await sql`insert into data_api_parity (k, ${sql.ref(column)}) values (${`${label}-${column}-${value}`}, ${value})`
                        .execute(port.getDb())
                        .then(
                            () => 'stored',
                            (e: unknown) => (e instanceof Error ? e.message : String(e)),
                        )
                expect(outcome, `${label}: ${column} = '${value}'`).toMatch(reason)
            }
        }
    })

    test('a raw ROLLBACK TO SAVEPOINT recovers a transaction, as on pg — the only way inside withTenant', async () => {
        for (const [label, port] of [
            ['pg', viaPg],
            ['data-api', dataApi],
        ] as const) {
            const slug = `raw-savepoint-${label}-${Date.now()}`
            await port
                .getDb()
                .transaction()
                .execute(async (trx) => {
                    await trx.insertInto('tenants').values({ slug, name: 'first' }).execute()
                    await sql`savepoint before_duplicate`.execute(trx)
                    await trx
                        .insertInto('tenants')
                        .values({ slug, name: 'duplicate' })
                        .execute()
                        .catch(() => undefined)
                    await sql`rollback to savepoint before_duplicate`.execute(trx)
                    await trx
                        .insertInto('tenants')
                        .values({ slug: `${slug}-after`, name: 'after' })
                        .execute()
                })
            const rows = await db()
                .selectFrom('tenants')
                .select('slug')
                .where('slug', 'in', [slug, `${slug}-after`])
                .orderBy('slug')
                .execute()
            expect(
                rows.map((r) => r.slug),
                label,
            ).toEqual([slug, `${slug}-after`])
        }
    })

    test('a statement refused before any call leaves the transaction usable, so it commits', async () => {
        const slug = `refused-then-commit-${Date.now()}`
        await db()
            .transaction()
            .execute(async (trx) => {
                await trx.insertInto('tenants').values({ slug, name: 'kept' }).execute()
                await sql`COMMIT`.execute(trx).catch((error: unknown) => {
                    expect(error).toBeInstanceOf(RdsDataUnsupportedError)
                })
                // ...nor does one the Data API itself refuses before running it (SQL over 65,536
                // characters; the error's name is the emulator's assumption, checked by step 4 of
                // docs/runbooks/data-api.md)
                await sql`select 1 -- ${sql.raw('x'.repeat(70_000))}`.execute(trx).catch((error: unknown) => {
                    expect((error as Error).name).toBe('ValidationException')
                })
            })
        const rows = await db().selectFrom('tenants').select('name').where('slug', '=', slug).execute()
        expect(rows).toEqual([{ name: 'kept' }])
    })

    test('a parameter after a colon (an array slice) reads as it does on pg', async () => {
        const slice = (port: DbPort) => sql<{ s: number[] }>`select (array[1, 2, 3])[1:${2}] as s`.execute(port.getDb())
        expect((await slice(dataApi)).rows).toEqual((await slice(viaPg)).rows)
        expect((await slice(dataApi)).rows).toEqual([{ s: [1, 2] }])
    })

    // ---- negative controls: the emulator is strict, so the dialect's casts are what made the above pass ----

    test('a statement that would end withTenant’s transaction from inside it is refused, and the tenant holds', async () => {
        // A leading `;` once hid COMMIT from the guard, and a second statement after a `;` was never looked
        // at: either ran COMMIT, and what followed ran as the secret's user with no tenant while the dialect
        // still took it for the tenant's transaction.
        const [tenant] = await db()
            .insertInto('tenants')
            .values({ slug: `multi-${Date.now()}`, name: 'multistatement' })
            .returning('id')
            .execute()
        const after = await dataApi.withTenant(tenant!.id, async (trx) => {
            for (const statement of [';commit', 'select 1; commit', 'select 1 ; ; commit -- trailing']) {
                await expect(sql.raw(statement).execute(trx), statement).rejects.toBeInstanceOf(RdsDataUnsupportedError)
            }
            const seen = await sql<{ role: string; tenant: string }>`
                select current_user as role, current_setting('app.current_tenant', true) as tenant`.execute(trx)
            return seen.rows[0]
        })
        expect(after).toEqual({ role: 'app_user', tenant: tenant!.id })
        // One statement with a trailing `;` (and a comment after it) is still one statement.
        const one = await sql<{ n: number }>`select 1 as n; -- done`.execute(db())
        expect(one.rows).toEqual([{ n: 1 }])
    })

    test('a colon inside an E-string or a nested comment is not a parameter, as on pg', async () => {
        const text = String.raw`select E'it\'s :not_a_parameter' as a /* outer /* inner :nor_this */ :nor_that */`
        for (const [label, port] of [
            ['pg', viaPg],
            ['data-api', dataApi],
        ] as const) {
            const result = await sql.raw<{ a: string }>(text).execute(port.getDb())
            expect(result.rows, label).toEqual([{ a: "it's :not_a_parameter" }])
        }
    })

    // safeinsights/sssb#201. The live observation (2026-11-24): an app's query with `ESCAPE '\'` ran on the emulator, and the
    // Data API answered `syntax error at or near ":"`. Postgres reads `'\'` as a complete literal; the Data API's own
    // scanner, which finds the `:name` parameters before Postgres sees the statement, evidently does not, so a parameter
    // after it reaches Postgres as a bare `:kp1`. The emulator finds parameters the same way (`toPositional`), so the same
    // statement fails here with the same error. What the one observation proves and what is inferred: docs/runbooks/data-api.md, step 2.
    describe('a plain string literal ending in a backslash, whose closing quote the Data API does not see (#201)', () => {
        const execute = (statement: string, parameters: { name: string; value: { longValue: number } }[] = []) =>
            emulator.send(
                new ExecuteStatementCommand({
                    resourceArn: RESOURCE_ARN,
                    secretArn: SECRET_ARN,
                    database: DATABASE,
                    sql: statement,
                    parameters,
                }),
            ) as Promise<{ records?: { longValue?: number }[][] }>
        const p = [{ name: 'p', value: { longValue: 1 } }]

        test('the dialect fails with the syntax error the real service gave, where the pg transport runs the same statement', async () => {
            // a template literal reads `\'` as a quote, so the backslash literal goes in raw
            const escape = sql.raw(String.raw`'\'`)
            const run = (port: DbPort) =>
                sql<{ n: number }>`select 1 as n where 'a' like 'a' escape ${escape} and ${1}::int = 1`.execute(
                    port.getDb(),
                )
            expect((await run(viaPg)).rows).toEqual([{ n: 1 }])
            const error = await run(dataApi).then(
                () => null,
                (e: unknown) => e as Error,
            )
            expect(error).toBeInstanceOf(RdsDataDatabaseError)
            expect(error?.message).toMatch(/syntax error at or near ":"/)
        })

        test('the emulator refuses it as the Data API does: a :name after the literal is not read as a parameter', async () => {
            await expect(execute(String.raw`select 1 where length('\') > 0 and :p = 1`, p)).rejects.toMatchObject({
                name: 'DatabaseErrorException',
                message: expect.stringMatching(/syntax error at or near ":"/) as unknown,
            })
        })

        test('what that observation does not cover is not refused: nothing after the literal, a parameter before it, a spelling both scanners read alike', async () => {
            const one = { records: [[{ longValue: 1 }]] }
            expect(await execute(String.raw`select 1 where length('\') > 0`)).toMatchObject(one)
            expect(await execute(String.raw`select :p where length('\') > 0`, p)).toMatchObject(one)
            for (const form of [String.raw`'\\'`, String.raw`E'\\'`, 'chr(92)']) {
                expect(await execute(`select 1 where length(${form}) > 0 and :p = 1`, p), form).toMatchObject(one)
            }
        })
    })

    test('control: the emulator refuses more than one statement in a call, before running any of it', async () => {
        const slug = `multi-control-${Date.now()}`
        await expect(
            emulator.send(
                new ExecuteStatementCommand({
                    resourceArn: RESOURCE_ARN,
                    secretArn: SECRET_ARN,
                    database: DATABASE,
                    sql: `insert into tenants (slug, name) values ('${slug}', 'first'); select 1`,
                }),
            ),
        ).rejects.toMatchObject({ name: 'ValidationException' })
        const rows = await db().selectFrom('tenants').select('id').where('slug', '=', slug).execute()
        expect(rows).toEqual([])
    })

    test('control: the emulator rejects an untyped string compared with a uuid, as Aurora does', async () => {
        await expect(
            emulator.send(
                new ExecuteStatementCommand({
                    resourceArn: RESOURCE_ARN,
                    secretArn: SECRET_ARN,
                    database: DATABASE,
                    sql: 'select id from tenants where id = :id',
                    parameters: [{ name: 'id', value: { stringValue: '6f1f4f6e-6b1a-4c1e-9d4b-3a1f2c3d4e5f' } }],
                }),
            ),
        ).rejects.toThrow(/uuid = character varying/)
    })

    test('control: the emulator refuses array parameters, as the Data API does', async () => {
        await expect(
            emulator.send(
                new ExecuteStatementCommand({
                    resourceArn: RESOURCE_ARN,
                    secretArn: SECRET_ARN,
                    database: DATABASE,
                    sql: 'select 1 where 1 = any(:xs)',
                    parameters: [{ name: 'xs', value: { arrayValue: { longValues: [1] } } }],
                }),
            ),
        ).rejects.toThrow(/Array parameters are not supported/)
    })

    test('control: the emulator resets every connection, so session state does not survive between calls', async () => {
        const call = (statement: string) =>
            emulator.send(
                new ExecuteStatementCommand({
                    resourceArn: RESOURCE_ARN,
                    secretArn: SECRET_ARN,
                    database: DATABASE,
                    sql: statement,
                    includeResultMetadata: true,
                }),
            ) as Promise<{ records?: { stringValue?: string; isNull?: boolean }[][] }>
        await call("select set_config('sssb.probe', 'leaked', false)")
        const after = await call("select current_setting('sssb.probe', true) as probe")
        const field = after.records![0]![0]!
        expect(field.isNull === true || field.stringValue === '').toBe(true)
    })

    test('control: the emulator returns database errors without a SQLSTATE, the worst case reported', async () => {
        const error = await emulator
            .send(
                new ExecuteStatementCommand({
                    resourceArn: RESOURCE_ARN,
                    secretArn: SECRET_ARN,
                    database: DATABASE,
                    sql: 'insert into tenants (slug, name) select slug, name from tenants limit 1',
                }),
            )
            .then(
                () => null,
                (e: unknown) => e as Error & { code?: string },
            )
        expect(error?.name).toBe('DatabaseErrorException')
        expect(error?.message).not.toMatch(/SQLState/)
        expect(error?.code).toBeUndefined()
    })
})
