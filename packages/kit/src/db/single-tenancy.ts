import type { Kysely, Transaction } from 'kysely'
import type { AuthSettings } from '../adapters/auth-tenancy'
import { family } from './family'
import type { DB } from './schema'
import { transactionKeepingWorkError } from './with-tenant'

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
 * - It fills an EMPTY tenancy only. It makes the tenant only where the database holds no tenant at all, and the home
 *   org only where that tenant holds no org at all. A slug that names no row where others exist is a changed or
 *   mistyped setting, and making a new, empty tenant or team for it would quietly move everyone who signs in away from
 *   their data: it throws instead, naming what exists, and makes nothing, so the deploy fails until the setting or the
 *   rows are put right (a deliberate move to a new slug inserts its row by hand first).
 * - Idempotent, and it never changes a row that exists: a tenant or org an operator made by hand, or renamed since,
 *   keeps its id and name. A new row's name is its slug; rename it as the table's owner if the header should show
 *   another.
 * - Written by the connection it is handed, which is the migrating owner's: never inside `withTenant`, never as
 *   `app_user`, who holds only SELECT on `tenants` and may insert a team only in the tenant its transaction names.
 *   `organizations` enables row-level security without forcing it (migration 0018), so its owner writes past the
 *   policies, as the seed does.
 * - Both rows in one transaction, so a run that fails leaves neither, and a refusal is the error the deploy shows even
 *   when the rollback after it fails too (`transactionKeepingWorkError`). The transaction opens with a lock of its own,
 *   held to its end, so two runs at once (two deploys) take turns: the second reads what the first committed, and
 *   neither decides from a database the other is halfway through changing.
 */
export async function provisionSingleTenancy(
    db: Kysely<DB>,
    settings: Pick<AuthSettings, 'tenancy' | 'orgSource'>,
): Promise<ProvisionedRows | null> {
    const { tenancy, orgSource } = settings
    if (tenancy.kind !== 'single' || orgSource.kind !== 'fixed') return null
    const { tenantSlug } = tenancy
    const { homeOrgSlug } = orgSource
    return transactionKeepingWorkError(db, async (trx) => {
        await family.lockKey(trx, PROVISIONING_LOCK)
        const tenant = await ensureTenant(trx, tenantSlug)
        const homeOrg = await ensureHomeOrg(trx, tenant.id, tenantSlug, homeOrgSlug)
        return { tenant: { slug: tenantSlug, row: tenant.row }, homeOrg: { slug: homeOrgSlug, row: homeOrg } }
    })
}

/** The key of the lock each run holds for its transaction (`family.lockKey`, a transaction-scoped advisory lock). */
const PROVISIONING_LOCK = 'sssb:single-tenancy-provisioning'

/** At most this many existing slugs are named in a refusal. */
const NAMED = 5

const named = (slugs: string[]) =>
    slugs
        .slice(0, NAMED)
        .map((slug) => `"${slug}"`)
        .join(', ') + (slugs.length > NAMED ? ', …' : '')

async function ensureTenant(trx: Transaction<DB>, slug: string): Promise<{ id: string; row: ProvisionedRow }> {
    const existing = await trx.selectFrom('tenants').select('id').where('slug', '=', slug).executeTakeFirst()
    if (existing) return { id: existing.id, row: 'kept' }
    const others = await trx
        .selectFrom('tenants')
        .select('slug')
        .orderBy('slug')
        .limit(NAMED + 1)
        .execute()
    if (others.length > 0) {
        throw new Error(
            `single tenancy: AUTH_TENANT_SLUG is "${slug}", but the database's tenants are ${named(others.map((t) => t.slug))}. ` +
                'The Migrator makes the tenant only in a database that has none: set the slug of the tenant you mean, ' +
                'or insert the new tenant row as the tables’ owner first',
        )
    }
    const created = await trx
        .insertInto('tenants')
        .values({ slug, name: slug })
        .onConflict((oc) => oc.column('slug').doNothing())
        .returning('id')
        .executeTakeFirst()
    if (created) return { id: created.id, row: 'created' }
    // Made since the reads above by a writer that took no lock (an operator's insert): it is there now.
    const made = await trx.selectFrom('tenants').select('id').where('slug', '=', slug).executeTakeFirstOrThrow()
    return { id: made.id, row: 'kept' }
}

async function ensureHomeOrg(
    trx: Transaction<DB>,
    tenantId: string,
    tenantSlug: string,
    slug: string,
): Promise<ProvisionedRow> {
    const orgs = await trx
        .selectFrom('organizations')
        .select('slug')
        .where('tenant_id', '=', tenantId)
        .orderBy('slug')
        .execute()
    if (orgs.some((org) => org.slug === slug)) return 'kept'
    if (orgs.length > 0) {
        throw new Error(
            `single tenancy: AUTH_HOME_ORG_SLUG is "${slug}", but tenant "${tenantSlug}" holds the orgs ` +
                `${named(orgs.map((org) => org.slug))}. The Migrator makes the home org only in a tenant ` +
                'that has none: set the slug of the org you mean, or insert the new org row as the tables’ owner first',
        )
    }
    const created = await trx
        .insertInto('organizations')
        .values({ tenant_id: tenantId, slug, name: slug })
        .onConflict((oc) => oc.columns(['tenant_id', 'slug']).doNothing())
        .returning('id')
        .executeTakeFirst()
    return created ? 'created' : 'kept'
}
