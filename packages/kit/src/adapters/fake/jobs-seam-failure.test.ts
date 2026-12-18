import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'

/**
 * A server-only seam that fails to load does not fail the jobs: most never read `ctx.app`, so they run without it
 * (../server-seam.ts, `appContextOrNone`), in the simulated runner (`fakeJobs`, over `runJobInProcess`) and in the
 * Simulator's `produceJobArtifact`. A handler that needs it fails its own job.
 */
vi.mock('@sssb/app-config/server', () => {
    throw new Error('the seam failed to load')
})

const tmp = makeTestTmpDir('app-jobs-seam-failure-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

async function depotIds(): Promise<{ tenantId: string; orgId: string }> {
    const { fakeDb } = await import('./db')
    await fakeDb.ready()
    const db = fakeDb.getDb()
    const tenant = await db.selectFrom('tenants').select('id').where('slug', '=', 'harbor').executeTakeFirstOrThrow()
    const org = await db
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    return { tenantId: tenant.id, orgId: org.id }
}

test('a job still runs, without ctx.app, where the server seam fails to load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { fakeDb } = await import('./db')
    const { fakeJobs, produceJobArtifact, JOBS_HELD_FLAG } = await import('./jobs')
    const { setFlag } = await import('./analytics')
    const { submitJob, listJobs } = await import('../../db/jobs')
    const { tenantId, orgId } = await depotIds()

    const { id } = await submitJob(fakeDb, fakeJobs, { tenantId, orgId, kind: 'export-dockets', payload: {} })
    expect((await listJobs(fakeDb, tenantId, orgId)).find((job) => job.id === id)?.status).toBe('completed')

    setFlag(JOBS_HELD_FLAG, true)
    try {
        const held = await submitJob(fakeDb, fakeJobs, { tenantId, orgId, kind: 'export-dockets', payload: {} })
        expect(await produceJobArtifact(tenantId, held.id)).toHaveProperty('resultKey')
    } finally {
        setFlag(JOBS_HELD_FLAG, false)
    }
}, 120_000)
