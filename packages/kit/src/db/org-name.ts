import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'

/**
 * Renames an org's row (`organizations.name`) as `app_user` inside the tenant (`withTenant`), so only one of the
 * tenant's own rows can change (migration 0018's update policy and its grant on the name column alone; another tenant's
 * row is untouched), and records `org.renamed` in the same transaction. What reads a team's name without a session (a
 * digest, an email, a caller with no membership in the team: `orgNameForSlugs` and `orgForId` in ./org-lookup.ts) reads
 * this row, so a rename at the identity provider is not one until the row follows: `renameTeam`
 * (`@sssb/kit/server-lib/team`) renames both (safeinsights/sssb#123).
 *
 * It does not authorize: the route that calls it has (`renameTeamPUT` in `@sssb/kit/server-lib/team-handlers`:
 * `authorize(user, scope.orgId, 'update', { type: 'Org', orgId: scope.orgId })`).
 * True when the row was renamed, false when the tenant has no such org (nothing is written or recorded).
 */
export async function setOrgName(
    db: DbPort,
    input: { tenantId: string; orgId: string; name: string; actorUserId: string },
): Promise<boolean> {
    const { tenantId, orgId, name, actorUserId } = input
    return db.withTenant(tenantId, async (trx) => {
        const result = await trx.updateTable('organizations').set({ name }).where('id', '=', orgId).executeTakeFirst()
        if (Number(result.numUpdatedRows) === 0) return false
        // The name itself stays out of the detail: the row holds it, and an audit row is never rewritten.
        await recordAuditEventIn(db, trx, {
            orgId,
            actorUserId,
            action: 'org.renamed',
            subjectType: 'Org',
            subjectId: orgId,
        })
        return true
    })
}
