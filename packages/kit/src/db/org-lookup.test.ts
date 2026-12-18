import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import {
    orgIdentityForId,
    orgIdentityForSlug,
    orgIdForSlug,
    orgNameForSlugs,
    orgsForSlugInEveryTenant,
} from './org-lookup'
import { allTenantIds, tenantIdForSlug } from './tenant-lookup'

// Fixture seed (SSSB's own seam): `depot` is an org of tenant `harbor`; `wharf` belongs to `lakeside`.
const tmp = makeTestTmpDir('app-org-lookup-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

describe('orgIdentityForSlug', () => {
    test("returns one row's id and slug together, the pair abilityActorFromCredential takes", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const depot = await orgIdentityForSlug(fakeDb, harbor, 'depot')
        expect(depot).toEqual({ id: await orgIdForSlug(fakeDb, harbor, 'depot'), slug: 'depot', tenantId: harbor })
    })

    test("is null for another tenant's org, and for a slug no org has", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        expect(await orgIdentityForSlug(fakeDb, harbor, 'wharf')).toBeNull()
        expect(await orgIdentityForSlug(fakeDb, harbor, 'no-such-org')).toBeNull()
    })
})

describe('orgIdentityForId', () => {
    test("returns the row's id and slug for an org of the tenant, and null for another tenant's org", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const lakeside = (await tenantIdForSlug(fakeDb, 'lakeside'))!
        const depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
        const wharf = (await orgIdForSlug(fakeDb, lakeside, 'wharf'))!
        expect(await orgIdentityForId(fakeDb, harbor, depot)).toEqual({ id: depot, slug: 'depot', tenantId: harbor })
        expect(await orgIdentityForId(fakeDb, harbor, wharf)).toBeNull()
    })
})

describe('orgNameForSlugs', () => {
    test("returns the org row's name, within the named tenant only", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        expect(await orgNameForSlugs(fakeDb, 'harbor', 'depot')).toBe('Harbor Depot')
        expect(await orgNameForSlugs(fakeDb, 'lakeside', 'depot')).toBeNull()
        expect(await orgNameForSlugs(fakeDb, 'harbor', 'no-such-org')).toBeNull()
    })
})

describe('allTenantIds', () => {
    test("is every tenant's id, in id order", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const ids = [(await tenantIdForSlug(fakeDb, 'harbor'))!, (await tenantIdForSlug(fakeDb, 'lakeside'))!].sort()
        expect(await allTenantIds(fakeDb)).toEqual(ids.map((id) => ({ id })))
    })
})

// LAST in the file: it gives `lakeside` a `depot` of its own, as an owner (a seed, an operator) can.
describe('orgsForSlugInEveryTenant', () => {
    test("finds a team by slug with no tenant given, as one row's identity with its tenant", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const lakeside = (await tenantIdForSlug(fakeDb, 'lakeside'))!
        expect(await orgsForSlugInEveryTenant(fakeDb, 'wharf')).toEqual([
            { tenantSlug: 'lakeside', org: await orgIdentityForSlug(fakeDb, lakeside, 'wharf') },
        ])
        expect(await orgsForSlugInEveryTenant(fakeDb, 'no-such-org')).toEqual([])

        await fakeDb
            .getDb()
            .insertInto('organizations')
            .values({ tenant_id: lakeside, slug: 'depot', name: 'Lakeside Depot' })
            .execute()
        // A slug two tenants hold is two teams, one per tenant, each named by its own row: the caller chooses.
        expect(await orgsForSlugInEveryTenant(fakeDb, 'depot')).toEqual([
            { tenantSlug: 'harbor', org: await orgIdentityForSlug(fakeDb, harbor, 'depot') },
            { tenantSlug: 'lakeside', org: await orgIdentityForSlug(fakeDb, lakeside, 'depot') },
        ])
    })
})
