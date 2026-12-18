import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient } from '../core/inbound-email'
import type { EmailMessage } from '../ports/email'

/**
 * safeinsights/sssb#802: under a multi tenancy, a team whose slug another tenant also holds keeps its members. The
 * fixture's `depot` (tenant `harbor`) is bound to the simulated provider organization holding the slug; this file's
 * world gives `lakeside` a `depot` of its own, which no provider organization can stand for (the provider names its
 * organizations one per slug). Every path goes through the configured auth port over the simulated provider, as a simulated world's does (the
 * mocked registry hands over the world's own database and port, and only the digest's copy is stubbed):
 * inbound mail to the fixture's real `support` handler (`ctx.auth.listMembers(ctx.orgSlug)`), a credential's standing
 * (`abilityActorFromCredential`), team management (`renameTeam`) and a job handler's `ctx.auth` (the digest).
 */
// The registry (`./index`) is a server-only module that plain vitest cannot load; team management reads its ports from
// it, so it is the simulated world's own here: the fake database and the configured port over the fake.
vi.mock('./index', async () => ({
    db: (await import('./fake/db')).fakeDb,
    auth: (await import('./fake/simulated-auth')).simulatedAuth(),
}))
// `getTranslations` runs only inside a server render; the digest's copy is not what this file proves.
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }))

const SIGNED = { dkimPass: ['example.test'] }
const ADA = 'ada.keeper@example.test' // seed admin of `depot` (tenant `harbor`)

const tmp = makeTestTmpDir('app-twin-org-slug-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

/** The world, with a `depot` in `lakeside` as well: an owner's row, as a seed or an operator makes one. */
async function twinWorld() {
    const { fakeDb } = await import('./fake/db')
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
    const { simulatedAuth } = await import('./fake/simulated-auth')
    const { intakeInboundEmail } = await import('../inbound-email/intake')
    const harbor = await db.selectFrom('tenants').select('id').where('slug', '=', 'harbor').executeTakeFirstOrThrow()
    const { orgIdentityForSlug } = await import('../db/org-lookup')
    const depot = (await orgIdentityForSlug(fakeDb, harbor.id, 'depot'))!
    return { fakeDb, auth: simulatedAuth(), intakeInboundEmail, harborId: harbor.id, depot }
}

// The world's first start (migrations, the seed) is slow on a loaded machine: paid here, not inside a test's timeout.
beforeAll(async () => {
    await twinWorld()
}, 120_000)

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

    test("gives a credential of the team's member standing, read in the org's own tenant", async () => {
        const { auth, depot } = await twinWorld()
        const { abilityActorFromCredential } = await import('../authz/authorize')
        // The bare configured port, not a handler's scoped `ctx.auth`: the tenant comes from the identity alone.
        const actor = await abilityActorFromCredential(auth, {
            userId: 'fixture-lead',
            org: depot,
            credential: { kind: 'inbound-email', id: 'twin-credential' },
        })
        expect(actor).toMatchObject({ kind: 'person', userId: 'fixture-lead', role: 'admin', activeOrgId: depot.id })
    })

    test("renames the team: team management reads the team's own tenant", async () => {
        const { fakeDb, harborId, depot } = await twinWorld()
        const { renameTeam } = await import('../server-lib/team')
        await renameTeam(
            { tenantId: harborId, orgId: depot.id, orgSlug: 'depot' },
            {
                actorUserId: 'fixture-lead',
                name: 'Harbor Depot, renamed',
            },
        )
        const row = await fakeDb
            .getDb()
            .selectFrom('organizations')
            .select('name')
            .where('id', '=', depot.id)
            .executeTakeFirstOrThrow()
        expect(row.name).toBe('Harbor Depot, renamed')
    })

    test("addresses the team's digest to its admin: a job handler's ctx.auth reads the job's tenant", async () => {
        const { fakeDb, auth, harborId, depot } = await twinWorld()
        const { createInProcessJobs } = await import('./real/jobs-in-process')
        const { submitJob } = await import('../db/jobs')
        const { fakeStorage } = await import('./fake/storage')
        const { fakeLlm } = await import('./fake/llm')
        const sent: EmailMessage[] = []
        const email = { send: async (message: EmailMessage) => void sent.push(message) }
        const jobs = createInProcessJobs(
            { db: fakeDb, storage: fakeStorage, email, llm: fakeLlm, auth },
            async () => {},
        )
        await submitJob(fakeDb, jobs, { tenantId: harborId, orgId: depot.id, kind: 'digest-email', payload: {} })
        // The team's admin, never the simulated world's stand-in address for a team with no members.
        expect(sent.map((message) => message.to)).toEqual([ADA])
    })

    test("an erasure in the other tenant revokes nothing of the team's invitations (safeinsights/sssb#839)", async () => {
        const { auth } = await twinWorld()
        const invitee = 'twin.invitee@example.test'
        const { fakeAuth } = await import('./fake/auth')
        await fakeAuth.createInvite({
            email: invitee,
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost/en/accept-invite',
        })
        const invited = async () =>
            (await auth.listMembers('depot', { tenantSlug: 'harbor' })).some(
                (m) => m.status === 'invited' && m.email === invitee,
            )
        expect(await invited()).toBe(true)
        // `lakeside`'s erasure step names its own `depot`, which the provider organization does not stand for.
        expect(await auth.revokeInvites(invitee, ['depot'], 'lakeside')).toBe(0)
        expect(await invited()).toBe(true)
        expect(await auth.revokeInvites(invitee, ['depot'], 'harbor')).toBe(1)
        expect(await invited()).toBe(false)
    })
})
