import { noteOrgRow, noteTenantRow } from '../db/session-org'

/**
 * For a unit test that replaces the kit's lookups (`vi.mock('@sssb/kit/db/org-lookup', …)` and
 * `@sssb/kit/db/tenant-lookup`): tells the kit which org row the session's slug names, as the real lookups would have
 * when they read it (safeinsights/sssb#377). `authorize(user, orgId, …)` and `abilityActorFromUser(user, orgId)` accept
 * an org id only when it is the row of the session's active org in the session's tenant, read by the kit's lookups; a
 * mocked lookup reads no row, so without this the route under test answers 403.
 *
 *     beforeEach(() => {
 *         h.tenantIdForSlug.mockResolvedValue('tenant-northwind')
 *         h.orgIdForSlug.mockResolvedValue('org-frontline')
 *         noteSessionOrg({ tenantSlug: 'northwind', tenantId: 'tenant-northwind', orgSlug: 'frontline', orgId: 'org-frontline' })
 *     })
 *
 * Pass the same ids the mocks answer and the slugs the test's user carries. A test that runs the real lookups over a
 * database needs none of this. Never call it outside a test: it is a statement about a row that no database checked.
 */
export function noteSessionOrg(row: { tenantSlug: string; tenantId: string; orgSlug: string; orgId: string }): void {
    noteTenantRow({ id: row.tenantId, slug: row.tenantSlug })
    noteOrgRow({ id: row.orgId, tenantId: row.tenantId, slug: row.orgSlug })
}
