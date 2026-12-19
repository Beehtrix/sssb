import type { DbPort } from '../ports/db'
import { noteNoOrgForSlug, noteOrgRow } from './session-org'

/**
 * Resolves an org slug (what sessions carry) to its uuid, scoped to the tenant it belongs to. Reads
 * the `organizations` infra table, readable across tenants: the same legitimate raw read as tenant-lookup. Org slugs
 * are unique per tenant, so the tenant scope keeps the lookup unambiguous even if two tenants ever
 * reuse a slug.
 */
export async function orgIdForSlug(db: DbPort, tenantId: string, orgSlug: string): Promise<string | null> {
    // Cold-start guard: the fake db migrates+seeds lazily; don't read before that completes.
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('slug', '=', orgSlug)
        .executeTakeFirst()
    if (row) noteOrgRow({ id: row.id, tenantId, slug: orgSlug })
    else noteNoOrgForSlug(tenantId, orgSlug)
    return row?.id ?? null
}

/**
 * The org rows holding any of `orgSlugs`, with the identity provider's id each is bound to (null while unbound,
 * migration 0026): in the tenant `tenantSlug` names when it is given, in every tenant when it is not. The same
 * cross-tenant raw read as {@link orgIdForSlug}; what the auth port checks a provider organization against before it
 * places anyone in an org (../adapters/configured-auth.ts, safeinsights/sssb#438).
 */
export async function orgBindingsForSlugs(
    db: DbPort,
    orgSlugs: readonly string[],
    tenantSlug?: string,
): Promise<{ id: string; tenantId: string; tenantSlug: string; slug: string; providerOrgId: string | null }[]> {
    if (orgSlugs.length === 0) return []
    await db.ready()
    let query = db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select([
            'organizations.id as id',
            'organizations.tenant_id as tenant_id',
            'tenants.slug as tenant_slug',
            'organizations.slug as slug',
            'organizations.provider_org_id as provider_org_id',
        ])
        .where('organizations.slug', 'in', [...orgSlugs])
    if (tenantSlug !== undefined) query = query.where('tenants.slug', '=', tenantSlug)
    const rows = await query.execute()
    return rows.map((row) => ({
        id: row.id,
        tenantId: row.tenant_id,
        tenantSlug: row.tenant_slug,
        slug: row.slug,
        providerOrgId: row.provider_org_id,
    }))
}

/** The brand only this module writes: a value of {@link OrgIdentity} came from {@link orgIdentityForSlug}. */
declare const fromOneRow: unique symbol

/**
 * An org's uuid AND slug, read together from ONE `organizations` row. `abilityActorFromCredential` reads a
 * person's standing by slug (the auth port names orgs that way) and applies it to the id every sameOrg
 * check compares, so a pair taken from two places could carry one org's role into another's.
 *
 * BRANDED: {@link orgIdentityForSlug} and {@link orgIdentityForId} are the only producers, so a hand-paired `{ id, slug }` literal does
 * not compile where one is expected. (A test may cast one; an app that casts has chosen to.)
 */
export interface OrgIdentity {
    readonly id: string
    readonly slug: string
    /**
     * The row's tenant, so the standing is read in it (safeinsights/sssb#802): a slug names one org within a tenant, and
     * under a multi tenancy another tenant may hold it too.
     */
    readonly tenantId: string
    readonly [fromOneRow]: true
}

/** {@link OrgIdentity} for a slug within a tenant, from one row; null when the tenant has no such org. */
export async function orgIdentityForSlug(db: DbPort, tenantId: string, orgSlug: string): Promise<OrgIdentity | null> {
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .select(['id', 'slug'])
        .where('tenant_id', '=', tenantId)
        .where('slug', '=', orgSlug)
        .executeTakeFirst()
    if (row) noteOrgRow({ id: row.id, tenantId, slug: row.slug })
    else noteNoOrgForSlug(tenantId, orgSlug)
    return row ? ({ id: row.id, slug: row.slug, tenantId } as OrgIdentity) : null
}

/**
 * {@link OrgIdentity} for an org's uuid within a tenant, from one row; null when the tenant has no such org. What a
 * credential that stores the org's id (a personal API token's row) is resolved with (@sssb/kit/server-lib/person-caller).
 */
export async function orgIdentityForId(db: DbPort, tenantId: string, orgId: string): Promise<OrgIdentity | null> {
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .select(['id', 'slug'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', orgId)
        .executeTakeFirst()
    if (row) noteOrgRow({ id: row.id, tenantId, slug: row.slug })
    return row ? ({ id: row.id, slug: row.slug, tenantId } as OrgIdentity) : null
}

/**
 * Resolves an org uuid back to its slug + name — the reverse of orgIdForSlug, same cross-tenant raw read.
 * Used by the scheduled digest handler, which knows its job's org_id but needs the slug to
 * list the org's members (`auth.listMembers`) and the name for the digest copy. Null when the org is gone.
 */
export async function orgForId(db: DbPort, orgId: string): Promise<{ slug: string; name: string } | null> {
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .select(['slug', 'name'])
        .where('id', '=', orgId)
        .executeTakeFirst()
    return row ?? null
}

/**
 * Every org holding `orgSlug`, in every tenant, each as an {@link OrgIdentity} with its tenant's slug, in tenant-slug
 * order (safeinsights/sssb#120): for a caller that must find a team before it knows the tenant, in real mode as in a
 * simulated world. A service caller whose credential names a team by slug alone is the case; one whose credential
 * names its tenant (a token carrying the tenant's slug, safeinsights/sssb#108) needs none of this, and looks the team
 * up in that tenant with {@link orgIdentityForSlug}.
 *
 * WHY A CALLER WITH NO TENANT MAY CALL IT. It reads the `organizations` and `tenants` infra tables, which every
 * request may read across tenants (`organizations_read` is `USING (true)`), and returns only what names a team: its id,
 * slug and tenant. It grants nothing, and no row of a tenant's own data is read. A slug names one team within a tenant
 * and may name one in several, so the caller chooses by what its credential proves, never by the first row: no row is
 * no such team, and more than one is a team it cannot place, which it refuses unless the credential names the tenant.
 * The org it chooses is then authorized like any other, on its id. Each row is noted as `orgIdentityForSlug`'s are
 * (./session-org.ts): a fact about the row, never a grant.
 */
export async function orgsForSlugInEveryTenant(
    db: DbPort,
    orgSlug: string,
): Promise<{ tenantSlug: string; org: OrgIdentity }[]> {
    await db.ready()
    const rows = await db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select([
            'organizations.id as id',
            'organizations.slug as slug',
            'organizations.tenant_id as tenant_id',
            'tenants.slug as tenant_slug',
        ])
        .where('organizations.slug', '=', orgSlug)
        .orderBy('tenants.slug', 'asc')
        .execute()
    return rows.map((row) => {
        noteOrgRow({ id: row.id, tenantId: row.tenant_id, slug: row.slug })
        return {
            tenantSlug: row.tenant_slug,
            org: { id: row.id, slug: row.slug, tenantId: row.tenant_id } as OrgIdentity,
        }
    })
}

/**
 * Every org across ALL tenants, joined to its tenant slug — the Simulator's inbound compose picker.
 * A raw cross-tenant read (the listSchedulesForWorld / listOrgsInTenant precedent), reaching past
 * the tenant RLS scope on purpose; the route gates it to simulated mode.
 */
export async function listOrgsForWorld(db: DbPort): Promise<{ slug: string; name: string; tenantSlug: string }[]> {
    await db.ready()
    const rows = await db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select(['organizations.slug as slug', 'organizations.name as name', 'tenants.slug as tenant_slug'])
        .orderBy('tenants.slug', 'asc')
        .orderBy('organizations.name', 'asc')
        .execute()
    return rows.map((r) => ({ slug: r.slug, name: r.name, tenantSlug: r.tenant_slug }))
}

/**
 * All orgs (teams) in one tenant, for the cross-org request target picker. Reads the cross-tenant-readable
 * `organizations` infra table — the same legitimate raw read as orgIdForSlug — so it lists every team
 * in the caller's tenant regardless of which one they're acting in. The route strips the active org
 * from the result (you don't request from yourself); the table CHECK is the backstop.
 */
export async function listOrgsInTenant(
    db: DbPort,
    tenantId: string,
): Promise<{ id: string; slug: string; name: string }[]> {
    await db.ready()
    return db
        .getDb()
        .selectFrom('organizations')
        .select(['id', 'slug', 'name'])
        .where('tenant_id', '=', tenantId)
        .orderBy('name', 'asc')
        .execute()
}

/**
 * An org's display name, by its tenant's slug and its own: the same cross-tenant raw read of the `organizations` infra
 * table as the lookups above. The auth port's fixed org source names its home org with it (`listMyOrgs`), since the
 * port knows the org only by slug. Null when the tenant has no such org.
 */
export async function orgNameForSlugs(db: DbPort, tenantSlug: string, orgSlug: string): Promise<string | null> {
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select('organizations.name as name')
        .where('tenants.slug', '=', tenantSlug)
        .where('organizations.slug', '=', orgSlug)
        .executeTakeFirst()
    return row?.name ?? null
}
