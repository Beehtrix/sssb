import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import {
    findAndTouchLivePersonalToken,
    findDeadPersonalToken,
    insertPersonalToken,
    listPersonalTokens,
    revokePersonalToken,
    revokePersonalTokensIn,
    revokePersonalTokensInTeam,
} from './personal-tokens'
import { stepRestoreGuard } from './personal-token-restore-guard'
import { findCliLoginCode, insertCliLoginCode, takeCliLoginCodeIn } from './cli-login-codes'
import { claimDeviceLoginIn, decideDeviceLogin, insertDeviceLogin, pollDeviceLoginRow } from './device-logins'
import { personalTokenLockKey } from './personal-token-lock'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'
import { family } from './family'
import type { PersonalTokenCap } from '../core/personal-token-cap'

/**
 * The personal API tokens' store (migration 0039, safeinsights/sssb#108), on both drivers and in the owner pass:
 * - read isolation both ways, through unfiltered selects under the tenant policy, and none at all with no tenant set;
 * - a row carrying the other tenant's id is refused on INSERT, and so is one naming the other tenant's team under its
 *   own tenant's id (the foreign key is the pair);
 * - `app_user` may UPDATE only the use and the revocation: never the person, the team, the tenant, the label, the hash,
 *   the expiry or when it was made; a revoked token stays revoked (the trigger); and it may not DELETE (the person's
 *   erasure deletes through `sssb_erase_person`); of 0044's columns, only whether the restore guard noted a
 *   revocation (`revocation_noted`), never the second-factor mark;
 * - deleting a team deletes its tokens;
 * - the CHECKs: no empty id and no id with a `:`, a label of 1 to 100 characters with something printable, a hash of 64
 *   lowercase hex digits and unique across tenants, an expiry after the mint, and a revocation's time and reason both
 *   or neither, from the list;
 * - the store's own statements (./personal-tokens.ts), through the port as `app_user`: a mint with its audit row, the
 *   lookup by hash that finds only a live token of its own tenant, the revocations, and the erasure guard;
 * - the deployment's cap on a person's live tokens in a team (safeinsights/sssb#1075), under `refuse` and under
 *   `revoke-least-recently-used` (by last use, else when made; each revocation audited with reason `cap`), a cap
 *   lowered below what a person holds, and mints at the same instant, which take turns and so never pass the cap;
 * - `revokePersonalTokensIn` (#1076) on the caller's transaction: nothing when it rolls back, the person's live tokens
 *   in the transaction's tenant alone (one team's with `orgId`) with their audit rows when it commits, and a refusal
 *   outside a tenant's transaction;
 * - and nothing made for the person before it outlives it (#1124): it cancels their approved, untraded command-line
 *   codes and device logins in its scope (a trade or a poll that had already read one then stores nothing), and, where
 *   the engine runs transactions side by side (not the simulated database's one connection), it waits for a mint of
 *   theirs in flight and revokes its token, and an approval that reaches the person's lock while it runs waits for it;
 * - the restore guard's counter (`personal_token_restore_guard`, 0044): isolated by tenant, its tenant never moved, no
 *   DELETE, and never below zero; its step (./personal-token-restore-guard.ts) through the port as `app_user`.
 *
 * Its erasure is proved with the eraser's (./personal-data-proofs.ts).
 */
export const personalTokensProofs: RlsProofSuite = async (context) => {
    const { db, appDb, expect, alphaTenantId, demoTenantId } = context
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const [alphaOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `tok-a-${stamp}`, name: 'Tokens Org A' })
        .returning('id')
        .execute()
    const [demoOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `tok-d-${stamp}`, name: 'Tokens Org D' })
        .returning('id')
        .execute()
    const row = (tenantId: string, orgId: string, userId: string) => ({
        tenant_id: tenantId,
        org_id: orgId,
        user_id: userId,
        label: `label ${userId}`,
        token_hash: hashOf(`${userId}-${randomUUID()}`),
    })
    await db
        .insertInto('personal_tokens')
        .values([
            row(alphaTenantId, alphaOrg!.id, `tok-alpha-${stamp}`),
            row(demoTenantId, demoOrg!.id, `tok-demo-${stamp}`),
        ])
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaRows = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('personal_tokens').selectAll().execute(),
    )
    expect(alphaRows.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaRows.some((r) => r.user_id === `tok-alpha-${stamp}`)).toBe(true)
    const demoRows = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('personal_tokens').selectAll().execute(),
    )
    expect(demoRows.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoRows.some((r) => r.user_id === `tok-demo-${stamp}`)).toBe(true)
    // With no tenant set, app_user sees nothing at all (NULLIF in the policy: zero rows, never a cast error).
    const unscoped = await appDb.transaction().execute(async (trx) => {
        await sql`SELECT set_config('role', 'app_user', true)`.execute(trx)
        return trx.selectFrom('personal_tokens').select('id').execute()
    })
    expect(unscoped.length).toBe(0)

    // write isolation: an INSERT carrying the other tenant's id is refused by WITH CHECK
    const smuggled = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_tokens')
                .values(row(demoTenantId, demoOrg!.id, `tok-smuggled-${stamp}`))
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggled)).toBe(true)
    // nor one naming the other tenant's team under its own tenant's id: the foreign key is the pair
    const foreignTeam = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_tokens')
                .values(row(alphaTenantId, demoOrg!.id, `tok-foreign-${stamp}`))
                .execute(),
        ),
    )
    expect(/personal_tokens_org_fk/.test(foreignTeam)).toBe(true)

    // an UPDATE reaches only the use and the revocation
    for (const set of [
        { tenant_id: demoTenantId },
        { org_id: demoOrg!.id },
        { user_id: `tok-other-${stamp}` },
        { label: 'renamed' },
        { token_hash: hashOf(`other-${stamp}`) },
        { expires_at: '2099-01-01T00:00:00.000Z' },
        { created_at: '2020-01-01T00:00:00.000Z' },
        { second_factor: true },
    ]) {
        const refused = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx
                    .updateTable('personal_tokens')
                    .set(set as never)
                    .where('user_id', '=', `tok-alpha-${stamp}`)
                    .execute(),
            ),
        )
        expect(`${Object.keys(set)[0]}: ${/permission denied/.test(refused)}`).toBe(`${Object.keys(set)[0]}: true`)
    }
    const used = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('personal_tokens')
                .set({ last_used_at: new Date() })
                .where('user_id', '=', `tok-alpha-${stamp}`)
                .execute(),
        ),
    )
    expect(used).toBe('')
    const revoke = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('personal_tokens')
                .set({ revoked_at: new Date(), revoked_reason: 'owner' })
                .where('user_id', '=', `tok-alpha-${stamp}`)
                .execute(),
        ),
    )
    expect(revoke).toBe('')
    const noted = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('personal_tokens')
                .set({ revocation_noted: true })
                .where('user_id', '=', `tok-alpha-${stamp}`)
                .execute(),
        ),
    )
    expect(noted).toBe('')
    // a revoked token stays revoked, whoever writes: back to live, or a new time or reason
    for (const set of [
        { revoked_at: null, revoked_reason: null },
        { revoked_at: new Date('2030-01-01T00:00:00.000Z') },
        { revoked_reason: 'standing' },
    ]) {
        const back = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx.updateTable('personal_tokens').set(set).where('user_id', '=', `tok-alpha-${stamp}`).execute(),
            ),
        )
        expect(/a revoked token stays revoked/.test(back)).toBe(true)
    }
    const byOwner = await thrown(() =>
        db
            .updateTable('personal_tokens')
            .set({ revoked_at: null, revoked_reason: null })
            .where('user_id', '=', `tok-alpha-${stamp}`)
            .execute(),
    )
    expect(/a revoked token stays revoked/.test(byOwner)).toBe(true)

    // no DELETE for app_user: only the eraser removes a row
    const deleted = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx.deleteFrom('personal_tokens').where('user_id', '=', `tok-alpha-${stamp}`).execute(),
        ),
    )
    expect(/permission denied/.test(deleted)).toBe(true)

    // deleting a team deletes its tokens
    const [goneOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `tok-gone-${stamp}`, name: 'Gone' })
        .returning('id')
        .execute()
    await db
        .insertInto('personal_tokens')
        .values(row(alphaTenantId, goneOrg!.id, `tok-gone-${stamp}`))
        .execute()
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('organizations').where('id', '=', goneOrg!.id).execute(),
    )
    const cascaded = await db.selectFrom('personal_tokens').select('id').where('org_id', '=', goneOrg!.id).execute()
    expect(cascaded.length).toBe(0)

    await proveChecks(context, alphaOrg!.id, demoOrg!.id, stamp)
    await proveStore(context, alphaOrg!.id, stamp)
    await proveRestoreGuard(context, alphaOrg!.id, stamp)
    await proveCap(context, alphaOrg!.id, stamp)
    await proveRevokeIn(context, alphaOrg!.id, demoOrg!.id, stamp)
    await proveRevokeInCancelsLogins(context, alphaOrg!.id, stamp)
    if (await runsTransactionsSideBySide(context)) await proveRevokeInRaces(context, alphaOrg!.id, stamp)
}

/** The restore guard's counter (0044), and its step through the port. */
async function proveRestoreGuard(context: RlsProofContext, alphaOrgId: string, stamp: string): Promise<void> {
    const { db, appDb, dbPort: port, expect, alphaTenantId, demoTenantId } = context
    // Its step as app_user: it makes the tenant's row, notes a revocation, and moves the counter on.
    await db
        .insertInto('personal_tokens')
        .values({
            tenant_id: alphaTenantId,
            org_id: alphaOrgId,
            user_id: `tok-guard-${stamp}`,
            label: 'guarded',
            token_hash: hashOf(`guard-${stamp}`),
            revoked_at: new Date(),
            revoked_reason: 'owner',
        })
        .execute()
    const first = await stepRestoreGuard(port, alphaTenantId, null)
    expect(first.kind).toBe('noted')
    const second = await stepRestoreGuard(port, alphaTenantId, first.beat)
    expect(`${second.kind} ${second.beat}`).toBe(`clean ${first.beat}`)
    await stepRestoreGuard(port, demoTenantId, null)

    // read isolation, via unfiltered selects under the policy
    const alphaRows = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('personal_token_restore_guard').selectAll().execute(),
    )
    expect(alphaRows.map((r) => r.tenant_id).join()).toBe(alphaTenantId)
    // write isolation, the tenant never moved, no DELETE, never below zero
    const smuggled = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('personal_token_restore_guard')
                .set({ beat: 99 })
                .where('tenant_id', '=', demoTenantId)
                .returning('tenant_id')
                .execute()
                .then((rows) => {
                    if (rows.length > 0) throw new Error('reached another tenant')
                }),
        ),
    )
    expect(smuggled).toBe('')
    const moved = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('personal_token_restore_guard')
                .set({ tenant_id: demoTenantId } as never)
                .where('tenant_id', '=', alphaTenantId)
                .execute(),
        ),
    )
    expect(/permission denied/.test(moved)).toBe(true)
    const deleted = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx.deleteFrom('personal_token_restore_guard').where('tenant_id', '=', alphaTenantId).execute(),
        ),
    )
    expect(/permission denied/.test(deleted)).toBe(true)
    const negative = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('personal_token_restore_guard')
                .set({ beat: -1 })
                .where('tenant_id', '=', alphaTenantId)
                .execute(),
        ),
    )
    expect(/personal_token_restore_guard_beat_check/.test(negative)).toBe(true)
}

/** A token's hash as the store keeps it. */
function hashOf(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex')
}

async function proveChecks(
    { db, expect, alphaTenantId, demoTenantId }: RlsProofContext,
    orgId: string,
    demoOrgId: string,
    stamp: string,
) {
    const insert = (values: Record<string, unknown>) =>
        thrown(() =>
            db
                .insertInto('personal_tokens')
                .values({
                    tenant_id: alphaTenantId,
                    org_id: orgId,
                    user_id: `tok-check-${stamp}`,
                    label: 'cli',
                    token_hash: hashOf(`check-${randomUUID()}`),
                    ...values,
                })
                .execute(),
        )
    for (const userId of ['', 'system:scheduler', 'erased:6f1c2a90-0000-4000-8000-000000000000', 'service-key:k1']) {
        expect(/personal_tokens_user_check/.test(await insert({ user_id: userId }))).toBe(true)
    }
    for (const label of ['', '   ', 'x'.repeat(101)]) {
        expect(/personal_tokens_label_check/.test(await insert({ label }))).toBe(true)
    }
    expect(await insert({ label: 'x'.repeat(100) })).toBe('')
    for (const hash of ['', 'ABCDEF'.padEnd(64, '0'), 'a'.repeat(63), 'g'.repeat(64)]) {
        expect(/personal_tokens_hash_check/.test(await insert({ token_hash: hash }))).toBe(true)
    }
    expect(
        /personal_tokens_expiry_check/.test(
            await insert({ created_at: '2026-12-02T00:00:00.000Z', expires_at: '2026-12-01T00:00:00.000Z' }),
        ),
    ).toBe(true)
    for (const revoked of [
        { revoked_at: '2026-12-02T00:00:00.000Z' },
        { revoked_reason: 'owner' },
        { revoked_at: '2026-12-02T00:00:00.000Z', revoked_reason: 'bored' },
    ]) {
        expect(/personal_tokens_revoked_check/.test(await insert(revoked))).toBe(true)
    }
    // one hash, once, whichever tenant holds it
    const hash = hashOf(`unique-${stamp}`)
    expect(await insert({ token_hash: hash })).toBe('')
    expect(
        /personal_tokens_hash_unique/.test(
            await insert({ tenant_id: demoTenantId, org_id: demoOrgId, token_hash: hash }),
        ),
    ).toBe(true)
}

async function proveStore(
    { db, dbPort, expect, alphaTenantId, demoTenantId }: RlsProofContext,
    orgId: string,
    stamp: string,
) {
    const userId = `tok-store-${stamp}`
    const hash = hashOf(`store-${stamp}`)
    const minted = await insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId,
        label: 'laptop',
        hash,
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: userId, credential: { kind: 'session', id: null } },
    })
    expect(typeof minted === 'object' && minted.label === 'laptop').toBe(true)
    const tokenId = typeof minted === 'object' ? minted.id : ''
    const created = await db
        .selectFrom('audit_events')
        .select(['action', 'credential_kind', 'detail'])
        .where('tenant_id', '=', alphaTenantId)
        .where('subject_id', '=', tokenId)
        .execute()
    expect(JSON.stringify(created.map((r) => r.action))).toBe(JSON.stringify(['personal-token.created']))
    expect(created[0]!.credential_kind).toBe('session')

    // found by its hash in its own tenant, and nowhere else; its use recorded
    const found = await findAndTouchLivePersonalToken(dbPort, alphaTenantId, hash)
    expect(found?.id).toBe(tokenId)
    expect(found?.userId).toBe(userId)
    expect(await findAndTouchLivePersonalToken(dbPort, demoTenantId, hash)).toBe(null)
    const touched = await db.selectFrom('personal_tokens').select('last_used_at').where('id', '=', tokenId).execute()
    expect(touched[0]!.last_used_at !== null).toBe(true)
    // an expired token is not found (its row written as the owner, since app_user may not set an expiry in the past)
    const expiredHash = hashOf(`expired-${stamp}`)
    await db
        .insertInto('personal_tokens')
        .values({
            tenant_id: alphaTenantId,
            org_id: orgId,
            user_id: userId,
            label: 'old',
            token_hash: expiredHash,
            created_at: '2020-01-01T00:00:00.000Z',
            expires_at: '2020-02-01T00:00:00.000Z',
        })
        .execute()
    expect(await findAndTouchLivePersonalToken(dbPort, alphaTenantId, expiredHash)).toBe(null)

    // the list is the person's, with the team's name, and never a hash
    const listed = await listPersonalTokens(dbPort, alphaTenantId, userId)
    expect(JSON.stringify(listed.map((t) => t.label))).toBe(JSON.stringify(['laptop', 'old']))
    expect(listed[0]!.teamName).toBe('Tokens Org A')
    expect(JSON.stringify(listed).includes(hash)).toBe(false)

    // revoking: only the owner's own, once; then it is not found
    const by = { actorUserId: userId, credential: { kind: 'session' as const, id: null } }
    const base = { tenantId: alphaTenantId, id: tokenId, reason: 'owner' as const, by }
    expect(await revokePersonalToken(dbPort, { ...base, userId: `someone-else-${stamp}` })).toBe(false)
    expect(await revokePersonalToken(dbPort, { ...base, tenantId: demoTenantId, userId })).toBe(false)
    expect(await revokePersonalToken(dbPort, { ...base, userId })).toBe(true)
    expect(await revokePersonalToken(dbPort, { ...base, userId })).toBe(false)
    expect(await findAndTouchLivePersonalToken(dbPort, alphaTenantId, hash)).toBe(null)

    // a dead token is found as dead, with why it was revoked and whether it stopped more than a week ago
    const dead = await findDeadPersonalToken(dbPort, alphaTenantId, hash)
    expect(JSON.stringify([dead?.id, dead?.reason, dead?.revokedReason, dead?.endedLongAgo])).toBe(
        JSON.stringify([tokenId, 'revoked', 'owner', false]),
    )
    const old = await findDeadPersonalToken(dbPort, alphaTenantId, expiredHash)
    expect(JSON.stringify([old?.reason, old?.revokedReason, old?.endedLongAgo])).toBe(
        JSON.stringify(['expired', null, true]),
    )
    expect(await findDeadPersonalToken(dbPort, demoTenantId, hash)).toBe(null)

    // the team's revocation: every live one of theirs in the team, each audited
    for (const label of ['one', 'two']) {
        await insertPersonalToken(dbPort, {
            tenantId: alphaTenantId,
            orgId,
            userId,
            label,
            hash: hashOf(`${label}-${stamp}`),
            expiresAt: new Date(Date.now() + 86_400_000),
            secondFactor: false,
            audit: { actorUserId: userId },
        })
    }
    const revoked = await revokePersonalTokensInTeam(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId,
        reason: 'member-removed',
        by: { actorUserId: `tok-manager-${stamp}` },
    })
    expect(revoked).toBe(2)
    const reasons = await db
        .selectFrom('personal_tokens')
        .select('revoked_reason')
        .where('user_id', '=', userId)
        .where('label', 'in', ['one', 'two'])
        .execute()
    expect(JSON.stringify(reasons.map((r) => r.revoked_reason))).toBe(
        JSON.stringify(['member-removed', 'member-removed']),
    )

    // no mint while an erasure of the person runs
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
    const erasing = await insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId,
        label: 'late',
        hash: hashOf(`late-${stamp}`),
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: userId },
    })
    expect(erasing).toBe('erasing')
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

/** A token for `userId` in `orgId`, under `cap`, as the store mints it. */
function mintFor(
    { dbPort, alphaTenantId }: RlsProofContext,
    orgId: string,
    userId: string,
    label: string,
    cap?: PersonalTokenCap,
) {
    return insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId,
        label,
        hash: hashOf(`${userId}-${label}-${randomUUID()}`),
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: userId, credential: { kind: 'session', id: null } },
        ...(cap === undefined ? {} : { cap }),
    })
}

async function liveLabels({ db }: RlsProofContext, userId: string): Promise<string[]> {
    const rows = await db
        .selectFrom('personal_tokens')
        .select('label')
        .where('user_id', '=', userId)
        .where('revoked_at', 'is', null)
        .orderBy('label')
        .execute()
    return rows.map((row) => row.label)
}

async function proveCap(context: RlsProofContext, orgId: string, stamp: string): Promise<void> {
    const { db, expect, alphaTenantId } = context

    // refuse: the cap's own number of live tokens, then `too-many`; a revoked one makes room again
    const refuser = `tok-cap-refuse-${stamp}`
    const refuse: PersonalTokenCap = { maxLive: 2, onCap: 'refuse' }
    const first = await mintFor(context, orgId, refuser, 'r1', refuse)
    expect(typeof first).toBe('object')
    expect(typeof (await mintFor(context, orgId, refuser, 'r2', refuse))).toBe('object')
    expect(await mintFor(context, orgId, refuser, 'r3', refuse)).toBe('too-many')
    expect(JSON.stringify(await liveLabels(context, refuser))).toBe(JSON.stringify(['r1', 'r2']))
    await revokePersonalToken(context.dbPort, {
        tenantId: alphaTenantId,
        userId: refuser,
        id: typeof first === 'object' ? first.id : '',
        reason: 'owner',
        by: { actorUserId: refuser },
    })
    expect(typeof (await mintFor(context, orgId, refuser, 'r4', refuse))).toBe('object')

    // revoke-least-recently-used: by last use, else when made. `old` was made first and last used years ago; `fresh` was
    // never used: `old` is the least recently used, though `fresh` was made after it.
    const reviser = `tok-cap-revoke-${stamp}`
    const lru: PersonalTokenCap = { maxLive: 2, onCap: 'revoke-least-recently-used' }
    const old = await mintFor(context, orgId, reviser, 'old', lru)
    const oldId = typeof old === 'object' ? old.id : ''
    await db
        .updateTable('personal_tokens')
        .set({ last_used_at: '2020-01-01T00:00:00.000Z' })
        .where('id', '=', oldId)
        .execute()
    await mintFor(context, orgId, reviser, 'fresh', lru)
    const third = await mintFor(context, orgId, reviser, 'third', lru)
    expect(typeof third).toBe('object')
    expect(JSON.stringify(await liveLabels(context, reviser))).toBe(JSON.stringify(['fresh', 'third']))
    const ended = await db
        .selectFrom('personal_tokens')
        .select(['revoked_reason'])
        .where('id', '=', oldId)
        .executeTakeFirstOrThrow()
    expect(ended.revoked_reason).toBe('cap')
    const audited = await db
        .selectFrom('audit_events')
        .select(['action', 'actor_user_id', 'credential_kind', 'detail', 'org_id'])
        .where('tenant_id', '=', alphaTenantId)
        .where('subject_id', '=', oldId)
        .where('action', '=', 'personal-token.revoked')
        .execute()
    expect(audited.length).toBe(1)
    expect(audited[0]!.actor_user_id).toBe(reviser)
    expect(audited[0]!.credential_kind).toBe('session')
    expect(audited[0]!.org_id).toBe(orgId)
    const detail = (typeof audited[0]!.detail === 'string' ? JSON.parse(audited[0]!.detail) : audited[0]!.detail) as {
        owner?: string
        reason?: string
    }
    expect(JSON.stringify([detail.owner, detail.reason])).toBe(JSON.stringify([reviser, 'cap']))
    // used now, `fresh` outlives `third`, which was made after it but never used
    const freshRow = await db
        .selectFrom('personal_tokens')
        .select('id')
        .where('user_id', '=', reviser)
        .where('label', '=', 'fresh')
        .executeTakeFirstOrThrow()
    await db
        .updateTable('personal_tokens')
        .set({ last_used_at: new Date(Date.now() + 60_000).toISOString() })
        .where('id', '=', freshRow.id)
        .execute()
    await mintFor(context, orgId, reviser, 'fourth', lru)
    expect(JSON.stringify(await liveLabels(context, reviser))).toBe(JSON.stringify(['fourth', 'fresh']))

    // a cap lowered below what the person holds: one mint leaves exactly the cap, the new token counted
    const lowered = `tok-cap-lowered-${stamp}`
    for (const label of ['a', 'b', 'c']) await mintFor(context, orgId, lowered, label)
    await mintFor(context, orgId, lowered, 'd', { maxLive: 1, onCap: 'revoke-least-recently-used' })
    expect(JSON.stringify(await liveLabels(context, lowered))).toBe(JSON.stringify(['d']))
    // and under `refuse`, nothing is minted until the person is under it
    expect(await mintFor(context, orgId, lowered, 'e', { maxLive: 1, onCap: 'refuse' })).toBe('too-many')

    // an expired token is not live: it does not count toward the cap, and the cap never revokes it (it keeps no reason)
    const lapsing = `tok-cap-expired-${stamp}`
    const [expired] = await db
        .insertInto('personal_tokens')
        .values({
            tenant_id: alphaTenantId,
            org_id: orgId,
            user_id: lapsing,
            label: 'expired',
            token_hash: hashOf(`expired-cap-${stamp}`),
            created_at: '2020-01-01T00:00:00.000Z',
            expires_at: '2020-01-08T00:00:00.000Z',
        })
        .returning('id')
        .execute()
    expect(typeof (await mintFor(context, orgId, lapsing, 'live-1', { maxLive: 1, onCap: 'refuse' }))).toBe('object')
    await mintFor(context, orgId, lapsing, 'live-2', { maxLive: 1, onCap: 'revoke-least-recently-used' })
    expect(JSON.stringify(await liveLabels(context, lapsing))).toBe(JSON.stringify(['expired', 'live-2']))
    const stillExpired = await db
        .selectFrom('personal_tokens')
        .select(['revoked_at', 'revoked_reason'])
        .where('id', '=', expired!.id)
        .executeTakeFirstOrThrow()
    expect(JSON.stringify([stillExpired.revoked_at, stillExpired.revoked_reason])).toBe(JSON.stringify([null, null]))

    // the cap is one person's in one team: a mint revokes, and a full team refuses, nothing of anyone else's or of
    // another team's
    const [otherTeam] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `tok-cap-other-${stamp}`, name: 'Tokens Org C' })
        .returning('id')
        .execute()
    const scoped = `tok-cap-scoped-${stamp}`
    const neighbour = `tok-cap-neighbour-${stamp}`
    const one: PersonalTokenCap = { maxLive: 1, onCap: 'revoke-least-recently-used' }
    await mintFor(context, otherTeam!.id, scoped, 'other-team', one)
    await mintFor(context, orgId, neighbour, 'neighbour-1')
    await mintFor(context, orgId, neighbour, 'neighbour-2')
    await mintFor(context, orgId, scoped, 'here-1', one)
    await mintFor(context, orgId, scoped, 'here-2', one)
    expect(JSON.stringify(await liveLabels(context, scoped))).toBe(JSON.stringify(['here-2', 'other-team']))
    expect(JSON.stringify(await liveLabels(context, neighbour))).toBe(JSON.stringify(['neighbour-1', 'neighbour-2']))
    const full: PersonalTokenCap = { maxLive: 1, onCap: 'refuse' }
    expect(await mintFor(context, orgId, scoped, 'here-3', full)).toBe('too-many')
    expect(typeof (await mintFor(context, otherTeam!.id, `tok-cap-fresh-${stamp}`, 'fresh', full))).toBe('object')

    // a mint holds the person's lock in the team until its transaction ends, and bounds its idle time
    const held = await context.dbPort.withTenant(alphaTenantId, async (trx) => {
        await family.lockKey(trx, `sssb.personal-token-mint proof ${stamp}`)
        const timeout = await sql<{ value: string }>`
            SELECT current_setting('idle_in_transaction_session_timeout') AS value
        `.execute(trx)
        const locks = await sql<{ n: string | number }>`
            SELECT count(*) AS n FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
        `.execute(trx)
        return { timeout: timeout.rows[0]?.value, locks: Number(locks.rows[0]?.n) }
    })
    expect(held.timeout).toBe('10s')
    expect(held.locks >= 1).toBe(true)

    // mints at the same instant take turns: never more live than the cap, under either policy
    const racerRefuse = `tok-cap-race-r-${stamp}`
    const raced = await Promise.all(
        ['1', '2', '3', '4', '5', '6'].map((label) =>
            mintFor(context, orgId, racerRefuse, label, { maxLive: 3, onCap: 'refuse' }),
        ),
    )
    expect(raced.filter((result) => typeof result === 'object').length).toBe(3)
    expect(raced.filter((result) => result === 'too-many').length).toBe(3)
    const racerRevoke = `tok-cap-race-v-${stamp}`
    const revokedRace = await Promise.all(
        ['1', '2', '3', '4', '5'].map((label) =>
            mintFor(context, orgId, racerRevoke, label, { maxLive: 2, onCap: 'revoke-least-recently-used' }),
        ),
    )
    expect(revokedRace.every((result) => typeof result === 'object')).toBe(true)
    expect((await liveLabels(context, racerRevoke)).length).toBe(2)
}

async function proveRevokeIn(context: RlsProofContext, alphaOrgId: string, demoOrgId: string, stamp: string) {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId } = context
    const personId = `tok-in-${stamp}`
    const [otherOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `tok-in-b-${stamp}`, name: 'Tokens Org B' })
        .returning('id')
        .execute()
    const hashes = { a: hashOf(`in-a-${stamp}`), b: hashOf(`in-b-${stamp}`), d: hashOf(`in-d-${stamp}`) }
    await db
        .insertInto('personal_tokens')
        .values([
            { tenant_id: alphaTenantId, org_id: alphaOrgId, user_id: personId, label: 'a', token_hash: hashes.a },
            { tenant_id: alphaTenantId, org_id: otherOrg!.id, user_id: personId, label: 'b', token_hash: hashes.b },
            { tenant_id: demoTenantId, org_id: demoOrgId, user_id: personId, label: 'd', token_hash: hashes.d },
        ])
        .execute()
    const by = { actorUserId: `tok-in-admin-${stamp}`, credential: { kind: 'session' as const, id: null } }
    const liveOf = async () =>
        (
            await db
                .selectFrom('personal_tokens')
                .select('label')
                .where('user_id', '=', personId)
                .where('revoked_at', 'is', null)
                .orderBy('label')
                .execute()
        ).map((row) => row.label)
    const auditedOf = async () =>
        await db
            .selectFrom('audit_events')
            .select(['tenant_id', 'org_id', 'actor_user_id', 'detail'])
            .where('action', '=', 'personal-token.revoked')
            .where('actor_user_id', '=', by.actorUserId)
            .execute()

    // rolled back: the app's change failed after the revocation, and nothing of either stays
    const failed = await thrown(() =>
        dbPort.withTenant(alphaTenantId, async (trx) => {
            expect(await revokePersonalTokensIn(dbPort, trx, { personId, code: 'role-removed', by })).toBe(2)
            throw new Error('the app change failed')
        }),
    )
    expect(failed).toBe('the app change failed')
    expect(JSON.stringify(await liveOf())).toBe(JSON.stringify(['a', 'b', 'd']))
    expect((await auditedOf()).length).toBe(0)

    // one team's, with orgId, committed
    const oneTeam = await dbPort.withTenant(alphaTenantId, (trx) =>
        revokePersonalTokensIn(dbPort, trx, { personId, orgId: otherOrg!.id, code: 'role-removed', by }),
    )
    expect(oneTeam).toBe(1)
    expect(JSON.stringify(await liveOf())).toBe(JSON.stringify(['a', 'd']))

    // committed: the person's live tokens in the transaction's tenant, never another tenant's, each audited there
    const all = await dbPort.withTenant(alphaTenantId, (trx) =>
        revokePersonalTokensIn(dbPort, trx, { personId, code: 'role-removed', by }),
    )
    expect(all).toBe(1)
    expect(JSON.stringify(await liveOf())).toBe(JSON.stringify(['d']))
    const reasons = await db
        .selectFrom('personal_tokens')
        .select(['label', 'revoked_reason'])
        .where('user_id', '=', personId)
        .where('tenant_id', '=', alphaTenantId)
        .orderBy('label')
        .execute()
    expect(JSON.stringify(reasons.map((row) => row.revoked_reason))).toBe(JSON.stringify(['app', 'app']))
    const audited = await auditedOf()
    expect(audited.length).toBe(2)
    for (const row of audited) {
        expect(row.tenant_id).toBe(alphaTenantId)
        const detail = (typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail) as Record<string, unknown>
        expect(JSON.stringify([detail['owner'], detail['reason'], detail['code']])).toBe(
            JSON.stringify([personId, 'app', 'role-removed']),
        )
    }
    // nothing left to revoke: zero, and no audit row
    expect(
        await dbPort.withTenant(alphaTenantId, (trx) =>
            revokePersonalTokensIn(dbPort, trx, { personId, code: 'role-removed', by }),
        ),
    ).toBe(0)
    expect((await auditedOf()).length).toBe(2)

    // outside a tenant's transaction it throws, revoking nothing: as app_user with no tenant set, and on the privileged
    // connection, which no policy holds
    const asAppUser = await thrown(() =>
        appDb.transaction().execute(async (trx) => {
            await sql`SELECT set_config('role', 'app_user', true)`.execute(trx)
            return revokePersonalTokensIn(dbPort, trx, { personId, code: 'role-removed', by })
        }),
    )
    expect(/inside a tenant's transaction/.test(asAppUser)).toBe(true)
    const privileged = await thrown(() =>
        db.transaction().execute((trx) => revokePersonalTokensIn(dbPort, trx, { personId, code: 'role-removed', by })),
    )
    expect(/inside a tenant's transaction/.test(privileged)).toBe(true)
    expect(JSON.stringify(await liveOf())).toBe(JSON.stringify(['d']))

    // a code that is not a slug, a tenant named, a machine person: programming errors, before any SQL
    const misuse = await Promise.all([
        thrown(() =>
            dbPort.withTenant(alphaTenantId, (trx) =>
                revokePersonalTokensIn(dbPort, trx, { personId, code: 'Role Removed', by }),
            ),
        ),
        thrown(() =>
            dbPort.withTenant(alphaTenantId, (trx) =>
                revokePersonalTokensIn(dbPort, trx, { personId, code: 'x', by, tenantId: demoTenantId } as never),
            ),
        ),
        thrown(() =>
            dbPort.withTenant(alphaTenantId, (trx) =>
                revokePersonalTokensIn(dbPort, trx, { personId: 'system:x', code: 'x', by }),
            ),
        ),
    ])
    expect(misuse.every((message) => message !== '')).toBe(true)
}

/** One minute, in milliseconds. */
const MINUTE_MS = 60_000

/** A command-line code for `userId` in `orgId`, approved, as the login stores it; its hash. */
async function approvedCliCode(context: RlsProofContext, orgId: string, userId: string, name: string) {
    const hash = hashOf(`revoke-cli-${name}-${randomUUID()}`)
    const stored = await insertCliLoginCode(context.dbPort, {
        tenantId: context.alphaTenantId,
        orgId,
        userId,
        hash,
        codeChallenge: 'C'.repeat(43),
        redirectUri: 'http://127.0.0.1:53682/callback',
        label: name,
        expiresInDays: null,
        secondFactor: false,
        lifetimeMs: 5 * MINUTE_MS,
    })
    context.expect(stored).toBe('stored')
    return hash
}

/** A device login for `userId` in `orgId`, asked for and approved; its device code's hash. */
async function approvedDeviceLogin(context: RlsProofContext, orgId: string, userId: string, name: string) {
    const nonce = randomUUID()
    const deviceHash = hashOf(`revoke-dev-d-${name}-${nonce}`)
    const userHash = hashOf(`revoke-dev-u-${name}-${nonce}`)
    const { dbPort, alphaTenantId, expect } = context
    expect(
        await insertDeviceLogin(dbPort, {
            tenantId: alphaTenantId,
            deviceHash,
            userHash,
            label: name,
            networkKey: null,
            intervalSeconds: 5,
            lifetimeMs: 10 * MINUTE_MS,
        }),
    ).toBe('stored')
    expect(
        await decideDeviceLogin(dbPort, alphaTenantId, userHash, {
            approve: true,
            orgId,
            userId,
            tokenLabel: name,
            expiresInDays: null,
            secondFactor: false,
        }),
    ).toBe(true)
    return deviceHash
}

/** The app's change: `revokePersonalTokensIn` for `personId` in the alpha tenant, committed. */
function revokeAll(
    context: RlsProofContext,
    personId: string,
    orgId?: string,
    tenantScope = context.alphaTenantId,
): Promise<number> {
    const by = { actorUserId: `${personId}-admin`, credential: { kind: 'session' as const, id: null } }
    return context.dbPort.withTenant(tenantScope, (trx) =>
        revokePersonalTokensIn(context.dbPort, trx, {
            personId,
            code: 'role-removed',
            by,
            ...(orgId === undefined ? {} : { orgId }),
        }),
    )
}

async function proveRevokeInCancelsLogins(context: RlsProofContext, orgId: string, stamp: string): Promise<void> {
    const { dbPort, expect, alphaTenantId } = context
    const personId = `tok-in-logins-${stamp}`
    const [otherOrg] = await context.db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `tok-in-logins-b-${stamp}`, name: 'Tokens Org Logins B' })
        .returning('id')
        .execute()

    // approved and not yet traded: the revocation deletes the command-line code and the device login, so the trade
    // finds nothing and the poll names no request; in another team, with `orgId`, both are left alone
    const code = await approvedCliCode(context, orgId, personId, 'cli')
    const elsewhere = await approvedCliCode(context, otherOrg!.id, personId, 'cli-elsewhere')
    const device = await approvedDeviceLogin(context, orgId, personId, 'device')
    const deviceElsewhere = await approvedDeviceLogin(context, otherOrg!.id, personId, 'device-elsewhere')
    expect(await revokeAll(context, personId, orgId)).toBe(0)
    expect(await findCliLoginCode(dbPort, alphaTenantId, code)).toBe(null)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, device)).state).toBe('unknown')
    expect((await findCliLoginCode(dbPort, alphaTenantId, elsewhere))?.live).toBe(true)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceElsewhere)).state).toBe('approved')

    // a trade that had read its approval, checked it, and not yet made its token: the token's transaction finds the
    // approval gone and stores nothing
    const reading = await approvedCliCode(context, orgId, personId, 'cli-read')
    expect((await findCliLoginCode(dbPort, alphaTenantId, reading))?.live).toBe(true)
    const polled = await pollDeviceLoginRow(
        dbPort,
        alphaTenantId,
        await approvedDeviceLogin(context, orgId, personId, 'device-read'),
    )
    expect(polled.state).toBe('approved')
    expect(await revokeAll(context, personId)).toBe(0)
    const traded = await insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId: personId,
        label: 'traded',
        hash: hashOf(`revoke-traded-${stamp}`),
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: personId, credential: { kind: 'session', id: null }, via: 'cli-login' },
        spend: (trx) => takeCliLoginCodeIn(trx, alphaTenantId, reading),
    })
    expect(traded).toBe('spent')
    const collected = await insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId: personId,
        label: 'collected',
        hash: hashOf(`revoke-collected-${stamp}`),
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: personId, credential: { kind: 'session', id: null }, via: 'device-login' },
        spend: (trx) => claimDeviceLoginIn(trx, alphaTenantId, polled.state === 'approved' ? polled.id : ''),
    })
    expect(collected).toBe('spent')
    // and the every-team revocation took the other team's approvals too
    expect(await findCliLoginCode(dbPort, alphaTenantId, elsewhere)).toBe(null)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceElsewhere)).state).toBe('unknown')
    expect(JSON.stringify(await liveLabels(context, personId))).toBe(JSON.stringify([]))

    // an approval after the revocation is the person's new one: it trades for a live token
    const later = await approvedCliCode(context, orgId, personId, 'cli-later')
    const minted = await insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId: personId,
        label: 'later',
        hash: hashOf(`revoke-later-${stamp}`),
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: personId, credential: { kind: 'session', id: null }, via: 'cli-login' },
        spend: (trx) => takeCliLoginCodeIn(trx, alphaTenantId, later),
    })
    expect(typeof minted).toBe('object')
    expect(JSON.stringify(await liveLabels(context, personId))).toBe(JSON.stringify(['later']))
}

/**
 * Whether two transactions can be open at once: not on the simulated database, one connection behind a mutex, where a
 * proof that holds one open while another runs would wait on itself.
 */
async function runsTransactionsSideBySide({ db }: RlsProofContext): Promise<boolean> {
    const { rows } = await sql<{ version: string }>`SELECT version() AS version`.execute(db)
    return !/PGlite/i.test(rows[0]?.version ?? '')
}

/** A promise and the function that settles it, for holding a transaction open at a chosen point. */
function gate(): { opened: Promise<void>; open: () => void } {
    let open = () => {}
    const opened = new Promise<void>((resolve) => {
        open = resolve
    })
    return { opened, open }
}

/**
 * Waits until `work` has settled, or until `waiting` transactions wait for `key`'s lock (blocked behind the one this
 * proof holds, `work`'s among them), for at most ten seconds. Answers which came first, or `neither`: a proof that
 * expects the wait asserts `waiting`, so a lock that was never asked for cannot pass for one.
 */
async function settledOrWaiting(
    { db }: RlsProofContext,
    work: Promise<unknown>,
    key: string,
    waiting = 1,
): Promise<'settled' | 'waiting' | 'neither'> {
    let settled = false
    work.then(
        () => (settled = true),
        () => (settled = true),
    )
    for (let waited = 0; waited < 10_000; waited += 25) {
        if (settled) return 'settled'
        // A transaction-scoped advisory lock's 64-bit key is its class id (high 32 bits) and object id (low 32 bits).
        const { rows } = await sql<{ n: string | number }>`
            SELECT count(*) AS n FROM pg_catalog.pg_locks
            WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
              AND ((classid::bigint << 32) | objid::bigint) = pg_catalog.hashtextextended(${key}, 0)
        `.execute(db)
        if (Number(rows[0]?.n) >= waiting) return settled ? 'settled' : 'waiting'
        await new Promise((resolve) => setTimeout(resolve, 25))
    }
    return settled ? 'settled' : 'neither'
}

async function proveRevokeInRaces(context: RlsProofContext, orgId: string, stamp: string): Promise<void> {
    const { dbPort, expect, alphaTenantId } = context

    // a mint in flight, holding the person's lock with nothing stored yet: the revocation waits for it to commit, then
    // revokes its token
    const flying = `tok-in-race-mint-${stamp}`
    const atSpend = gate()
    const release = gate()
    const mint = insertPersonalToken(dbPort, {
        tenantId: alphaTenantId,
        orgId,
        userId: flying,
        label: 'in-flight',
        hash: hashOf(`race-mint-${stamp}`),
        expiresAt: null,
        secondFactor: false,
        audit: { actorUserId: flying, credential: { kind: 'session', id: null } },
        spend: async () => {
            atSpend.open()
            await release.opened
            return true
        },
    })
    await atSpend.opened
    const revoking = revokeAll(context, flying)
    expect(await settledOrWaiting(context, revoking, personalTokenLockKey(alphaTenantId, flying))).toBe('waiting')
    release.open()
    const [minted, revoked] = await Promise.all([mint, revoking])
    expect(typeof minted).toBe('object')
    expect(revoked).toBe(1)
    expect(JSON.stringify(await liveLabels(context, flying))).toBe(JSON.stringify([]))

    // a mint that has stored its token and not yet committed (READ COMMITTED hides the row from any other transaction):
    // the revocation waits for the commit, then sees the token and revokes it
    const stored = `tok-in-race-stored-${stamp}`
    const inserted = gate()
    const commit = gate()
    const holding = dbPort.withTenant(alphaTenantId, async (trx) => {
        await family.lockKey(trx, personalTokenLockKey(alphaTenantId, stored))
        await trx
            .insertInto('personal_tokens')
            .values({
                tenant_id: alphaTenantId,
                org_id: orgId,
                user_id: stored,
                label: 'uncommitted',
                token_hash: hashOf(`race-stored-${stamp}`),
            })
            .execute()
        inserted.open()
        await commit.opened
    })
    await inserted.opened
    const revokingStored = revokeAll(context, stored)
    expect(await settledOrWaiting(context, revokingStored, personalTokenLockKey(alphaTenantId, stored))).toBe('waiting')
    commit.open()
    await holding
    expect(await revokingStored).toBe(1)
    expect(JSON.stringify(await liveLabels(context, stored))).toBe(JSON.stringify([]))

    // the same, with the revocation's transaction scoped by another spelling of the tenant's uuid (braces, upper case,
    // no hyphens), which the isolation policies' `::uuid` cast reads as the same tenant: it takes the mint's lock
    const spelled = `tok-in-race-spelled-${stamp}`
    const spelledInserted = gate()
    const spelledCommit = gate()
    const spelledHolding = dbPort.withTenant(alphaTenantId, async (trx) => {
        await family.lockKey(trx, personalTokenLockKey(alphaTenantId, spelled))
        await trx
            .insertInto('personal_tokens')
            .values({
                tenant_id: alphaTenantId,
                org_id: orgId,
                user_id: spelled,
                label: 'uncommitted',
                token_hash: hashOf(`race-spelled-${stamp}`),
            })
            .execute()
        spelledInserted.open()
        await spelledCommit.opened
    })
    await spelledInserted.opened
    const otherSpelling = `{${alphaTenantId.replaceAll('-', '').toUpperCase()}}`
    const revokingSpelled = revokeAll(context, spelled, undefined, otherSpelling)
    expect(await settledOrWaiting(context, revokingSpelled, personalTokenLockKey(alphaTenantId, spelled))).toBe(
        'waiting',
    )
    spelledCommit.open()
    await spelledHolding
    expect(await revokingSpelled).toBe(1)
    expect(JSON.stringify(await liveLabels(context, spelled))).toBe(JSON.stringify([]))

    // approvals that reach the person's lock while the app's transaction is open wait for it to end, so they come
    // after the app's change and stand, as an approval made later would; neither is stored while it runs
    const approver = `tok-in-race-approve-${stamp}`
    const nonce = randomUUID()
    const deviceHash = hashOf(`race-device-d-${nonce}`)
    const userHash = hashOf(`race-device-u-${nonce}`)
    expect(
        await insertDeviceLogin(dbPort, {
            tenantId: alphaTenantId,
            deviceHash,
            userHash,
            label: 'race',
            networkKey: null,
            intervalSeconds: 5,
            lifetimeMs: 10 * MINUTE_MS,
        }),
    ).toBe('stored')
    const revokedIn = gate()
    const end = gate()
    const appChange = dbPort.withTenant(alphaTenantId, async (trx) => {
        await revokePersonalTokensIn(dbPort, trx, {
            personId: approver,
            code: 'role-removed',
            by: { actorUserId: `${approver}-admin` },
        })
        revokedIn.open()
        await end.opened
    })
    await revokedIn.opened
    const key = personalTokenLockKey(alphaTenantId, approver)
    const approvingCli = approvedCliCode(context, orgId, approver, 'cli-during')
    const cliEarly = await settledOrWaiting(context, approvingCli, key)
    const approvingDevice = decideDeviceLogin(dbPort, alphaTenantId, userHash, {
        approve: true,
        orgId,
        userId: approver,
        tokenLabel: 'race',
        expiresInDays: null,
        secondFactor: false,
    })
    // the command-line approval waits too: the device's is the second
    const deviceEarly = await settledOrWaiting(context, approvingDevice, key, 2)
    end.open()
    await appChange
    expect(JSON.stringify([cliEarly, deviceEarly])).toBe(JSON.stringify(['waiting', 'waiting']))
    expect((await findCliLoginCode(dbPort, alphaTenantId, await approvingCli))?.live).toBe(true)
    expect(await approvingDevice).toBe(true)
    expect((await pollDeviceLoginRow(dbPort, alphaTenantId, deviceHash)).state).toBe('approved')
}
