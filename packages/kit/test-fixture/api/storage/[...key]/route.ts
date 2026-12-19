/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `storage/[...key]/route.ts` EXACT exemption with the kit's own handler, as every app that keeps
 * storage mounts it: the simulated-mode local twin of an S3 signed download URL, the read half of
 * ../../storage-upload/route.ts. The scan follows the re-export and checks the gate, `serveSimulatedDownload(` (which
 * 404s in real mode and checks the link's signature and expiry before it reads), on the kit's body
 * (@sssb/kit/server-lib/simulated-storage-handlers). The gate is pinned to the kit's src/server-lib/simulated-download.ts,
 * a module the kit does not publish (safeinsights/sssb#1069), so this re-export is the one way a route's call counts.
 */
export { simulatedDownloadGET as GET } from '@sssb/kit/server-lib/simulated-storage-handlers'
