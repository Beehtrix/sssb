import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { runLoginSweep } from '../server-lib/login-sweep'
import { family } from './family'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'

/**
 * The login sweep (migration 0045, safeinsights/sssb#1003), on every engine and pass the proof suite runs on: pglite,
 * `pg` and the Data API, as a superuser and as a non-superuser owner.
 *
 * - `sssb_sweep_logins` is `SECURITY DEFINER` with its `search_path` pinned; PUBLIC holds no EXECUTE on it, and neither
 *   does `app_user`, so a request transaction's call is refused, and one that was granted EXECUTE is refused anyway.
 * - Over the connection the server runs as (the owner, in the owner pass), it deletes in the tenant named alone: a code
 *   and a device request (decided or not) that expired more than fifteen minutes ago, and a rate window that began more
 *   than fifteen minutes ago; one that expired within the grace, a live one, a recent window, and the other tenant's
 *   rows, as dead, stay. It counts what it deleted by table, the longest dead first, at most the limit of each.
 * - It refuses no tenant and a limit outside 1 to 10,000.
 * - The tick's run (`runLoginSweep`) sweeps every tenant.
 *
 * That it never waits on an erasure holding a row (`SKIP LOCKED`) takes two transactions at once, which pglite cannot
 * hold: it is proved on real Postgres (../adapters/real/db.contract.test.ts). Its rows name people this proof alone
 * writes, removed whether or not it passed.
 */
export const loginSweepProofs: RlsProofSuite = async (context) => {
    const { db, appDb, expect, alphaTenantId } = context
    const SIGNATURE = 'public.sssb_sweep_logins(integer)'

    // ---- the function, as the catalog has it ----
    const catalog = await sql<{ definer: boolean; config: string[] | null; public_exec: boolean; app_exec: boolean }>`
        SELECT p.prosecdef AS definer, p.proconfig AS config,
               EXISTS (SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) e
                       WHERE e.privilege_type = 'EXECUTE' AND e.grantee = 0) AS public_exec,
               has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_exec
        FROM pg_proc p WHERE p.oid = ${SIGNATURE}::regprocedure
    `.execute(db)
    const fn = catalog.rows[0]
    expect(fn?.definer).toBe(true)
    // Exactly the pin, and no other setting: a `public` in it would let an object there shadow a name in a later body.
    expect(JSON.stringify(fn?.config)).toBe(JSON.stringify(['search_path=pg_catalog, pg_temp']))
    expect(fn?.public_exec).toBe(false)
    expect(fn?.app_exec).toBe(false)

    // ---- a request transaction cannot call it ----
    const refused = await runWithTenant(appDb, alphaTenantId, async (trx) => {
        await sql`SELECT public.sssb_sweep_logins(10)`.execute(trx)
        return 'ran'
    }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    expect(/permission denied for function sssb_sweep_logins/i.test(refused)).toBe(true)

    // ---- and could not, were it granted one: the function refuses a session that has switched role ----
    // Granted inside a transaction that always rolls back, so nothing of it stays.
    const guarded = await db
        .transaction()
        .execute(async (trx) => {
            await sql`GRANT EXECUTE ON FUNCTION public.sssb_sweep_logins(integer) TO app_user`.execute(trx)
            await sql`SELECT set_config('role', 'app_user', true), set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(
                trx,
            )
            await sql`SELECT public.sssb_sweep_logins(10)`.execute(trx)
            // Rolled back either way, so a guard that let the call through leaves no grant behind.
            throw new Error('the call ran')
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    expect(/never one that has switched role/.test(guarded)).toBe(true)
    const after = await sql<{ app_exec: boolean }>`
        SELECT has_function_privilege('app_user', ${SIGNATURE}::regprocedure, 'EXECUTE') AS app_exec
    `.execute(db)
    expect(after.rows[0]?.app_exec).toBe(false)

    const person = `proof-sweep-${Date.now()}-${randomUUID().slice(0, 8)}`
    try {
        await sweepProofs(context, person)
    } finally {
        for (const table of ['cli_login_codes', 'device_logins'] as const) {
            await db.deleteFrom(table).where('label', 'like', `${person}%`).execute()
        }
        await db.deleteFrom('device_login_rates').where('bucket', 'in', rateBuckets(person)).execute()
    }
}

const MINUTE_MS = 60_000

/** SHA-256 hex of `text`, the shape every hash column takes. */
function hashOf(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

/** The rate buckets this proof writes: two per tenant it seeds. */
function rateBuckets(person: string): string[] {
    return ['alpha-old', 'alpha-recent', 'demo-old', 'demo-recent'].map((name) => `poll:${hashOf(`${person}-${name}`)}`)
}

/** The sweep's behaviour, over rows whose labels start with `person` (the caller removes them). */
async function sweepProofs(context: RlsProofContext, person: string): Promise<void> {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context
    const now = Date.now()
    const at = (minutes: number) => new Date(now + minutes * MINUTE_MS)
    // A code, as an approval stores it, that expired `expiredMinutesAgo` minutes ago (negative: still live).
    const code = (tenantId: string, orgId: string, name: string, expiredMinutesAgo: number) => ({
        tenant_id: tenantId,
        org_id: orgId,
        user_id: person,
        code_hash: hashOf(`${person}-${name}`),
        code_challenge: 'S'.repeat(43),
        redirect_uri: 'http://127.0.0.1:53682/callback',
        label: `${person}-${name}`,
        expires_in_days: null,
        created_at: at(-expiredMinutesAgo - 5),
        expires_at: at(-expiredMinutesAgo),
    })
    // A device request that expired `expiredMinutesAgo` minutes ago, approved by the person when `approved`.
    const request = (tenantId: string, orgId: string, name: string, expiredMinutesAgo: number, approved: boolean) => ({
        tenant_id: tenantId,
        device_code_hash: hashOf(`${person}-${name}-device`),
        user_code_hash: hashOf(`${person}-${name}-user`),
        label: `${person}-${name}`,
        network_key: null,
        interval_seconds: 5,
        created_at: at(-expiredMinutesAgo - 10),
        expires_at: at(-expiredMinutesAgo),
        ...(approved && {
            approved_at: at(-expiredMinutesAgo - 5),
            org_id: orgId,
            user_id: person,
            token_label: 'cli',
        }),
    })
    const [alphaOld, alphaRecent, demoOld, demoRecent] = rateBuckets(person)
    const minuteOf = (minutesAgo: number) =>
        new Date(Math.floor((now - minutesAgo * MINUTE_MS) / MINUTE_MS) * MINUTE_MS)

    await db
        .insertInto('cli_login_codes')
        .values([
            code(alphaTenantId, alphaOrgId, 'code-dead-60', 60),
            code(alphaTenantId, alphaOrgId, 'code-dead-30', 30),
            code(alphaTenantId, alphaOrgId, 'code-in-grace', 5),
            code(alphaTenantId, alphaOrgId, 'code-live', -4),
            code(demoTenantId, demoOrgId, 'code-demo-dead', 60),
        ])
        .execute()
    await db
        .insertInto('device_logins')
        .values([
            request(alphaTenantId, alphaOrgId, 'device-dead', 60, false),
            request(alphaTenantId, alphaOrgId, 'device-dead-approved', 40, true),
            request(alphaTenantId, alphaOrgId, 'device-in-grace', 5, true),
            request(alphaTenantId, alphaOrgId, 'device-live', -5, false),
            request(demoTenantId, demoOrgId, 'device-demo-dead', 60, false),
        ])
        .execute()
    await db
        .insertInto('device_login_rates')
        .values([
            { tenant_id: alphaTenantId, bucket: alphaOld!, window_start: minuteOf(60), hits: 3 },
            { tenant_id: alphaTenantId, bucket: alphaRecent!, window_start: minuteOf(0), hits: 1 },
            { tenant_id: demoTenantId, bucket: demoOld!, window_start: minuteOf(60), hits: 3 },
            { tenant_id: demoTenantId, bucket: demoRecent!, window_start: minuteOf(0), hits: 1 },
        ])
        .execute()

    const labels = async (table: 'cli_login_codes' | 'device_logins', tenantId: string) =>
        (
            await db
                .selectFrom(table)
                .select('label')
                .where('tenant_id', '=', tenantId)
                .where('label', 'like', `${person}%`)
                .orderBy('label')
                .execute()
        )
            .map((row) => row.label.slice(person.length + 1))
            .join(',')
    const buckets = async (tenantId: string) =>
        (
            await db
                .selectFrom('device_login_rates')
                .select('bucket')
                .where('tenant_id', '=', tenantId)
                .where('bucket', 'in', rateBuckets(person))
                .execute()
        )
            .map((row) => row.bucket)
            .sort()
            .join(',')

    // ---- a bounded call: the longest dead first, at most the limit of each table, in the tenant named ----
    const first = await family.sweepLogins(appDb, alphaTenantId, 1)
    expect(first.cliLoginCodes).toBe(1)
    expect(first.deviceLogins).toBe(1)
    expect(first.deviceLoginRates).toBe(1)
    expect(await labels('cli_login_codes', alphaTenantId)).toBe('code-dead-30,code-in-grace,code-live')
    expect(await labels('device_logins', alphaTenantId)).toBe('device-dead-approved,device-in-grace,device-live')
    expect(await buckets(alphaTenantId)).toBe(alphaRecent)

    // ---- the next call takes the rest that is past its grace, decided or not, and leaves what is not ----
    const second = await family.sweepLogins(appDb, alphaTenantId, 100)
    expect(second.cliLoginCodes).toBe(1)
    expect(second.deviceLogins).toBe(1)
    expect(second.deviceLoginRates).toBe(0)
    expect(await labels('cli_login_codes', alphaTenantId)).toBe('code-in-grace,code-live')
    expect(await labels('device_logins', alphaTenantId)).toBe('device-in-grace,device-live')
    const third = await family.sweepLogins(appDb, alphaTenantId, 100)
    expect(JSON.stringify(third)).toBe(JSON.stringify({ cliLoginCodes: 0, deviceLogins: 0, deviceLoginRates: 0 }))

    // ---- the other tenant's rows, as dead, are untouched ----
    expect(await labels('cli_login_codes', demoTenantId)).toBe('code-demo-dead')
    expect(await labels('device_logins', demoTenantId)).toBe('device-demo-dead')
    expect(await buckets(demoTenantId)).toBe([demoOld, demoRecent].sort().join(','))

    // ---- its refusals: a bound per call, and a tenant ----
    for (const [statement, pattern] of [
        [sql`SELECT public.sssb_sweep_logins(0)`, /limit must be between 1 and 10000/],
        [sql`SELECT public.sssb_sweep_logins(10001)`, /limit must be between 1 and 10000/],
        [sql`SELECT public.sssb_sweep_logins(NULL)`, /limit must be between 1 and 10000/],
    ] as const) {
        const outcome = await appDb
            .transaction()
            .execute(async (trx) => {
                await sql`SELECT set_config('app.current_tenant', ${demoTenantId}, true)`.execute(trx)
                await statement.execute(trx)
                return 'ran'
            })
            .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
        expect(pattern.test(outcome)).toBe(true)
    }
    const noTenant = await appDb
        .transaction()
        .execute(async (trx) => {
            await sql`SELECT set_config('app.current_tenant', '', true)`.execute(trx)
            await sql`SELECT public.sssb_sweep_logins(10)`.execute(trx)
            return 'ran'
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    expect(/no tenant is set/.test(noTenant)).toBe(true)

    // ---- the tick's run: every tenant, the demo tenant's dead rows among them ----
    // A live database's other tenants may have dead rows of their own, so the counts are at least this proof's.
    const port = { ...dbPort, getDb: () => appDb }
    const run = await runLoginSweep(port, { batch: 100 })
    expect(run.tenantsFailed).toBe(0)
    expect(run.deleted.cliLoginCodes >= 1).toBe(true)
    expect(run.deleted.deviceLogins >= 1).toBe(true)
    expect(run.deleted.deviceLoginRates >= 1).toBe(true)
    expect(await labels('cli_login_codes', demoTenantId)).toBe('')
    expect(await labels('device_logins', demoTenantId)).toBe('')
    expect(await buckets(demoTenantId)).toBe(demoRecent)
    expect(await labels('cli_login_codes', alphaTenantId)).toBe('code-in-grace,code-live')
}
