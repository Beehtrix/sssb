import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { JOB_STATUS_CHANGED_STATUSES } from '../core/job-status'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { orgIdForSlug } from './org-lookup'
import { tenantIdForSlug } from './tenant-lookup'

/**
 * The server's `recordJobStatus` enqueues `job.status_changed` at every hop `JOB_STATUS_CHANGED_STATUSES` names, the one
 * list the static demo's world emits by too (`../demo-static/world-job-emissions.test.tsx`): into `running`, and to the
 * end, `queued -> failed` included. A job's opening `queued` is no hop, and emits nothing.
 */
const tmp = makeTestTmpDir('app-jobs-status-changed-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

describe('job.status_changed on the server', () => {
    test('is enqueued at each hop the shared list names, and only there', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        await fakeDb.ready()
        const { createEndpoint } = await import('./webhooks')
        const { submitJob, recordJobStatus } = await import('./jobs')
        const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const orgId = (await orgIdForSlug(fakeDb, tenantId, 'depot'))!
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://hops.example.test/hook',
            eventKinds: ['job.status_changed'],
            secret: 'whsec_hops',
            createdBy: 'test',
        })
        const held = { start: async () => undefined }
        const emitted = async (jobId: string) =>
            (
                await fakeDb
                    .getDb()
                    .selectFrom('webhook_deliveries')
                    .select('payload')
                    .where('endpoint_id', '=', endpointId)
                    .execute()
            )
                .map((row) => row.payload as { jobId: string; status: string })
                .filter((payload) => payload.jobId === jobId)
                .map((payload) => payload.status)
                .sort()

        const ran = await submitJob(fakeDb, held, { tenantId, orgId, kind: 'quiet-dockets', payload: {} })
        expect(await emitted(ran.id)).toEqual([])
        await recordJobStatus(fakeDb, tenantId, ran.id, 'running')
        await recordJobStatus(fakeDb, tenantId, ran.id, 'completed')
        expect(await emitted(ran.id)).toEqual(['completed', 'running'])

        const refused = await submitJob(fakeDb, held, { tenantId, orgId, kind: 'quiet-dockets', payload: {} })
        await recordJobStatus(fakeDb, tenantId, refused.id, 'failed')
        expect(await emitted(refused.id)).toEqual(['failed'])

        // Every status the two jobs reached is one the list names, and the list names no other.
        expect([...JOB_STATUS_CHANGED_STATUSES].sort()).toEqual(['completed', 'failed', 'running'])
    }, 120_000)
})
