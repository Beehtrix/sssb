import type { MachineUploadSpec } from '@sssb/kit/server-lib/machine-upload'

/**
 * What an outside worker may upload as a job's result: a gzip of up to 10 MB, where a request body holds 1. The app's own
 * constants, never the caller's: the service routes that mint and confirm an upload, and the status route that takes its
 * key, all read them here. (Under `pnpm dev` the bytes pass through this app, whose proxy takes 10 MiB of a body: a
 * larger ceiling needs `experimental.proxyClientMaxBodySize` in next.config.ts too.)
 */
export const JOB_ARTIFACT: MachineUploadSpec = {
    name: 'job-artifacts',
    contentType: 'application/gzip',
    maxBytes: 10_000_000,
}

/** Whether a job still takes a result: one that has ended does not, so a worker cannot go on storing files under it. */
export function takesArtifact(status: string): boolean {
    return status === 'queued' || status === 'running'
}
