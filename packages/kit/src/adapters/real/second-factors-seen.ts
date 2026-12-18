/**
 * Whether a Clerk session began before a second factor now on the account was added (safeinsights/sssb#806), which a
 * step-up refuses (`AuthUser.sessionPredatesSecondFactor`, `requireRecentSecondFactor`). Someone holding only a stolen
 * session could add their own authenticator app, or their own phone, through Clerk's API, then pass the session's check
 * with it: a factor newer than the session proves nothing about the person. Such a session must sign in again.
 *
 * Clerk's Backend API says which factors an account has (`totpEnabled`, the phone numbers `reservedForSecondFactor`,
 * `backupCodeEnabled`), never since when, so SSSB records them with the moment it first sees one it had not: in the
 * account's private metadata (`privateMetadata`, which only a server with the secret key reads or writes), under
 * `SECOND_FACTORS_SEEN_KEY`, as `{ at, factors }`: `at` in milliseconds since the epoch, `factors` the set it saw, sorted
 * and joined with commas (`totp`, `backup`, and `phone:<id>` for each phone, by Clerk's id for it, so a number Clerk gives
 * a new id, as it is expected to for each one added, is a new factor: cutover row `auth-second-factor`). One string, not a list: Clerk deep-merges a metadata update, and a scalar is only ever replaced. A factor in
 * the account that the record lacks sets `at` anew; one the record has and the account no longer does is dropped from
 * the record and keeps `at`, so the same kind added again later is new again; an account with none clears the record.
 * The moment is the later of this server's clock and the account's `updatedAt` (Clerk's clock, which adding a factor is
 * expected to move: cutover row `auth-second-factor`), so a server clock behind Clerk's does not let through a session
 * Clerk made before the factor.
 *
 * Fail-closed: a session whose start cannot be read, that is not the account's own, a factor just seen whose record
 * cannot be written, a phone reserved for second factor with no usable id, and no session id at all, are all read as
 * predating. Never run against a
 * real Clerk instance (cutover row `auth-second-factor`). What it cannot see is set down in `docs/decision-log.md`
 * (2026-12-17): a factor removed and the same kind added again with no read of SSSB's between (an authenticator app
 * replaced, backup codes renewed), and a sign-in that asks the thief for no password.
 */

/** The private-metadata key. Namespaced, since another product may share the instance. */
export const SECOND_FACTORS_SEEN_KEY = 'sssbSecondFactorsSeen'

/** What the check reads of the Clerk account. */
export interface SecondFactorAccount {
    readonly id: string
    readonly totpEnabled?: unknown
    readonly backupCodeEnabled?: unknown
    readonly phoneNumbers?: unknown
    readonly updatedAt?: unknown
    readonly privateMetadata?: unknown
}

/** What is recorded: when a factor was last first seen, and the factors seen. */
export interface SecondFactorsSeen {
    readonly at: number
    readonly factors: readonly string[]
}

/** What the check asks of Clerk and the server. */
export interface SecondFactorsSeenDeps {
    readonly now: () => number
    /** Writes the record (`null` clears it), merged into the account's private metadata. */
    readonly writeSeen: (userId: string, seen: SecondFactorsSeen | null) => Promise<void>
    /** The session's owner and when Clerk created it (`sessions.getSession`). */
    readonly readSession: (sessionId: string) => Promise<{ userId?: unknown; createdAt?: unknown }>
    readonly warn: (message: string) => void
}

/**
 * The account's second factors, sorted, or null when a phone reserved for second factor has no id to tell it by.
 * Exactly `true` counts, as `secondFactorOf` in ./auth.ts reads them.
 */
export function secondFactorsOf(account: SecondFactorAccount): string[] | null {
    const factors: string[] = []
    if (account.totpEnabled === true) factors.push('totp')
    if (account.backupCodeEnabled === true) factors.push('backup')
    if (Array.isArray(account.phoneNumbers)) {
        for (const phone of account.phoneNumbers as unknown[]) {
            if (phone === null || typeof phone !== 'object') continue
            const { id, reservedForSecondFactor } = phone as { id?: unknown; reservedForSecondFactor?: unknown }
            if (reservedForSecondFactor !== true) continue
            if (typeof id !== 'string' || id === '' || id.includes(',')) return null
            factors.push(`phone:${id}`)
        }
    }
    return [...new Set(factors)].sort()
}

/** The record, or undefined when there is none or it is not `{ at, factors }` of the right types. */
export function recordedSeen(privateMetadata: unknown): SecondFactorsSeen | undefined {
    if (privateMetadata === null || typeof privateMetadata !== 'object') return undefined
    if (!Object.hasOwn(privateMetadata, SECOND_FACTORS_SEEN_KEY)) return undefined
    const value: unknown = (privateMetadata as Record<string, unknown>)[SECOND_FACTORS_SEEN_KEY]
    if (value === null || typeof value !== 'object') return undefined
    const { at, factors } = value as { at?: unknown; factors?: unknown }
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) return undefined
    if (typeof factors !== 'string') return undefined
    return { at, factors: factors === '' ? [] : factors.split(',') }
}

/** The record as it is stored: `factors` as one string (above), or null to clear it. */
export function storedSeen(seen: SecondFactorsSeen | null): { at: number; factors: string } | null {
    return seen === null ? null : { at: seen.at, factors: seen.factors.join(',') }
}

/** How many entries each of the server's maps keeps; the oldest goes first. */
const KEPT = 1000

/** How long a server leaves a failed write or session read before trying it again: refused meanwhile. */
const BACK_OFF_MS = 60_000

function remember<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key)
    if (map.size >= KEPT) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) map.delete(oldest)
    }
    map.set(key, value)
}

/** Session id to its owner and start, for sessions read whole. A start never changes once Clerk creates the session. */
const sessionStarts = new Map<string, { userId: string; createdAt: number }>()

/** Session id, or account id for a write, to when a failed call may be tried again: one call a minute, not a request. */
const backOff = new Map<string, number>()

/** Per account, the write this server has in flight and what it writes, so concurrent requests make it once. */
const writesInFlight = new Map<string, { seen: SecondFactorsSeen | null; done: Promise<void> }>()

/** Thrown during a back-off: the failure it follows was already logged. */
const BACKING_OFF = new Error('backing off after a failed call')

/** Forgets every session start read, every back-off and every write in flight (tests). */
export function forgetSecondFactorsSeen(): void {
    sessionStarts.clear()
    backOff.clear()
    writesInFlight.clear()
}

function backingOff(key: string, deps: SecondFactorsSeenDeps): boolean {
    const until = backOff.get(key)
    return until !== undefined && deps.now() < until
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

async function sessionStart(
    sessionId: string,
    deps: SecondFactorsSeenDeps,
): Promise<{ userId: string; createdAt: number } | undefined> {
    const known = sessionStarts.get(sessionId)
    if (known) return known
    const key = `session:${sessionId}`
    if (backingOff(key, deps)) return undefined
    let session: { userId?: unknown; createdAt?: unknown }
    try {
        session = await deps.readSession(sessionId)
    } catch (error) {
        remember(backOff, key, deps.now() + BACK_OFF_MS)
        deps.warn(`SSSB auth: could not read session ${sessionId} for the step-up's check (${describe(error)})`)
        return undefined
    }
    const { userId, createdAt } = session
    if (typeof userId !== 'string' || typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return undefined
    const start = { userId, createdAt }
    remember(sessionStarts, sessionId, start)
    return start
}

/**
 * Writes `seen` (null clears) for `userId`, once at a time per account, and answers what was written, or throws when
 * it was not. A write in flight of the same kind (a record, or a clear) is joined and its value answered: every record
 * this server writes holds a moment after the factors it names were added. While a failed write's back-off runs it
 * throws `BACKING_OFF` without calling Clerk.
 */
async function writeOnce(
    userId: string,
    seen: SecondFactorsSeen | null,
    deps: SecondFactorsSeenDeps,
): Promise<SecondFactorsSeen | null> {
    const inFlight = writesInFlight.get(userId)
    if (inFlight && sameRecord(inFlight.seen, seen)) {
        await inFlight.done
        return inFlight.seen
    }
    const key = `account:${userId}`
    if (backingOff(key, deps)) throw BACKING_OFF
    const done = deps.writeSeen(userId, seen)
    writesInFlight.set(userId, { seen, done })
    try {
        await done
        backOff.delete(key)
        return seen
    } catch (error) {
        remember(backOff, key, deps.now() + BACK_OFF_MS)
        throw error
    } finally {
        if (writesInFlight.get(userId)?.done === done) writesInFlight.delete(userId)
    }
}

/** Two writes that say the same thing of the factors: both clears, or the same set (their moments may differ). */
function sameRecord(a: SecondFactorsSeen | null, b: SecondFactorsSeen | null): boolean {
    if (a === null || b === null) return a === b
    return a.factors.length === b.factors.length && a.factors.every((factor, index) => factor === b.factors[index])
}

/**
 * `AuthUser.sessionPredatesSecondFactor` for the session `sessionId` of `account`: `true` when it began before a
 * second factor now on the account was first seen (or that cannot be told), `false` when it began after every one, and
 * `undefined` when the account has none, which a step-up already refuses with `enrol`. Records the factors as it goes.
 */
export async function sessionPredatesSecondFactor(
    account: SecondFactorAccount,
    sessionId: string | null | undefined,
    deps: SecondFactorsSeenDeps,
): Promise<boolean | undefined> {
    const factors = secondFactorsOf(account)
    const recorded = recordedSeen(account.privateMetadata)
    if (factors !== null && factors.length === 0) {
        // Nothing set up: forget what was, so whatever is added next is recorded when it is seen. A failure is retried on
        // a later read; nothing is refused meanwhile, since an account with no factor has nothing for a step-up to take.
        if (hasRecord(account.privateMetadata)) await clear(account.id, deps)
        return undefined
    }
    if (factors === null) return true
    const added = recorded === undefined || factors.some((factor) => !recorded.factors.includes(factor))
    const dropped = recorded !== undefined && recorded.factors.some((factor) => !factors.includes(factor))
    let at = recorded?.at
    if (added || dropped) {
        // A factor first seen sets the moment; one gone only leaves the record, so it is new when it comes back.
        const next: SecondFactorsSeen = { at: added ? momentOf(account, deps) : recorded!.at, factors }
        try {
            at = (await writeOnce(account.id, next, deps))?.at ?? next.at
        } catch (error) {
            if (error !== BACKING_OFF) {
                deps.warn(
                    `SSSB auth: could not record ${SECOND_FACTORS_SEEN_KEY} for ${account.id} (${describe(error)})`,
                )
            }
            // Unrecorded, a later read records a later moment, so a factor just added predates this session either way.
            if (added) return true
        }
    }
    if (at === undefined || !sessionId) return true
    const start = await sessionStart(sessionId, deps)
    if (!start || start.userId !== account.id) return true
    return start.createdAt < at
}

/**
 * The one-time sweep's step for one account (safeinsights/sssb#956, ../../server-lib/second-factor-sweep.ts): records
 * the factors of an account that has some and no record, with the moment of the sweep, outside any session. Answers
 * whether it wrote; throws when the write fails, and the sweep's page decides whether to stop there or skip the account
 * (`refusedForGood`, ./auth.ts).
 *
 * Why it holds #806's guarantee: the moment is the sweep's (`momentOf`, never earlier than the account's `updatedAt`), and
 * every factor it records was on the account when the sweep read it, so a session that began before any of them began
 * before the moment and is still refused. A factor added after the sweep is not in the record, so the first request that
 * sees it stamps it anew, and a session that began before that is refused too. What passes is a session begun after the
 * sweep with no factor added since: a sign-in. An account that has a record is left alone, a request having already
 * stamped it; one with a phone this cannot tell by id is left to the request path, which refuses it.
 */
export async function recordUnseenSecondFactors(
    account: SecondFactorAccount,
    deps: SecondFactorsSeenDeps,
): Promise<boolean> {
    if (!needsSecondFactorsRecord(account)) return false
    await deps.writeSeen(account.id, { at: momentOf(account, deps), factors: secondFactorsOf(account) ?? [] })
    return true
}

/** Whether the sweep would record `account`: it has factors, each told apart, and no record. */
export function needsSecondFactorsRecord(account: SecondFactorAccount): boolean {
    const factors = secondFactorsOf(account)
    return factors !== null && factors.length > 0 && recordedSeen(account.privateMetadata) === undefined
}

/** The later of this server's clock and the account's `updatedAt`, in whole milliseconds. */
function momentOf(account: SecondFactorAccount, deps: SecondFactorsSeenDeps): number {
    const { updatedAt } = account
    return Math.max(deps.now(), typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? Math.ceil(updatedAt) : 0)
}

async function clear(userId: string, deps: SecondFactorsSeenDeps): Promise<void> {
    await writeOnce(userId, null, deps).catch((error: unknown) => {
        if (error !== BACKING_OFF) {
            deps.warn(`SSSB auth: could not clear ${SECOND_FACTORS_SEEN_KEY} for ${userId} (${describe(error)})`)
        }
    })
}

/** Whether the private metadata holds the key at all, valid or not (a cleared key is gone, so it is not held). */
function hasRecord(privateMetadata: unknown): boolean {
    return (
        privateMetadata !== null &&
        typeof privateMetadata === 'object' &&
        Object.hasOwn(privateMetadata, SECOND_FACTORS_SEEN_KEY) &&
        (privateMetadata as Record<string, unknown>)[SECOND_FACTORS_SEEN_KEY] !== null
    )
}
