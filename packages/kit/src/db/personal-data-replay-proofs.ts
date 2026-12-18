import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import {
    addReplayTargets,
    advanceReplayScan,
    clearReplayProgress,
    dropReplayTargets,
    readReplayProgress,
} from './personal-data-replay'
import type { RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'

/**
 * The replay's progress across ticks (migration 0034, safeinsights/sssb#401), on both drivers and in the owner pass:
 * - read isolation both ways for `personal_data_replay_scans` and `personal_data_replay_targets`, through unfiltered
 *   selects under the tenant policy, and none at all with no tenant set;
 * - a row carrying the other tenant's id is refused on INSERT, in either table;
 * - the replay's own functions, which take the port, run as `app_user`: adding targets (a new one resets the scan, one
 *   already there adds nothing), advancing the scan with its row locked, dropping targets (the scan goes with the last),
 *   and clearing a tenant's progress (its targets go with its scan, by the cascade), each leaving the other tenant's
 *   progress as it was.
 */
export const personalDataReplayProofs: RlsProofSuite = async (context) => {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId } = context
    // Whatever an earlier pass left: each tenant holds one scan at most.
    await db.deleteFrom('personal_data_replay_scans').where('tenant_id', 'in', [alphaTenantId, demoTenantId]).execute()
    const entry = (tenantId: string, requestId: string) => ({ version: 1, tenantId, requestId, user: 'a'.repeat(64) })
    const alphaRequest = randomUUID()
    const demoRequest = randomUUID()
    expect(
        await addReplayTargets(dbPort, alphaTenantId, 'plan-a', [
            { requestId: alphaRequest, entry: entry(alphaTenantId, alphaRequest) },
        ]),
    ).toBe(1)
    expect(
        await addReplayTargets(dbPort, demoTenantId, 'plan-d', [
            { requestId: demoRequest, entry: entry(demoTenantId, demoRequest) },
        ]),
    ).toBe(1)

    // read isolation, both directions, via UNFILTERED selects under RLS
    for (const [tenantId, other] of [
        [alphaTenantId, demoTenantId],
        [demoTenantId, alphaTenantId],
    ] as const) {
        const scans = await runWithTenant(appDb, tenantId, (trx) =>
            trx.selectFrom('personal_data_replay_scans').selectAll().execute(),
        )
        expect(scans.length).toBe(1)
        expect(scans.filter((row) => row.tenant_id === other).length).toBe(0)
        const targets = await runWithTenant(appDb, tenantId, (trx) =>
            trx.selectFrom('personal_data_replay_targets').selectAll().execute(),
        )
        expect(targets.length).toBe(1)
        expect(targets.filter((row) => row.tenant_id === other).length).toBe(0)
    }
    // With no tenant set, app_user sees nothing at all (NULLIF in the policy: zero rows, never a cast error).
    const unscoped = await appDb.transaction().execute(async (trx) => {
        await sql`SELECT set_config('role', 'app_user', true)`.execute(trx)
        return [
            ...(await trx.selectFrom('personal_data_replay_scans').select('id').execute()),
            ...(await trx.selectFrom('personal_data_replay_targets').select('id').execute()),
        ]
    })
    expect(unscoped.length).toBe(0)

    // write isolation: an INSERT carrying the other tenant's id is refused by WITH CHECK, in either table (the other
    // tenant's scan exists, so the target's foreign key holds and the refusal is the policy's)
    const smuggledScan = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_data_replay_scans')
                .values({ tenant_id: demoTenantId, plan: 'smuggled' })
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggledScan)).toBe(true)
    const smuggledTarget = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_data_replay_targets')
                .values({ tenant_id: demoTenantId, request_id: randomUUID(), entry: JSON.stringify({}) })
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggledTarget)).toBe(true)

    // A target already there adds nothing; a new one resets the scan to its start.
    await advanceReplayScan(dbPort, alphaTenantId, async (_trx, scan) => ({
        ...scan,
        readIndex: 3,
        afterSealed: 'v1.sealed',
        done: true,
        found: new Map([[alphaRequest, 'v1.found']]),
    }))
    expect(
        await addReplayTargets(dbPort, alphaTenantId, 'plan-a', [
            { requestId: alphaRequest, entry: entry(alphaTenantId, alphaRequest) },
        ]),
    ).toBe(0)
    let alpha = await readReplayProgress(dbPort, alphaTenantId)
    expect(JSON.stringify([alpha.scan?.readIndex, alpha.scan?.done, alpha.targets[0]?.foundSealed])).toBe(
        JSON.stringify([3, true, 'v1.found']),
    )
    const second = randomUUID()
    expect(
        await addReplayTargets(dbPort, alphaTenantId, 'plan-a', [
            { requestId: second, entry: entry(alphaTenantId, second) },
        ]),
    ).toBe(1)
    alpha = await readReplayProgress(dbPort, alphaTenantId)
    expect(JSON.stringify([alpha.scan?.readIndex, alpha.scan?.afterSealed, alpha.scan?.done])).toBe(
        JSON.stringify([0, null, false]),
    )
    // What was matched for the first target stays.
    expect(alpha.targets.find((target) => target.requestId === alphaRequest)?.foundSealed).toBe('v1.found')

    // Dropping targets: the scan stays while one is left, and goes with the last; the other tenant's is untouched.
    await dropReplayTargets(dbPort, alphaTenantId, [alphaRequest])
    alpha = await readReplayProgress(dbPort, alphaTenantId)
    expect(alpha.targets.length).toBe(1)
    expect(alpha.scan !== null).toBe(true)
    await dropReplayTargets(dbPort, alphaTenantId, [second])
    alpha = await readReplayProgress(dbPort, alphaTenantId)
    expect(alpha.scan).toBe(null)
    expect(alpha.targets.length).toBe(0)
    expect((await readReplayProgress(dbPort, demoTenantId)).targets.length).toBe(1)

    // Clearing a tenant's progress deletes its targets with its scan (the cascade), and nothing of the other's.
    await addReplayTargets(dbPort, alphaTenantId, 'plan-a', [
        { requestId: alphaRequest, entry: entry(alphaTenantId, alphaRequest) },
    ])
    await clearReplayProgress(dbPort, alphaTenantId)
    const cleared = await db
        .selectFrom('personal_data_replay_targets')
        .select('request_id')
        .where('tenant_id', '=', alphaTenantId)
        .execute()
    expect(cleared.length).toBe(0)
    expect((await readReplayProgress(dbPort, demoTenantId)).scan?.plan).toBe('plan-d')

    await db.deleteFrom('personal_data_replay_scans').where('tenant_id', 'in', [alphaTenantId, demoTenantId]).execute()
}

async function thrown(fn: () => Promise<unknown>): Promise<string> {
    try {
        await fn()
    } catch (error) {
        return error instanceof Error ? error.message : String(error)
    }
    return 'no error'
}
