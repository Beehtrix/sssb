import { canonicalTimeZone } from '../core/time-zone'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'

/**
 * An org's display time zone (`organizations.time_zone`, migration 0027; safeinsights/sssb#454), by its tenant's slug
 * and its own: the same cross-tenant raw read of the `organizations` infra table as `orgNameForSlugs`
 * (./org-lookup.ts). What the display zone's org layer reads for the session's active org
 * (`@sssb/kit/server-lib/display-time-zone`). Null when the org has none, the tenant has no such org, or the stored
 * value is not a zone this runtime knows (the column's CHECK holds its shape, not the zone database's contents).
 */
export async function orgTimeZoneForSlugs(db: DbPort, tenantSlug: string, orgSlug: string): Promise<string | null> {
    if (tenantSlug === '' || orgSlug === '') return null
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select('organizations.time_zone as time_zone')
        .where('tenants.slug', '=', tenantSlug)
        .where('organizations.slug', '=', orgSlug)
        .executeTakeFirst()
    return canonicalTimeZone(row?.time_zone) ?? null
}

/** An org's display time zone by its id, read inside the tenant (`withTenant`); null when it has none. */
export async function orgTimeZone(db: DbPort, tenantId: string, orgId: string): Promise<string | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx.selectFrom('organizations').select('time_zone').where('id', '=', orgId).executeTakeFirst(),
    )
    return canonicalTimeZone(row?.time_zone) ?? null
}

/** `setOrgTimeZone` was handed a value that is not an IANA zone name (nor null). */
export class InvalidTimeZoneError extends Error {
    constructor(value: unknown) {
        super(`not an IANA time zone name: ${JSON.stringify(value)}`)
        this.name = 'InvalidTimeZoneError'
    }
}

/**
 * Sets an org's display time zone, or clears it with null, as `app_user` inside the tenant (`withTenant`), so the row
 * must be one of the tenant's (migration 0018's update policy; another tenant's row is untouched), and records
 * `org.time-zone-set` in the same transaction with the zone (or null) as its detail. Stores the runtime's own spelling
 * (`america/chicago` becomes `America/Chicago`). Throws {@link InvalidTimeZoneError} for anything else, before it writes.
 *
 * It does not authorize. The route that calls it authorizes first, on its own path:
 * `authorize(user, user.orgSlug, 'update', { type: 'Org', orgId: user.orgSlug })`, which admits the org's admins (and,
 * under a fixed org source, where the ordinary rule admits no one, only a manage-all operator: an app there authorizes
 * its own people on a subject of its own; `../core/abilities.ts`, `../authz/authorize.ts`). Returns the zone stored, or
 * undefined when the tenant has no such org (nothing is written or recorded).
 */
export async function setOrgTimeZone(
    db: DbPort,
    input: { tenantId: string; orgId: string; timeZone: string | null; actorUserId: string },
): Promise<{ timeZone: string | null } | undefined> {
    const { tenantId, orgId, timeZone, actorUserId } = input
    const zone = timeZone === null ? null : canonicalTimeZone(timeZone)
    if (zone === undefined) throw new InvalidTimeZoneError(timeZone)
    return db.withTenant(tenantId, async (trx) => {
        const result = await trx
            .updateTable('organizations')
            .set({ time_zone: zone })
            .where('id', '=', orgId)
            .executeTakeFirst()
        if (Number(result.numUpdatedRows) === 0) return undefined
        await recordAuditEventIn(db, trx, {
            orgId,
            actorUserId,
            action: 'org.time-zone-set',
            subjectType: 'Org',
            subjectId: orgId,
            detail: { timeZone: zone },
        })
        return { timeZone: zone }
    })
}
