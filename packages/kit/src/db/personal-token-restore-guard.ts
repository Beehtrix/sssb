import { family } from './family'
import { revokeEveryLivePersonalTokenIn } from './personal-tokens'
import type { DbPort } from '../ports/db'

/**
 * The restore guard's database half (`personal_token_restore_guard`, `personal_tokens.revocation_noted`, migration
 * 0044, safeinsights/sssb#991). Internal: ../server-lib/personal-token-restore-guard.ts is the only caller, and it
 * keeps the storage half.
 */

/** Who the guard's revocations are recorded under: SSSB revoking tokens itself, as on a token's use. */
const GUARD_ACTOR = 'system:personal-tokens'

/** What one step of the guard did in a tenant, and the counter the database now holds. */
export type RestoreGuardStep =
    /** Nothing new: no revocation to note, the counter as it was. */
    | { kind: 'clean'; beat: number }
    /** Revocations noted for the first time; the counter moved on by one. */
    | { kind: 'noted'; beat: number; noted: number }
    /** Storage held a counter ahead of the database's: a restore. Every live token was revoked. */
    | { kind: 'restored'; beat: number; revoked: number }

/**
 * One step of the guard in the tenant, in one transaction with the tenant's counter row locked (made at 0 when missing).
 * `stored` is the counter storage holds, or null for none.
 *
 * A missing row reads as 0 whatever storage holds, so a restore to a backup taken before 0044, or before the tenant's
 * first step, is detected. So is anything else that loses the rows while storage keeps its objects (0044 rolled back and
 * run again, a database rebuilt beside the bucket): every live token is revoked, which is the safe answer. Clear
 * `personal-data-log/personal-tokens/` in storage alongside such a deliberate reset to avoid it.
 *
 * - `stored` ahead of the database's counter: the database was restored to before a revocation the guard had counted
 *   (storage only ever holds a value the database had committed, and the database's counter only grows). Every live
 *   token of the tenant is revoked (reason `restore`), every revocation is noted, and the counter is set past
 *   `stored`.
 * - Otherwise, every revocation not yet noted is noted, and when there was one the counter moves on by one.
 *
 * The caller writes the counter it returns to storage only after this has committed.
 */
export async function stepRestoreGuard(db: DbPort, tenantId: string, stored: number | null): Promise<RestoreGuardStep> {
    return db.withTenant(tenantId, async (trx) => {
        await trx
            .insertInto('personal_token_restore_guard')
            .values({ tenant_id: tenantId, beat: 0 })
            .onConflict((oc) => oc.column('tenant_id').doNothing())
            .execute()
        const row = await trx
            .selectFrom('personal_token_restore_guard')
            .select('beat')
            .where('tenant_id', '=', tenantId)
            .$call(family.lockRow)
            .executeTakeFirstOrThrow()
        const beat = Number(row.beat)
        const note = () =>
            trx
                .updateTable('personal_tokens')
                .set({ revocation_noted: true })
                .where('tenant_id', '=', tenantId)
                .where('revoked_at', 'is not', null)
                .where('revocation_noted', '=', false)
                .returning('id')
                .execute()
        if (stored !== null && stored > beat) {
            const revoked = await revokeEveryLivePersonalTokenIn(db, trx, tenantId, 'restore', {
                actorUserId: GUARD_ACTOR,
            })
            await note()
            const next = stored + 1
            await setBeat(next)
            return { kind: 'restored', beat: next, revoked }
        }
        const noted = (await note()).length
        if (noted === 0) return { kind: 'clean', beat }
        await setBeat(beat + 1)
        return { kind: 'noted', beat: beat + 1, noted }

        async function setBeat(value: number): Promise<void> {
            await trx
                .updateTable('personal_token_restore_guard')
                .set({ beat: value })
                .where('tenant_id', '=', tenantId)
                .execute()
        }
    })
}
