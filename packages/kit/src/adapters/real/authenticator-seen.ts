/**
 * Whether a Clerk session began before the account's authenticator app was set up (safeinsights/sssb#806), which a
 * step-up refuses (`AuthUser.sessionPredatesAuthenticator`, `requireRecentSecondFactor`): a code from an app that
 * someone holding only a stolen session added through Clerk's own API proves nothing about the person. Such a session
 * must sign in again, so whoever holds it also needs the password.
 *
 * Clerk's Backend API says only that an app is set up (`totpEnabled`), never since when, so SSSB records the moment it
 * first sees one: in the account's private metadata (`privateMetadata`, which only a server with the secret key reads or
 * writes), under `AUTHENTICATOR_SEEN_KEY`, as milliseconds since the epoch. It is written when the adapter reads an
 * account that has an app and no valid record, and cleared when it reads one that has none, so removing an app and
 * adding another, each seen, records the new one. The moment is the later of this server's clock and the account's
 * `updatedAt` (Clerk's clock, which setting up an app moves), so a server clock behind Clerk's does not let through a
 * session Clerk made before the app.
 *
 * Fail-closed: a session whose start cannot be read, that is not the account's own, a record that cannot be written,
 * and no session id at all, are all read as predating the app. Never run against a real Clerk instance (cutover row
 * `auth-second-factor`). What it cannot see: an app replaced by another while `totpEnabled` stays `true` between two
 * reads (`docs/decision-log.md`, 2026-12-17).
 */

/** The private-metadata key the moment is recorded under. Namespaced, since another product may share the instance. */
export const AUTHENTICATOR_SEEN_KEY = 'sssbAuthenticatorSeenAt'

/** What the check reads of the Clerk account. */
export interface AuthenticatorAccount {
    readonly id: string
    readonly totpEnabled?: unknown
    readonly updatedAt?: unknown
    readonly privateMetadata?: unknown
}

/** What the check asks of Clerk and the server. */
export interface AuthenticatorSeenDeps {
    readonly now: () => number
    /** Writes the record (`null` clears it), merged into the account's private metadata. */
    readonly writeSeenAt: (userId: string, seenAt: number | null) => Promise<void>
    /** The session's owner and when Clerk created it (`sessions.getSession`). */
    readonly readSession: (sessionId: string) => Promise<{ userId?: unknown; createdAt?: unknown }>
    readonly warn: (message: string) => void
}

/** The recorded moment, or undefined when there is none or it is not a positive whole number of milliseconds. */
export function recordedSeenAt(privateMetadata: unknown): number | undefined {
    if (privateMetadata === null || typeof privateMetadata !== 'object') return undefined
    if (!Object.hasOwn(privateMetadata, AUTHENTICATOR_SEEN_KEY)) return undefined
    const value: unknown = (privateMetadata as Record<string, unknown>)[AUTHENTICATOR_SEEN_KEY]
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** How many sessions' start times a server keeps: each is fixed once Clerk creates the session, so it never goes stale. */
const SESSION_STARTS_KEPT = 1000

/** Session id to its owner and start, for sessions read whole. Bounded: the oldest entry goes first. */
const sessionStarts = new Map<string, { userId: string; createdAt: number }>()

/** How long a server leaves an account's record alone after a write to it failed: it stays refused meanwhile. */
const WRITE_BACK_OFF_MS = 60_000

/**
 * Per account, until when a failed write is not tried again, so a write Clerk keeps refusing (a rate limit, metadata
 * past its size limit) costs one Backend API call a minute rather than one a request. Bounded as `sessionStarts` is.
 */
const writeBackOff = new Map<string, number>()

/** Thrown by `writeOnce` during a back-off: the failure it follows was already logged. */
const BACKING_OFF = new Error('backing off after a failed write')

/** Per account, the write this server has in flight and what it writes, so concurrent requests make it once. */
const writesInFlight = new Map<string, { seenAt: number | null; done: Promise<void> }>()

/** Forgets every session start read, every back-off and every write in flight (tests). */
export function forgetSessionStarts(): void {
    sessionStarts.clear()
    writeBackOff.clear()
    writesInFlight.clear()
}

/**
 * Writes `seenAt` (null clears) for `userId`, once at a time per account, and answers what was written, or throws when it
 * was not. A write already in flight is joined, and its value is the one answered: both are moments after the app was
 * set up, or both clears. While a failed write's back-off runs it throws without calling Clerk.
 */
async function writeOnce(userId: string, seenAt: number | null, deps: AuthenticatorSeenDeps): Promise<number | null> {
    const inFlight = writesInFlight.get(userId)
    if (inFlight && (inFlight.seenAt === null) === (seenAt === null)) {
        await inFlight.done
        return inFlight.seenAt
    }
    const until = writeBackOff.get(userId)
    if (until !== undefined && deps.now() < until) throw BACKING_OFF
    const done = deps.writeSeenAt(userId, seenAt)
    writesInFlight.set(userId, { seenAt, done })
    try {
        await done
        writeBackOff.delete(userId)
        return seenAt
    } catch (error) {
        if (writeBackOff.size >= SESSION_STARTS_KEPT) {
            const oldest = writeBackOff.keys().next().value
            if (oldest !== undefined) writeBackOff.delete(oldest)
        }
        writeBackOff.set(userId, deps.now() + WRITE_BACK_OFF_MS)
        throw error
    } finally {
        if (writesInFlight.get(userId)?.done === done) writesInFlight.delete(userId)
    }
}

async function sessionStart(
    sessionId: string,
    deps: AuthenticatorSeenDeps,
): Promise<{ userId: string; createdAt: number } | undefined> {
    const known = sessionStarts.get(sessionId)
    if (known) return known
    let session: { userId?: unknown; createdAt?: unknown }
    try {
        session = await deps.readSession(sessionId)
    } catch (error) {
        deps.warn(`SSSB auth: could not read session ${sessionId} for the step-up's check (${describe(error)})`)
        return undefined
    }
    const { userId, createdAt } = session
    if (typeof userId !== 'string' || typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return undefined
    const start = { userId, createdAt }
    if (sessionStarts.size >= SESSION_STARTS_KEPT) {
        const oldest = sessionStarts.keys().next().value
        if (oldest !== undefined) sessionStarts.delete(oldest)
    }
    sessionStarts.set(sessionId, start)
    return start
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * `AuthUser.sessionPredatesAuthenticator` for the session `sessionId` of `account`: `true` when it began before the
 * account's authenticator app was first seen (or that cannot be told), `false` when it began after, and `undefined`
 * when the account has no app (`totpEnabled` not exactly `true`), which a step-up already refuses with `enrol`.
 * Records or clears the moment as it goes.
 */
export async function sessionPredatesAuthenticator(
    account: AuthenticatorAccount,
    sessionId: string | null | undefined,
    deps: AuthenticatorSeenDeps,
): Promise<boolean | undefined> {
    const recorded = recordedSeenAt(account.privateMetadata)
    if (account.totpEnabled !== true) {
        // The app is gone: forget it, so the next one is recorded when it is seen. A failure is retried on the next
        // read; nothing is refused meanwhile, since an account with no app has nothing for a step-up to accept.
        if (hasRecord(account.privateMetadata)) {
            await writeOnce(account.id, null, deps).catch((error: unknown) => {
                if (error !== BACKING_OFF)
                    deps.warn(
                        `SSSB auth: could not clear ${AUTHENTICATOR_SEEN_KEY} for ${account.id} (${describe(error)})`,
                    )
            })
        }
        return undefined
    }
    let seenAt = recorded
    if (seenAt === undefined) {
        const updatedAt = account.updatedAt
        seenAt = Math.max(
            deps.now(),
            typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? Math.ceil(updatedAt) : 0,
        )
        try {
            seenAt = (await writeOnce(account.id, seenAt, deps)) ?? seenAt
        } catch (error) {
            // Unrecorded, a later read would record a later moment, so this session predates it either way.
            if (error !== BACKING_OFF)
                deps.warn(
                    `SSSB auth: could not record ${AUTHENTICATOR_SEEN_KEY} for ${account.id} (${describe(error)})`,
                )
            return true
        }
    }
    if (!sessionId) return true
    const start = await sessionStart(sessionId, deps)
    if (!start || start.userId !== account.id) return true
    return start.createdAt < seenAt
}

/** Whether the private metadata holds the key at all, valid or not (a cleared key is gone, so it is not held). */
function hasRecord(privateMetadata: unknown): boolean {
    return (
        privateMetadata !== null &&
        typeof privateMetadata === 'object' &&
        Object.hasOwn(privateMetadata, AUTHENTICATOR_SEEN_KEY) &&
        (privateMetadata as Record<string, unknown>)[AUTHENTICATOR_SEEN_KEY] !== null
    )
}
