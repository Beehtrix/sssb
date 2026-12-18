import type { DbPort } from '../ports/db'
import { noteTenantRow } from './session-org'

/**
 * Resolves a tenant slug (what sessions carry) to its uuid (what RLS scopes by). Reads the
 * tenant-less `tenants` infra table — the one legitimate raw-db read in request paths.
 */
export async function tenantIdForSlug(db: DbPort, slug: string): Promise<string | null> {
    // Cold-start guard: the fake db migrates+seeds lazily; don't read
    // the tenants table before that completes.
    await db.ready()
    const row = await db.getDb().selectFrom('tenants').select('id').where('slug', '=', slug).executeTakeFirst()
    if (row) noteTenantRow({ id: row.id, slug })
    return row?.id ?? null
}

/**
 * Every tenant's id, in id order (safeinsights/sssb#120): what work with no caller tenant walks, the scheduled tick's
 * drains (jobs, schedules, webhook deliveries, personal-data requests and the erasure log's replay) and the job
 * runners' sweeps, each then reading inside `withTenant`. Reads the tenant-less `tenants` infra table, which holds a
 * tenant's slug and name and nothing of its data.
 */
export async function allTenantIds(db: DbPort): Promise<{ id: string }[]> {
    await db.ready()
    return db.getDb().selectFrom('tenants').select('id').orderBy('id', 'asc').execute()
}
