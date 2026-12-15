import { Kysely, sql } from 'kysely'

/**
 * Holds a team's UPDATE to the same rule as its INSERT: a request that changes a team's slug may not take one another
 * tenant's team holds (safeinsights/sssb#211).
 *
 * 0018's INSERT policy refuses a new team a slug another tenant holds, but its UPDATE policy only kept the row in the
 * request's tenant. `app_user` may update a team's `name` and `time_zone` (0018, 0027) and never its `slug`, so this
 * is defence in depth: if an app later grants `UPDATE (slug)`, a tenant still cannot rename its team onto another
 * tenant's slug. The inbound mail address no longer depends on it (it names the tenant, ../inbound-email.ts); the
 * slug is still how the identity provider and a person name a team, so the two policies keep one rule.
 *
 * Only a CHANGED slug is checked. A database may already hold one slug in two tenants (the table's owner, a seed or an
 * operator, skips these policies, and so did every write before 0018), and a team there must still be renamed or have
 * its time zone set. A policy cannot read the row's old values, but a subquery in it reads the table as it stood when
 * the statement began, before the statement's own changes: so `prior`, the same team's row with the same slug, exists
 * exactly when the update leaves the slug as it was.
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`DROP POLICY organizations_tenant_update ON organizations`.execute(db)
    await sql`
        CREATE POLICY organizations_tenant_update ON organizations
        FOR UPDATE
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (
            tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid
            AND (
                EXISTS (
                    SELECT 1 FROM organizations prior
                    WHERE prior.id = organizations.id AND prior.slug = organizations.slug
                )
                OR NOT EXISTS (
                    SELECT 1 FROM organizations other
                    WHERE other.slug = organizations.slug AND other.tenant_id <> organizations.tenant_id
                )
            )
        )
    `.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`DROP POLICY organizations_tenant_update ON organizations`.execute(db)
    await sql`
        CREATE POLICY organizations_tenant_update ON organizations
        FOR UPDATE
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)
}
