import { db, storage } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { jobForOrg } from '@sssb/kit/db/jobs'
import { confirmMachineUpload } from '@sssb/kit/server-lib/machine-upload'
import { JOB_ARTIFACT, takesArtifact } from '@/domain/job-artifacts'
import { readJsonObject, requireUuidParam } from '../../../../../respond'
import { withServiceCaller } from '../../../../respond'

/**
 * The worker has sent its result: `{ uploadId }` answers 200 `{ resultKey, size }`, the key it then reports with the job's
 * completion (../../status). Nothing is recorded here, so asking twice is harmless: the same upload gives the same key,
 * and the status report's state machine takes one completion.
 */
export const POST = withServiceCaller<{ id: string }>(async ({ identity, actor, request, params }) => {
    const id = requireUuidParam(params.id)
    const { uploadId } = await readJsonObject(request)
    authorize(actor, 'update', { type: 'Job', orgId: identity.orgId })
    const found = await jobForOrg(db, identity.tenantId, identity.orgId, id)
    if (!found) return Response.json({ error: 'not found' }, { status: 404 })
    if (!takesArtifact(found.status)) return Response.json({ error: 'job-ended' }, { status: 409 })
    const confirmed = await confirmMachineUpload(storage, identity, JOB_ARTIFACT, uploadId)
    if (!confirmed.ok) return Response.json({ error: confirmed.reason }, { status: 400 })
    return Response.json({ resultKey: confirmed.key, size: confirmed.size })
})
