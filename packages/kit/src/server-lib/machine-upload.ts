import { randomUUID } from 'node:crypto'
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
 *   Confirm copies the version it checked to a key of its own, random and used for one copy only, and checks what
 *   arrived there. No other copy writes to that key, so the object behind a key it returned is never replaced, however
 *   many uploads and confirms race. (Not a key made from the version's etag: S3's is the MD5 of the bytes, and a caller
 *   can make two files that share one.)
 *
 * KNOW THE ID FIRST. Nothing is recorded here, and nothing expires a confirmed object, so a route mints with the id of a
 * row of its own, or records the id it is given when it mints. Recorded only after the confirm, it is lost when that
 * request is cut off or its write fails, and the object stays with nobody to delete it. ({@link machineUploadsPrefix}
 * lists a team's, to look for one.)
 *
 * Confirm may be asked again, so a route whose own write failed after it can be called again: an upload already confirmed
 * gives an object that stands. Confirms at the same instant can each keep an object of their own, and a later one may give
 * another of them, so a route records the first key it gets, under a unique constraint on the upload's id, and uses that.
 *
 * The copy is made inside the confirm's request, which a deployment cuts off at 30 seconds (CloudFront's wait for the
 * server's answer, whatever the server's own timeout), so keep `maxBytes` to what
 * the store copies well within that (the cutover row `machine-upload` has you confirm one at your ceiling).
 *
 * A staged object nobody confirmed is expired by the bucket's lifecycle rule (`SssbApp` sets it; a bucket of your own
 * needs it, on {@link MACHINE_UPLOAD_STAGED_PREFIX}). A confirmed one is the app's to keep, count and delete, with
 * {@link deleteMachineUpload}: once it is done with, and in the app's `erase` hook if it holds personal data.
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
    /** The most bytes an upload may have: 1 GB at most, since confirm copies it within one request. */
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
     * `wrong-type`: what was sent breaks the spec. The caller may send it right to the same target, over it.
     */
    | { readonly ok: false; readonly reason: 'not-uploaded' | 'too-large' | 'wrong-type' }

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Printable ASCII: a control character would be ambiguous in what the store signs. */
const CONTENT_TYPE = /^[\x20-\x7e]{1,255}$/
const MAX_BYTES = 1024 ** 3

/** The spec and the owner are the route's own, so one that is wrong is a bug, thrown before it reaches a key. */
function folder({ name, contentType, maxBytes }: MachineUploadSpec, { tenantId, orgId }: MachineUploadOwner): string {
    if (!NAME.test(name)) throw new Error(`SSSB machine upload: \`${name}\` is not an upload name (a-z, 0-9 and "-")`)
    if (!CONTENT_TYPE.test(contentType)) throw new Error('SSSB machine upload: contentType must be a content type')
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) {
        throw new Error(`SSSB machine upload: maxBytes must be from 1 to ${MAX_BYTES} (1 GB)`)
    }
    if (!UUID.test(tenantId) || !UUID.test(orgId)) {
        throw new Error('SSSB machine upload: the owner is a tenant id and an org id, from the verified caller')
    }
    return `${name}/${tenantId}/${orgId}/`
}

/**
 * The prefix of every key confirm returns for this owner and spec: what to hold a key to that a caller hands back, and
 * what to list to find uploads nothing names. The upload's id follows it, up to the next `/`.
 */
export function machineUploadsPrefix(spec: MachineUploadSpec, owner: MachineUploadOwner): string {
    return `${CONFIRMED_PREFIX}${folder(spec, owner)}`
}

/**
 * Mints a target for one upload of `sizeBytes`, the size the caller says it will send. Refuses a size that is not a whole
 * number of bytes, or is over the spec's ceiling. Nothing is stored or recorded until the caller sends it.
 *
 * `uploadId` is a fresh one unless the route gives the id of a row of its own, a uuid: a job's, for a result a job has one
 * of. Then the route knows the id before any bytes arrive, need take none from the caller, and keeps one upload for that
 * row, apart from confirms at the same instant. What is confirmed stands; to take another, delete it first
 * ({@link deleteMachineUpload}).
 */
export async function mintMachineUpload(
    storage: StoragePort,
    owner: MachineUploadOwner,
    spec: MachineUploadSpec,
    { sizeBytes, uploadId = randomUUID() }: { sizeBytes: unknown; uploadId?: string },
): Promise<MintedMachineUpload> {
    const path = folder(spec, owner)
    if (!UUID.test(uploadId)) throw new Error('SSSB machine upload: uploadId, when given, is the uuid of a row')
    if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
        return { ok: false, reason: 'invalid-size' }
    }
    if (sizeBytes > spec.maxBytes) return { ok: false, reason: 'too-large' }
    const target = await storage.createUploadTarget(`${MACHINE_UPLOAD_STAGED_PREFIX}${path}${uploadId}`, {
        contentType: spec.contentType,
        maxBytes: spec.maxBytes,
        sizeBytes,
    })
    return { ok: true, uploadId, target }
}

/** What is wrong with a stored object by the spec, or null. */
function breaks({ maxBytes, contentType }: MachineUploadSpec, stored: StoredObjectInfo) {
    if (stored.size > maxBytes) return 'too-large' as const
    return stored.contentType === contentType ? null : ('wrong-type' as const)
}

/** How often confirm starts over when the staged object changes under it, before it gives up. */
const ATTEMPTS = 5

/**
 * Checks the upload `uploadId` names, for this owner and spec, and returns the key of an unchanging copy of it. Asked
 * again, it returns one already confirmed. `uploadId` is the caller's: anything but an id this owner was given is `not-uploaded`.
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
    let missing = false
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        // Confirmed already: that object stands, whatever has been sent to the target since.
        const [already] = await storage.list(confirmed)
        const standing = already === undefined ? null : await storage.head(already)
        if (already !== undefined && standing) return answer(already, standing)

        const sent = await storage.head(staged)
        if (!sent) {
            // Another confirm may have taken it since the list above: look once more before saying it is not there.
            if (missing) return { ok: false, reason: 'not-uploaded' }
            missing = true
            continue
        }
        // Left where it is: the caller may be sending the right one over it now, and the bucket clears what stays.
        const reason = breaks(spec, sent)
        if (reason) return { ok: false, reason }
        const key = `${confirmed}${randomUUID()}`
        try {
            await storage.copy(staged, key, { ifMatch: sent.etag })
        } catch (error) {
            // Replaced, or taken by another confirm, since it was checked: start over with what is there now.
            if (error instanceof PreconditionFailedError || error instanceof NotFoundError) continue
            throw error
        }
        // What arrived, not what was checked: an etag does not cover the content type, and a store may ignore the
        // condition. One that breaks the spec goes, and what is staged now is judged afresh.
        const kept = await storage.head(key)
        // Not readable yet, in a store that lags: the next look finds it. Not deleted, since another confirm may have.
        if (!kept) continue
        if (breaks(spec, kept)) {
            await storage.delete([key])
            continue
        }
        await storage.delete([staged])
        return answer(key, kept)
    }
    throw new Error('SSSB machine upload: the upload kept changing while it was being confirmed')

    /** The object that stands, held to the spec as it is now, and never deleted here: the app may be using it. */
    function answer(key: string, stored: StoredObjectInfo): ConfirmedMachineUpload {
        const reason = breaks(spec, stored)
        if (reason) return { ok: false, reason }
        return { ok: true, uploadId: uploadId as string, key, size: stored.size, contentType: stored.contentType }
    }
}

/**
 * Deletes everything stored for one upload of this owner's, staged and confirmed: when the app is done with it, and when
 * an erasure needs it gone. Deleting one that is not there, or not theirs, does nothing. Its target may still be valid
 * for the rest of its fifteen minutes, and what is sent there then is expired by the bucket's rule. A confirm whose copy
 * is already under way still lands: where that matters, as in an erasure, refuse confirms first, or delete once more.
 */
export async function deleteMachineUpload(
    storage: StoragePort,
    owner: MachineUploadOwner,
    spec: MachineUploadSpec,
    uploadId: string,
): Promise<void> {
    const path = folder(spec, owner)
    if (!UUID.test(uploadId)) return
    // The staged one first, so that no confirm starting now has anything to copy; then what is confirmed.
    await storage.delete([`${MACHINE_UPLOAD_STAGED_PREFIX}${path}${uploadId}`])
    await storage.delete(await storage.list(`${CONFIRMED_PREFIX}${path}${uploadId}/`))
}
