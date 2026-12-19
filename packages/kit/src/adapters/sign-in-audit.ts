import { createHash } from 'node:crypto'
import { hasStanding } from '../core/roles'
import { orgIdForSlug } from '../db/org-lookup'
import { recordSessionSignIn } from '../db/sign-ins'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { DbPort } from '../ports/db'
import { authSettings } from './auth-tenancy'
import { describeFailure, type SeenSession, unavailable } from './people-directory'

/**
 * `sign-in.succeeded` on the audit trail (safeinsights/sssb#959): a browser session, recorded the first time the auth
 * port resolves it acting in a team, once per session per team. Internal: the configured auth port (./configured-auth.ts)
 * hands it each session it resolves, at the same point it hands the people directory one, so a session still owing a
 * required second factor, a refused one and a credential (a personal API token, an inbound email) never reach it.
 *
 * - **Who.** A session whose `AuthUser.session` names its id (no id, no row), of a person acting in a team: under the
 *   provider's organizations, one with standing in a team whose row is bound to the provider's organization; under a
 *   fixed org source, everyone the port places in the home org, since the port signs no one else in there.
 * - **What.** The row names the person and a hash of the session's id (the first 16 hex digits of its SHA-256), never
 *   the id, and when the session began where the adapter says (./../db/sign-ins.ts writes it).
 * - **Once.** Migration 0041's partial unique index holds one row per tenant, team and session hash, however many
 *   servers see the session first at the same moment. A process remembers the keys it has settled (written, already
 *   there, or declined for an erasure of the person), never one the database found past its deadline nor, under the
 *   provider's organizations, a session with no standing in a bound team, at most {@link REMEMBERED} of them before it forgets them all, so a session costs one write per team per
 *   process, and no database call after it.
 * - **Clock skew.** A write the database finds late within the write budget was not held up, so the clocks differ by
 *   more than the write window: it is logged once and nothing is tried in the process for {@link FAILED_PROCESS_MS}.
 * - **Never the request's cost.** A write holds the request at most {@link WRITE_BUDGET_MS}, then lets it go on; the
 *   write may still land within two minutes of the request, by the database's clock. One that fails or runs over is
 *   logged by its SQLSTATE alone, not remembered, so the session's next request tries again; after one the database
 *   could not take (no answer in time, a connection or resource error), nothing is tried in the process for
 *   {@link FAILED_PROCESS_MS}. It never throws.
 */
export interface SignInAudit {
    seen(session: SeenSession): Promise<void>
    /** Forgets what this process remembers recording (the Simulator's world reset and restore). */
    forget(): void
}

/** How long a sign-in's write may hold the request it rides on. */
const WRITE_BUDGET_MS = 1_000
/** How long after the session was read a write may still land, by the database's clock. */
const WRITE_DEADLINE_MS = 2 * 60 * 1_000
/** After a write the database could not take, how long nothing is tried in this process. */
export const FAILED_PROCESS_MS = 30 * 1_000
/** How many sessions' keys a process remembers; past it, it forgets them all and starts again. */
export const REMEMBERED = 10_000
/** Where every copy of this module in the process looks for the Simulator's resets, as the people directory's do. */
const EPOCH = Symbol.for('sssb.sign-in-audit.epoch')

/** A session id as the trail holds it: the first 16 hex digits of its SHA-256. Never the id. */
export function sessionHash(sessionId: string): string {
    return createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 16)
}

function epoch(): number {
    return ((globalThis as Record<symbol, unknown>)[EPOCH] as number | undefined) ?? 0
}

/**
 * Makes every recorder in the process forget what it remembers: the Simulator's world reset and snapshot restore call
 * it (./fake/simulator-admin.ts), since the rows it remembers writing went with the world.
 */
export function forgetSignIns(): void {
    ;(globalThis as Record<symbol, unknown>)[EPOCH] = epoch() + 1
}

interface SignInAuditOptions {
    /** Whether the deployment places people under a fixed org source (`AUTH_ORG_SOURCE=fixed`). */
    fixed: boolean
    /** The real time, which a write's deadline is set by: the database checks it against its own clock. */
    wallClock?: () => number
    /** The clock the process's pause reads. */
    now?: () => number
    /** Where a failure is reported: its SQLSTATE, never the session or the person. */
    log?: (message: string) => void
}

/** The recorder over `db` (see {@link SignInAudit}). */
export function signInAudit(db: DbPort, options: SignInAuditOptions): SignInAudit {
    const wallClock = options.wallClock ?? Date.now
    const now = options.now ?? Date.now
    const log = options.log ?? ((message: string) => console.error(message))
    const settled = new Set<string>()
    /** The write of a key already on its way, shared by every request that brings the same session. */
    const inFlight = new Map<string, Promise<void>>()
    let pausedUntil = 0
    /** Whether the clock skew has been logged by this recorder: once per process, as a deployment has one. */
    let loggedSkew = false
    let seenEpoch = epoch()

    const forget = () => {
        settled.clear()
        inFlight.clear()
        pausedUntil = 0
    }

    /** The team's ids: the row the port read under the provider's organizations, else the home org's, looked up. */
    const teamOf = async ({ user, org }: SeenSession): Promise<{ tenantId: string; orgId: string } | null> => {
        if (!options.fixed) return org !== null && hasStanding(user.role) ? org : null
        const tenantId = await tenantIdForSlug(db, user.tenantSlug)
        const orgId = tenantId === null ? null : await orgIdForSlug(db, tenantId, user.orgSlug)
        return tenantId === null || orgId === null ? null : { tenantId, orgId }
    }

    const failed = (error: unknown, startedIn: number) => {
        if (epoch() !== startedIn) return
        if (unavailable(error)) pausedUntil = now() + FAILED_PROCESS_MS
        log(`[sign-in-audit] a sign-in's write failed or ran over: ${describeFailure(error)}`)
    }

    const write = async (session: SeenSession, key: string, hash: string, startedIn: number): Promise<void> => {
        const began = now()
        const deadline = new Date(wallClock() + WRITE_DEADLINE_MS)
        const team = await teamOf(session)
        if (team === null) {
            // Under the provider's organizations the session's own facts decide, at no database cost, so the next
            // request looks again (the person may have gained standing). Under a fixed org source the two lookups
            // that found no home org cost calls, so that answer is remembered.
            if (options.fixed && epoch() === startedIn) remember(key)
            return
        }
        const { user } = session
        const startedAt = user.session?.startedAt
        const outcome = await recordSessionSignIn(
            db,
            {
                tenantId: team.tenantId,
                orgId: team.orgId,
                userId: user.id,
                session: hash,
                ...(startedAt !== undefined && !Number.isNaN(Date.parse(startedAt)) ? { startedAt } : {}),
            },
            deadline,
        )
        // Written, already there, or declined for an erasure of the person under way: settled for this process. One
        // the database found past its deadline is not, so the session's next request tries again.
        if (outcome === 'late') {
            // A write held up past its window (the process frozen mid-write) is tried again by the next request. One
            // that came back late within the write budget was not held up: the database's clock differs from the
            // server's by more than the window, which every later attempt meets too, so stop trying for a while.
            if (now() - began < WRITE_BUDGET_MS && epoch() === startedIn) {
                pausedUntil = now() + FAILED_PROCESS_MS
                if (!loggedSkew) {
                    loggedSkew = true
                    log(
                        "SSSB sign-ins: the database's clock differs from the server's by more than the write window; sign-ins are not recorded",
                    )
                }
            }
            return
        }
        if (epoch() === startedIn) remember(key)
    }

    const remember = (key: string) => {
        if (settled.size >= REMEMBERED) settled.clear()
        settled.add(key)
    }

    return {
        async seen(session) {
            const { user } = session
            const id = user.session?.id
            if (id === undefined || id === '' || user.orgSlug === '' || user.id === '' || user.id.includes(':')) return
            if (epoch() !== seenEpoch) {
                seenEpoch = epoch()
                forget()
            }
            const hash = sessionHash(id)
            const key = JSON.stringify([user.tenantSlug, user.orgSlug, hash])
            if (settled.has(key) || now() < pausedUntil) return
            const startedIn = seenEpoch
            let flight = inFlight.get(key)
            if (!flight) {
                const started: Promise<void> = write(session, key, hash, startedIn)
                    .catch((error: unknown) => failed(error, startedIn))
                    .finally(() => {
                        if (inFlight.get(key) === started) inFlight.delete(key)
                    })
                flight = started
                inFlight.set(key, started)
            }
            let timer: ReturnType<typeof setTimeout> | undefined
            const overran = new Promise<'overran'>((resolve) => {
                timer = setTimeout(() => resolve('overran'), WRITE_BUDGET_MS)
            })
            try {
                if ((await Promise.race([flight.then(() => 'done' as const), overran])) === 'overran') {
                    // Let go of it: a later request starts a write of its own rather than wait on one that may never
                    // answer (the index keeps the row single if both land).
                    if (inFlight.get(key) === flight) inFlight.delete(key)
                    failed(new Error('timeout'), startedIn)
                }
            } finally {
                clearTimeout(timer)
            }
        },
        forget,
    }
}

/** One recorder per database handle, built from the deployment's settings on first use. */
const built = new WeakMap<DbPort, SignInAudit>()

/** The deployment's recorder over `db`: what the configured auth port is handed. Built once per handle. */
export function signInAuditOf(db: DbPort): SignInAudit {
    let recorder = built.get(db)
    if (!recorder) {
        recorder = signInAudit(db, { fixed: authSettings().orgSource.kind === 'fixed' })
        built.set(db, recorder)
    }
    return recorder
}
