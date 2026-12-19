import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { AUDIT_RETENTION_ACTOR, runAuditRetention } from '../server-lib/audit-retention'
import { family } from './family'
import { OPEN_PERSONAL_DATA_REQUEST_STATES } from './personal-data'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'

/**
 * Audit retention's purge (migration 0038, safeinsights/sssb#982), on every engine and pass the proof suite runs on:
 * pglite, `pg` and the Data API, as a superuser and as a non-superuser owner.
 *
 * - `sssb_purge_audit_events` is `SECURITY DEFINER` with its `search_path` pinned; PUBLIC holds no EXECUTE on it, and
 *   neither does `app_user`, so a request transaction's call is refused: no route can purge the trail.
 * - Over the connection the server runs as (the owner, in the owner pass), it deletes only the tenant the transaction
 *   names, only rows before the cut-off, the oldest first, at most the limit, and says how many in each org; another
 *   tenant's rows, as old, stay. That holds where the caller is a superuser, whom the policy does not hold, too.
 * - A personal-data request's own events stay while it is open or has a run due, and go once it has nothing left to
 *   run; `audit.purged` rows are counted apart from the others.
 * - It refuses no tenant, no cut-off, and a limit outside 1 to 10,000.
 * - The tick's run (`runAuditRetention`) records an `audit.purged` row, with its count and period, in the org it purged.
 *
 * Its rows are dated in the year 2000, which nothing else writes, and its cut-offs fall in it, in two tenants the runner
 * creates for each run, so a contract run over a live database touches nothing of the database's own; the superuser
 * removes what the run wrote, whether or not it passed.
 */
export const auditRetentionProofs: RlsProofSuite = async (context) => {
    const { db, appDb, expect, alphaTenantId, demoTenantId } = context
    const SIGNATURE = 'public.sssb_purge_audit_events(timestamp with time zone, integer)'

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
        await sql`SELECT public.sssb_purge_audit_events(now(), 10)`.execute(trx)
        return 'ran'
    }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    expect(/permission denied for function sssb_purge_audit_events/i.test(refused)).toBe(true)

    // ---- and could not, were it granted one: the function refuses a session that has switched role ----
    // Granted inside a transaction that always rolls back, so nothing of it stays.
    const guarded = await db
        .transaction()
        .execute(async (trx) => {
            await sql`GRANT EXECUTE ON FUNCTION public.sssb_purge_audit_events(timestamptz, integer) TO app_user`.execute(
                trx,
            )
            await sql`SELECT set_config('role', 'app_user', true), set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(
                trx,
            )
            await sql`SELECT public.sssb_purge_audit_events(now(), 10)`.execute(trx)
            // Rolled back either way, so a guard that let the call through leaves no grant behind.
            throw new Error('the call ran')
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    expect(/never one that has switched role/.test(guarded)).toBe(true)
    const after = await sql<{ app_exec: boolean }>`
        SELECT has_function_privilege('app_user', ${SIGNATURE}::regprocedure, 'EXECUTE') AS app_exec
    `.execute(db)
    expect(after.rows[0]?.app_exec).toBe(false)

    // Whatever fails, the rows and requests it wrote go, so a later run on the same database starts clean.
    const requestIds: string[] = []
    try {
        await purgeProofs(context, requestIds)
    } finally {
        await db
            .deleteFrom('audit_events')
            .where('tenant_id', 'in', [alphaTenantId, demoTenantId])
            .where((eb) =>
                eb.or([eb('actor_user_id', '=', PROOF_ACTOR), eb('actor_user_id', '=', AUDIT_RETENTION_ACTOR)]),
            )
            .execute()
        if (requestIds.length > 0) await db.deleteFrom('personal_data_requests').where('id', 'in', requestIds).execute()
    }
}

/** The rows this proof writes name this actor, which nothing else writes. */
const PROOF_ACTOR = 'proof-retention'

/** The purge's behaviour; every request it opens is pushed onto `requestIds` for the caller to remove. */
async function purgeProofs(context: RlsProofContext, requestIds: string[]): Promise<void> {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context
    // ---- seed: four old rows in each tenant, a day apart, and one recent row in each ----
    const day = (n: number) => new Date(Date.UTC(2000, 0, 1 + n)).toISOString()
    const seeded = (tenant: string, org: string, n: number) => ({
        tenant_id: tenant,
        org_id: org,
        actor_user_id: PROOF_ACTOR,
        action: 'membership.invited',
        subject_type: 'Membership',
        subject_id: `retention-${n}`,
        at: day(n),
    })
    await db
        .insertInto('audit_events')
        .values([
            ...[0, 1, 2, 3].map((n) => seeded(alphaTenantId, alphaOrgId, n)),
            ...[0, 1, 2, 3].map((n) => seeded(demoTenantId, demoOrgId, n)),
            seeded(alphaTenantId, alphaOrgId, 300),
            seeded(demoTenantId, demoOrgId, 300),
        ])
        .execute()
    const left = async (tenant: string) =>
        (
            await db
                .selectFrom('audit_events')
                .select('subject_id')
                .where('tenant_id', '=', tenant)
                .where('actor_user_id', '=', PROOF_ACTOR)
                .orderBy('at')
                .execute()
        ).map((row) => row.subject_id)

    // ---- the owner's purge: the tenant named, before the cut-off, oldest first, at most the limit ----
    const cutoff = new Date(day(10))
    const noted: Array<[string, unknown]> = []
    const first = await family.purgeAuditEvents(appDb, alphaTenantId, { cutoff, limit: 3 }, async (_trx, byOrg) => {
        noted.push(...byOrg)
    })
    expect(JSON.stringify([...first])).toBe(JSON.stringify([[alphaOrgId, { deleted: 3, others: 3 }]]))
    expect(JSON.stringify(noted)).toBe(JSON.stringify([[alphaOrgId, { deleted: 3, others: 3 }]]))
    expect((await left(alphaTenantId)).join(',')).toBe('retention-3,retention-300')
    // The other tenant, as old, is untouched.
    expect((await left(demoTenantId)).join(',')).toBe('retention-0,retention-1,retention-2,retention-3,retention-300')
    // The next call goes on, and stops at the cut-off.
    const second = await family.purgeAuditEvents(appDb, alphaTenantId, { cutoff, limit: 3 }, async () => {})
    expect(JSON.stringify([...second])).toBe(JSON.stringify([[alphaOrgId, { deleted: 1, others: 1 }]]))
    const third = await family.purgeAuditEvents(appDb, alphaTenantId, { cutoff, limit: 3 }, async () => {})
    expect(third.size).toBe(0)
    expect((await left(alphaTenantId)).join(',')).toBe('retention-300')

    // ---- a personal-data request's own events stay while it is open or has a run due ----
    // The service reads them as its state (a hold announced, a start recorded): an open erasure, and an export whose
    // copy waits to expire, keep theirs; a finished erasure with nothing due loses its own. An old `audit.purged` row
    // goes too, counted apart from the others, so the purge records nothing for a batch that held only its own rows.
    // One request in each open state (each its own person: the open index admits one per person and kind), an export
    // finished but with its expiry due, and an erasure in each finished state.
    const subject = `proof-retention-${randomUUID()}`
    const requests = [
        ...OPEN_PERSONAL_DATA_REQUEST_STATES.map((state) => ({ state, kind: 'erase', due: null, kept: true })),
        { state: 'done', kind: 'export', due: day(400), kept: true },
        ...(['done', 'cancelled', 'expired'] as const).map((state) => ({
            state,
            kind: 'erase',
            due: null,
            kept: false,
        })),
    ] as const
    const opened = await db
        .insertInto('personal_data_requests')
        .values(
            requests.map((request, n) => ({
                tenant_id: alphaTenantId,
                kind: request.kind,
                state: request.state,
                subject_user_id: `${subject}-${n}`,
                requested_by: `${subject}-${n}`,
                next_run_at: request.due,
            })),
        )
        .returning('id')
        .execute()
    requestIds.push(...opened.map((row) => row.id))
    const ids = opened.map((row) => row.id)
    await db
        .insertInto('audit_events')
        .values([
            ...ids.map((id) => ({
                tenant_id: alphaTenantId,
                org_id: alphaOrgId,
                actor_user_id: PROOF_ACTOR,
                action: 'personal-data.erasure-held',
                subject_type: 'PersonalDataRequest',
                subject_id: id,
                at: day(2),
            })),
            {
                tenant_id: alphaTenantId,
                org_id: alphaOrgId,
                actor_user_id: AUDIT_RETENTION_ACTOR,
                action: 'audit.purged',
                subject_type: 'AuditEvent',
                at: day(2),
            },
        ])
        .execute()
    const finishedCount = requests.filter((request) => !request.kept).length
    const kept = await family.purgeAuditEvents(appDb, alphaTenantId, { cutoff, limit: 100 }, async () => {})
    expect(JSON.stringify([...kept])).toBe(
        JSON.stringify([[alphaOrgId, { deleted: finishedCount + 1, others: finishedCount }]]),
    )
    const requestRows = await db
        .selectFrom('audit_events')
        .select('subject_id')
        .where('tenant_id', '=', alphaTenantId)
        .where('subject_type', '=', 'PersonalDataRequest')
        .where('subject_id', 'in', ids)
        .execute()
    expect(
        requestRows
            .map((row) => row.subject_id)
            .sort()
            .join(','),
    ).toBe(
        ids
            .filter((_, n) => requests[n]!.kept)
            .sort()
            .join(','),
    )

    // ---- its refusals: a bound per call, and a tenant ----
    for (const [statement, pattern] of [
        [sql`SELECT public.sssb_purge_audit_events(${day(10)}::timestamptz, 0)`, /limit between 1 and 10000/],
        [sql`SELECT public.sssb_purge_audit_events(${day(10)}::timestamptz, 10001)`, /limit between 1 and 10000/],
        [sql`SELECT public.sssb_purge_audit_events(NULL, 10)`, /cut-off must be set/],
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
            await sql`SELECT public.sssb_purge_audit_events(${day(10)}::timestamptz, 10)`.execute(trx)
            return 'ran'
        })
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    expect(/no tenant is set/.test(noTenant)).toBe(true)

    // ---- the tick's run: every tenant, an audit row per org it purged, in the purge's transaction ----
    // "Now" is 20 days into 2000 and the period 15 days, so the cut-off is the 6th of January: the demo tenant's four
    // old rows go, its recent one stays. Any other tenant of a live database has no row from before it.
    const port = { ...dbPort, getDb: () => appDb }
    const run = await runAuditRetention(port, { retentionDays: 15, now: new Date(day(20)), batch: 10, minDays: 1 })
    expect(run?.deleted).toBe(4)
    expect(run?.tenantsPurged).toBe(1)
    expect(run?.tenantsFailed).toBe(0)
    expect((await left(demoTenantId)).join(',')).toBe('retention-300')
    const recorded = await db
        .selectFrom('audit_events')
        .select(['tenant_id', 'org_id', 'subject_type', 'detail'])
        .where('actor_user_id', '=', AUDIT_RETENTION_ACTOR)
        .where('action', '=', 'audit.purged')
        .where('tenant_id', 'in', [alphaTenantId, demoTenantId])
        .where('at', '>', day(365))
        .execute()
    expect(recorded.length).toBe(1)
    expect(recorded[0]?.tenant_id).toBe(demoTenantId)
    expect(recorded[0]?.org_id).toBe(demoOrgId)
    expect(recorded[0]?.subject_type).toBe('AuditEvent')
    const detail = typeof recorded[0]?.detail === 'string' ? JSON.parse(recorded[0].detail) : recorded[0]?.detail
    expect(JSON.stringify(detail)).toBe(JSON.stringify({ deleted: 4, retentionDays: 15 }))
}
