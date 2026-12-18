/**
 * What binds the org a session route hands `authorize(user, activeOrgId, …)` to the session itself
 * (safeinsights/sssb#377). A person's role comes from their session's ACTIVE org (`user.orgSlug`), so the org the
 * actor is judged in must be that org, never one the request names. `authorize` is synchronous and the session carries
 * the org's slug, not its row id, so it cannot look the id up itself; instead the kit's own lookups
 * (`tenantIdForSlug`, `orgIdForSlug`, `orgIdentityForSlug`, `orgIdentityForId`) note here every row they read, and
 * {@link isSessionOrg} accepts an id only when the row it names is the session's active org in the session's tenant.
 *
 * INTERNAL: no `exports` entry of `@sssb/kit` reaches this module. Outside the kit a row is noted only through
 * `noteSessionOrg` (`@sssb/kit/testing/session-org`), for a unit test that mocks the lookups, and every row forgotten
 * only through `forgetSessionOrgFacts` beside it, for a route test of a fresh instance; nothing yet fences that
 * subpath to tests (safeinsights/sssb#782). What it holds is a fact about a row (this id is the org with this slug in this tenant; this slug is the tenant with this id),
 * never a grant to anyone: whoever's lookup put it here, it is checked against the session in hand. A row is noted
 * again on every read, so a fact is as fresh as the last lookup, and a route looks its org up before it authorizes.
 * The maps hold one entry per org, per tenant and per org slug the process has read, which the database bounds (an
 * old slug's entry stays until that slug is read again or its org is read under another).
 */

/** Each org row read: its tenant's id and its slug, by its id. What tells a slug apart from another org's id. */
const orgs = new Map<string, { tenantId: string; slug: string }>()
/**
 * The id the latest read gave each slug, by tenant and slug. Overwritten on every read of the slug and dropped when a
 * lookup by slug finds no row, so an org deleted, or renamed off its slug, stops counting as that slug's org once the
 * slug is read again, or the org is read under its new slug; the session's own route reads its slug before it
 * authorizes. This is what an id is checked against.
 */
const current = new Map<string, string>()
/** Each tenant row read: its id, by its slug. */
const tenants = new Map<string, string>()

const slugKey = (tenantId: string, slug: string) => `${tenantId}\u0000${slug}`

/** Notes an `organizations` row a kit lookup read. */
export function noteOrgRow(row: { id: string; tenantId: string; slug: string }): void {
    // A row read under another slug than before was renamed: its old slug no longer names it.
    const before = orgs.get(row.id)
    if (before !== undefined && (before.tenantId !== row.tenantId || before.slug !== row.slug)) {
        const old = slugKey(before.tenantId, before.slug)
        if (current.get(old) === row.id) current.delete(old)
    }
    orgs.set(row.id, { tenantId: row.tenantId, slug: row.slug })
    current.set(slugKey(row.tenantId, row.slug), row.id)
}

/** Notes that a kit lookup found no org with this slug in this tenant: its last id no longer counts. */
export function noteNoOrgForSlug(tenantId: string, slug: string): void {
    current.delete(slugKey(tenantId, slug))
}

/**
 * Forgets every row noted, as a fresh server instance starts with none: for `forgetSessionOrgFacts`
 * (`@sssb/kit/testing/session-org`), a route test's model of a cold instance (safeinsights/sssb#949).
 */
export function forgetNotedRows(): void {
    orgs.clear()
    current.clear()
    tenants.clear()
}

/** Notes a `tenants` row a kit lookup read. */
export function noteTenantRow(row: { id: string; slug: string }): void {
    tenants.set(row.slug, row.id)
}

/**
 * Whether `org` names the session's active org: its slug (`user.orgSlug`, the anchor `canInActiveOrg` uses), or the id
 * the latest kit lookup of that slug, in the tenant `user.tenantSlug` names, read for it. False for anything else:
 * another org's slug or id, an id no kit lookup has read, an id read for an org of the same slug in another tenant, and
 * the id of an org that the slug named before a later read gave it another (or none). The slug itself is refused when
 * it is also the id of a row of another org that a lookup has read (a slug is free text); one this process has not read
 * is not known to be another org's, and is accepted as the slug. A person in no org (`orgSlug` '') is matched only by
 * ''. `abilityActorFromUser` asks this only of a person with standing.
 */
export function isSessionOrg(user: { orgSlug: string; tenantSlug: string }, org: string): boolean {
    // The slug itself, unless it is also the id of a row of another org (a slug is free text).
    if (org === user.orgSlug) {
        const row = orgs.get(org)
        return row === undefined || row.slug === user.orgSlug
    }
    if (user.orgSlug === '') return false
    const tenantId = tenants.get(user.tenantSlug)
    return tenantId !== undefined && current.get(slugKey(tenantId, user.orgSlug)) === org
}

/**
 * Why {@link isSessionOrg} refused `org`, when the cause is that this process has not read what it needs: the
 * session's tenant (`'unread-tenant'`) or the org id (`'unread-org'`), as when an app resolves either with a query of
 * its own or takes it from a lookup cached across requests, which never runs the kit's lookup on a fresh instance.
 * Null when the refusal is the ordinary one (another org's slug or id, which a lookup did read).
 */
export function unreadSessionOrg(
    user: { orgSlug: string; tenantSlug: string },
    org: string,
): 'unread-tenant' | 'unread-org' | null {
    if (org === user.orgSlug || user.orgSlug === '') return null
    if (!tenants.has(user.tenantSlug)) return 'unread-tenant'
    return orgs.has(org) ? null : 'unread-org'
}
