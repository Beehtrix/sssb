import { db, storage } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { jobForOrg } from '@sssb/kit/db/jobs'
import { confirmMachineUpload } from '@sssb/kit/server-lib/machine-upload'
import { JOB_ARTIFACT, takesArtifact } from '@/domain/job-artifacts'
import { requireUuidParam } from '../../../../../respond'
import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'

/**
 * The worker has sent the job's result: 200 `{ resultKey, size }`, the key it then reports with the job's
 * completion (../../status). Nothing is recorded here, and asking twice is harmless: the job's id names its
 * uploads, every key this answers stays good, and the one that counts is the key the job completes with, which the
 * status report's state machine takes once.
 */
export const POST = withServiceCaller<{ id: string }>(async ({ identity, actor, params }) => {
    const id = requireUuidParam(params.id)
    authorize(actor, 'update', { type: 'Job', orgId: identity.orgId })
    const found = await jobForOrg(db, identity.tenantId, identity.orgId, id)
    if (!found) return Response.json({ error: 'not found' }, { status: 404 })
    if (!takesArtifact(found.status)) return Response.json({ error: 'job-ended' }, { status: 409 })
    const confirmed = await confirmMachineUpload(storage, identity, JOB_ARTIFACT, found.id)
    if (!confirmed.ok) return Response.json({ error: confirmed.reason }, { status: 400 })
    return Response.json({ resultKey: confirmed.key, size: confirmed.size })
})
