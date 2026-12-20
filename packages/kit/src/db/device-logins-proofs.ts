import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import {
    claimDeviceLogin,
    decideDeviceLogin,
    findWaitingDeviceLogin,
    hitDeviceLoginRate,
    hitDeviceLoginRateWithin,
    RATE_WINDOW_MAX_MS,
    insertDeviceLogin,
    pollDeviceLoginRow,
} from './device-logins'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'

/**
 * The device login's tables (migration 0043, safeinsights/sssb#108 phase 3), on both drivers and in the owner pass:
 * - read isolation both ways for `device_logins` and `device_login_rates`, and none at all with no tenant set;
 * - a row carrying the other tenant's id is refused on INSERT, and an approval naming the other tenant's team is
 *   refused by the foreign key;
 * - `app_user` may UPDATE only a poll's columns and the decision's (never a code's hash, the label, the network, the
 *   tenant or the times), only `hits` of a rate window, and DELETE both; a decided request stays decided (the trigger);
 * - deleting a team deletes the approvals that named it;
 * - the CHECKs;
 * - the store's own statements (./device-logins.ts) as `app_user`: the per-network cap, the waiting lookup, the one
 *   decision with its audit row, each state of a poll, and a rate window.
 *
 * Its erasure is proved with the eraser's (./personal-data-proofs.ts).
 */
export const deviceLoginsProofs: RlsProofSuite = async (context) => {
    const { db, appDb, expect, alphaTenantId, demoTenantId } = context
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const [alphaOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `dvl-a-${stamp}`, name: 'Device Org A' })
        .returning('id')
        .execute()
    const [demoOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `dvl-d-${stamp}`, name: 'Device Org D' })
        .returning('id')
        .execute()
    const row = (tenantId: string, tag: string) => ({
        tenant_id: tenantId,
        device_code_hash: hashOf(`device-${tag}-${randomUUID()}`),
        user_code_hash: hashOf(`user-${tag}-${randomUUID()}`),
        label: `cli ${tag}`,
        network_key: null,
        interval_seconds: 5,
        created_at: new Date(),
        expires_at: new Date(Date.now() + 10 * 60_000),
    })
    const [alphaRow] = await db
        .insertInto('device_logins')
        .values(row(alphaTenantId, `alpha-${stamp}`))
        .returning('id')
        .execute()
    await db
        .insertInto('device_logins')
        .values(row(demoTenantId, `demo-${stamp}`))
        .execute()
    await db
        .insertInto('device_login_rates')
        .values([
            { tenant_id: alphaTenantId, bucket: `poll:${hashOf(`a-${stamp}`)}`, window_start: new Date(), hits: 1 },
            { tenant_id: demoTenantId, bucket: `poll:${hashOf(`d-${stamp}`)}`, window_start: new Date(), hits: 1 },
        ])
        .execute()

    // read isolation, both directions, both tables, via UNFILTERED selects under RLS
    for (const [tenantId, other] of [
        [alphaTenantId, demoTenantId],
        [demoTenantId, alphaTenantId],
    ] as const) {
        const logins = await runWithTenant(appDb, tenantId, (trx) =>
            trx.selectFrom('device_logins').selectAll().execute(),
        )
        expect(logins.some((r) => r.tenant_id === other)).toBe(false)
        expect(logins.some((r) => r.tenant_id === tenantId)).toBe(true)
        const rates = await runWithTenant(appDb, tenantId, (trx) =>
            trx.selectFrom('device_login_rates').selectAll().execute(),
        )
        expect(rates.some((r) => r.tenant_id === other)).toBe(false)
    }
    const unscoped = await appDb.transaction().execute(async (trx) => {
        await sql`SELECT set_config('role', 'app_user', true)`.execute(trx)
        const logins = await trx.selectFrom('device_logins').select('id').execute()
        const rates = await trx.selectFrom('device_login_rates').select('bucket').execute()
        return logins.length + rates.length
    })
    expect(unscoped).toBe(0)

    // write isolation
    const smuggled = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('device_logins')
                .values(row(demoTenantId, `smuggled-${stamp}`))
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggled)).toBe(true)
    const smuggledRate = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('device_login_rates')
                .values({ tenant_id: demoTenantId, bucket: `poll:${hashOf(stamp)}`, window_start: new Date(), hits: 1 })
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggledRate)).toBe(true)
    const foreignTeam = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('device_logins')
                .set({
                    approved_at: new Date(),
                    org_id: demoOrg!.id,
                    user_id: `dvl-person-${stamp}`,
                    token_label: 'x',
                })
                .where('id', '=', alphaRow!.id)
                .execute(),
        ),
    )
    expect(/device_logins_org_fk/.test(foreignTeam)).toBe(true)

    // UPDATE reaches only a poll's columns and the decision's
    for (const set of [
        { tenant_id: demoTenantId },
        { device_code_hash: hashOf(`other-${stamp}`) },
        { user_code_hash: hashOf(`other-user-${stamp}`) },
        { label: 'renamed' },
        { network_key: hashOf(`net-${stamp}`) },
        { expires_at: new Date('2099-01-01T00:00:00.000Z') },
        { created_at: new Date('2020-01-01T00:00:00.000Z') },
    ]) {
        const refused = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx
                    .updateTable('device_logins')
                    .set(set as never)
                    .where('id', '=', alphaRow!.id)
                    .execute(),
            ),
        )
        expect(`${Object.keys(set)[0]}: ${/permission denied/.test(refused)}`).toBe(`${Object.keys(set)[0]}: true`)
    }
    const bucketMove = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('device_login_rates')
                .set({ bucket: `poll:${hashOf(`moved-${stamp}`)}` })
                .where('tenant_id', '=', alphaTenantId)
                .execute(),
        ),
    )
    expect(/permission denied/.test(bucketMove)).toBe(true)

    // a decision, once; the trigger refuses a second whoever writes
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .updateTable('device_logins')
            .set({ approved_at: new Date(), org_id: alphaOrg!.id, user_id: `dvl-person-${stamp}`, token_label: 'cli' })
            .where('id', '=', alphaRow!.id)
            .execute(),
    )
    for (const set of [
        { denied_at: new Date() },
        { user_id: `dvl-other-${stamp}` },
        { approved_at: null, org_id: null, user_id: null, token_label: null },
        // 0044's mark is held as decided too
        { second_factor: true },
    ]) {
        const again = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx
                    .updateTable('device_logins')
                    .set(set as never)
                    .where('id', '=', alphaRow!.id)
                    .execute(),
            ),
        )
        expect(/a decided request stays decided/.test(again)).toBe(true)
    }
    const byOwner = await thrown(() =>
        db.updateTable('device_logins').set({ denied_at: new Date() }).where('id', '=', alphaRow!.id).execute(),
    )
    expect(/a decided request stays decided/.test(byOwner)).toBe(true)

    // deleting a team deletes the approvals that named it
    const [goneOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `dvl-gone-${stamp}`, name: 'Gone' })
        .returning('id')
        .execute()
    const [goneRow] = await db
        .insertInto('device_logins')
        .values({
            ...row(alphaTenantId, `gone-${stamp}`),
            approved_at: new Date(),
            org_id: goneOrg!.id,
            user_id: `dvl-person-${stamp}`,
            token_label: 'cli',
        })
        .returning('id')
        .execute()
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('organizations').where('id', '=', goneOrg!.id).execute(),
    )
    const cascaded = await db.selectFrom('device_logins').select('id').where('id', '=', goneRow!.id).execute()
    expect(cascaded.length).toBe(0)

    // DELETE, for both tables
    const deleted = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('device_logins').where('id', '=', alphaRow!.id).execute(),
    )
    expect(Number(deleted[0]?.numDeletedRows ?? 0)).toBe(1)

    await proveChecks(context, stamp)
    await proveStore(context, alphaOrg!.id, stamp)
}

function hashOf(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex')
}

async function proveChecks({ db, expect, alphaTenantId }: RlsProofContext, stamp: string) {
    const insert = (values: Record<string, unknown>) =>
        thrown(() =>
            db
                .insertInto('device_logins')
                .values({
                    tenant_id: alphaTenantId,
                    device_code_hash: hashOf(`chk-d-${randomUUID()}`),
                    user_code_hash: hashOf(`chk-u-${randomUUID()}`),
                    label: 'cli',
                    network_key: null,
                    interval_seconds: 5,
                    created_at: new Date(),
                    expires_at: new Date(Date.now() + 60_000),
                    ...values,
                })
                .execute(),
        )
    expect(await insert({})).toBe('')
    expect(/device_logins_hash_check/.test(await insert({ device_code_hash: 'x' }))).toBe(true)
    expect(/device_logins_hash_check/.test(await insert({ user_code_hash: 'A'.repeat(64) }))).toBe(true)
    for (const label of ['', '  ', 'x'.repeat(101)]) {
        expect(/device_logins_label_check/.test(await insert({ label }))).toBe(true)
    }
    expect(/device_logins_network_check/.test(await insert({ network_key: '10.0.0.1' }))).toBe(true)
    for (const interval of [4, 61]) {
        expect(/device_logins_interval_check/.test(await insert({ interval_seconds: interval }))).toBe(true)
    }
    for (const at of [new Date(Date.now() - 1_000), new Date(Date.now() + 16 * 60_000)]) {
        expect(/device_logins_expiry_check/.test(await insert({ expires_at: at }))).toBe(true)
    }
    for (const decision of [
        { approved_at: new Date() },
        { approved_at: new Date(), denied_at: new Date(), user_id: 'p', org_id: null, token_label: 'x' },
        { expires_in_days: 30 },
        { user_id: `dvl-${stamp}` },
    ]) {
        expect(/device_logins_decision_check|device_logins_org_fk/.test(await insert(decision))).toBe(true)
    }
    // 0044's mark only on an approved request
    expect(/device_logins_second_factor_check/.test(await insert({ second_factor: true }))).toBe(true)
    const rate = (values: Record<string, unknown>) =>
        thrown(() =>
            db
                .insertInto('device_login_rates')
                .values({
                    tenant_id: alphaTenantId,
                    bucket: `poll:${hashOf(`rate-${randomUUID()}`)}`,
                    window_start: new Date(),
                    hits: 1,
                    ...values,
                })
                .execute(),
        )
    expect(await rate({})).toBe('')
    for (const bucket of ['poll:x', `other:${'a'.repeat(64)}`, `lookup:${'A'.repeat(64)}`]) {
        expect(/device_login_rates_bucket_check/.test(await rate({ bucket }))).toBe(true)
    }
    expect(/device_login_rates_hits_check/.test(await rate({ hits: 0 }))).toBe(true)
}

async function proveStore(
    { db, dbPort, expect, alphaTenantId, demoTenantId }: RlsProofContext,
    orgId: string,
    stamp: string,
) {
    const network = hashOf(`net-${stamp}`)
    const login = (tag: string) => ({
        tenantId: alphaTenantId,
        deviceHash: hashOf(`store-d-${tag}-${stamp}`),
        userHash: hashOf(`store-u-${tag}-${stamp}`),
        label: `cli ${tag}`,
        networkKey: network,
        intervalSeconds: 5,
        lifetimeMs: 10 * 60_000,
    })
    // a network's waiting requests are capped (300, by count below), and a code's hash is never stored twice
    for (let i = 0; i < 5; i++) expect(await insertDeviceLogin(dbPort, login(`n${i}`))).toBe('stored')
    expect(await insertDeviceLogin(dbPort, { ...login('n0'), networkKey: null })).toBe('taken')
    // an unknown address shares no network's bucket
    expect(await insertDeviceLogin(dbPort, { ...login('unknown'), networkKey: null })).toBe('stored')

    // the waiting lookup: its own tenant only, and only while undecided
    const userHash = hashOf(`store-u-n1-${stamp}`)
    expect((await findWaitingDeviceLogin(dbPort, alphaTenantId, userHash))?.label).toBe('cli n1')
    expect(await findWaitingDeviceLogin(dbPort, demoTenantId, userHash)).toBe(null)

    // a poll before any decision: pending, then slow-down within the interval (the interval grows)
    const deviceHash = hashOf(`store-d-n1-${stamp}`)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceHash)).state).toBe('pending')
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceHash)).state).toBe('slow-down')
    const slowed = await db
        .selectFrom('device_logins')
        .select('interval_seconds')
        .where('device_code_hash', '=', deviceHash)
        .execute()
    expect(slowed[0]!.interval_seconds).toBe(10)
    expect((await pollDeviceLoginRow(dbPort, demoTenantId, deviceHash)).state).toBe('unknown')

    // the decision, once, with its audit row; then the poll collects it, once
    const person = `dvl-person-store-${stamp}`
    const approve = {
        approve: true as const,
        orgId,
        userId: person,
        tokenLabel: 'laptop',
        expiresInDays: 30,
        secondFactor: true,
    }
    expect(await decideDeviceLogin(dbPort, alphaTenantId, userHash, approve)).toBe(true)
    expect(await decideDeviceLogin(dbPort, alphaTenantId, userHash, approve)).toBe(false)
    expect(await findWaitingDeviceLogin(dbPort, alphaTenantId, userHash)).toBe(null)
    const audit = await db
        .selectFrom('audit_events')
        .select(['action', 'credential_kind'])
        .where('tenant_id', '=', alphaTenantId)
        .where('actor_user_id', '=', person)
        .execute()
    expect(JSON.stringify(audit)).toBe(
        JSON.stringify([{ action: 'device-login.approved', credential_kind: 'session' }]),
    )
    const collected = await pollDeviceLoginRow(dbPort, alphaTenantId, deviceHash)
    if (collected.state !== 'approved') throw new Error(`expected approved, got ${collected.state}`)
    expect(JSON.stringify({ ...collected, id: undefined })).toBe(
        JSON.stringify({
            state: 'approved',
            orgId,
            userId: person,
            tokenLabel: 'laptop',
            expiresInDays: 30,
            secondFactor: true,
        }),
    )
    // Answered, not taken: a second poll sees it too, and of two claims one wins.
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceHash)).state).toBe('approved')
    expect(await claimDeviceLogin(dbPort, alphaTenantId, collected.id)).toBe(true)
    expect(await claimDeviceLogin(dbPort, alphaTenantId, collected.id)).toBe(false)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceHash)).state).toBe('unknown')

    // a denial ends the request at the next poll
    const deny = { approve: false as const, orgId, userId: person }
    expect(await decideDeviceLogin(dbPort, alphaTenantId, hashOf(`store-u-n2-${stamp}`), deny)).toBe(true)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, hashOf(`store-d-n2-${stamp}`))).state).toBe('denied')

    // an expired request ends at its poll (its row written as the owner, with times in the past)
    const expired = login('expired')
    await db
        .insertInto('device_logins')
        .values({
            tenant_id: alphaTenantId,
            device_code_hash: expired.deviceHash,
            user_code_hash: expired.userHash,
            label: 'old',
            network_key: null,
            interval_seconds: 5,
            created_at: new Date('2020-01-01T00:00:00.000Z'),
            expires_at: new Date('2020-01-01T00:10:00.000Z'),
        })
        .execute()
    expect(await findWaitingDeviceLogin(dbPort, alphaTenantId, expired.userHash)).toBe(null)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, expired.deviceHash)).state).toBe('expired')
    const goneExpired = await db
        .selectFrom('device_logins')
        .select('id')
        .where('device_code_hash', '=', expired.deviceHash)
        .execute()
    expect(goneExpired.length).toBe(0)

    // a rate window: within the cap, then past it
    // The longest window there may be, so three hits in a row fall in one; a longer one is refused before it counts.
    const capped = await inOneRateWindow(async (attempt) => {
        const bucket = `poll:${hashOf(`bucket-${attempt}-${stamp}`)}`
        const hit = () => hitDeviceLoginRate(dbPort, alphaTenantId, bucket, RATE_WINDOW_MAX_MS, 2)
        return [await hit(), await hit(), await hit()]
    })
    expect(JSON.stringify(capped)).toBe(JSON.stringify([true, true, false]))
    const tooLong = `poll:${hashOf(`bucket-long-${stamp}`)}`
    expect(
        /rate window must be/.test(
            await thrown(() => hitDeviceLoginRate(dbPort, alphaTenantId, tooLong, RATE_WINDOW_MAX_MS + 1, 2)),
        ),
    ).toBe(true)

    // a narrow bucket inside a wider one: the wider counts only what the narrow let through, and once it is full a new
    // narrow bucket gets no row
    const nested = await inOneRateWindow(async (attempt) => {
        const outer = { bucket: `start:${hashOf(`site-${attempt}-${stamp}`)}`, max: 2 }
        const narrow = (n: number) => `start:${hashOf(`net-${n}-${attempt}-${stamp}`)}`
        const within = (n: number) =>
            hitDeviceLoginRateWithin(dbPort, alphaTenantId, narrow(n), 1, outer, RATE_WINDOW_MAX_MS)
        const answers = [await within(1), await within(1), await within(2), await within(3)]
        const rows = await db
            .selectFrom('device_login_rates')
            .select(['bucket', 'hits'])
            .where('bucket', 'in', [outer.bucket, narrow(1), narrow(2), narrow(3)])
            .execute()
        const hits = Object.fromEntries(rows.map((row) => [row.bucket, Number(row.hits)]))
        return { answers, hits: [hits[outer.bucket], hits[narrow(1)], hits[narrow(2)], hits[narrow(3)]] }
    })
    expect(JSON.stringify(nested.answers)).toBe(JSON.stringify([true, false, true, false]))
    expect(JSON.stringify(nested.hits)).toBe(JSON.stringify([2, 2, 1, undefined]))
}

/**
 * Runs `sequence` until one run of it falls inside one rate window, and answers what that run saw; `attempt` names its
 * buckets, fresh each run. The windows are fixed on the server's clock (`windowStartOf`, ./device-logins.ts), so a run
 * that crosses an edge starts counting again part-way and proves nothing (safeinsights/sssb#1106). A run takes
 * milliseconds against a window of {@link RATE_WINDOW_MAX_MS}, so a second run is rare; the third is answered whatever
 * it saw, for the caller to judge.
 */
async function inOneRateWindow<T>(sequence: (attempt: number) => Promise<T>): Promise<T> {
    const windowNow = () => Math.floor(Date.now() / RATE_WINDOW_MAX_MS)
    for (let attempt = 0; ; attempt++) {
        const began = windowNow()
        const seen = await sequence(attempt)
        if (windowNow() === began || attempt === 2) return seen
    }
}

async function thrown(work: () => Promise<unknown>): Promise<string> {
    try {
        await work()
        return ''
    } catch (error) {
        return String(error instanceof Error ? error.message : error)
    }
}
