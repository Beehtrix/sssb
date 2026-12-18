import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { Membership } from '../ports/auth'
import type { JobHandler } from '../ports/jobs'

/**
 * A job handler notifies through `ctx.notify` (safeinsights/sssb#851), which every runner hands it bound to its own
 * deps, so the handler imports nothing of the notification modules. The fixture's `quiet-dockets` handler is replaced by
 * one that tells a member of its team, and each runner is driven through it: the simulated runner (`fakeJobs.start`),
 * whose notifier it builds itself, and the in-process runner (`createInProcessJobs`), which hands the handler the
 * notifier it is given (the adapter registry gives it one over the request path's deps, which load the registry, so it
 * is stood in for here). Each runner also hands it the app's own services from the server-only seam, `ctx.app`
 * (safeinsights/sssb#885): the fixture's seam exports `appContext`.
 */

const told = vi.hoisted(() => ({ reached: [] as boolean[], apps: [] as unknown[] }))

const notifyingHandler: JobHandler = async (_payload, ctx) => {
    const members = await ctx.auth.listMembers('depot')
    const reached = await ctx.notify?.member({
        members,
        tenantId: ctx.tenantId,
        orgId: ctx.orgId ?? '',
        recipientUserId: 'admin-active',
        kind: 'docket.flagged',
        payload: { docketId: ctx.jobId, label: 'from a job', orgName: 'Depot' },
    })
    told.reached.push(reached ?? false)
    told.apps.push(ctx.app)
    return {}
}

vi.mock('@sssb/app-config/jobs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown> & { jobHandlers: Record<string, JobHandler> }>()
    // The seam's optional exports the fixture leaves out are read too; a mock without them throws on the read.
    return {
        teamSchedules: undefined,
        ...actual,
        jobHandlers: { ...actual.jobHandlers, 'quiet-dockets': notifyingHandler },
    }
})
// The deferred email/sms channels are out of scope here: what is asserted is the in-app row the handler's notice wrote.
vi.mock('../server-lib/defer', () => ({ deferAfterResponse: async () => undefined }))

const tmp = makeTestTmpDir('app-job-notifier-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const MEMBERS: Membership[] = [
    { id: 'admin-active', email: 'admin@example.test', name: 'admin', role: 'admin', status: 'active' } as Membership,
]

async function world() {
    const { fakeDb } = await import('../adapters/fake/db')
    const { fakeAuth } = await import('../adapters/fake/auth')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const org = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    return { fakeDb, fakeAuth, tenantId: tenant.id, orgId: org.id }
}

/** The handler's notices for job `jobId`, as their in-app rows. */
async function flagged(jobId: string): Promise<string[]> {
    const { fakeDb } = await world()
    const rows = await fakeDb
        .getDb()
        .selectFrom('notifications')
        .select(['recipient_user_id', 'payload'])
        .where('kind', '=', 'docket.flagged')
        .execute()
    return rows
        .filter((row) => (row.payload as { docketId?: string }).docketId === jobId)
        .map((row) => row.recipient_user_id)
}

// The first run migrates the simulated world's database, which takes more than the default hook timeout on a busy machine.
beforeEach(async () => {
    told.reached.length = 0
    told.apps.length = 0
    const { fakeAuth } = await world()
    vi.spyOn(fakeAuth, 'listMembers').mockResolvedValue(MEMBERS)
}, 60_000)

describe("a job handler's ctx.notify (#851) and ctx.app (#885)", () => {
    test('the simulated runner hands it one that reaches the member', async () => {
        const { fakeDb, tenantId, orgId } = await world()
        const { fakeJobs } = await import('../adapters/fake/jobs')
        const { submitJob } = await import('../db/jobs')
        const { id } = await submitJob(fakeDb, fakeJobs, { tenantId, orgId, kind: 'quiet-dockets', payload: {} })
        expect(told.reached).toEqual([true])
        expect(await flagged(id)).toEqual(['admin-active'])
        expect(told.apps).toEqual([(await import('@sssb/app-config/server')).appContext])
    })

    test('the in-process runner hands it the notifier it is given', async () => {
        const { fakeDb, fakeAuth, tenantId, orgId } = await world()
        const { createInProcessJobs } = await import('../adapters/real/jobs-in-process')
        const { notifyAdmins, notifyMember } = await import('../server-lib/notify')
        const { fakeStorage } = await import('../adapters/fake/storage')
        const { fakeEmail } = await import('../adapters/fake/email')
        const { fakeLlm } = await import('../adapters/fake/llm')
        const { submitJob } = await import('../db/jobs')
        const deps = { db: fakeDb, email: { send: async () => undefined }, sms: async () => undefined }
        const jobs = createInProcessJobs(
            {
                db: fakeDb,
                storage: fakeStorage,
                email: fakeEmail,
                llm: fakeLlm,
                auth: fakeAuth,
                notify: { member: (input) => notifyMember(deps, input), admins: (input) => notifyAdmins(deps, input) },
            },
            async () => undefined,
        )
        const { id } = await submitJob(fakeDb, jobs, { tenantId, orgId, kind: 'quiet-dockets', payload: {} })
        expect(told.reached).toEqual([true])
        expect(await flagged(id)).toEqual(['admin-active'])
        expect(told.apps).toEqual([(await import('@sssb/app-config/server')).appContext])
    })
})
