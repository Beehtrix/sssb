import { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient, parseInboundRecipient } from '../core/inbound-email'
import { intakeInboundEmail } from '../inbound-email/intake'
import type { AuthPort } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { family } from './family'
import { resolveInboundOrg } from './inbound-email'
import { migrateRegistryToLatest } from './migrate'
import { migrations } from './migrations'
import type { DB } from './schema'

// Mail addressed to one tenant's team is never filed in, nor refused because of, another tenant's team
// (safeinsights/sssb#211). A database of its own, so the test decides how many tenants there are: one first (the
// single-tenant shape resolves), then two holding the same team slug, written as the table's OWNER, which skips
// 0018's cross-tenant slug check exactly as a seed or an operator does (the issue's third path).
let db: Kysely<DB>
let port: DbPort
const ids: Record<string, string> = {}

/** Intake runs no handler here: the address names `nobody`, so intake files the row in the resolved tenant as
 *  `unmatched` and never reaches the auth port. */
const noAuth = {} as AuthPort

async function tenant(slug: string): Promise<string> {
    const row = await db.insertInto('tenants').values({ slug, name: slug }).returning('id').executeTakeFirstOrThrow()
    ids[slug] = row.id
    return row.id
}

async function team(tenantId: string, slug: string): Promise<string> {
    const row = await db
        .insertInto('organizations')
        .values({ tenant_id: tenantId, slug, name: slug })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

function address(tenantSlug: string | null, orgSlug: string): string {
    return formatInboundRecipient({ tenantSlug, orgSlug, handler: 'nobody', domain: DEMO_INBOUND_DOMAIN })
}

async function send(to: string) {
    return intakeInboundEmail(port, noAuth, {
        to,
        from: 'someone@example.test',
        senderVerdict: null,
        subject: `to ${to}`,
        bodyText: 'hello',
    })
}

/** Where a filed row landed: its tenant and team, read as the owner. */
async function filedAt(id: string) {
    return db
        .selectFrom('inbound_emails')
        .select(['tenant_id', 'org_id'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
}

async function resolve(to: string) {
    const parsed = parseInboundRecipient(to)
    if (!parsed) throw new Error(`unparseable: ${to}`)
    return resolveInboundOrg(port, parsed)
}

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
    // Migrating a fresh pglite takes seconds, more on a loaded machine.
}, 60_000)

afterAll(async () => {
    await db.destroy()
})

describe('resolveInboundOrg and intake, by tenant', () => {
    it('with ONE tenant, the single-tenant shape and the tenant-qualified one both reach its team', async () => {
        const harbor = await tenant('harbor')
        ids['harbor.depot'] = await team(harbor, 'depot')

        expect(await resolve(address(null, 'depot'))).toEqual({
            tenantId: harbor,
            tenantSlug: 'harbor',
            orgId: ids['harbor.depot'],
            orgSlug: 'depot',
        })
        expect((await resolve(address('harbor', 'depot')))?.orgId).toBe(ids['harbor.depot'])

        const outcome = await send(address(null, 'depot'))
        expect(outcome.stored).toBe(true)
        expect(await filedAt(outcome.id!)).toEqual({ tenant_id: harbor, org_id: ids['harbor.depot'] })
    })

    it('with TWO tenants holding the same slug, each address reaches its own tenant and the other is untouched', async () => {
        const harbor = ids['harbor']!
        const lakeside = await tenant('lakeside')
        ids['lakeside.depot'] = await team(lakeside, 'depot')

        const toHarbor = await send(address('harbor', 'depot'))
        const toLakeside = await send(address('lakeside', 'depot'))
        // Before #211 both matched the slug, and both were refused.
        expect(toHarbor.stored).toBe(true)
        expect(toLakeside.stored).toBe(true)
        expect(await filedAt(toHarbor.id!)).toEqual({ tenant_id: harbor, org_id: ids['harbor.depot'] })
        expect(await filedAt(toLakeside.id!)).toEqual({ tenant_id: lakeside, org_id: ids['lakeside.depot'] })
    })

    it('with two tenants, the single-tenant shape names no tenant and files nothing, even for a slug one holds', async () => {
        await team(ids['lakeside']!, 'only-here')
        const before = await db.selectFrom('inbound_emails').select('id').execute()
        for (const slug of ['depot', 'only-here']) {
            const outcome = await send(address(null, slug))
            expect(outcome).toMatchObject({ stored: false, id: null, status: 'unmatched' })
            expect(await resolve(address(null, slug))).toBeNull()
        }
        expect(await db.selectFrom('inbound_emails').select('id').execute()).toHaveLength(before.length)
    })

    it("a slug a deleted team gave up, taken by another tenant, never receives the first tenant's mail", async () => {
        const harbor = ids['harbor']!
        const lakeside = ids['lakeside']!
        const gone = await team(harbor, 'ferry')
        await db.deleteFrom('organizations').where('id', '=', gone).execute()
        const taken = await team(lakeside, 'ferry')

        const stale = await send(address('harbor', 'ferry'))
        expect(stale).toMatchObject({ stored: false, status: 'unmatched' })
        const lakesideRows = await db.selectFrom('inbound_emails').select('id').where('org_id', '=', taken).execute()
        expect(lakesideRows).toEqual([])

        // The new team's own address reaches it.
        const own = await send(address('lakeside', 'ferry'))
        expect(await filedAt(own.id!)).toEqual({ tenant_id: lakeside, org_id: taken })
    })

    it('an unknown tenant, or a team the named tenant does not hold, reaches nothing', async () => {
        await team(ids['lakeside']!, 'mill')
        expect(await resolve(address('nowhere', 'depot'))).toBeNull()
        expect(await resolve(address('harbor', 'mill'))).toBeNull()
        expect(await send(address('harbor', 'mill'))).toMatchObject({ stored: false, status: 'unmatched' })
    })

    it('under a fixed tenancy, the single-tenant shape names the configured tenant, however many the table holds', async () => {
        const lakeside = ids['lakeside']!
        expect(
            await resolveInboundOrg(port, { tenantSlug: null, orgSlug: 'depot' }, { fixedTenantSlug: 'lakeside' }),
        ).toMatchObject({
            tenantId: lakeside,
            orgId: ids['lakeside.depot'],
        })
        vi.stubEnv('AUTH_TENANCY', 'single')
        vi.stubEnv('AUTH_TENANT_SLUG', 'lakeside')
        try {
            const outcome = await send(address(null, 'depot'))
            expect(await filedAt(outcome.id!)).toEqual({ tenant_id: lakeside, org_id: ids['lakeside.depot'] })
            // lakeside's own team, by either shape; any other tenant's name reaches nothing, even for a team it holds
            expect(await send(address(null, 'ferry'))).toMatchObject({ stored: true })
            expect(await send(address('lakeside', 'ferry'))).toMatchObject({ stored: true })
            expect(await send(address('harbor', 'depot'))).toMatchObject({ stored: false, status: 'unmatched' })
            expect(await send(address(null, 'nowhere-team'))).toMatchObject({ stored: false, status: 'unmatched' })
            await team(ids['harbor']!, 'harbor-only')
            expect(await send(address(null, 'harbor-only'))).toMatchObject({ stored: false, status: 'unmatched' })
        } finally {
            vi.unstubAllEnvs()
        }
    })
})
