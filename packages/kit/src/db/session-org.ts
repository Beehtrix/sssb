/**
 * What binds the org a session route hands `authorize(user, activeOrgId, …)` to the session itself
 * (safeinsights/sssb#377). A person's role comes from their session's ACTIVE org (`user.orgSlug`), so the org the
 * actor is judged in must be that org, never one the request names. `authorize` is synchronous and the session carries
 * the org's slug, not its row id, so it cannot look the id up itself; instead the kit's own lookups
 * (`tenantIdForSlug`, `orgIdForSlug`, `orgIdentityForSlug`, `orgIdentityForId`) note here every row they read, and
 * {@link isSessionOrg} accepts an id only when the row it names is the session's active org in the session's tenant.
 *
 * INTERNAL: no `exports` entry of `@sssb/kit` reaches this module. Outside the kit a row is noted only through
 * `noteSessionOrg` (`@sssb/kit/testing/session-org`), for a unit test that mocks the lookups; nothing yet fences that
 * subpath to tests (safeinsights/sssb#782). What it holds is a fact about a row (this id is the org with this slug in this tenant; this slug is the tenant with this id),
 * never a grant to anyone: whoever's lookup put it here, it is checked against the session in hand. A row is noted
 * again on every read, so a fact is as fresh as the last lookup, and a route looks its org up before it authorizes.
 * The maps hold one entry per org and per tenant the process has read, which the database bounds.
 */

/** Each org row read: its tenant's id and its slug, by its id. */
const orgs = new Map<string, { tenantId: string; slug: string }>()
/** Each tenant row read: its id, by its slug. */
const tenants = new Map<string, string>()

/** Notes an `organizations` row a kit lookup read. */
export function noteOrgRow(row: { id: string; tenantId: string; slug: string }): void {
    orgs.set(row.id, { tenantId: row.tenantId, slug: row.slug })
}

/** Notes a `tenants` row a kit lookup read. */
export function noteTenantRow(row: { id: string; slug: string }): void {
    tenants.set(row.slug, row.id)
}

/**
 * Whether `org` names the session's active org: its slug (`user.orgSlug`, the anchor `canInActiveOrg` uses), or the id
 * of the org row whose slug that is, in the tenant `user.tenantSlug` names, as a kit lookup read it. False for anything
 * else: another org's slug or id, an id no kit lookup has read, and an id read for an org of the same slug in another
 * tenant. The slug itself is refused when it is also the id of a row of another org that a lookup has read (a slug is
 * free text); one this process has not read is not known to be another org's, and is accepted as the slug. A person in
 * no org (`orgSlug` '') is matched only by ''. `abilityActorFromUser` asks this only of a person with standing.
 */
export function isSessionOrg(user: { orgSlug: string; tenantSlug: string }, org: string): boolean {
    const row = orgs.get(org)
    // The slug itself, unless it is also the id of a row of another org (a slug is free text).
    if (org === user.orgSlug) return row === undefined || row.slug === user.orgSlug
    if (user.orgSlug === '' || row === undefined || row.slug !== user.orgSlug) return false
    const tenantId = tenants.get(user.tenantSlug)
    return tenantId !== undefined && tenantId === row.tenantId
}
