import type { MachineUploadSpec } from '@sssb/kit/server-lib/machine-upload'

/**
 * What an outside worker may upload as a job's result: a gzip of up to 10 MB, ten times what a
 * request body may hold. The app's own constants, never the caller's: the service routes that mint and confirm an upload, and the status route that takes its key, all read them here.
 */
export const JOB_ARTIFACT: MachineUploadSpec = {
    name: 'job-artifacts',
    contentType: 'application/gzip',
    maxBytes: 10 * 1024 * 1024,
}
