import { refuseUnsignedDownload } from '../adapters/fake/storage'
import { isSimulated, storage } from '../adapters/index'

/**
 * Serves a stored object to a simulated download link (`storage.getSignedDownloadUrl` under the fake store), the
 * local twin of an S3 presigned GET: a 404 outside simulated mode, the 403 `refuseUnsignedDownload` gives a link that
 * is unsigned, signed for another key or expiry, or past its expiry, then the object, as an attachment that never runs
 * on the app's origin. There is no session: the link is the authority, as an S3 URL is.
 *
 * Unpublished on purpose (safeinsights/sssb#1069): the authorization scan's exemption for `storage/[...key]/route.ts`
 * (`@sssb/kit/authz/route-policy`) holds only for a handler that reaches this function, known by this file, so the one
 * route that passes is the kit's own handler re-exported (`simulatedDownloadGET`,
 * `@sssb/kit/server-lib/simulated-storage-handlers`), and an app's copy that skips the link check fails the scan.
 */
export async function serveSimulatedDownload(request: Request, key: string): Promise<Response> {
    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })
    const refused = refuseUnsignedDownload(request, key)
    if (refused) return refused
    const object = await storage.get(key)
    if (!object) return Response.json({ error: 'not found' }, { status: 404 })
    // nosniff and attachment: stored content must never execute on the app's origin.
    return new Response(object.body as unknown as BodyInit, {
        headers: {
            'content-type': object.contentType,
            'x-content-type-options': 'nosniff',
            'content-disposition': 'attachment',
        },
    })
}
