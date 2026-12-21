import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { noteSessionOrg } from '@sssb/kit/testing/session-org'
import { tenants } from '@/seed'
import { GET, POST } from './route'

// Real authorize (pure abilities) runs — only the adapters and data modules are faked. Low-entropy
// fixture ids/slugs (gitleaks): no hex, no UUIDs.
const h = vi.hoisted(() => ({
    requireUser: vi.fn(),
    tenantIdForSlug: vi.fn(),
    orgIdForSlug: vi.fn(),
    listItems: vi.fn(),
    withTenant: vi.fn(),
    recordAuditEventIn: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({ auth: { requireUser: h.requireUser }, db: { withTenant: h.withTenant } }))
vi.mock('@sssb/kit/db/tenant-lookup', () => ({ tenantIdForSlug: h.tenantIdForSlug }))
vi.mock('@sssb/kit/db/org-lookup', () => ({ orgIdForSlug: h.orgIdForSlug }))
vi.mock('@/domain/db/items', () => ({ listItems: h.listItems }))
vi.mock('@sssb/kit/db/audit', () => ({ recordAuditEventIn: h.recordAuditEventIn }))

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'user-ada',
        name: 'Dana Okoye',
        email: 'dana.okoye@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: tenants[0]!.slug,
        orgSlug: 'frontline',
        restricted: false,
        ...overrides,
    }
}

const listRequest = (query = '') => new Request(`http://localhost/api/items${query}`)

function post(body: string): Promise<Response> {
    return POST(
        new Request('http://localhost/api/items', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        }),
    )
}

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.requireUser.mockResolvedValue(user())
    h.tenantIdForSlug.mockResolvedValue('tenant-1')
    h.orgIdForSlug.mockResolvedValue('org-frontline')
    // The mocked lookups read no row, so the test tells the kit which row the session's org is.
    noteSessionOrg({
        tenantSlug: tenants[0]!.slug,
        tenantId: 'tenant-1',
        orgSlug: 'frontline',
        orgId: 'org-frontline',
    })
    h.listItems.mockResolvedValue({ items: [], nextCursor: null })
})

describe('GET /api/items (list)', () => {
    test('returns one page of the active org items, tenant- and org-scoped', async () => {
        h.listItems.mockResolvedValue({ items: [{ id: 'item-1', title: 'First' }], nextCursor: null })

        const response = await GET(listRequest())

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ items: [{ id: 'item-1', title: 'First' }], nextCursor: null })
        expect(h.listItems).toHaveBeenCalledWith(expect.anything(), 'tenant-1', 'org-frontline', {
            after: null,
            limit: expect.any(Number),
        })
    })

    test('a restricted member may still READ the list (Item read = sameOrg; only writes need !restricted)', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        const response = await GET(listRequest())

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ items: [], nextCursor: null })
    })

    test('403 for a person with the role none: no standing in the org, so no org-scoped read', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'none', restricted: true }))

        expect((await GET(listRequest())).status).toBe(403)
        expect(h.listItems).not.toHaveBeenCalled()
    })
})

describe('POST /api/items: a malformed body is a 400, never a 500', () => {
    test.each([['{'], ['null'], ['[]']])('a body %s that is not an object', async (body) => {
        expect((await post(body)).status).toBe(400)
        expect(h.withTenant).not.toHaveBeenCalled()
    })

    test.each([[JSON.stringify({ title: 5 })], [JSON.stringify({ title: '  ' })], [JSON.stringify({})]])(
        'a title that is not a non-empty string: %s',
        async (body) => {
            const response = await post(body)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'empty item' })
            expect(h.withTenant).not.toHaveBeenCalled()
        },
    )
})

describe('POST /api/items', () => {
    /** A transaction that answers the insert with a row, as `db.withTenant` hands one to the route. */
    const trx = {
        insertInto: () => ({
            values: () => ({
                returning: () => ({ executeTakeFirstOrThrow: () => Promise.resolve({ id: 'item-new', title: 'Fog' }) }),
            }),
        }),
    }

    beforeEach(() => {
        h.withTenant.mockImplementation((_tenantId: string, work: (t: unknown) => unknown) => work(trx))
    })

    test('writes the audit row on the transaction that adds the item', async () => {
        const response = await post(JSON.stringify({ title: 'Fog' }))

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ item: { id: 'item-new', title: 'Fog' } })
        expect(h.recordAuditEventIn).toHaveBeenCalledWith(expect.anything(), trx, {
            orgId: 'org-frontline',
            actorUserId: 'user-ada',
            credential: { kind: 'session', id: null },
            action: 'item.created',
            subjectType: 'Item',
            subjectId: 'item-new',
        })
    })

    test('403 for a restricted member, who may read the items but not add one', async () => {
        h.requireUser.mockResolvedValue(user({ role: 'restricted', restricted: true }))

        expect((await post(JSON.stringify({ title: 'Fog' }))).status).toBe(403)
        expect(h.withTenant).not.toHaveBeenCalled()
        expect(h.recordAuditEventIn).not.toHaveBeenCalled()
    })
})
