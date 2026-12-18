import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { StoragePort } from '../ports/storage'

/**
 * The erasure log (safeinsights/sssb#101, ADR-0016 decision 7): one object in storage per erasure, written by the run
 * at the end of its first pass, once the person's rows are erased (`runPersonalDataRequest`, ./personal-data.ts), and
 * read by the replay after a backup
 * restore (./personal-data-replay.ts) and by an operator showing a disputed agreement acceptance
 * (`findErasedPseudonyms`).
 *
 * WHY OUTSIDE THE DATABASE. A restore rolls back everything in the database, a log kept there included, and brings the
 * erased person back. Storage is not part of a database restore, so the log survives one and says who must be erased
 * again.
 *
 * NOTHING IN THE CLEAR. An entry holds a keyed hash (HMAC-SHA256 under `ERASURE_LOG_KEY`) of the person's id and of
 * each of their addresses, lower-cased, each scoped to the tenant; the evidence pseudonym their acceptances and audit
 * rows were given; and the day it was written. An unkeyed hash would not do: an address is guessable, so anyone who can
 * read the bucket could test a list of addresses against it. With the key, only the deployment can.
 *
 * THE KEY MUST OUTLIVE THE LOG. An entry written under one key is matched by nothing under another, so a lost or
 * rotated key turns every earlier entry into one the replay can never act on. `SssbApp` keeps the secret it creates
 * with the database's removal policy, and pins its logical id (`packages/cdk/release-snapshots/`, in SSSB's repository).
 */

/** Where every entry lives: `personal-data-log/<tenantId>/<requestId>.json`. */
export const ERASURE_LOG_PREFIX = 'personal-data-log/'

/**
 * The shortest key accepted, in characters: a floor against a short hand-made key (`ERASURE_LOG_KEY` set directly).
 * `SssbApp` generates 64.
 */
const ERASURE_LOG_KEY_MIN_LENGTH = 32

/** What writing and reading the log needs: the store, and the key, read when first needed. */
export interface ErasureLogDeps {
    storage: StoragePort
    /** The log's HMAC key (`ERASURE_LOG_KEY`). Throws when it is not configured, so an erasure never ends unlogged. */
    key: () => Promise<string>
}

/** One entry, as stored. */
export interface ErasureLogEntry {
    version: 1
    tenantId: string
    /** The erase request this entry records: the replay reopens it under this id. */
    requestId: string
    /** HMAC-SHA256 (hex) of `id:<tenantId>:<userId>`. */
    user: string
    /** HMAC-SHA256 (hex) of `email:<tenantId>:<address>` for each address, lower-cased, sorted. */
    emails: string[]
    /** The evidence pseudonym the person's acceptances and audit rows were given (`erased:<uuid>`). */
    pseudonym: string
    /** The day the erasure finished, `YYYY-MM-DD` (UTC). */
    erasedOn: string
    /**
     * HMAC-SHA256 (hex) under the same key of every field above (`entryMac`): an entry the replay acts on was written
     * with this deployment's key, so a key that has changed fails loudly instead of matching nobody, and an object
     * someone else wrote into the bucket is never acted on.
     */
    mac: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HEX_DIGEST = /^[0-9a-f]{64}$/
const PSEUDONYM = /^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Refuses a key that is missing or too short, naming the setting. */
export function checkErasureLogKey(key: string | undefined | null): string {
    if (typeof key !== 'string' || key.length < ERASURE_LOG_KEY_MIN_LENGTH) {
        throw new Error(
            `SSSB erasure log: ERASURE_LOG_KEY must be at least ${ERASURE_LOG_KEY_MIN_LENGTH} characters (cutover row erasure-log-key)`,
        )
    }
    return key
}

function assertId(name: string, value: string): void {
    if (!UUID.test(value)) throw new Error(`SSSB erasure log: ${name} must be a uuid`)
}

const hmac = (key: string, message: string): string => createHmac('sha256', key).update(message).digest('hex')

/** The keyed hash of a person's id in a tenant. */
export function hashErasedId(key: string, tenantId: string, userId: string): string {
    return hmac(checkErasureLogKey(key), `id:${tenantId}:${userId}`)
}

/** The keyed hash of an address in a tenant, lower-cased first. */
export function hashErasedAddress(key: string, tenantId: string, email: string): string {
    return hmac(checkErasureLogKey(key), `email:${tenantId}:${email.toLowerCase()}`)
}

/** The MAC of an entry's fields, in a fixed order (`ErasureLogEntry.mac`). */
export function entryMac(key: string, entry: Omit<ErasureLogEntry, 'mac'>): string {
    const fields = [
        `v${entry.version}`,
        entry.tenantId,
        entry.requestId,
        entry.user,
        entry.emails.join(','),
        entry.pseudonym,
        entry.erasedOn,
    ]
    return hmac(checkErasureLogKey(key), `entry:${fields.join('|')}`)
}

/** Whether an entry was written under `key`: its MAC verifies. */
export function entrySignedWith(key: string, entry: ErasureLogEntry): boolean {
    const expected = Buffer.from(entryMac(key, entry), 'hex')
    const given = Buffer.from(entry.mac, 'hex')
    return expected.length === given.length && timingSafeEqual(expected, given)
}

/**
 * SEALING, for the replay's progress (migration 0034, safeinsights/sssb#401): a value the replay keeps in the database
 * between ticks that may be a person's id or address (what its scan matched, where it stopped) is stored sealed, never
 * in the clear, as the log holds nothing in the clear. AES-256-GCM under a key derived from the log's key, with a fresh
 * random nonce, bound to `context` (the tenant and the row it is stored in), so a sealed value moved to another row does
 * not open. Under any other key it does not open either: the replay then starts its progress again.
 */
const SEAL_PREFIX = 'v1.'

function sealKey(key: string): Buffer {
    return createHmac('sha256', checkErasureLogKey(key)).update('sssb:erasure-replay-seal:v1').digest()
}

/** `plaintext` sealed under the log's `key`, bound to `context`. */
export function sealReplayValue(key: string, context: string, plaintext: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', sealKey(key), iv)
    cipher.setAAD(Buffer.from(context, 'utf8'))
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return SEAL_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

/** What `sealReplayValue` sealed under `key` for `context`, or null when it does not open so (another key, row or text). */
export function openReplayValue(key: string, context: string, sealed: string): string | null {
    if (!sealed.startsWith(SEAL_PREFIX)) return null
    const raw = Buffer.from(sealed.slice(SEAL_PREFIX.length), 'base64url')
    if (raw.length < 28) return null
    try {
        const decipher = createDecipheriv('aes-256-gcm', sealKey(key), raw.subarray(0, 12))
        decipher.setAAD(Buffer.from(context, 'utf8'))
        decipher.setAuthTag(raw.subarray(12, 28))
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
        return null
    }
}

/** Thrown when an entry's MAC does not verify under the deployment's key: a changed key, or an object not written here. */
export class ErasureLogKeyMismatchError extends Error {
    override name = 'ErasureLogKeyMismatchError'
}

/** An entry's object key. */
export function erasureLogObjectKey(tenantId: string, requestId: string): string {
    assertId('tenantId', tenantId)
    assertId('requestId', requestId)
    return `${ERASURE_LOG_PREFIX}${tenantId}/${requestId}.json`
}

/**
 * Writes the entry of a finished erasure, unless one is already stored for its request: the first entry stands. A
 * replayed request (reopened under the entry's id after a restore) finishes with whatever the restored database held of
 * the person, maybe a stand-in id and fewer addresses, and must not narrow what the first erasure logged. Throws when
 * the key is not configured or the store refuses, and the run then does not finish; an entry stored under another key
 * throws `ErasureLogKeyMismatchError` alike, so the erasure is not marked done over an entry it cannot vouch for.
 */
export async function writeErasureLogEntry(
    log: ErasureLogDeps,
    input: {
        tenantId: string
        requestId: string
        userId: string
        emails: readonly string[]
        pseudonym: string
        now: Date
    },
): Promise<ErasureLogEntry> {
    if (!PSEUDONYM.test(input.pseudonym)) throw new Error('SSSB erasure log: the pseudonym is not a replacement')
    const key = checkErasureLogKey(await log.key())
    const objectKey = erasureLogObjectKey(input.tenantId, input.requestId)
    const stored = await readErasureLogEntry(log.storage, objectKey)
    if (stored) {
        if (!entrySignedWith(key, stored)) {
            throw new ErasureLogKeyMismatchError('SSSB erasure log: the stored entry was not written with this key')
        }
        return stored
    }
    const fields: Omit<ErasureLogEntry, 'mac'> = {
        version: 1,
        tenantId: input.tenantId,
        requestId: input.requestId,
        user: hashErasedId(key, input.tenantId, input.userId),
        emails: [...new Set(input.emails.map((email) => hashErasedAddress(key, input.tenantId, email)))].sort(),
        pseudonym: input.pseudonym,
        erasedOn: input.now.toISOString().slice(0, 10),
    }
    const entry: ErasureLogEntry = { ...fields, mac: entryMac(key, fields) }
    await log.storage.put(objectKey, JSON.stringify(entry), 'application/json')
    return entry
}

/**
 * The entry at `objectKey`, or null when there is none or it is not shaped as one this module writes for that key's
 * tenant and request (a malformed object is never acted on: the replay erases nobody on its say-so). Its MAC is the
 * caller's to verify (`entrySignedWith`), with the key.
 */
export async function readErasureLogEntry(storage: StoragePort, objectKey: string): Promise<ErasureLogEntry | null> {
    const parsed = parseObjectKey(objectKey)
    if (!parsed) return null
    const object = await storage.get(objectKey)
    if (!object) return null
    let value: unknown
    try {
        value = JSON.parse(new TextDecoder().decode(object.body))
    } catch {
        return null
    }
    return parseErasureLogEntry(value, parsed)
}

/**
 * `value` as an entry for the tenant and request named, or null when it is not shaped as one this module writes (the
 * replay's own copy of an entry, ../db/personal-data-replay.ts, is read through it too). Its MAC is the caller's to
 * verify.
 */
export function parseErasureLogEntry(
    value: unknown,
    parsed: { tenantId: string; requestId: string },
): ErasureLogEntry | null {
    if (typeof value !== 'object' || value === null) return null
    const v = value as Record<string, unknown>
    const ok =
        v['version'] === 1 &&
        v['tenantId'] === parsed.tenantId &&
        v['requestId'] === parsed.requestId &&
        typeof v['user'] === 'string' &&
        HEX_DIGEST.test(v['user']) &&
        Array.isArray(v['emails']) &&
        v['emails'].every((e) => typeof e === 'string' && HEX_DIGEST.test(e)) &&
        typeof v['pseudonym'] === 'string' &&
        PSEUDONYM.test(v['pseudonym']) &&
        typeof v['erasedOn'] === 'string' &&
        DAY.test(v['erasedOn']) &&
        typeof v['mac'] === 'string' &&
        HEX_DIGEST.test(v['mac'])
    if (!ok) return null
    return {
        version: 1,
        tenantId: parsed.tenantId,
        requestId: parsed.requestId,
        user: v['user'] as string,
        emails: [...(v['emails'] as string[])],
        pseudonym: v['pseudonym'] as string,
        erasedOn: v['erasedOn'] as string,
        mac: v['mac'] as string,
    }
}

/** The tenant and request an object key names, or null when it is not an entry's key. */
function parseObjectKey(objectKey: string): { tenantId: string; requestId: string } | null {
    if (!objectKey.startsWith(ERASURE_LOG_PREFIX) || !objectKey.endsWith('.json')) return null
    const parts = objectKey.slice(ERASURE_LOG_PREFIX.length, -'.json'.length).split('/')
    if (parts.length !== 2) return null
    const [tenantId, requestId] = parts as [string, string]
    return UUID.test(tenantId) && UUID.test(requestId) ? { tenantId, requestId } : null
}

/** The request ids of a tenant's entries, read from their keys alone (no object is fetched). */
export async function listErasureLog(storage: StoragePort, tenantId: string): Promise<string[]> {
    assertId('tenantId', tenantId)
    const keys = await storage.list(`${ERASURE_LOG_PREFIX}${tenantId}/`)
    return keys.flatMap((key) => {
        const parsed = parseObjectKey(key)
        return parsed && parsed.tenantId === tenantId ? [parsed.requestId] : []
    })
}

/**
 * The pseudonyms of every logged erasure in the tenant of a person who held `email`: what an operator uses to show a
 * disputed agreement acceptance (decision 7). The person gives the address; the acceptance rows kept under each
 * pseudonym returned are theirs (`agreement_acceptances.user_id`, `audit_events.actor_user_id`). Empty when nobody
 * with that address was erased in the tenant. Reads every entry of the tenant: an operator's lookup, not a request's.
 *
 * It authorizes nothing: the route that calls it authorizes its operator first (`manageAll`), as every personal-data
 * helper leaves to its caller.
 */
export async function findErasedPseudonyms(log: ErasureLogDeps, tenantId: string, email: string): Promise<string[]> {
    const key = checkErasureLogKey(await log.key())
    const wanted = hashErasedAddress(key, tenantId, email.trim())
    const found = new Set<string>()
    for (const requestId of await listErasureLog(log.storage, tenantId)) {
        const entry = await readErasureLogEntry(log.storage, erasureLogObjectKey(tenantId, requestId))
        if (!entry) continue
        // An entry this key did not write is never taken for "not this person": the lookup fails, as the replay does.
        if (!entrySignedWith(key, entry)) {
            throw new ErasureLogKeyMismatchError('SSSB erasure log: an entry was not written with this key')
        }
        if (entry.emails.includes(wanted)) found.add(entry.pseudonym)
    }
    return [...found].sort()
}
