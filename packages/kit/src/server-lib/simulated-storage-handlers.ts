import { isSimulated } from '../adapters/index'
import { serveSimulatedDownload } from './simulated-download'

/**
 * The simulated world's download route, shipped in the kit so an app mounts it with one line (safeinsights/sssb#1069):
 *
 *     // src/app/api/storage/[...key]/route.ts
 *     export { simulatedDownloadGET as GET } from '@sssb/kit/server-lib/simulated-storage-handlers'
 *
 * It serves the links the fake store's `getSignedDownloadUrl` mints (`/api/storage/<key>?expires=…&signature=…`), and
 * answers 404 outside simulated mode, as its first line: in real mode a link is the store's own presigned URL. It calls
 * no `authorize(...)`, since the link is the authority, so it passes the authorization scan only by the framework's
 * exemption for `storage/[...key]/route.ts`, whose gate is its call to `serveSimulatedDownload`, known by the kit's
 * unpublished `src/server-lib/simulated-download.ts`, which checks the link's signature and expiry before it reads the
 * object. A route of the app's own at that path, or this handler mounted anywhere else, fails the scan.
 */
export async function simulatedDownloadGET(
    request: Request,
    context: { params: Promise<{ key: string[] }> },
): Promise<Response> {
    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })
    const { key } = await context.params
    return serveSimulatedDownload(request, key.join('/'))
}
