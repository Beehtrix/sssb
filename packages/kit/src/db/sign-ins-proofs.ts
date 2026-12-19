import { randomBytes, randomUUID } from 'node:crypto'
import type { RlsProofSuite } from './rls-proofs'
import {
    FAILED_SIGN_IN_OWNER_CAP,
    FAILED_SIGN_IN_TEAM_CAP,
    FAILED_SIGN_IN_WINDOW_MS,
    recordFailedSignIn,
    recordSessionSignIn,
} from './sign-ins'
import { runWithTenant } from './with-tenant'

/**
 * The sign-in rows (migration 0041, safeinsights/sssb#959 and #108), on both drivers and in the owner pass, through the
 * writers' own statements (./sign-ins.ts) as `app_user`:
 * - a session's `sign-in.succeeded` is written once per tenant, team and session: a second write of the same session
 *   writes nothing; the same session hash in another team of the tenant, or in another tenant, is a row of its own;
 *   and none is written past its deadline, or while an erasure of the person runs or settles;
 * - a token's `sign-in.failed` is written once in its window: a second refusal inside it writes nothing, another token's
 *   writes its own, and one whose last row is older than the window writes again; and none is written past its
 *   deadline, or while an erasure of its owner runs or settles; and none once its owner holds `FAILED_SIGN_IN_OWNER_CAP`
 *   such rows in the team in the window, while another person's is written, nor once the team holds
 *   `FAILED_SIGN_IN_TEAM_CAP`, while another team's is written, until they are older than it (`capped`); a `standing`
 *   row is written past both;
 * - `app_user` still may not UPDATE or DELETE a row of the trail, these rows included: the insert's `ON CONFLICT DO
 *   NOTHING` asks no more than the INSERT it holds.
 *
 * Every row it writes, it deletes again over the privileged connection.
 */
export const signInsProofs: RlsProofSuite = async (context) => {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const [otherOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `sign-in-${stamp}`, name: 'Sign-ins Org' })
        .returning('id')
        .execute()
    const person = `sign-in-person-${stamp}`
    const session = randomBytes(8).toString('hex')
    const deadline = () => new Date(Date.now() + 60_000)
    const rows = () =>
        db
            .selectFrom('audit_events')
            .select(['id', 'tenant_id', 'org_id', 'action', 'actor_user_id', 'credential_kind', 'detail'])
            .where('actor_user_id', '=', person)
            .execute()
    try {
        // ---- sign-in.succeeded: once per tenant, team and session ----
        const sighting = { tenantId: alphaTenantId, orgId: alphaOrgId, userId: person, session }
        expect(await recordSessionSignIn(dbPort, sighting, deadline())).toBe('written')
        expect(await recordSessionSignIn(dbPort, sighting, deadline())).toBe('exists')
        expect(
            await recordSessionSignIn(dbPort, { ...sighting, startedAt: new Date().toISOString() }, deadline()),
        ).toBe('exists')
        expect(await recordSessionSignIn(dbPort, { ...sighting, orgId: otherOrg!.id }, deadline())).toBe('written')
        expect(
            await recordSessionSignIn(dbPort, { ...sighting, tenantId: demoTenantId, orgId: demoOrgId }, deadline()),
        ).toBe('written')
        const signedIn = (await rows()).filter((row) => row.action === 'sign-in.succeeded')
        expect(signedIn.length).toBe(3)
        expect(signedIn.filter((row) => row.tenant_id === alphaTenantId && row.org_id === alphaOrgId).length).toBe(1)
        expect(signedIn.every((row) => row.credential_kind === 'session')).toBe(true)
        expect(signedIn.every((row) => (row.detail as { session?: string }).session === session)).toBe(true)
        // A deadline already past writes nothing, in a team the session has no row in yet.
        const late = await db
            .insertInto('organizations')
            .values({ tenant_id: alphaTenantId, slug: `sign-in-late-${stamp}`, name: 'Sign-ins Late Org' })
            .returning('id')
            .executeTakeFirstOrThrow()
        expect(await recordSessionSignIn(dbPort, { ...sighting, orgId: late.id }, new Date(Date.now() - 1_000))).toBe(
            'late',
        )
        // A deadline further ahead than the lead the database allows is late too.
        expect(
            await recordSessionSignIn(dbPort, { ...sighting, orgId: late.id }, new Date(Date.now() + 10 * 60_000)),
        ).toBe('late')
        // Nor while an erasure of the person runs.
        const [erasure] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: alphaTenantId,
                kind: 'erase',
                state: 'running',
                subject_user_id: person,
                subject_emails: [`${person}@example.test`],
                requested_by: person,
            })
            .returning('id')
            .execute()
        expect(await recordSessionSignIn(dbPort, { ...sighting, orgId: late.id }, deadline())).toBe('erasing')
        // Nor while it settles (its last pass over what landed meanwhile).
        await db
            .updateTable('personal_data_requests')
            .set({ state: 'settling' })
            .where('id', '=', erasure!.id)
            .execute()
        expect(await recordSessionSignIn(dbPort, { ...sighting, orgId: late.id }, deadline())).toBe('erasing')
        await db
            .updateTable('personal_data_requests')
            .set({ state: 'cancelled' })
            .where('id', '=', erasure!.id)
            .execute()

        // ---- sign-in.failed: once per token in its window ----
        const token = randomUUID()
        const refused = {
            tenantId: alphaTenantId,
            orgId: alphaOrgId,
            userId: person,
            credentialId: token,
            reason: 'revoked' as const,
        }
        expect(await recordFailedSignIn(dbPort, refused, deadline())).toBe('written')
        expect(await recordFailedSignIn(dbPort, { ...refused, reason: 'expired' }, deadline())).toBe('recent')
        expect(await recordFailedSignIn(dbPort, { ...refused, credentialId: randomUUID() }, deadline())).toBe('written')
        // Another tenant's row for the same token id does not stand for this tenant's, and is not seen from it.
        expect(
            await recordFailedSignIn(dbPort, { ...refused, tenantId: demoTenantId, orgId: demoOrgId }, deadline()),
        ).toBe('written')
        // Once the token's last row is older than the window, the next refusal is written.
        await db
            .updateTable('audit_events')
            .set({ at: new Date(Date.now() - FAILED_SIGN_IN_WINDOW_MS - 60_000).toISOString() })
            .where('actor_user_id', '=', person)
            .where('action', '=', 'sign-in.failed')
            .where('tenant_id', '=', alphaTenantId)
            .where('credential_id', '=', token)
            .execute()
        expect(await recordFailedSignIn(dbPort, refused, deadline())).toBe('written')
        // A token with no row in its window writes nothing past its deadline, nor one too far ahead of the database's
        // clock, nor while an erasure of its owner runs or settles.
        const unrecorded = { ...refused, credentialId: randomUUID() }
        expect(await recordFailedSignIn(dbPort, unrecorded, new Date(Date.now() - 1_000))).toBe('late')
        expect(await recordFailedSignIn(dbPort, unrecorded, new Date(Date.now() + 10 * 60_000))).toBe('late')
        const [ownerErasure] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: alphaTenantId,
                kind: 'erase',
                state: 'running',
                subject_user_id: person,
                subject_emails: [`${person}@example.test`],
                requested_by: person,
            })
            .returning('id')
            .execute()
        expect(await recordFailedSignIn(dbPort, unrecorded, deadline())).toBe('erasing')
        await db
            .updateTable('personal_data_requests')
            .set({ state: 'settling' })
            .where('id', '=', ownerErasure!.id)
            .execute()
        expect(await recordFailedSignIn(dbPort, unrecorded, deadline())).toBe('erasing')
        await db
            .updateTable('personal_data_requests')
            .set({ state: 'cancelled' })
            .where('id', '=', ownerErasure!.id)
            .execute()
        const failed = (await rows()).filter((row) => row.action === 'sign-in.failed')
        expect(failed.length).toBe(4)
        expect(failed.every((row) => row.credential_kind === 'api-token')).toBe(true)

        // ---- the trail stays append-only for app_user ----
        for (const change of [
            (tenantId: string) =>
                runWithTenant(appDb, tenantId, (trx) =>
                    trx.updateTable('audit_events').set({ detail: null }).where('actor_user_id', '=', person).execute(),
                ),
            (tenantId: string) =>
                runWithTenant(appDb, tenantId, (trx) =>
                    trx.deleteFrom('audit_events').where('actor_user_id', '=', person).execute(),
                ),
        ]) {
            const refusal = await thrown(() => change(alphaTenantId))
            expect(/permission denied/i.test(refusal)).toBe(true)
        }
        expect((await rows()).length).toBe(7)

        // ---- sign-in.failed: about the owner's cap per person per team, and the team's, in the window ----
        const filler = `${person}-filler`
        // In batches: the Data API takes at most 64 KiB of SQL in one statement.
        const fill = async (actor: string, count: number) => {
            for (let done = 0; done < count; done += 100) {
                await db
                    .insertInto('audit_events')
                    .values(
                        Array.from({ length: Math.min(100, count - done) }, () => ({
                            tenant_id: alphaTenantId,
                            org_id: otherOrg!.id,
                            actor_user_id: actor,
                            action: 'sign-in.failed',
                            subject_type: 'PersonalToken',
                            credential_kind: 'api-token',
                            credential_id: randomUUID(),
                        })),
                    )
                    .execute()
            }
        }
        const ageAll = () =>
            db
                .updateTable('audit_events')
                .set({ at: new Date(Date.now() - FAILED_SIGN_IN_WINDOW_MS - 60_000).toISOString() })
                .where('org_id', '=', otherOrg!.id)
                .where('action', '=', 'sign-in.failed')
                .execute()
        const inOtherTeam = (userId: string) => ({
            ...refused,
            userId,
            orgId: otherOrg!.id,
            credentialId: randomUUID(),
        })
        // One person at their cap in the team: theirs is capped, another person's is written.
        await fill(filler, FAILED_SIGN_IN_OWNER_CAP)
        expect(await recordFailedSignIn(dbPort, inOtherTeam(filler), deadline())).toBe('capped')
        expect(await recordFailedSignIn(dbPort, inOtherTeam(`${filler}-2`), deadline())).toBe('written')
        // The team at its cap: everyone's is capped but a standing row; another team's is written.
        await fill(filler, FAILED_SIGN_IN_TEAM_CAP)
        expect(await recordFailedSignIn(dbPort, inOtherTeam(`${filler}-3`), deadline())).toBe('capped')
        expect(
            await recordFailedSignIn(dbPort, { ...inOtherTeam(`${filler}-3`), reason: 'standing' }, deadline()),
        ).toBe('written')
        expect(await recordFailedSignIn(dbPort, { ...refused, credentialId: randomUUID() }, deadline())).toBe('written')
        // Once the rows are older than the window, the same refusal is written.
        await ageAll()
        expect(await recordFailedSignIn(dbPort, inOtherTeam(filler), deadline())).toBe('written')
    } finally {
        await db.deleteFrom('audit_events').where('actor_user_id', '=', person).execute()
        await db.deleteFrom('audit_events').where('actor_user_id', 'like', `${person}-filler%`).execute()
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
