import type { Alongside, DbPort } from '@sssb/kit/ports/db'

/**
 * The fixture's one product write — the tenant-scoped INSERT its inbound-email handler performs, in the
 * same shape a real app's domain module would have it: `db.withTenant()` only, never `getDb()`. `alongside` runs in the
 * same transaction, after the insert: the docket's audit row.
 */
export async function insertDocket(
    db: DbPort,
    input: { tenantId: string; orgId: string; label: string; body: string; createdByUserId: string },
    alongside?: Alongside<{ id: string }>,
): Promise<{ id: string }> {
    return db.withTenant(input.tenantId, async (trx) => {
        const docket = await trx
            .insertInto('dockets')
            .values({
                tenant_id: input.tenantId,
                org_id: input.orgId,
                label: input.label,
                body: input.body,
                created_by_user_id: input.createdByUserId,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        await alongside?.(trx, docket)
        return docket
    })
}

/**
 * Marks one docket of one team `flagged` — the fixture's own preset operation kind, `docket.flag`, does
 * this to the docket an earlier `inbound` step opened (app-config/presets/operations/docket-flag). Scoped
 * by org as well as by tenant, so an id from another team updates nothing: false, never a cross-team write.
 */
export async function flagDocket(
    db: DbPort,
    input: { tenantId: string; orgId: string; docketId: string },
    alongside?: Alongside<{ id: string }>,
): Promise<boolean> {
    return db.withTenant(input.tenantId, async (trx) => {
        const row = await trx
            .updateTable('dockets')
            .set({ status: 'flagged' })
            .where('id', '=', input.docketId)
            .where('org_id', '=', input.orgId)
            .returning('id')
            .executeTakeFirst()
        if (row) await alongside?.(trx, row)
        return row !== undefined
    })
}
