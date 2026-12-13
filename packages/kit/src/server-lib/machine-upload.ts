import { createHash, randomUUID } from 'node:crypto'
import { NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort, StoredObjectInfo, UploadTarget } from '../ports/storage'

/**
 * A machine caller's large payload, sent straight to the store (safeinsights/sssb#612). A request body is capped at 1 MB
 * behind `SssbApp`, for a machine as for a browser, so a caller with more asks one `service/` route for an upload target
 * ({@link mintMachineUpload}), sends its bytes there, and tells another it has ({@link confirmMachineUpload}), which
 * checks what was stored and hands the route the key of an object that will not change.
 *
 * WHO MAY is the route's to decide, before it calls either: it authorizes its caller as any service route does. What
 * these two hold, whatever the caller sends:
 *
 * - **Whose.** Every key is built here, from the tenant and org the route took from the VERIFIED caller, so an upload id
 *   that is another org's names nothing in this one's. The caller never sends a key.
 * - **What.** The type and the size ceiling are the route's constants (`MachineUploadSpec`). The store holds the upload to
 *   them, and confirm reads what was stored and holds it to them again, since a store may not (`StoragePort`'s
 *   `createUploadTarget`).
 * - **Which bytes.** An upload target stays valid for fifteen minutes, after a confirm too, so it addresses a STAGED key.
 *   Confirm copies the one version it checked to a key that carries that version's digest. Other bytes get another key,
 *   so the object behind a key it returned is never replaced, however many uploads and confirms race.
 *
 * Confirm answers the same for the same upload however often it is asked, so a route whose own write failed after it can
 * be called again. Record the upload's id with what you make of it, under a unique constraint, so that is done once: two
 * confirms at the same instant, with another upload between them, can each return an object of their own.
 *
 * A staged object nobody confirmed is expired by the bucket's lifecycle rule (`SssbApp` sets it; a bucket of your own
 * needs it, on {@link MACHINE_UPLOAD_STAGED_PREFIX}). A confirmed one is the app's, to keep, count and delete: list a
 * team's under {@link machineUploadsPrefix}, as the app's `erase` hook must if they hold personal data.
 */

/** Where an upload lands before it is confirmed. The bucket expires what is left here. */
export const MACHINE_UPLOAD_STAGED_PREFIX = 'machine-uploads-staged/'

/** Where a confirmed upload is kept. Nothing expires it. */
const CONFIRMED_PREFIX = 'machine-uploads/'

/** What one route accepts: constants of the route's, never anything the caller sent. */
export interface MachineUploadSpec {
    /** What the uploads are, as a path segment: lower-case letters, digits and hyphens, 63 at most. */
    readonly name: string
    /** The exact content type an upload declares. */
    readonly contentType: string
    /** The most bytes an upload may have: 5 GB at most, the largest object the store copies in one call. */
    readonly maxBytes: number
}

/** Whose uploads: the verified caller's tenant and org, such as a `ServiceIdentity`. Never read from the request. */
export interface MachineUploadOwner {
    readonly tenantId: string
    readonly orgId: string
}

export type MintedMachineUpload =
    | {
          readonly ok: true
          /** The caller hands it back to confirm. */
          readonly uploadId: string
          /** Where to send the bytes, valid for fifteen minutes: a form POST or a PUT, whichever the store takes. */
          readonly target: UploadTarget
      }
    | { readonly ok: false; readonly reason: 'invalid-size' | 'too-large' }

export type ConfirmedMachineUpload =
    | {
          readonly ok: true
          readonly uploadId: string
          /** The object's key. The object behind it does not change. */
          readonly key: string
          /** Its size in bytes, as stored. */
          readonly size: number
          readonly contentType: string
      }
    /**
     * `not-uploaded`: nothing is there (not sent yet, expired, or no such upload of this org's). `too-large` and
     * `wrong-type`: what was sent breaks the spec, and has been deleted.
     */
    | { readonly ok: false; readonly reason: 'not-uploaded' | 'too-large' | 'wrong-type' }

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Printable ASCII: a control character would be ambiguous in what the store signs. */
const CONTENT_TYPE = /^[\x20-\x7e]{1,255}$/
const MAX_BYTES = 5 * 1024 ** 3

/** The spec and the owner are the route's own, so one that is wrong is a bug, thrown before it reaches a key. */
function folder({ name, contentType, maxBytes }: MachineUploadSpec, { tenantId, orgId }: MachineUploadOwner): string {
    if (!NAME.test(name)) throw new Error(`SSSB machine upload: \`${name}\` is not an upload name (a-z, 0-9 and "-")`)
    if (!CONTENT_TYPE.test(contentType)) throw new Error('SSSB machine upload: contentType must be a content type')
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) {
        throw new Error(`SSSB machine upload: maxBytes must be from 1 to ${MAX_BYTES} (5 GB)`)
    }
    if (!UUID.test(tenantId) || !UUID.test(orgId)) {
        throw new Error('SSSB machine upload: the owner is a tenant id and an org id, from the verified caller')
    }
    return `${name}/${tenantId}/${orgId}/`
}

/** The prefix of an org's confirmed uploads of one kind: what may be theirs, and what to list to delete them. */
export function machineUploadsPrefix(spec: MachineUploadSpec, owner: MachineUploadOwner): string {
    return `${CONFIRMED_PREFIX}${folder(spec, owner)}`
}

/**
 * Mints a target for one upload of `sizeBytes`, the size the caller says it will send. Refuses a size that is not a whole
 * number of bytes, or is over the spec's ceiling. Nothing is stored or recorded until the caller sends it.
 */
export async function mintMachineUpload(
    storage: StoragePort,
    owner: MachineUploadOwner,
    spec: MachineUploadSpec,
    { sizeBytes }: { sizeBytes: unknown },
): Promise<MintedMachineUpload> {
    const path = folder(spec, owner)
    if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
        return { ok: false, reason: 'invalid-size' }
    }
    if (sizeBytes > spec.maxBytes) return { ok: false, reason: 'too-large' }
    const uploadId = randomUUID()
    const target = await storage.createUploadTarget(`${MACHINE_UPLOAD_STAGED_PREFIX}${path}${uploadId}`, {
        contentType: spec.contentType,
        maxBytes: spec.maxBytes,
        sizeBytes,
    })
    return { ok: true, uploadId, target }
}

/** How often confirm starts over when the staged object changes under it, before it gives up. */
const ATTEMPTS = 5

/**
 * Checks the upload `uploadId` names, for this owner and spec, and returns the key of an unchanging copy of it. Asked
 * again, it returns the same object. `uploadId` is the caller's: anything but an id this owner was given is
 * `not-uploaded`.
 */
export async function confirmMachineUpload(
    storage: StoragePort,
    owner: MachineUploadOwner,
    spec: MachineUploadSpec,
    uploadId: unknown,
): Promise<ConfirmedMachineUpload> {
    const path = folder(spec, owner)
    if (typeof uploadId !== 'string' || !UUID.test(uploadId)) return { ok: false, reason: 'not-uploaded' }
    const staged = `${MACHINE_UPLOAD_STAGED_PREFIX}${path}${uploadId}`
    const confirmed = `${CONFIRMED_PREFIX}${path}${uploadId}/`
    const returned = (key: string, { size, contentType }: StoredObjectInfo): ConfirmedMachineUpload => ({
        ok: true,
        uploadId,
        key,
        size,
        contentType,
    })
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        // Confirmed already: that object stands, whatever has been sent to the target since.
        const [already] = await storage.list(confirmed)
        const standing = already === undefined ? null : await storage.head(already)
        if (already !== undefined && standing) return returned(already, standing)

        const sent = await storage.head(staged)
        if (!sent) {
            // Another confirm may have taken it since the list above: look once more before saying it is not there.
            if (attempt === 0) continue
            return { ok: false, reason: 'not-uploaded' }
        }
        const reason =
            sent.size > spec.maxBytes ? 'too-large' : sent.contentType !== spec.contentType ? 'wrong-type' : null
        if (reason) {
            await storage.delete([staged])
            return { ok: false, reason }
        }
        // The digest of the version checked: the copy is of that version or none, and another version's is another key.
        const key = `${confirmed}${createHash('sha256').update(sent.etag).digest('hex').slice(0, 32)}`
        try {
            await storage.copy(staged, key, { ifMatch: sent.etag })
        } catch (error) {
            // Replaced, or taken by another confirm, since it was checked: start over with what is there now.
            if (error instanceof PreconditionFailedError || error instanceof NotFoundError) continue
            throw error
        }
        await storage.delete([staged])
        return returned(key, sent)
    }
    throw new Error('SSSB machine upload: the upload kept changing while it was being confirmed')
}
