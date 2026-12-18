import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient } from '../core/inbound-email'

/**
 * safeinsights/sssb#802: under a multi tenancy, a team whose slug another tenant also holds keeps its members. The
 * fixture's `depot` (tenant `harbor`) is bound to the simulated provider organization holding the slug; this file's
 * world gives `lakeside` a `depot` of its own, which no provider organization can stand for (the provider names its
 * organizations one per slug). Mail goes through the configured auth port, as a deployment's does, to the fixture's
 * real `support` handler, which matches the sender through `ctx.auth.listMembers(ctx.orgSlug)`.
 */
const SIGNED = { dkimPass: ['example.test'] }
const ADA = 'ada.keeper@example.test' // seed admin of `depot` (tenant `harbor`)

const tmp = makeTestTmpDir('app-inbound-twin-slug-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

/** The world, with a `depot` in `lakeside` as well: an owner's row, as a seed or an operator makes one. */
async function twinWorld() {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const db = fakeDb.getDb()
    const lakeside = await db
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'lakeside')
        .executeTakeFirstOrThrow()
    await db
        .insertInto('organizations')
        .values({ tenant_id: lakeside.id, slug: 'depot', name: 'Lakeside Depot' })
        .onConflict((oc) => oc.columns(['tenant_id', 'slug']).doNothing())
        .execute()
    const depots = await db
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select(['tenants.slug as tenant', 'organizations.provider_org_id as bound'])
        .where('organizations.slug', '=', 'depot')
        .orderBy('tenants.slug')
        .execute()
    // Two rows hold the slug, and only `harbor`'s is bound: the case the port read as "no team" before.
    expect(depots).toEqual([
        { tenant: 'harbor', bound: 'org_sim_depot' },
        { tenant: 'lakeside', bound: null },
    ])
    const { simulatedAuth } = await import('../adapters/fake/simulated-auth')
    const { intakeInboundEmail } = await import('./intake')
    return { fakeDb, auth: simulatedAuth(), intakeInboundEmail }
}

const support = (tenantSlug: string) =>
    formatInboundRecipient({ tenantSlug, orgSlug: 'depot', handler: 'support', domain: DEMO_INBOUND_DOMAIN })

describe('a team whose slug another tenant also holds, under a multi tenancy', () => {
    test("matches its member's mail, through the configured port, and opens the docket", async () => {
        const { fakeDb, auth, intakeInboundEmail } = await twinWorld()
        const outcome = await intakeInboundEmail(fakeDb, auth, {
            to: support('harbor'),
            from: `"Ada Keeper" <${ADA}>`,
            senderVerdict: SIGNED,
            subject: 'Twin slug',
            bodyText: 'filed in harbor',
        })
        expect(outcome).toMatchObject({ status: 'handled', handler: 'support' })
        expect(outcome.subjectId).toBeTruthy()
    })

    test("gives the other tenant's team none of the provider organization's members", async () => {
        const { fakeDb, auth, intakeInboundEmail } = await twinWorld()
        const outcome = await intakeInboundEmail(fakeDb, auth, {
            to: support('lakeside'),
            from: `"Ada Keeper" <${ADA}>`,
            senderVerdict: SIGNED,
            subject: 'Twin slug',
            bodyText: 'not a member here',
        })
        expect(outcome.status).toBe('unmatched')
    })

    test('lists the team in its own tenant, and no team by the slug alone', async () => {
        const { fakeDb, auth } = await twinWorld()
        const harbor = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const ada = (members: { email: string }[]) => members.some((m) => m.email === ADA)
        expect(ada(await auth.listMembers('depot', { tenantSlug: 'harbor' }))).toBe(true)
        expect(ada(await auth.listMembers('depot', { tenantId: harbor.id }))).toBe(true)
        expect(await auth.listMembers('depot', { tenantSlug: 'lakeside' })).toEqual([])
        expect(await auth.listMembers('depot')).toEqual([])
    })
})
