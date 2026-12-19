import { isSimulated, storage } from '@sssb/kit/adapters/index'
import { refuseUnsignedDownload } from '@sssb/kit/adapters/fake/storage'

/**
 * Serves fake-adapter storage objects locally (real mode uses S3 signed URLs instead). There is no session here: the
 * link `getSignedDownloadUrl` minted is the authority, as an S3 presigned URL is, so an unsigned, tampered or expired
 * one is a 403 before the store is touched.
 */
export async function GET(request: Request, context: { params: Promise<{ key: string[] }> }): Promise<Response> {
    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })
    const { key } = await context.params
    const refused = refuseUnsignedDownload(request, key.join('/'))
    if (refused) return refused
    const object = await storage.get(key.join('/'))
    if (!object) return Response.json({ error: 'not found' }, { status: 404 })
    // nosniff + attachment: stored content must never execute on the app origin, even once an
    // upload path exists.
    return new Response(object.body as unknown as BodyInit, {
        headers: {
            'content-type': object.contentType,
            'x-content-type-options': 'nosniff',
            'content-disposition': 'attachment',
        },
    })
}
