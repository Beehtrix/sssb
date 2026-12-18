import { expect } from 'vitest'
import { forgetNotedRows, noteOrgRow, noteTenantRow } from '../db/session-org'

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

/**
 * For a route test of a fresh server instance (safeinsights/sssb#949): forgets every org and tenant row the kit's
 * lookups noted in this process, as a cold instance starts with none. `authorize(user, orgId, …)` then accepts an org id
 * only once a lookup of the request in hand has read its row again, so a route that takes the id another way (a query
 * of its own, a memo a wrapper filled on an earlier request, a lookup through another module that caches it) answers
 * 403 here as it would on a fresh instance in production, where in development another request had read the row.
 *
 *     it('serves a session on a fresh instance', async () => {
 *         expect((await GET(request())).status).toBe(200) // warms whatever the route keeps
 *         forgetSessionOrgFacts()
 *         expect((await GET(request())).status).toBe(200) // still served: the route looked its org up again
 *     })
 *
 * Run it for each kind of caller the route serves (a session, a person's token, a service caller), over a database
 * the real lookups read (the simulated one), not mocked lookups, which note nothing. What it does not model:
 *
 * - The app's own module state: it forgets the kit's facts alone, so a memo of yours keeps what it holds. That is what
 *   makes the second request above fail for a route that reads its id from such a memo.
 * - `vi.resetModules()`: after it, the route you import again loads a fresh copy of the kit, with nothing noted, but
 *   this function, imported before the reset, still reaches the old copy. Import it again too
 *   (`const { forgetSessionOrgFacts } = await import('@sssb/kit/testing/session-org')`) to reach the copy the route uses.
 * - Next's own caches (`unstable_cache`, `'use cache'`) and its module cache on a cold server: they do not run under
 *   Vitest. The conformance suite's `org-id-sources` check names a cache that outlives a request.
 * - A route the test does not request.
 *
 * It throws where no Vitest test file is running: outside Vitest with Vitest's own error, and inside it (a script run
 * by Vitest's runner but not as a test file) with its own. Importing this module still works anywhere.
 */
export function forgetSessionOrgFacts(): void {
    // Refused where no Vitest test file is running (outside Vitest, `getState` itself throws): on a server, forgetting
    // would leave the slug branch of the kit's check without the rows that tell a slug apart from another org's id
    // (safeinsights/sssb#797) until they are read again.
    if (!expect.getState().testPath) {
        throw new Error('forgetSessionOrgFacts: call it from a Vitest test file, never from code a server runs')
    }
    forgetNotedRows()
}
