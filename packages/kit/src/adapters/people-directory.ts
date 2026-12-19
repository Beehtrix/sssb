import * as abilitiesSeam from '@sssb/app-config/abilities'
import { createHmac, randomBytes } from 'node:crypto'
import type {
    DirectoryEntry,
    DirectoryScope,
    PeopleDirectoryReader,
    PeopleDirectoryRule,
} from '../core/people-directory'
import { hasStanding } from '../core/roles'
import { orgIdForSlug } from '../db/org-lookup'
import { readDirectory, readSightings, recordSighting } from '../db/people-directory'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { type AuthOrgSource, type AuthPeopleDirectory, authSettings } from './auth-tenancy'
import { serverSeam } from './server-seam'

/**
 * The people directory's strategies (safeinsights/sssb#474): what fills `people_directory` (migration 0028), and the
 * reader every name on a page comes through (`PeopleDirectoryReader`, `@sssb/kit/core/people-directory`). The
 * deployment chooses one (`AUTH_PEOPLE_DIRECTORY`, ./auth-tenancy.ts): `sign-in`, the default, or `off`. A later
 * strategy that fills the same table another way (a scheduled sync) implements the same interface, and nothing that
 * reads names changes. Internal: the configured auth port (./configured-auth.ts) is handed `seen`, and SSSB's own
 * loaders the reader; no app reaches the strategy.
 */
export interface PeopleDirectoryStrategy extends PeopleDirectoryReader {
    readonly kind: AuthPeopleDirectory
    /**
     * A session the auth port resolved, of a person acting in a team (never one still owing a required second factor,
     * a refused one, or a credential's): recorded if the strategy records from sessions and its rules admit them.
     * Never throws, and waits at most {@link WRITE_BUDGET_MS} for the database.
     */
    seen?(session: SeenSession): Promise<void>
    /**
     * When each of `ids` was last recorded in the team, by the same rows `lookup` names them from: for the Simulator's
     * People tab alone (../server-lib/simulator-sightings.ts). A strategy that keeps no sightings omits it.
     */
    lastSeen?(scope: DirectoryScope, ids: readonly string[]): Promise<ReadonlyMap<string, Date>>
    /** Forgets what this process remembers of past sightings (the Simulator's world reset and restore call it). */
    forget?(): void
}

/** A resolved session, as the configured auth port hands it over. */
export interface SeenSession {
    user: AuthUser
    /** The team's org row, where the port read it (under the provider's organizations, bound); null under a fixed source. */
    org: { tenantId: string; orgId: string; providerOrgId: string | null } | null
}

/**
 * How long a sighting may hold the request it rides on: past it the request goes on, and the write may still land
 * within its deadline ({@link WRITE_DEADLINE_MS}).
 */
const WRITE_BUDGET_MS = 1_000
/**
 * How long after the session was read a write may still land, by the database's clock: past it the sighting is stale
 * (a server function frozen mid-write, say) and writes nothing. Far inside an erasure's settle pass (15 minutes).
 */
const WRITE_DEADLINE_MS = 2 * 60 * 1_000
/** How long a person's sighting in a team is remembered: at most one write per person per team per process in it. */
export const SIGHTING_TTL_MS = 60 * 60 * 1_000
/**
 * How long a sighting the rules declined is remembered. Shorter than a recorded one's: under a fixed org source the
 * app's rule may come to admit a person whose session is unchanged (a row of the app's own written on their first
 * action), and they should not wait an hour to be named (safeinsights/sssb#558).
 */
export const DECLINED_TTL_MS = 5 * 60 * 1_000
/** After a failed or slow write, how long nothing is tried for that person in that team. */
export const FAILED_KEY_MS = 5 * 60 * 1_000
/**
 * After a write the database could not take (no answer in time, a connection or resource error), how long nothing is
 * tried in this process at all: a database that is down or resuming is not asked on every request. A write the
 * database refused for its data holds off that person alone, and so does the app's rule throwing, unless its error
 * says the database could not answer ({@link saysDatabaseUnavailable}). A sighting that runs over its second, the rule's
 * time included, is taken for a database that could not answer.
 */
export const FAILED_PROCESS_MS = 30 * 1_000
/** How many sightings, and failures, a process remembers; the oldest is forgotten first. */
const REMEMBERED = 5_000
/** The most characters of a name kept (migration 0028's CHECK). */
const NAME_MAX = 200
/** An address as migration 0028's CHECK takes one. */
const ADDRESS = /^[^@\s]+@[^@\s]+$/
/**
 * Control and format characters (bidirectional overrides, zero-width ones among them), which a name never needs: they
 * can blank a name or reorder what a trail shows around it, and Postgres's text refuses one (NUL).
 */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu
/**
 * Where every copy of this module in the process looks for the Simulator's resets: the dev server loads separate
 * copies for the pages, the Simulator's routes and each hot reload, so a reset in one must reach the memo of all.
 */
const EPOCH = Symbol.for('sssb.people-directory.epoch')
/** A SQLSTATE: five characters, its class starting with a digit (Node's errno codes, `EPIPE`, are not one). */
const SQLSTATE = /^[0-9][0-9A-Z]{4}$/
/** SQLSTATE classes of a database that could not take the write: connection, resources, operator intervention. */
const UNAVAILABLE = /^(08|53|57)/

/** The off switch: it records nothing and names nobody. */
export const noDirectory: PeopleDirectoryStrategy = {
    kind: 'off',
    lookup: async () => new Map<string, DirectoryEntry>(),
}

/** A seam module's `peopleDirectoryRecords`, when it exports a function. */
function ruleOf(seam: unknown): PeopleDirectoryRule | undefined {
    const rule = (seam as Record<string, unknown>)['peopleDirectoryRecords']
    return typeof rule === 'function' ? (rule as PeopleDirectoryRule) : undefined
}

/**
 * The app's `peopleDirectoryRecords` (`PeopleDirectoryRule`), looked up rather than imported by name because it is
 * optional, as `secondFactorRequiredFor` is (./second-factor-rule.ts), in two seam modules: the server-only one
 * (`@sssb/app-config/server`), which may read the deployment's parameters, and the abilities one, which the browser
 * bundles too (safeinsights/sssb#558). Only a function counts, and one function exported from both is asked once.
 * With both, the person is recorded when either answers `true`, the server's asked first; a throw from either is the
 * rule's throw, and asks nothing more. A server seam that fails to load throws the same way.
 */
export async function appPeopleDirectoryRule(): Promise<PeopleDirectoryRule | undefined> {
    const rules = [...new Set([ruleOf(await serverSeam()), ruleOf(abilitiesSeam)])].filter(
        (rule): rule is PeopleDirectoryRule => rule !== undefined,
    )
    if (rules.length <= 1) return rules[0]
    return async (person, ctx) => {
        for (const rule of rules) if ((await rule(person, ctx)) === true) return true
        return undefined
    }
}

/**
 * The app's rule as the deployment's strategy asks it: looked up each time a person is asked about, never when the
 * strategy is built, which the registry does while it loads (./server-seam.ts).
 */
export const askAppPeopleDirectoryRule: PeopleDirectoryRule = async (person, ctx) => {
    const rule = await appPeopleDirectoryRule()
    return rule === undefined ? undefined : rule(person, ctx)
}

/** The Simulator's reset count, shared by every copy of this module in the process. */
function epoch(): number {
    return ((globalThis as Record<symbol, unknown>)[EPOCH] as number | undefined) ?? 0
}

/**
 * Makes every strategy in the process forget what it remembers of past sightings: the Simulator's world reset and
 * snapshot restore call it (./fake/simulator-admin.ts), since the rows remembered as written went with the world.
 */
export function forgetSightings(): void {
    ;(globalThis as Record<symbol, unknown>)[EPOCH] = epoch() + 1
}

interface Remembered {
    /** A keyed hash of what was recorded (or decided not to be), never the name or the address themselves. */
    hash: string
    at: number
    /** Whether the rules declined the person, which is remembered for {@link DECLINED_TTL_MS} alone. */
    declined: boolean
}

interface SignInOptions {
    orgSource: AuthOrgSource
    /** The app's rule, asked under a fixed org source only. */
    rule?: PeopleDirectoryRule | undefined
    /** The clock the memo reads; the rows take the database's. */
    now?: () => number
    /**
     * The real time, which a write's deadline is set by: the database checks it against its own clock, so it is never
     * a test's or a world's clock.
     */
    wallClock?: () => number
    /** Where a failure is reported: its SQLSTATE and constraint, never the row (Postgres's detail prints it whole). */
    log?: (message: string) => void
}

/** The team's ids under a fixed org source, which the port reads no org row for, or null where either has none. */
async function homeOrg(db: DbPort, user: AuthUser): Promise<SeenSession['org']> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    const orgId = tenantId === null ? null : await orgIdForSlug(db, tenantId, user.orgSlug)
    return tenantId === null || orgId === null ? null : { tenantId, orgId, providerOrgId: null }
}

/**
 * Whether a resolved session's person is admitted, and the team to record them in, or null. Internal: the people
 * directory's `sign-in` strategy and the audit trail's sign-in recorder (./sign-in-audit.ts) both ask it, so the two
 * record the same people.
 * - Under the provider's organizations (`fixed` false), a person with standing in a team whose row the port read (bound
 *   to its provider organization): that row. No rule is asked.
 * - Under a fixed org source, a person `rule` answers `true` for, in the home org, looked up by the session's slugs
 *   (null when the tenant or the org has no row). Without a rule, nobody. A rule that throws admits nobody and is not
 *   taken for a "no": its throw reaches the caller as a {@link RuleThrew}.
 */
export async function admittedTeam(
    db: DbPort,
    { user, org }: SeenSession,
    options: { fixed: boolean; rule?: PeopleDirectoryRule | undefined },
): Promise<SeenSession['org']> {
    if (!options.fixed) return org !== null && hasStanding(user.role) ? org : null
    if (!options.rule) return null
    let answer: unknown
    try {
        answer = await options.rule(
            { userId: user.id, tenantSlug: user.tenantSlug, orgSlug: user.orgSlug, role: user.role },
            { db },
        )
    } catch (error) {
        throw new RuleThrew(error)
    }
    return answer === true ? homeOrg(db, user) : null
}

/**
 * The `sign-in` strategy: a person is recorded from their own session, in the team it acts in, as they use the app.
 * - Under the provider's organizations, a person with standing in the bound team the session acts in.
 * - Under a fixed org source, only a person the app's rule admits; with no rule, nobody. A fixed org source places
 *   everyone the identity provider signs in in the home org, another product's people included on a shared instance.
 *
 * What is recorded: their name (at most 200 characters, and never one that is an address or their id, which an
 * identity provider may put in its place) and, only while the provider says it is verified, their primary address. A
 * process remembers each sighting for {@link SIGHTING_TTL_MS}, by a keyed hash of what it recorded, so a person costs
 * one write an hour per process, and a renamed person is written again on their next request; a sighting the rules
 * declined, for {@link DECLINED_TTL_MS}, so a person the app's rule comes to admit is asked again soon; one person's writes in a
 * team run in order. A write waits at most a second, and lands only within two minutes of the session it records; one
 * that fails or runs over is logged once, and nothing is tried for that person for {@link FAILED_KEY_MS}, nor, when
 * the database could not take it at all, for anyone in the process for {@link FAILED_PROCESS_MS}.
 */
export function signInDirectory(db: DbPort, options: SignInOptions): PeopleDirectoryStrategy {
    const now = options.now ?? Date.now
    const wallClock = options.wallClock ?? Date.now
    const log = options.log ?? ((message: string) => console.error(message))
    const fixed = options.orgSource.kind === 'fixed'
    // A key of the process's own, so the memo's hashes of names and addresses cannot be guessed back.
    const hashKey = randomBytes(32)
    // In insertion order, so the oldest is forgotten first once full (a Map iterates in insertion order).
    const remembered = new Map<string, Remembered>()
    const failedUntil = new Map<string, number>()
    /** One write per person per team at a time, so a later sighting never lands before an earlier one. */
    const chains = new Map<string, Promise<void>>()
    /** The write of a sighting already on its way, shared by every request that brings the same one. */
    const inFlight = new Map<string, Promise<void>>()
    let pausedUntil = 0
    let seenEpoch = epoch()

    const bounded = <V>(map: Map<string, V>, key: string, value: V) => {
        map.delete(key)
        if (map.size >= REMEMBERED) map.delete(map.keys().next().value!)
        map.set(key, value)
    }

    /** Forgets every sighting and failure, and lets go of the writes on their way (each checks the epoch itself). */
    const forget = () => {
        remembered.clear()
        failedUntil.clear()
        chains.clear()
        inFlight.clear()
        pausedUntil = 0
    }

    /**
     * One sighting's write. It is remembered only when it settled something: written, or the rules declined the person.
     * Not when it went stale, nor when the database declined it (an erasure under way, or stale by its clock): that
     * person is asked again {@link FAILED_KEY_MS} later. Nothing at all once the Simulator's world was reset under it
     * (`forgetSightings`).
     */
    const record = async (
        session: SeenSession,
        key: string,
        hash: string,
        deadline: number,
        startedIn: number,
    ): Promise<void> => {
        const current = () => epoch() === startedIn
        // Held up past its deadline (behind another write of theirs, or a frozen function): stale, so nothing.
        if (!current() || wallClock() >= deadline) return
        const org = await admittedTeam(db, session, { fixed, rule: options.rule })
        if (org !== null) {
            if (!current() || wallClock() >= deadline) return
            const { user } = session
            const wrote = await recordSighting(
                db,
                {
                    tenantId: org.tenantId,
                    orgId: org.orgId,
                    userId: user.id,
                    providerOrgId: org.providerOrgId,
                    name: recordedName(user),
                    email: verifiedAddress(user),
                },
                new Date(deadline),
            )
            // Declined by the database (an erasure of theirs under way, or stale by its clock): nothing to remember, and
            // nothing to report; asked again a while later.
            if (!wrote) {
                if (current()) bounded(failedUntil, key, now() + FAILED_KEY_MS)
                return
            }
        }
        if (current()) bounded(remembered, key, { hash, at: now(), declined: org === null })
    }

    const failed = (key: string, error: unknown, startedIn: number) => {
        // A failure of a write the Simulator's reset let go of belongs to a world that is gone.
        if (epoch() !== startedIn) return
        const at = now()
        // A write that ran over and then failed is one failure: reported once.
        const reported = (failedUntil.get(key) ?? 0) > at
        bounded(failedUntil, key, at + FAILED_KEY_MS)
        if (error instanceof RuleThrew) {
            // The app's code, not the write: a rule that throws for one person stops nobody else's sightings, unless its
            // error says the database could not answer.
            if (saysDatabaseUnavailable(error.thrown)) pausedUntil = at + FAILED_PROCESS_MS
            if (!reported) log(`[people-directory] peopleDirectoryRecords threw: ${describeFailure(error.thrown)}`)
            return
        }
        if (unavailable(error)) pausedUntil = at + FAILED_PROCESS_MS
        if (!reported) log(`[people-directory] a sighting was not recorded: ${describeFailure(error)}`)
    }

    return {
        kind: 'sign-in',
        lookup: (scope: DirectoryScope, ids: readonly string[]) => readDirectory(db, scope, ids),
        lastSeen: (scope, ids) => readSightings(db, scope, ids),
        async seen(session) {
            const { user } = session
            if (user.orgSlug === '' || user.id === '' || user.id.includes(':')) return
            if (epoch() !== seenEpoch) {
                seenEpoch = epoch()
                forget()
            }
            const key = JSON.stringify([user.tenantSlug, user.orgSlug, user.id])
            const hash = sightingHash(hashKey, session)
            const at = now()
            const last = remembered.get(key)
            if (last && last.hash === hash && at - last.at < (last.declined ? DECLINED_TTL_MS : SIGHTING_TTL_MS)) return
            if (at < pausedUntil) return
            const held = failedUntil.get(key)
            if (held !== undefined) {
                if (at < held) return
                failedUntil.delete(key)
            }
            const flightKey = `${key} ${hash}`
            const startedIn = seenEpoch
            let flight = inFlight.get(flightKey)
            // Joined only while it is the person's newest write: a sighting that came between them must not land last.
            if (!flight || chains.get(key) !== flight) {
                const deadline = wallClock() + WRITE_DEADLINE_MS
                const write: Promise<void> = (chains.get(key) ?? Promise.resolve())
                    .then(() => record(session, key, hash, deadline, startedIn))
                    .catch((error: unknown) => failed(key, error, startedIn))
                    .finally(() => {
                        if (inFlight.get(flightKey) === write) inFlight.delete(flightKey)
                        if (chains.get(key) === write) chains.delete(key)
                    })
                flight = write
                inFlight.set(flightKey, write)
                chains.set(key, write)
            }
            let timer: ReturnType<typeof setTimeout> | undefined
            const overran = new Promise<'overran'>((resolve) => {
                timer = setTimeout(() => resolve('overran'), WRITE_BUDGET_MS)
            })
            try {
                if ((await Promise.race([flight.then(() => 'done' as const), overran])) === 'overran') {
                    failed(key, new Error('timeout'), startedIn)
                }
            } finally {
                clearTimeout(timer)
            }
        },
        forget,
    }
}

/**
 * The name to record: the person's name as their session carries it, trimmed, without control or format characters, at
 * most 200 characters; null when there is none, when it is their id, or when it holds an `@` (an identity provider puts
 * the address, unverified or not, in place of a missing name, and a name a person chose may carry one).
 */
function recordedName(user: AuthUser): string | null {
    const name = user.name.replace(INVISIBLE, '').trim()
    // Any `@`: an address, whole or inside the name (`Ann <ann@example.test>`), is never recorded as a name.
    if (name === '' || name === user.id || name.includes('@')) return null
    if (user.email !== '' && name.toLowerCase() === user.email.trim().toLowerCase()) return null
    return Array.from(name).slice(0, NAME_MAX).join('')
}

/** The person's primary address, only while the identity provider says it is verified and it is shaped as one. */
function verifiedAddress(user: AuthUser): string | null {
    const email = user.email.trim()
    return user.emailVerified === true && email.length <= 320 && ADDRESS.test(email) ? email : null
}

/** What a sighting would record, under the process's own key: never kept in the clear, and not guessable back. */
function sightingHash(key: Buffer, session: SeenSession): string {
    const { user, org } = session
    return createHmac('sha256', key)
        .update(JSON.stringify([recordedName(user), verifiedAddress(user), user.role, org?.providerOrgId ?? null]))
        .digest('base64url')
}

/**
 * The app's `peopleDirectoryRecords` threw: its error, wrapped so that the failure is told from the write's. Never
 * logged whole (the message is the app's, and may name the person).
 */
export class RuleThrew extends Error {
    readonly thrown: unknown
    constructor(thrown: unknown) {
        super('peopleDirectoryRecords threw')
        this.thrown = thrown
        this.name = 'RuleThrew'
    }
}

/** Whether the database could not take the write at all (no answer in time, a connection or resource error). */
export function unavailable(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return true
    const code = (error as { code?: unknown }).code
    return typeof code !== 'string' || !SQLSTATE.test(code) || UNAVAILABLE.test(code)
}

/**
 * The network errnos of a database that cannot be reached: never a file's (`ENOENT`), Node's own `ERR_*` codes, nor an
 * app's. An errno cannot say which host failed, so a rule's call to another service that fails with one is read as the
 * database's too.
 */
const NETWORK_ERRNOS: ReadonlySet<string> = new Set([
    'ECONNRESET',
    'ECONNREFUSED',
    'ECONNABORTED',
    'ETIMEDOUT',
    'EPIPE',
    'EHOSTUNREACH',
    'EHOSTDOWN',
    'ENETUNREACH',
    'ENETDOWN',
    'EADDRNOTAVAIL',
    'EAI_AGAIN',
    'ENOTFOUND',
])

/**
 * Whether an error says that the database could not answer: SSSB's own `DatabaseUnavailableError` (the Data API
 * transport's resuming, throttled or timed-out call, which carries no code), or, on it or a `cause` under it, a
 * SQLSTATE of a connection, resource or operator class, or one of {@link NETWORK_ERRNOS}. Anything else (a `TypeError`,
 * a plain `Error`, Node's `ERR_INVALID_URL`, an app's own code) says nothing of the database. The directory reads the
 * app's rule's errors with it; the audit trail's sign-in recorder (./sign-in-audit.ts) reads every failure of its own
 * with it, so one session's write running past its second does not hold off the process.
 * ({@link unavailable} reads a directory write's error with no code the other way: only the driver and the deadline
 * throw there.)
 * Matched by name, not by class, so it holds whichever copy of the errors module threw it (the dev server loads
 * several copies of a module, as {@link EPOCH} says).
 */
export function saysDatabaseUnavailable(error: unknown): boolean {
    let current: unknown = error
    for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
        const { name, code, cause } = current as { name?: unknown; code?: unknown; cause?: unknown }
        if (name === 'DatabaseUnavailableError') return true
        if (typeof code === 'string' && (SQLSTATE.test(code) ? UNAVAILABLE.test(code) : NETWORK_ERRNOS.has(code)))
            return true
        current = cause
    }
    return false
}

/**
 * A failed write, as the log may hold it: the error's SQLSTATE and constraint when the driver gives them, else its
 * class. Never its message or detail, which for a CHECK or a unique violation print the whole row, name and address.
 */
export function describeFailure(error: unknown): string {
    if (typeof error !== 'object' || error === null) return 'unknown error'
    const fields = error as { code?: unknown; constraint?: unknown; name?: unknown; message?: unknown }
    const code = typeof fields.code === 'string' && SQLSTATE.test(fields.code) ? fields.code : null
    const constraint =
        typeof fields.constraint === 'string' && /^[a-z0-9_]{1,63}$/.test(fields.constraint) ? fields.constraint : null
    if (code !== null) return constraint === null ? `SQLSTATE ${code}` : `SQLSTATE ${code} (${constraint})`
    if (fields.message === 'timeout') return `no answer within ${WRITE_BUDGET_MS} ms`
    return typeof fields.name === 'string' && /^[A-Za-z]{1,64}$/.test(fields.name) ? fields.name : 'unknown error'
}

/** One strategy per database handle, built from the deployment's settings on first use. */
const built = new WeakMap<DbPort, PeopleDirectoryStrategy>()

/**
 * The deployment's strategy over `db` (`AUTH_PEOPLE_DIRECTORY`): what the configured auth port is handed, and what
 * SSSB's loaders read names through. Built once per handle, so every reader shares one memo.
 */
export function peopleDirectoryOf(db: DbPort): PeopleDirectoryStrategy {
    let strategy = built.get(db)
    if (!strategy) {
        const settings = authSettings()
        strategy =
            settings.peopleDirectory === 'off'
                ? noDirectory
                : signInDirectory(db, { orgSource: settings.orgSource, rule: askAppPeopleDirectoryRule })
        // Under a fixed org source the first sighting asks the rule: start loading the server seam now, so the first
        // person's request does not wait for it inside its second. Never awaited here, so no cycle; a failure is the
        // rule's to report when it is asked.
        if (strategy !== noDirectory && settings.orgSource.kind === 'fixed') void serverSeam().catch(() => undefined)
        built.set(db, strategy)
    }
    return strategy
}
