/**
 * Serves fake-adapter storage objects locally (real mode uses S3 signed URLs instead): the kit's handler, which answers
 * 404 outside simulated mode and 403 to a link `getSignedDownloadUrl` did not sign or that has expired, before it reads.
 */
export { simulatedDownloadGET as GET } from '@sssb/kit/server-lib/simulated-storage-handlers'
