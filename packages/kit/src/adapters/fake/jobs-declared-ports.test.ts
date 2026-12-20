import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'

/**
 * The simulated job runner hands a handler the storage, email and model the app declares (./declared.ts), as a
 * deployment's in-process runner is handed the registry's: the fixture's `export-dockets` writes its file to storage,
 * so with storage declared `none` it fails here as it would deployed, in the runner (`fakeJobs`) and in the Simulator's
 * `produceJobArtifact`. And with jobs declared `none`, the Simulator's run-pending runs nothing, as no runner is deployed.
 */
const declared = vi.hoisted(() => ({ ports: { storage: 'none' } as Record<string, string> }))

vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    get ports() {
        return declared.ports
    },
}))

const tmp = makeTestTmpDir('app-jobs-declared-ports-')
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

test('a handler that writes to storage the app declares none fails, in the runner and the Simulator', async () => {
    const { fakeDb } = await import('./db')
    const { fakeJobs, produceJobArtifact, JOBS_HELD_FLAG } = await import('./jobs')
    const { setFlag } = await import('./analytics')
    const { submitJob, listJobs } = await import('../../db/jobs')
    const { tenantId, orgId } = await depotIds()

    const { id } = await submitJob(fakeDb, fakeJobs, { tenantId, orgId, kind: 'export-dockets', payload: {} })
    const ran = (await listJobs(fakeDb, tenantId, orgId)).find((job) => job.id === id)
    expect(ran?.status).toBe('failed')
    expect(ran?.error).toMatch(/declares ports\.storage 'none'/)

    setFlag(JOBS_HELD_FLAG, true)
    try {
        const held = await submitJob(fakeDb, fakeJobs, { tenantId, orgId, kind: 'export-dockets', payload: {} })
        expect(await produceJobArtifact(tenantId, held.id)).toEqual({
            error: expect.stringMatching(/declares ports\.storage 'none'/),
        })
    } finally {
        setFlag(JOBS_HELD_FLAG, false)
    }
}, 120_000)

test('with jobs declared none, the Simulator runs no pending job', async () => {
    const { fakeDb } = await import('./db')
    const { fakeJobs, runPendingJobs, JOBS_HELD_FLAG } = await import('./jobs')
    const { setFlag } = await import('./analytics')
    const { submitJob, listJobs } = await import('../../db/jobs')
    const { tenantId, orgId } = await depotIds()
    setFlag(JOBS_HELD_FLAG, true)
    let id: string
    try {
        ;({ id } = await submitJob(fakeDb, fakeJobs, { tenantId, orgId, kind: 'quiet-dockets', payload: {} }))
    } finally {
        setFlag(JOBS_HELD_FLAG, false)
    }
    declared.ports = { jobs: 'none' }
    try {
        expect(await runPendingJobs()).toBe(0)
        expect((await listJobs(fakeDb, tenantId, orgId)).find((job) => job.id === id)?.status).toBe('queued')
    } finally {
        declared.ports = { storage: 'none' }
    }
    // With a runner declared, the same job runs: the refusal above was the declaration's.
    expect(await runPendingJobs()).toBeGreaterThan(0)
}, 120_000)
