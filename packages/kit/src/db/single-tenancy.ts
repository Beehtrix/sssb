import type { Kysely } from 'kysely'
import type { AuthSettings } from '../adapters/auth-tenancy'
import type { DB } from './schema'

/** What {@link provisionSingleTenancy} found for each row: `created` by this run, or `kept` as it already was. */
export type ProvisionedRow = 'created' | 'kept'

export interface ProvisionedRows {
    tenant: { slug: string; row: ProvisionedRow }
    homeOrg: { slug: string; row: ProvisionedRow }
}

/**
 * The rows a single-tenancy deployment with a fixed org source needs before anyone can sign in (safeinsights/sssb#1134):
 * the tenant `tenantSlug` names and, in it, the home org `homeOrgSlug` names. Real mode seeds nothing, so without them
 * every sign-in lands in no team. The Migrator calls this after the migrations (../adapters/real/migrate-handler.ts),
 * with the deployment's auth settings.
 *
 * - Only under `tenancy: 'single'` with `orgSource: 'fixed'`: those two settings name both rows. Under any other it
 *   does nothing and answers null. (A single tenancy over the provider's organizations needs its org rows bound to the
 *   provider's organizations by an operator, cutover row `auth-org-binding`, so a tenant row alone would not make it
 *   ready to sign in to.)
 * - Idempotent, and it never changes a row that exists: each insert is `ON CONFLICT DO NOTHING`, so a tenant or org an
 *   operator made by hand, or renamed since, keeps its id and name. A new row's name is its slug; rename it as the
 *   table's owner if the header should show another.
 * - Written by the connection it is handed, which is the migrating owner's: never inside `withTenant`, never as
 *   `app_user`, who holds only SELECT on `tenants` and may insert a team only in the tenant its transaction names.
 *   `organizations` enables row-level security without forcing it (migration 0018), so its owner writes past the
 *   policies, as the seed does.
 * - Both rows in one transaction, so a run that fails leaves neither.
 */
export async function provisionSingleTenancy(
    db: Kysely<DB>,
    settings: Pick<AuthSettings, 'tenancy' | 'orgSource'>,
): Promise<ProvisionedRows | null> {
    const { tenancy, orgSource } = settings
    if (tenancy.kind !== 'single' || orgSource.kind !== 'fixed') return null
    const { tenantSlug } = tenancy
    const { homeOrgSlug } = orgSource
    return db.transaction().execute(async (trx) => {
        const createdTenant = await trx
            .insertInto('tenants')
            .values({ slug: tenantSlug, name: tenantSlug })
            .onConflict((oc) => oc.column('slug').doNothing())
            .returning('id')
            .executeTakeFirst()
        const tenantId =
            createdTenant?.id ??
            (await trx.selectFrom('tenants').select('id').where('slug', '=', tenantSlug).executeTakeFirstOrThrow()).id
        const createdOrg = await trx
            .insertInto('organizations')
            .values({ tenant_id: tenantId, slug: homeOrgSlug, name: homeOrgSlug })
            .onConflict((oc) => oc.columns(['tenant_id', 'slug']).doNothing())
            .returning('id')
            .executeTakeFirst()
        return {
            tenant: { slug: tenantSlug, row: createdTenant ? 'created' : 'kept' },
            homeOrg: { slug: homeOrgSlug, row: createdOrg ? 'created' : 'kept' },
        }
    })
}
