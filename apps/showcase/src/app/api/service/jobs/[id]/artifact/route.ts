import { db, storage } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { jobForOrg } from '@sssb/kit/db/jobs'
import { mintMachineUpload } from '@sssb/kit/server-lib/machine-upload'
import { JOB_ARTIFACT, takesArtifact } from '@/domain/job-artifacts'
import { readJsonObject, requireUuidParam } from '../../../../respond'
import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'

/**
 * A worker with a result too large to post (a request body stops at 1 MB in a deployment) asks where to send it:
 * `{ sizeBytes }` answers 201 `{ upload }`. It sends the bytes to `upload` itself, then calls ./confirm. The upload's id
 * is the job's own, so the app knows it before any bytes arrive, and a job keeps one result, apart from confirms at the
 * same instant: a worker that goes on uploading stores nothing more.
 * Authorized and looked up as the status report is: the caller's own org, and one of its own jobs, which must still be
 * open.
 */
export const POST = withServiceCaller<{ id: string }>(async ({ identity, actor, request, params }) => {
    const id = requireUuidParam(params.id)
    const { sizeBytes } = await readJsonObject(request)
    authorize(actor, 'update', { type: 'Job', orgId: identity.orgId })
    const found = await jobForOrg(db, identity.tenantId, identity.orgId, id)
    if (!found) return Response.json({ error: 'not found' }, { status: 404 })
    if (!takesArtifact(found.status)) return Response.json({ error: 'job-ended' }, { status: 409 })
    const minted = await mintMachineUpload(storage, identity, JOB_ARTIFACT, { sizeBytes, uploadId: found.id })
    if (!minted.ok) return Response.json({ error: minted.reason }, { status: 400 })
    return Response.json({ upload: minted.target }, { status: 201 })
})
