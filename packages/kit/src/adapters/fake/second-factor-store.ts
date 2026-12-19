import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { APP_SLUG } from '@sssb/app-config/identity'
import {
    formatBackupCode,
    generateBackupCodes,
    normalizeBackupCode,
    secondFactorState,
    type SecondFactorState,
} from '../../core/second-factor'
import { base32Decode, generateTotpSecret, hotp, otpauthUri, totpCode, totpStep, verifyTotp } from '../../core/totp'
import type { SecondFactorProof } from '../../ports/second-factor'
import { writeJsonAtomic } from './atomic-write'
import { dataDir } from './data-dir'

import { DEFAULT_REVERIFICATION_MINUTES, LOCKOUT_MS, MAX_FAILED_ATTEMPTS } from '../../core/simulated-identity'
/**
 * The fake identity provider's second factors: what a simulated world's people have set up, kept in
 * `<data dir>/auth/second-factor.json` beside the invitations and the dynamic people (./auth.ts), as the same
 * read-a-JSON-file-or-default-empty pattern. Simulated-mode only, NOT part of `AuthPort`: the port says what a person
 * has through `AuthUser.secondFactor`, and this is where the fake's answer comes from. INTERNAL: no `exports` entry.
 *
 * Keyed by person id. `secret` is the confirmed authenticator's base32 secret, so its presence IS the authenticator
 * (`pendingSecret` is one not yet confirmed, and counts for nothing); `lastStep` is the latest time step a code was
 * accepted at, so a code is good once (`@sssb/kit/core/totp`); `backupCodeHashes` are salted SHA-256 hashes of the
 * unused backup codes, never the codes, under the person's `backupCodeSalt`; `failedAttempts` and `lockedUntil` limit
 * how many wrong codes a person may try. Hashes alone never make a factor: backup codes count only behind one.
 *
 * EVERY WRITER TAKES A PERSON ID, and only `../../server-lib/simulated-second-factor.ts` (with the session's own id) and
 * the fake sign-in (./auth.ts, with the person being signed in) call them: nothing here decides who may act. Each
 * change is one read-check-write through `writeJsonAtomic`, run one at a time in this process (`serialised`, one queue
 * on `globalThis` for every copy of this module), so two requests cannot both consume one code. The Simulator's
 * People-tab readout (`currentAuthenticatorCode`) only reads. A simulated world is one dev server, one process: a second process writing
 * the same data directory is outside what this guards. Time is the wall clock (`Date.now()`), never the Simulator's
 * world clock: the codes are an authenticator app's, and the app on a phone does not follow the world clock.
 */
interface StoredSecondFactor {
    secret?: string
    pendingSecret?: string
    lastStep?: number
    backupCodeSalt?: string
    backupCodeHashes?: string[]
    failedAttempts?: number
    lockedUntil?: number
}

// The lockout (how many wrong codes in a row, and for how long) is shared with the static demo's twin.
export { LOCKOUT_MS, MAX_FAILED_ATTEMPTS }

/**
 * The reverification window of this simulated world, in minutes: `SIMULATED_REVERIFICATION_MINUTES` when it is a number
 * above zero, else `DEFAULT_REVERIFICATION_MINUTES` (10, Clerk's default). Read on each call, so a test or a dev server
 * started with another sees it.
 */
export function reverificationWindowMinutes(): number {
    const configured = Number(process.env['SIMULATED_REVERIFICATION_MINUTES'])
    return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_REVERIFICATION_MINUTES
}

function secondFactorFile(): string {
    return path.join(dataDir('auth'), 'second-factor.json')
}

/** Every person's stored factors, or none when nothing was ever set up. */
export function readSecondFactorStore(): Record<string, StoredSecondFactor> {
    const file = secondFactorFile()
    if (!existsSync(file)) return {}
    const stored: unknown = JSON.parse(readFileSync(file, 'utf8'))
    // Not read as "nobody has a factor": a file that is not a map is a broken world, and says so.
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored))
        throw new Error(`${file} must hold an object keyed by person id`)
    return stored as Record<string, StoredSecondFactor>
}

/** The person's entry as the file holds it: `undefined` when the store does not name them (an own key only). */
function rawEntry(store: Record<string, StoredSecondFactor>, personId: string): unknown {
    return Object.hasOwn(store, personId) ? store[personId] : undefined
}

/** The entry when it is an object; a value of any other shape is `null`, which every reader below treats as broken. */
function entryObject(entry: unknown): StoredSecondFactor | null {
    return typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? (entry as StoredSecondFactor) : null
}

/** Whether an entry holds a `secret` key at all, whatever its value: an authenticator, or a broken one. */
function holdsSecret(entry: StoredSecondFactor): boolean {
    return Object.hasOwn(entry, 'secret')
}

/** A secret an authenticator can be checked against: a non-empty base32 string. */
function usableSecret(value: unknown): value is string {
    return typeof value === 'string' && value !== '' && base32Decode(value) !== null
}

/**
 * What `personId` has set up, as `AuthUser.secondFactor` says it. Fail-closed on what the file holds: only a non-empty
 * string `secret` is an authenticator, and only a non-empty list of hashes is backup codes. A person the store does
 * not name, and an id that is an Object.prototype name, have nothing. A file that is not a map of people throws (see
 * `readSecondFactorStore`), never reads as nobody having a factor.
 */
export function secondFactorStateFor(personId: string): SecondFactorState {
    const entry = entryObject(rawEntry(readSecondFactorStore(), personId))
    return secondFactorState({
        authenticator: typeof entry?.secret === 'string' && entry.secret !== '',
        // The fake offers no phone factor (phone stays in safeinsights/sssb#102).
        phone: false,
        backupCodes: Array.isArray(entry?.backupCodeHashes) && entry.backupCodeHashes.length > 0,
    })
}

/**
 * Whether signing `personId` in must ask for a second factor, and which factors it can take: the authenticator, and
 * backup codes while any are left. Fail-closed, and wider than `secondFactorStateFor` on purpose: an entry that holds a
 * `secret` of ANY value, or that is not an object at all, is asked, so a broken file can only keep a person out, never
 * let them past the step. Such a person can prove nothing (`checkProof` refuses every code, backup codes included,
 * while the secret or the replay floor cannot be read), so `backup` is offered only when both can. `null` when no
 * second factor is asked.
 */
export function signInChallengeFor(personId: string): { factors: ('authenticator' | 'backup')[] } | null {
    const raw = rawEntry(readSecondFactorStore(), personId)
    if (raw === undefined) return null
    const entry = entryObject(raw)
    if (entry === null) return { factors: ['authenticator'] }
    if (!holdsSecret(entry)) return null
    const backup = usableSecret(entry.secret) && replayFloorOf(entry) !== null && usableBackupHashes(entry).length > 0
    return { factors: backup ? ['authenticator', 'backup'] : ['authenticator'] }
}

// ---------------------------------------------------------------------------------------------------------------------
// One change at a time

/**
 * The queue's tail, kept on `globalThis` (as ./db.ts keeps its database) so that every copy of this module a dev server
 * loads, the app's dev sign-in route's and the Simulator catch-all's, and one hot reload's and the next's, shares ONE
 * queue: two queues would let a sign-in and a removal read the same file before either writes.
 */
const QUEUE = Symbol.for('sssb.fake.second-factor-store.queue')
const shared = globalThis as unknown as { [QUEUE]?: Promise<unknown> }

/**
 * Runs `change` after every change queued before it has finished, so its read, its check and its write are one step
 * no other change in this process can fall between. A change that throws does not stop the ones after it.
 */
function serialised<T>(change: () => Promise<T>): Promise<T> {
    const run = (shared[QUEUE] ?? Promise.resolve()).then(change, change)
    shared[QUEUE] = run.catch(() => undefined)
    return run
}

/**
 * Reads the store, lets `change` decide on the person's entry (`null` when it is not an object; `existed` says whether
 * the store names the person at all), and writes the store back when `change` gives a `next`: an entry, or `null` to
 * remove the person's.
 */
async function withEntry<T>(
    personId: string,
    change: (
        entry: StoredSecondFactor | null,
        existed: boolean,
    ) => { result: T; next?: StoredSecondFactor | null | undefined },
): Promise<T> {
    return serialised(async () => {
        const store = readSecondFactorStore()
        const raw = rawEntry(store, personId)
        const { result, next } = change(entryObject(raw), raw !== undefined)
        if (next !== undefined) {
            // Own properties defined, never assigned, so `__proto__` as a person id is a key and not the prototype.
            const written: Record<string, StoredSecondFactor> = {}
            for (const [id, value] of Object.entries(store)) {
                if (id === personId) continue
                Object.defineProperty(written, id, { value, enumerable: true, writable: true, configurable: true })
            }
            if (next !== null) {
                Object.defineProperty(written, personId, {
                    value: next,
                    enumerable: true,
                    writable: true,
                    configurable: true,
                })
            }
            await writeJsonAtomic(secondFactorFile(), written)
        }
        return result
    })
}

// ---------------------------------------------------------------------------------------------------------------------
// Attempt limiting

/** A count the file holds, read fail-closed: absent is 0, anything but a non-negative integer is the limit. */
function failedAttemptsOf(entry: StoredSecondFactor): number {
    const value: unknown = entry.failedAttempts
    if (value === undefined) return 0
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : MAX_FAILED_ATTEMPTS
}

/** When the lockout ends, read fail-closed: absent is no lockout, anything but a finite number is one without end. */
function lockedUntilOf(entry: StoredSecondFactor): number {
    const value: unknown = entry.lockedUntil
    if (value === undefined) return 0
    return typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY
}

/** Whether the person may not try a code at `now`: inside a lockout, or holding a count at the limit. */
function isLockedOut(entry: StoredSecondFactor, now: number): boolean {
    return now < lockedUntilOf(entry) || failedAttemptsOf(entry) >= MAX_FAILED_ATTEMPTS
}

/** The entry after one more wrong code: counted, and locked for `LOCKOUT_MS` (the count starting again) at the limit. */
function afterFailure(entry: StoredSecondFactor, now: number): StoredSecondFactor {
    const failed = failedAttemptsOf(entry) + 1
    if (failed < MAX_FAILED_ATTEMPTS) return { ...entry, failedAttempts: failed }
    return { ...entry, failedAttempts: 0, lockedUntil: now + LOCKOUT_MS }
}

/** The entry after a right code: no count, no lockout. */
function afterSuccess(entry: StoredSecondFactor): StoredSecondFactor {
    const rest = { ...entry }
    delete rest.failedAttempts
    delete rest.lockedUntil
    return rest
}

// ---------------------------------------------------------------------------------------------------------------------
// Codes

/**
 * The one way this store checks an authenticator code. `afterStep` is REQUIRED, never defaulted: the latest step
 * accepted before (`-1` when none was), so the replay floor cannot be left out by a caller that forgot it.
 */
function verifyAfterStep(secret: string, code: string, now: number, afterStep: number) {
    return verifyTotp(secret, code, now, { afterStep })
}

/** The replay floor the entry holds, read fail-closed: absent is -1, anything but an integer refuses every code. */
function replayFloorOf(entry: StoredSecondFactor): number | null {
    const value: unknown = entry.lastStep
    if (value === undefined) return -1
    return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function hashBackupCode(salt: string, normalised: string): Buffer {
    return createHash('sha256').update(`${salt}:${normalised}`).digest()
}

/** The entry's hashes when they and the salt are well formed; none otherwise (fail-closed). */
function usableBackupHashes(entry: StoredSecondFactor): string[] {
    const hashes: unknown = entry.backupCodeHashes
    const salt: unknown = entry.backupCodeSalt
    if (typeof salt !== 'string' || salt === '' || !Array.isArray(hashes)) return []
    return hashes.every((hash) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)) ? (hashes as string[]) : []
}

/** The index of the hash `code` matches, or -1. Every hash is compared, in constant time, with no early exit. */
function matchBackupCode(entry: StoredSecondFactor, code: string): number {
    const hashes = usableBackupHashes(entry)
    const normalised = normalizeBackupCode(code)
    if (hashes.length === 0 || normalised === '') return -1
    const candidate = hashBackupCode(entry.backupCodeSalt as string, normalised)
    let matched = -1
    hashes.forEach((hash, index) => {
        const same = timingSafeEqual(Buffer.from(hash, 'hex'), candidate)
        if (same && matched === -1) matched = index
    })
    return matched
}

/** A new set of backup codes, and the entry fields that keep them: a fresh salt and the codes' hashes. */
function issueBackupCodes(): {
    codes: string[]
    fields: Required<Pick<StoredSecondFactor, 'backupCodeSalt' | 'backupCodeHashes'>>
} {
    const codes = generateBackupCodes((length) => new Uint8Array(randomBytes(length)))
    const salt = randomBytes(16).toString('hex')
    const hashes = codes.map((code) => hashBackupCode(salt, code).toString('hex'))
    return { codes, fields: { backupCodeSalt: salt, backupCodeHashes: hashes } }
}

/** Whether a proof's code is a backup code: said so, or not the six digits an authenticator shows. */
function isBackupProof(proof: SecondFactorProof, code: string): boolean {
    return proof.kind === 'backup' || !/^\d{6}$/.test(code.trim())
}

/** Why a code was not taken, in the port's words (`SecondFactorOutcome`'s `refused`). */
export type ProofRefusal = 'invalid-code' | 'too-many-attempts' | 'failed'

export type ProofResult = { ok: true } | { ok: false; reason: ProofRefusal }

/**
 * Checks `proof` for an enrolled person, as one step of `withEntry`: whether it was taken, and the entry after it. The
 * ONE place a code from an enrolled person is accepted: sign-in, removal and regeneration all come through here, so
 * the replay floor, single use and the attempt limit hold for each of them.
 */
function proofStep(
    entry: StoredSecondFactor | null,
    proof: SecondFactorProof,
    now: number,
): { result: ProofResult; next?: StoredSecondFactor | undefined } {
    // Not enrolled, or an entry this store cannot read: nothing to check against.
    if (!entry || !holdsSecret(entry)) return { result: { ok: false, reason: 'failed' } }
    if (isLockedOut(entry, now)) return { result: { ok: false, reason: 'too-many-attempts' } }
    // An authenticator this store cannot read, or a replay floor it cannot trust, takes no code of either kind: a
    // backup code stands in for a factor only while there is one.
    const floor = replayFloorOf(entry)
    const secret = entry.secret
    if (floor === null || !usableSecret(secret)) return { result: { ok: false, reason: 'failed' } }
    const code: unknown = proof.code
    if (typeof code !== 'string' || code.trim() === '') {
        return { result: { ok: false, reason: 'invalid-code' }, next: afterFailure(entry, now) }
    }

    if (isBackupProof(proof, code)) {
        const index = matchBackupCode(entry, code)
        if (index < 0) return { result: { ok: false, reason: 'invalid-code' }, next: afterFailure(entry, now) }
        const left = usableBackupHashes(entry).filter((_, at) => at !== index)
        return { result: { ok: true }, next: { ...afterSuccess(entry), backupCodeHashes: left } }
    }

    const verified = verifyAfterStep(secret, code, now, floor)
    if (!verified.ok) return { result: { ok: false, reason: 'invalid-code' }, next: afterFailure(entry, now) }
    return { result: { ok: true }, next: { ...afterSuccess(entry), lastStep: verified.step } }
}

/**
 * Takes a code from `personId`, who has an authenticator: an authenticator code above the last step accepted (which
 * then moves up to it), or an unused backup code (which is then spent). Refuses `too-many-attempts` while the person is
 * locked out, without looking at the code; `invalid-code` for a wrong one, which counts towards the lockout; `failed`,
 * uncounted, for a person with no authenticator, or one whose secret or replay floor this store cannot read.
 */
export function checkProof(personId: string, proof: SecondFactorProof, now: number = Date.now()): Promise<ProofResult> {
    return withEntry(personId, (entry) => proofStep(entry, proof, now))
}

// ---------------------------------------------------------------------------------------------------------------------
// Setting up, removing, renewing

export type StoreOutcome<T> = { status: 'done'; value: T } | { status: 'refused'; reason: ProofRefusal }

/** Whether a setup may not begin or finish: the person has an authenticator (or an entry this store cannot read). */
function setUpAlready(entry: StoredSecondFactor | null, existed: boolean): boolean {
    return existed && (entry === null || holdsSecret(entry))
}

/**
 * Begins setting up an authenticator for `personId`: a new pending secret, replacing any pending one, and the
 * `otpauth://` URI it is encoded in (the app's slug as the issuer, `account` as the account). Refused (`failed`) when
 * the person already has one: removing it comes first.
 */
export function startAuthenticator(
    personId: string,
    account: string,
): Promise<StoreOutcome<{ secret: string; uri: string }>> {
    return withEntry(
        personId,
        (
            entry,
            existed,
        ): { result: StoreOutcome<{ secret: string; uri: string }>; next?: StoredSecondFactor | undefined } => {
            if (setUpAlready(entry, existed)) return { result: { status: 'refused', reason: 'failed' } }
            const secret = generateTotpSecret((length) => new Uint8Array(randomBytes(length)))
            return {
                result: { status: 'done', value: { secret, uri: otpauthUri({ issuer: APP_SLUG, account, secret }) } },
                next: { ...entry, pendingSecret: secret },
            }
        },
    )
}

/**
 * Finishes setting up: `code` must be the pending secret's. The secret becomes the authenticator, its step the replay
 * floor, and a fresh set of backup codes is issued, whose codes come back here once (only their hashes are kept).
 * `invalid-code` with no pending secret or a wrong code (which counts towards the lockout); `too-many-attempts` while
 * locked out; `failed` when an authenticator is already set up.
 */
export async function confirmAuthenticator(
    personId: string,
    code: string,
    now: number = Date.now(),
): Promise<StoreOutcome<{ backupCodes: string[] }>> {
    return notedBackupCodes(
        personId,
        await withEntry(
            personId,
            (
                entry,
                existed,
            ): { result: StoreOutcome<{ backupCodes: string[] }>; next?: StoredSecondFactor | undefined } => {
                if (setUpAlready(entry, existed)) return { result: { status: 'refused', reason: 'failed' } }
                if (entry && isLockedOut(entry, now))
                    return { result: { status: 'refused', reason: 'too-many-attempts' } }
                const pending = entry?.pendingSecret
                if (!entry || !usableSecret(pending)) return { result: { status: 'refused', reason: 'invalid-code' } }
                const verified = verifyAfterStep(pending, typeof code === 'string' ? code : '', now, -1)
                if (!verified.ok)
                    return { result: { status: 'refused', reason: 'invalid-code' }, next: afterFailure(entry, now) }
                const rest = afterSuccess(entry)
                delete rest.pendingSecret
                const issued = issueBackupCodes()
                return {
                    result: { status: 'done', value: { backupCodes: issued.codes } },
                    next: { ...rest, secret: pending, lastStep: verified.step, ...issued.fields },
                }
            },
        ),
    )
}

/**
 * Forgets everything the store holds for `personId` (the secret, a pending one, the replay floor, the backup codes and
 * the lockout), with no proof: for the fake identity provider deleting the account, an erasure that keeps nothing of the
 * person (./auth.ts `deleteAccount`). In the same queue as every other change, so no confirmed factor or backup code is
 * written back after it; a request that resolved the person before the erasure and queues behind it may still leave a
 * pending secret or an attempt count, which nothing can reach once the account is deleted. A snapshot restore keeps
 * this file as it is (./simulator-admin.ts), so a forgotten factor does not come back with one. The person's page of
 * the backup-code notebook (below) goes too.
 */
export async function forgetSecondFactor(personId: string): Promise<void> {
    await withEntry(personId, (_entry, existed) => ({ result: undefined, next: existed ? null : undefined }))
    await besideTheStore(forgetNotebook(personId))
}

/**
 * Removes `personId`'s authenticator once `proof` is taken (`checkProof`'s rules): the secret, any pending one, the
 * replay floor and every backup code go, since codes are worth nothing without a factor and must never work again
 * after a new setup.
 */
export async function removeAuthenticator(
    personId: string,
    proof: SecondFactorProof,
    now: number = Date.now(),
): Promise<StoreOutcome<void>> {
    const outcome = await withEntry(
        personId,
        (entry): { result: StoreOutcome<void>; next?: StoredSecondFactor | null | undefined } => {
            const checked = proofStep(entry, proof, now)
            if (!checked.result.ok)
                return { result: { status: 'refused', reason: checked.result.reason }, next: checked.next }
            return { result: { status: 'done', value: undefined }, next: null }
        },
    )
    // The codes are worth nothing now: their page of the person's notebook goes with them.
    if (outcome.status === 'done') await besideTheStore(forgetNotebook(personId))
    return outcome
}

/** Replaces `personId`'s whole set of backup codes once `proof` is taken (`checkProof`'s rules); the new codes, once. */
export async function regenerateBackupCodes(
    personId: string,
    proof: SecondFactorProof,
    now: number = Date.now(),
): Promise<StoreOutcome<{ backupCodes: string[] }>> {
    return notedBackupCodes(
        personId,
        await withEntry(
            personId,
            (entry): { result: StoreOutcome<{ backupCodes: string[] }>; next?: StoredSecondFactor | undefined } => {
                const checked = proofStep(entry, proof, now)
                if (!checked.result.ok || !checked.next) {
                    return {
                        result: { status: 'refused', reason: checked.result.ok ? 'failed' : checked.result.reason },
                        next: checked.next,
                    }
                }
                const issued = issueBackupCodes()
                return {
                    result: { status: 'done', value: { backupCodes: issued.codes } },
                    next: { ...checked.next, ...issued.fields },
                }
            },
        ),
    )
}

/**
 * Whether a sensitive change can start for `personId` now: `null` when it can (the person has an authenticator and is
 * not locked out), or why not. The first answer of a removal or a renewal, before any proof is asked for.
 */
export function proofCanStart(personId: string, now: number = Date.now()): ProofRefusal | null {
    const raw = rawEntry(readSecondFactorStore(), personId)
    const entry = entryObject(raw)
    if (raw === undefined || !entry || !holdsSecret(entry)) return 'failed'
    return isLockedOut(entry, now) ? 'too-many-attempts' : null
}

/**
 * The code `personId`'s authenticator app would show that the fake takes now: the current step's, or the next one's
 * when the current step's was already used (the window takes one step ahead). `null` when the person has none, or when
 * no code in the window is left. THE SIMULATED WORLD'S OWN CONTROL, for the Simulator's People tab: it lets a developer
 * walk the second step without a phone, as "become this person" lets them skip sign-in altogether.
 */
export function currentAuthenticatorCode(personId: string, now: number = Date.now()): string | null {
    const entry = entryObject(rawEntry(readSecondFactorStore(), personId))
    const secret = entry ? base32Decode(typeof entry.secret === 'string' ? entry.secret : '') : null
    if (!entry || !secret || secret.length === 0) return null
    const floor = replayFloorOf(entry)
    if (floor === null) return null
    const step = Math.max(totpStep(now), floor + 1)
    return step > totpStep(now) + 1 ? null : hotp(secret, step)
}

// ---------------------------------------------------------------------------------------------------------------------
// The demo fill: what the simulated person would type

/**
 * The code `personId`'s authenticator app shows now for the secret they are setting up (the pending one, not yet
 * confirmed), which `confirmAuthenticator` takes: the person has just scanned it from the set-up page, which shows the
 * secret. `null` with no pending secret. THE SIMULATED WORLD'S OWN CONTROL, for the demo fill
 * (`@sssb/kit/components/demo-fill`), as `currentAuthenticatorCode` is for the People tab.
 */
export function pendingAuthenticatorCode(personId: string, now: number = Date.now()): string | null {
    const entry = entryObject(rawEntry(readSecondFactorStore(), personId))
    const pending = entry?.pendingSecret
    return usableSecret(pending) ? totpCode(pending, now) : null
}

/**
 * The backup-code notebook, `<data dir>/auth/backup-code-notebook.json`: the codes each person was shown when they were
 * issued, as a person writes them down. It is the simulated PERSON's, not the identity provider's: the store above
 * keeps only salted hashes, as a provider does, and nothing reads this file to check a code. The demo fill reads it
 * (`writtenBackupCode`) to type one, as the person would from their notes. A code spent or replaced stays written, and
 * is never offered, since only a code whose hash the store still holds is. A snapshot restore keeps it as the store is
 * kept (./simulator-admin.ts), a reset wipes it, and removing the authenticator or an erasure that forgets the person's
 * factor drops their page.
 */
function notebookFile(): string {
    return path.join(dataDir('auth'), 'backup-code-notebook.json')
}

/** The notebook, or an empty one when there is none or it cannot be read: it is a demo's convenience, never a record. */
function readNotebook(): Record<string, string[]> {
    const file = notebookFile()
    if (!existsSync(file)) return {}
    let stored: unknown
    try {
        stored = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
        return {}
    }
    return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
        ? (stored as Record<string, string[]>)
        : {}
}

/**
 * Runs a notebook change after the store's own change has been written, and never fails that change: a notebook that
 * cannot be written leaves the demo fill without a backup code to type, and says so in the server's log.
 */
async function besideTheStore(change: Promise<void>): Promise<void> {
    try {
        await change
    } catch (error) {
        console.warn('SSSB simulated second factor: the backup-code notebook could not be written', error)
    }
}

/** Writes the notebook with `personId`'s page set to `codes`, or removed for `null`, in the store's one queue. */
function writeNotebookPage(personId: string, codes: string[] | null): Promise<void> {
    return serialised(async () => {
        const notebook = readNotebook()
        if (codes === null && !Object.hasOwn(notebook, personId)) return
        // Own properties defined, never assigned, so `__proto__` as a person id is a key and not the prototype.
        const written: Record<string, string[]> = {}
        for (const [id, value] of Object.entries(notebook)) {
            if (id === personId) continue
            Object.defineProperty(written, id, { value, enumerable: true, writable: true, configurable: true })
        }
        if (codes !== null) {
            Object.defineProperty(written, personId, {
                value: codes,
                enumerable: true,
                writable: true,
                configurable: true,
            })
        }
        await writeJsonAtomic(notebookFile(), written)
    })
}

/** Writes down the codes an outcome issued, and hands the outcome back as it was. */
async function notedBackupCodes(
    personId: string,
    outcome: StoreOutcome<{ backupCodes: string[] }>,
): Promise<StoreOutcome<{ backupCodes: string[] }>> {
    if (outcome.status === 'done') await besideTheStore(writeNotebookPage(personId, outcome.value.backupCodes))
    return outcome
}

function forgetNotebook(personId: string): Promise<void> {
    return writeNotebookPage(personId, null)
}

/**
 * A backup code `personId` wrote down that the store still takes: the first of their notebook's codes whose hash the
 * store holds (unspent, and of the current set), as the backup-codes panel showed it (`xxxxx-xxxxx`). `null` when they
 * have none left, or no factor (codes count only behind one). THE SIMULATED WORLD'S OWN CONTROL, for the demo fill.
 */
export function writtenBackupCode(personId: string): string | null {
    const entry = entryObject(rawEntry(readSecondFactorStore(), personId))
    if (!entry || !usableSecret(entry.secret)) return null
    const notebook = readNotebook()
    const page: unknown = Object.hasOwn(notebook, personId) ? notebook[personId] : undefined
    if (!Array.isArray(page)) return null
    const unspent = page.find((code): code is string => typeof code === 'string' && matchBackupCode(entry, code) >= 0)
    return unspent === undefined ? null : formatBackupCode(unspent)
}
