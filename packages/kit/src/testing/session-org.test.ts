import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { abilityActorFromUser } from '../authz/authorize'
import { unreadSessionOrg } from '../db/session-org'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { DbPort } from '../ports/db'
import type { AuthUser } from '../ports/auth'
import { ForbiddenError } from '../ports/errors'
import { forgetSessionOrgFacts, noteSessionOrg } from './session-org'
import { makeTestTmpDir } from './tmp-dir'

/**
 * `forgetSessionOrgFacts` models a fresh server instance in a route test (safeinsights/sssb#949): a route that looks
 * its org up on each request is served after it, and one that takes the id past the kit's lookups, which development
 * lets through once another request has read the row, is refused as it would be on a cold instance. The "routes" here
 * are the three shapes, over the fixture's simulated world (`depot` of tenant `harbor`).
 */

const fakeDb = async (): Promise<DbPort> => (await import('../adapters/fake/db')).fakeDb

const tmp = makeTestTmpDir('app-session-org-')
// The first read migrates and seeds the simulated world, which under a loaded run takes longer than a test may: here,
// with a hook's own allowance, so no test carries it.
beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    await tenantIdForSlug(await fakeDb(), 'harbor')
}, 120_000)
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const lead: AuthUser = {
    id: 'fixture-lead',
    name: 'Fixture Lead',
    email: 'lead@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}

/** A route's answer: 200 when the person is judged in the org the route resolved, 403 when the kit refuses it. */
async function answer(resolve: (db: DbPort) => Promise<string>): Promise<number> {
    const orgId = await resolve(await fakeDb())
    try {
        abilityActorFromUser(lead, orgId)
        return 200
    } catch (error) {
        if (error instanceof ForbiddenError) return 403
        throw error
    }
}

/** The kit's way: both lookups on every request. */
async function lookedUp(db: DbPort): Promise<string> {
    const tenantId = (await tenantIdForSlug(db, lead.tenantSlug))!
    return (await orgIdForSlug(db, tenantId, lead.orgSlug))!
}

/** A query of the app's own, which notes nothing. */
async function ownQuery(db: DbPort): Promise<string> {
    const tenantId = (await tenantIdForSlug(db, lead.tenantSlug))!
    const row = await db.withTenant(tenantId, (trx) =>
        trx.selectFrom('organizations').select('id').where('slug', '=', lead.orgSlug).executeTakeFirstOrThrow(),
    )
    return row.id
}

/** A memo a module keeps across requests, filled by the kit's lookups the first time. */
const memo = new Map<string, string>()
async function memoised(db: DbPort): Promise<string> {
    const known = memo.get(lead.orgSlug)
    if (known !== undefined) return known
    const id = await lookedUp(db)
    memo.set(lead.orgSlug, id)
    return id
}

describe('forgetSessionOrgFacts', () => {
    test('a route that looks its org up on each request is served on a fresh instance', async () => {
        forgetSessionOrgFacts()
        expect(await answer(lookedUp)).toBe(200)
        forgetSessionOrgFacts()
        expect(await answer(lookedUp)).toBe(200)
    })

    test("an id from a query of the app's own passes after another request read the row, and not on a fresh instance", async () => {
        expect(await answer(lookedUp)).toBe(200)
        // Development: another request's lookup noted the rows, so the id passes.
        expect(await answer(ownQuery)).toBe(200)
        forgetSessionOrgFacts()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            expect(await answer(ownQuery)).toBe(403)
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('SSSB authorize: refused an org'))
        } finally {
            warn.mockRestore()
        }
    })

    test("a memo the app keeps is refused once the kit's facts are forgotten, which a fresh instance's lookups would not be", async () => {
        memo.clear()
        expect(await answer(memoised)).toBe(200)
        forgetSessionOrgFacts()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            expect(await answer(memoised)).toBe(403)
        } finally {
            warn.mockRestore()
        }
    })

    test('forgets what noteSessionOrg noted too', async () => {
        noteSessionOrg({ tenantSlug: 'harbor', tenantId: 'tenant-noted', orgSlug: 'depot', orgId: 'org-noted' })
        expect(() => abilityActorFromUser(lead, 'org-noted')).not.toThrow()
        forgetSessionOrgFacts()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            expect(() => abilityActorFromUser(lead, 'org-noted')).toThrow(ForbiddenError)
            // The tenant is forgotten too, not only the org: the kit says the session's tenant was never read.
            expect(unreadSessionOrg(lead, 'org-noted')).toBe('unread-tenant')
        } finally {
            warn.mockRestore()
        }
    })

    test('throws where no Vitest test file is running, as on a server', () => {
        const state = vi
            .spyOn(expect, 'getState')
            .mockReturnValue({ ...expect.getState(), testPath: undefined } as unknown as ReturnType<
                typeof expect.getState
            >)
        try {
            expect(() => forgetSessionOrgFacts()).toThrow(/call it from a Vitest test file/)
        } finally {
            state.mockRestore()
        }
    })

    test('after vi.resetModules, reaches the fresh copy of the kit only when imported again', async () => {
        vi.resetModules()
        const fresh = await import('../db/session-org')
        fresh.noteTenantRow({ id: 'tenant-fresh', slug: 'harbor' })
        fresh.noteOrgRow({ id: 'org-fresh', tenantId: 'tenant-fresh', slug: 'depot' })
        // The copy imported at the top of this file is the one before the reset.
        forgetSessionOrgFacts()
        expect(fresh.isSessionOrg(lead, 'org-fresh')).toBe(true)
        const again = await import('./session-org')
        again.forgetSessionOrgFacts()
        expect(fresh.isSessionOrg(lead, 'org-fresh')).toBe(false)
    })
})
