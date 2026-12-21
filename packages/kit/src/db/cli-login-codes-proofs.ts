import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { findCliLoginCode, insertCliLoginCode, takeCliLoginCodeIn } from './cli-login-codes'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'

/**
 * The command-line login's codes (migration 0040, safeinsights/sssb#108), on both drivers and in the owner pass:
 * - read isolation both ways, and none at all with no tenant set;
 * - a row carrying the other tenant's id is refused on INSERT, and so is one naming the other tenant's team;
 * - `app_user` may DELETE but never UPDATE a code;
 * - deleting a team deletes its codes;
 * - the CHECKs: a person's id, a hash and an `S256` challenge of the right shape, a loopback redirect, a label, a life
 *   of 1 to 366 days, and an expiry after the code's making and within ten minutes of it;
 * - the store's own statements (./cli-login-codes.ts) as `app_user`: an approval with its audit row, a lookup that finds
 *   a code of its own tenant only (an expired one as not live), a take that has it once, and the erasure guard.
 *
 * Its erasure is proved with the eraser's (./personal-data-proofs.ts).
 */
export const cliLoginCodesProofs: RlsProofSuite = async (context) => {
    const { db, appDb, expect, alphaTenantId, demoTenantId } = context
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const [alphaOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `clc-a-${stamp}`, name: 'Codes Org A' })
        .returning('id')
        .execute()
    const [demoOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `clc-d-${stamp}`, name: 'Codes Org D' })
        .returning('id')
        .execute()
    const soon = () => new Date(Date.now() + 5 * 60 * 1_000)
    const row = (tenantId: string, orgId: string, userId: string) => ({
        tenant_id: tenantId,
        org_id: orgId,
        user_id: userId,
        code_hash: hashOf(`${userId}-${randomUUID()}`),
        code_challenge: 'A'.repeat(43),
        redirect_uri: 'http://127.0.0.1:53682/callback',
        label: 'cli',
        expires_in_days: 90,
        expires_at: soon(),
    })
    await db
        .insertInto('cli_login_codes')
        .values([
            row(alphaTenantId, alphaOrg!.id, `clc-alpha-${stamp}`),
            row(demoTenantId, demoOrg!.id, `clc-demo-${stamp}`),
        ])
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaRows = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('cli_login_codes').selectAll().execute(),
    )
    expect(alphaRows.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaRows.some((r) => r.user_id === `clc-alpha-${stamp}`)).toBe(true)
    const demoRows = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('cli_login_codes').selectAll().execute(),
    )
    expect(demoRows.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    const unscoped = await appDb.transaction().execute(async (trx) => {
        await sql`SELECT set_config('role', 'app_user', true)`.execute(trx)
        return trx.selectFrom('cli_login_codes').select('id').execute()
    })
    expect(unscoped.length).toBe(0)

    // write isolation
    const smuggled = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('cli_login_codes')
                .values(row(demoTenantId, demoOrg!.id, `clc-smuggled-${stamp}`))
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggled)).toBe(true)
    const foreignTeam = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('cli_login_codes')
                .values(row(alphaTenantId, demoOrg!.id, `clc-foreign-${stamp}`))
                .execute(),
        ),
    )
    expect(/cli_login_codes_org_fk/.test(foreignTeam)).toBe(true)

    // no UPDATE of anything a person approved; DELETE, which is how a code is taken, is allowed
    for (const set of [
        { user_id: `clc-other-${stamp}` },
        { redirect_uri: 'http://127.0.0.1:1/evil' },
        { code_challenge: 'B'.repeat(43) },
        { expires_at: new Date('2099-01-01T00:00:00.000Z') },
    ]) {
        const refused = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx
                    .updateTable('cli_login_codes')
                    .set(set as never)
                    .where('user_id', '=', `clc-alpha-${stamp}`)
                    .execute(),
            ),
        )
        expect(`${Object.keys(set)[0]}: ${/permission denied/.test(refused)}`).toBe(`${Object.keys(set)[0]}: true`)
    }
    const deleted = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('cli_login_codes').where('user_id', '=', `clc-alpha-${stamp}`).execute(),
    )
    expect(Number(deleted[0]?.numDeletedRows ?? 0)).toBe(1)

    // deleting a team deletes its codes
    const [goneOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `clc-gone-${stamp}`, name: 'Gone' })
        .returning('id')
        .execute()
    await db
        .insertInto('cli_login_codes')
        .values(row(alphaTenantId, goneOrg!.id, `clc-gone-${stamp}`))
        .execute()
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('organizations').where('id', '=', goneOrg!.id).execute(),
    )
    const cascaded = await db.selectFrom('cli_login_codes').select('id').where('org_id', '=', goneOrg!.id).execute()
    expect(cascaded.length).toBe(0)

    await proveChecks(context, alphaOrg!.id, stamp)
    await proveStore(context, alphaOrg!.id, stamp)
}

function hashOf(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex')
}

async function proveChecks({ db, expect, alphaTenantId }: RlsProofContext, orgId: string, stamp: string) {
    const insert = (values: Record<string, unknown>) =>
        thrown(() =>
            db
                .insertInto('cli_login_codes')
                .values({
                    tenant_id: alphaTenantId,
                    org_id: orgId,
                    user_id: `clc-check-${stamp}`,
                    code_hash: hashOf(`check-${randomUUID()}`),
                    code_challenge: 'A'.repeat(43),
                    redirect_uri: 'http://[::1]:8080/callback',
                    label: 'cli',
                    expires_in_days: null,
                    expires_at: new Date(Date.now() + 60_000),
                    ...values,
                })
                .execute(),
        )
    expect(await insert({})).toBe('')
    for (const userId of ['', 'system:scheduler', 'erased:6f1c2a90-0000-4000-8000-000000000000']) {
        expect(/cli_login_codes_user_check/.test(await insert({ user_id: userId }))).toBe(true)
    }
    for (const hash of ['', 'A'.repeat(64), 'a'.repeat(63)]) {
        expect(/cli_login_codes_hash_check/.test(await insert({ code_hash: hash }))).toBe(true)
    }
    for (const challenge of ['', 'A'.repeat(42), `${'A'.repeat(42)}=`]) {
        expect(/cli_login_codes_challenge_check/.test(await insert({ code_challenge: challenge }))).toBe(true)
    }
    for (const redirect of [
        'https://127.0.0.1:1/cb',
        'http://localhost:1/cb',
        'http://evil.test/cb',
        'http://127.0.0.1/cb',
        'http://127.0.0.1:1/cb',
        'http://127.0.0.1:1/callback/',
        'http://127.0.0.1:1/evil.test/callback',
        'http://127.0.0.1:1//evil.test/',
        'http://127.0.0.1:1/callback?x=1',
    ]) {
        expect(/cli_login_codes_redirect_check/.test(await insert({ redirect_uri: redirect }))).toBe(true)
    }
    for (const label of ['', '   ', 'x'.repeat(101)]) {
        expect(/cli_login_codes_label_check/.test(await insert({ label }))).toBe(true)
    }
    for (const days of [0, 367]) {
        expect(/cli_login_codes_days_check/.test(await insert({ expires_in_days: days }))).toBe(true)
    }
    for (const at of [new Date(Date.now() - 60_000), new Date(Date.now() + 11 * 60_000)]) {
        expect(/cli_login_codes_expiry_check/.test(await insert({ expires_at: at }))).toBe(true)
    }
}

async function proveStore(
    { db, dbPort, expect, alphaTenantId, demoTenantId }: RlsProofContext,
    orgId: string,
    stamp: string,
) {
    const userId = `clc-store-${stamp}`
    const code = (hash: string) => ({
        tenantId: alphaTenantId,
        orgId,
        userId,
        hash,
        codeChallenge: 'C'.repeat(43),
        redirectUri: 'http://127.0.0.1:53682/callback',
        label: 'laptop',
        expiresInDays: 30,
        secondFactor: false,
        lifetimeMs: 5 * 60 * 1_000,
    })
    const hash = hashOf(`store-${stamp}`)
    expect(await insertCliLoginCode(dbPort, code(hash))).toBe('stored')
    const approved = await db
        .selectFrom('audit_events')
        .select(['action', 'credential_kind'])
        .where('tenant_id', '=', alphaTenantId)
        .where('actor_user_id', '=', userId)
        .execute()
    expect(JSON.stringify(approved)).toBe(
        JSON.stringify([{ action: 'cli-login.approved', credential_kind: 'session' }]),
    )

    // found in its own tenant only, and taken once
    expect(await findCliLoginCode(dbPort, demoTenantId, hash)).toBe(null)
    const found = await findCliLoginCode(dbPort, alphaTenantId, hash)
    expect(found?.userId).toBe(userId)
    expect(found?.redirectUri).toBe('http://127.0.0.1:53682/callback')
    expect(found?.live).toBe(true)
    expect(await dbPort.withTenant(demoTenantId, (trx) => takeCliLoginCodeIn(trx, demoTenantId, hash))).toBe(false)
    expect(await dbPort.withTenant(alphaTenantId, (trx) => takeCliLoginCodeIn(trx, alphaTenantId, hash))).toBe(true)
    expect(await dbPort.withTenant(alphaTenantId, (trx) => takeCliLoginCodeIn(trx, alphaTenantId, hash))).toBe(false)
    expect(await findCliLoginCode(dbPort, alphaTenantId, hash)).toBe(null)

    // an expired code is found as not live (its row written as the owner, with a creation time in the past), and a
    // trade spends it
    const expiredHash = hashOf(`expired-${stamp}`)
    await db
        .insertInto('cli_login_codes')
        .values({
            tenant_id: alphaTenantId,
            org_id: orgId,
            user_id: userId,
            code_hash: expiredHash,
            code_challenge: 'C'.repeat(43),
            redirect_uri: 'http://127.0.0.1:53682/callback',
            label: 'old',
            expires_in_days: null,
            created_at: new Date('2020-01-01T00:00:00.000Z'),
            expires_at: new Date('2020-01-01T00:05:00.000Z'),
        })
        .execute()
    expect((await findCliLoginCode(dbPort, alphaTenantId, expiredHash))?.live).toBe(false)
    // a trade that waited past the expiry takes it for nothing, and deletes it
    expect(await dbPort.withTenant(alphaTenantId, (trx) => takeCliLoginCodeIn(trx, alphaTenantId, expiredHash))).toBe(
        false,
    )
    const left = await db.selectFrom('cli_login_codes').select('id').where('code_hash', '=', expiredHash).execute()
    expect(left.length).toBe(0)
    // an approval deletes the person's own expired codes
    const staleHash = hashOf(`stale-${stamp}`)
    await db
        .insertInto('cli_login_codes')
        .values({
            tenant_id: alphaTenantId,
            org_id: orgId,
            user_id: userId,
            code_hash: staleHash,
            code_challenge: 'C'.repeat(43),
            redirect_uri: 'http://127.0.0.1:53682/callback',
            label: 'stale',
            expires_in_days: null,
            created_at: new Date('2020-01-01T00:00:00.000Z'),
            expires_at: new Date('2020-01-01T00:05:00.000Z'),
        })
        .execute()
    expect(await insertCliLoginCode(dbPort, code(hashOf(`next-${stamp}`)))).toBe('stored')
    const stale = await db.selectFrom('cli_login_codes').select('id').where('code_hash', '=', staleHash).execute()
    expect(stale.length).toBe(0)

    // no approval while an erasure of the person runs
    const [erasure] = await db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: alphaTenantId,
            kind: 'erase',
            state: 'running',
            subject_user_id: userId,
            subject_emails: [`${userId}@example.test`],
            requested_by: userId,
        })
        .returning('id')
        .execute()
    expect(await insertCliLoginCode(dbPort, code(hashOf(`late-${stamp}`)))).toBe('erasing')
    await db.updateTable('personal_data_requests').set({ state: 'cancelled' }).where('id', '=', erasure!.id).execute()
}

async function thrown(work: () => Promise<unknown>): Promise<string> {
    try {
        await work()
        return ''
    } catch (error) {
        return String(error instanceof Error ? error.message : error)
    }
}
