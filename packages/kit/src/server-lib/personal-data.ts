import { randomUUID } from 'node:crypto'
import type { Transaction } from 'kysely'
import { staffOrgSlug } from '@sssb/app-config/abilities'
import { personalData } from '@sssb/app-config/personal-data'
import { appContext, warnSeamFailed } from '../adapters/server-seam'
import { deploymentServerTimeoutMs } from '../adapters/server-timeout'
import { SERVER_TIMEOUT_DEFAULT_MS } from '../core/server-timeout'
import type { AppContext } from '../core/app-context'
import type { Credential } from '../core/abilities'
import { DEFAULT_LOCALE, isLocale, type Locale } from '../core/locale'
import {
    type AnyAppPersonalData,
    type PersonalDataHookContext,
    personalDataPagePath,
    type PersonalDataSubject,
} from '../core/personal-data'
import { isErasableAddress } from '../core/personal-data-view'
import { canManageOrg, hasStanding } from '../core/roles'
import { backoffDelayMs } from '../core/webhook-events'
import { recordAuditEvent, recordAuditEventIn, recordAuditEventsIn } from '../db/audit'
import {
    claimPersonalDataRequest,
    type ErasureAccountOutcome,
    erasePersonRows,
    getPersonalDataRequest,
    insertPersonalDataRequestsIn,
    newErasureToken,
    OPEN_PERSONAL_DATA_REQUEST_STATES,
    openPersonalDataRequest,
    type PersonalDataRequest,
    type PersonalDataRequestFields,
    type PersonalDataRequestState,
    transitionPersonalDataRequest,
} from '../db/personal-data'
import { ERASING_STATES, openRequestOf, readFrameworkExport } from '../db/personal-data-export'
import { eraseInventoryTables, readInventoryExport } from '../db/personal-data-inventory'
import {
    auditDetails,
    auditedRequestOrg,
    auditedRequestOrgIn,
    exportsOfPerson,
    notifiedOfRequest,
    openErasures,
    tenantOrgs,
    tenantOrgsIn,
    tenantSlugForId,
} from '../db/personal-data-lookups'
import type { DB } from '../db/schema'
import type { AccountDeletion, AuthPort, Membership } from '../ports/auth'
import type { Alongside, DbPort } from '../ports/db'
import {
    AmbiguousAccountError,
    DatabaseUnavailableError,
    ForbiddenError,
    NotFoundError,
    PreconditionFailedError,
} from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import { buildArchive } from './personal-data-archive'
import { exportPrefix, PERSONAL_DATA_EXPORT_SETTLE_MS, PERSONAL_DATA_EXPORT_TTL_MS } from './personal-data-export-keys'
import {
    type ErasureLogDeps,
    type ErasureLogEntry,
    entrySignedWith,
    erasureLogObjectKey,
    hashErasedAddress,
    readErasureLogEntry,
    writeErasureLogEntry,
} from './erasure-log'
// TYPE-ONLY (erased): the fan-out itself is loaded when a hold is announced to someone (`notifyHold`), so this module
// loads without the server's adapter registry, which `./notify` reaches (through `./defer`) and which refuses to load
// outside a server: the conformance suite's `personal-data` check runs the service in every app's unit tests.
import type { NotifyDeps } from './notify'

/** A person's locale if the app serves it, else the default: a resolver may answer one the app has no catalog for. */
const servedLocale = (locale: Locale | undefined): Locale => (isLocale(locale) ? locale : DEFAULT_LOCALE)

/**
 * The personal-data request service (safeinsights/sssb#101, ADR-0016): opening, approving, pausing, resuming and
 * cancelling a person's erasure, and running it; and asking for a copy of a person's data (an export), making it,
 * handing it to the person, and deleting it when it expires.
 *
 * WHO MAY ACT is decided by the caller, as `sendOrgInvite` (./invite.ts) leaves it to its route: each function takes an
 * actor the caller has ALREADY authorized (`authorize(user, orgId, 'erase', { type: 'User', … })` for a person's own
 * request, `'approve'`, `'pause'`, `'resume'` or `'cancel'` on a `PersonalDataRequest`), and its dependencies
 * explicitly, so a test or the conformance check can hand it fakes.
 *
 * NO STEP RUNS INSIDE A REQUEST FUNCTION. `requestErasure`, `approveRequest`, `pauseRequest`, `resumeRequest` and
 * `cancelRequest` only move a request's state. `runPersonalDataRequest` does the work, called by the scheduled tick's
 * drain (`runDuePersonalDataRequests`, ../db/personal-data-drain.ts) for every due request, and by a route after its
 * response if it likes (a hold of 0 days is due at once): a route's time limit is not an erasure's budget, and a hold of
 * 0 must not erase during the request that asked for it.
 *
 * THE LIFE OF AN ERASURE. `requested` (a person's own request, under `selfErase: 'request'`, waiting for an operator)
 * → `held` until `hold_until` (the app's `holdDays`; the operators can cancel it, and the person if they started it; an
 * operator, or a team admin of one of the person's teams, can pause it, nobody an erasure of themselves) → `running` →
 * `settling` (15 minutes) → `done`. Off that path: `paused` (until an operator resumes or cancels it), `blocked` (the
 * app's precheck said not yet, which it asks only before anything is erased, so a blocked request can still be
 * cancelled; retried with a backoff), `cancelled`.
 *
 * AUDIT. Every move is recorded on the subject `PersonalDataRequest`, by the request's id. The actor is whoever acted,
 * except that the person themselves is recorded as the request's pseudonym (findable with the key, never their id), and
 * a move the tick makes is recorded as the pseudonym of a request the person started, or else as the operator who
 * started it. An export has no pseudonym, so there the person is recorded by their id; and an export an erasure ends is
 * recorded as that erasure's move (`dropExports`). The org (`audit_events.org_id` is NOT NULL) is the one the request was
 * opened from (`orgId`, the acting session's active org); every later event of the request uses the org of its
 * `-requested` event. A move a person makes (asking, pausing, resuming, cancelling) commits with its event or not at
 * all; `-held` and the run's events are written after the work they mark, whose absence tells the run to do it again.
 */

/** The auth port's methods the service uses. */
export type PersonalDataAuth = Pick<
    AuthPort,
    'findAccount' | 'revokeInvites' | 'removeFromOrgs' | 'memberOrgs' | 'deleteAccount' | 'listMembers'
>

/** What a run needs besides the database. */
export interface PersonalDataRunDeps {
    auth: PersonalDataAuth
    /**
     * Where an export's run stores the person's copy and deletes it from (at the export's end, or when the person is
     * erased), and what the app's hooks are handed (`PersonalDataHookContext.storage`). Required, so no caller leaves the app's files behind by forgetting it:
     * `null` only where the app declared storage `none` (`ports.storage: 'none'`; `storageInUse` from
     * `@sssb/kit/adapters` says which), which then holds no copy and no file.
     */
    storage: StoragePort | null
    /** The app's inventory; the seam's `personalData` (`@sssb/app-config/personal-data`) unless a test passes one. */
    inventory?: AnyAppPersonalData | undefined
    /**
     * Where the hooks' `context.app` comes from: the server-only seam's `appContext` (`src/app-config/server.ts`)
     * unless a test or the conformance suite passes its own, since the seam, which imports the app's registry, loads
     * nowhere `server-only` refuses, Vitest included. Asked only for an inventory with a hook.
     */
    appContext?: (() => Promise<AppContext | undefined>) | undefined
    /**
     * The notification fan-out's dependencies (`makeNotifyDeps()` from `@sssb/kit/server-lib/notify-deps`), for the
     * notices sent when an erasure is held, or a function that builds them when a notice is to go out (the tick's: a
     * run announces a hold only when the request's own announcement never went out). Required, so no caller leaves the
     * notices out by forgetting them: `null` says nobody is notified, and is for a test and the conformance check only.
     */
    notify: NotifyDeps | (() => Promise<NotifyDeps>) | null
    /**
     * The largest copy of a person's data the run makes, in bytes of its zip: `PERSONAL_DATA_EXPORT_MAX_BYTES` unless
     * given (the tick passes `PERSONAL_DATA_EXPORT_MAX_BYTES` from the server's environment, cutover row
     * `personal-data-export-size`). A copy past it is not stored: the export ends `blocked`, `export.too-large`.
     */
    exportMaxBytes?: number | undefined
    /**
     * How long, in milliseconds, an export's run may take to make the copy, counted from the end of its replay of its
     * tenant's erasure log (from the run's start where it replays none): 10 seconds unless given, and never past
     * `exportDeadline`. Checked after the sections are read, after the export hook returns, and before the
     * copy is stored; past it the run stores nothing and fails (`export.timeout`), retried after a backoff, until the
     * export's attempts run out.
     */
    exportBudgetMs?: number | undefined
    /**
     * The instant (epoch milliseconds, `Date.now`'s) after which an export's run may no longer be making a copy: the
     * tick passes its start plus the server's limit less 3 seconds (`PERSONAL_DATA_EXPORT_DEADLINE_MS` under the default
     * 30, `tickWindowsFor`, ../db/drain-budget.ts), so the put, the move, the notice and the response still fit in it. A run's budget is the lesser of `exportBudgetMs` and
     * what is left until it; a run with less than its `exportMinBudgetMs` left (a second unless given) does not start
     * its build (nothing claimed, no attempt spent: the export stays due), and one whose replay of its tenant's log
     * leaves it under a second is released (`export.replay`, no attempt spent). Absent, no deadline.
     */
    exportDeadline?: number | undefined
    /**
     * The least time left until `exportDeadline`, in milliseconds, at a run's start, in which it claims an export to
     * make its copy: a second unless given. With less, the run claims nothing, spends no attempt and leaves the export
     * due (outcome `skipped`, reason `export.deadline`). The scheduled tick passes `PERSONAL_DATA_EXPORT_MIN_START_MS`
     * (../db/drain-budget.ts, 6 seconds), so a run started late in a tick whose windows moved (safeinsights/sssb#471)
     * never starts a copy with less time than an unmoved tick gives it. What the run's replay of its tenant's log leaves
     * the build is held to a second whatever this says.
     */
    exportMinBudgetMs?: number | undefined
    /**
     * How much longer than the backoff of one more failure a run holds its claim (safeinsights/sssb#951): the tick
     * passes its server's limit less 30 seconds, so a run that a longer limit lets go on (an erasure's steps until its
     * deadline, an export's replay and copy until its own) still holds the request when it writes, and a tick that
     * overlaps it does not claim it too. The claim is otherwise held for the backoff alone, a minute on a first
     * attempt, which a 30-second server's run never outlives. Absent, none.
     */
    leaseExtraMs?: number | undefined
    /**
     * The instant (epoch milliseconds, `Date.now`'s) after which an erasure's run starts no further step, and no further
     * identity-provider call within step 3: the tick passes its start plus `PERSONAL_DATA_ERASE_DEADLINE_MS`, later by
     * as much as the drains before the personal-data work overran, at most `PERSONAL_DATA_MAX_SHIFT_MS`
     * (../db/drain-budget.ts), so a slow provider leaves the replay and the exports their windows. Checked before the
     * repair of an unannounced hold, before the person's addresses are read and between their lookups, and before each
     * of steps 2 to 6; past it the run releases the request where it is (`held`, `running` or `settling`), due at
     * once, with no attempt spent and `last_error` `erase.deadline` (outcome `skipped`, reason `erase.deadline`); a run
     * released again straight after a release, having finished none of step 3's calls, keeps its attempt and backs off
     * as a failure does. The step or call in flight is never cut short. Absent, no deadline.
     */
    eraseDeadline?: number | undefined
    /**
     * The app's public origin (`publicOrigin` from `@sssb/kit/adapters/edge-headers`), for the link in the email that
     * says a copy is ready. Absent, or throwing (no `PUBLIC_ORIGIN` outside a request), the email goes without it.
     */
    publicOrigin?: (() => string) | undefined
    /**
     * The erasure log (./erasure-log.ts): the store and the key the run writes the person's entry with at the end of
     * its first pass, which the replay reads after a backup restore (ADR-0016 decision 7), and which an export's run
     * replays for its tenant before it makes a copy. `erasureLog` from `@sssb/kit/adapters/index` gives it,
     * null exactly where the app declared storage `none`. Required, so no caller ends an erasure unlogged by forgetting
     * it, nor has an export's copy made unreplayed: `null` keeps no log, for a deployment with no storage, a test and
     * the conformance check.
     */
    erasureLog: ErasureLogDeps | null
    /**
     * The tick's verdicts on its tenants' erasure logs (`runPersonalDataTick`, ./personal-data-tick.ts, which keeps one
     * map per tick): an export's run consults it before it replays its tenant's log, and fills it after. Absent (a
     * route's run, any direct call), each run replays its tenant's log itself, so such a run never makes a copy in a
     * tenant whose log takes longer than `PERSONAL_DATA_EXPORT_REPLAY_MS` (3 seconds) to list: only a tick, whose own
     * replay has a longer window and leaves its runs a clean verdict, builds there.
     */
    replayVerdicts?: ErasureLogVerdicts | undefined
}

/**
 * One tick's verdicts on its tenants' erasure logs, by tenant id (safeinsights/sssb#388). `clean`: a replay of the
 * tenant's log this tick listed it and replayed every stale entry, so the tick's other export runs there replay it no
 * more; not clean: a listing or an entry failed, or the replay was cut short, so they make no copy there this tick and
 * claim nothing. `told`: a run has said so (once per tenant per tick). The tick's own replay records the tenants it
 * found clean or failing (`runErasureReplay`, ./personal-data-replay.ts).
 */
export type ErasureLogVerdicts = Map<string, { clean: boolean; told: boolean }>

/**
 * The hooks' `context.app`: the deps' own source, else the server seam's (../adapters/server-seam.ts). Either failing
 * throws, so the run's step fails (code only in `last_error`, the seam's error in the server's log) and is retried, and
 * an erasure stuck on it is reported: never a hook run without what it erases or exports through.
 */
async function appContextOf(deps: PersonalDataRunDeps): Promise<AppContext | undefined> {
    try {
        return await (deps.appContext ? deps.appContext() : appContext())
    } catch (error) {
        warnSeamFailed(error, 'erasures and exports with a hook cannot run')
        throw error
    }
}

/** What a request function needs. */
export interface PersonalDataDeps extends PersonalDataRunDeps {
    db: DbPort
}

/**
 * Who acted, already authorized by the caller. `credential` is what they proved themselves with (a session's
 * `{ kind: 'session', id: null }`), recorded on the audit row; absent, the row records none.
 */
export interface PersonalDataActor {
    userId: string
    credential?: Credential | null | undefined
}

/** The audit verbs of an erasure's life (`@sssb/kit/db/audit`). */
const VERB = {
    requested: 'personal-data.erasure-requested',
    approved: 'personal-data.erasure-approved',
    held: 'personal-data.erasure-held',
    paused: 'personal-data.erasure-paused',
    resumed: 'personal-data.erasure-resumed',
    erased: 'personal-data.erased',
    cancelled: 'personal-data.erasure-cancelled',
    replayed: 'personal-data.erasure-replayed',
    stuck: 'personal-data.erasure-stuck',
} as const

/** The framework's notices of an erasure's life (`@sssb/kit/core/notifications`). */
const NOTICE = {
    held: 'personal-data.erasure-held',
    stuck: 'personal-data.erasure-stuck',
} as const

/** The audit verbs of an export's life. */
const EXPORT_VERB = {
    requested: 'personal-data.export-requested',
    exported: 'personal-data.exported',
    downloaded: 'personal-data.export-downloaded',
    cancelled: 'personal-data.export-cancelled',
    expired: 'personal-data.export-expired',
} as const

type Verb = (typeof VERB)[keyof typeof VERB] | (typeof EXPORT_VERB)[keyof typeof EXPORT_VERB]
/** Who the replay after a backup restore is, as a request's `requested_by` and its events' actor. */
export const ERASURE_REPLAY_ACTOR = 'system:erasure-replay'

/** A code the request table accepts (`pause_reason`, `last_error`). */
const CODE = /^[a-z0-9._-]{1,64}$/

/** How long after the first pass the settle pass runs: longer than a session token lives (ADR-0016). */
export const PERSONAL_DATA_SETTLE_MS = 15 * 60_000

/**
 * How long after a hold started a missing `-held` event (and after a request opened, a missing `-requested`) is taken
 * for the work of the call still announcing it, not of one that failed: until then, the run does not repair it. The run
 * is the only repairer (`runPersonalDataRequest`); a request function never repairs.
 */
export const PERSONAL_DATA_ANNOUNCE_GRACE_MS = 60_000

/**
 * How many attempts an erasure must hold, its last run having failed at a step, before the next run tells the tenant's
 * operators (safeinsights/sssb#379). At the deliveries' backoff (1 minute, 5, 30, 2 hours, then 6), five failures in a
 * row bring that run about eight and a half hours after the first. A run that ends otherwise gives its attempt back,
 * but a precheck's "not yet" and an erase hook's `pending` keep theirs, and moving on does not reset the count, so a
 * request whose hook answered `pending` four times and then failed once is reported too: it has not finished.
 */
export const ERASURE_STUCK_ATTEMPTS = 5

/**
 * How long an erasure may wait for the replay after a backup restore (`last_error` `erase.replay`, which spends no
 * attempt) before its run tells the tenant's operators (safeinsights/sssb#379): a day, counted from the first run that
 * left it to the replay.
 */
export const ERASURE_STUCK_AFTER_MS = 24 * 60 * 60_000

/**
 * The least time before a run's erase deadline in which it tells the operators of a stuck erasure: listing them is a
 * call to the identity provider, which may be slow, and a report that runs the run past its deadline releases it. A run
 * with less leaves it to a later one.
 */
const STUCK_REPORT_MIN_MS = 1_000

/**
 * The announce grace under a server whose limit is `serverTimeoutMs`: `PERSONAL_DATA_ANNOUNCE_GRACE_MS`, or the limit
 * plus 30 seconds when that is longer (safeinsights/sssb#951), so a call a longer limit lets go on announcing is still
 * taken for the one announcing it.
 */
export function announceGraceMs(serverTimeoutMs: number): number {
    return Math.max(PERSONAL_DATA_ANNOUNCE_GRACE_MS, serverTimeoutMs + ANNOUNCE_ROOM_MS)
}

/** The room the grace leaves past the server's limit: what a minute leaves past 30 seconds. */
const ANNOUNCE_ROOM_MS = PERSONAL_DATA_ANNOUNCE_GRACE_MS - SERVER_TIMEOUT_DEFAULT_MS

/** Whether `since` (epoch milliseconds) is within the announce grace (`announceGraceMs`) before `now`. */
const inGrace = (since: number, now: Date): boolean =>
    since >= now.getTime() - announceGraceMs(deploymentServerTimeoutMs())

/** At most this many member lists are asked of the provider at once, however many teams the tenant has. */
const MEMBER_LISTS_AT_ONCE = 4

/**
 * `fn` over `items`, at most `limit` at a time, the results in the items' order. `before` runs before each item starts,
 * and may throw to start no more (a deadline). The first failure (of `fn` or `before`) is thrown once the items already
 * started have settled, and no item starts after it.
 */
async function mapBounded<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<R>,
    before: () => void = () => undefined,
): Promise<R[]> {
    const results: R[] = []
    let next = 0
    let failure: { error: unknown } | null = null
    const worker = async (): Promise<void> => {
        while (failure === null && next < items.length) {
            const index = next
            next += 1
            try {
                before()
                results[index] = await fn(items[index] as T)
            } catch (error) {
                failure ??= { error }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
    if (failure !== null) throw (failure as { error: unknown }).error
    return results
}

const DAY_MS = 86_400_000

const inventoryOf = (deps: PersonalDataRunDeps): AnyAppPersonalData => deps.inventory ?? personalData

/**
 * When a held request's hold started (epoch milliseconds): `holdDays` before its end, since whoever set the end (the
 * creating start, the approval, the run's restart) counted it from then; never before the request opened. Exact while
 * the app's `holdDays` is the one the hold was counted with.
 */
function holdStart(request: PersonalDataRequest, inventory: AnyAppPersonalData): number {
    const opened = Date.parse(request.createdAt)
    if (request.holdUntil === null) return opened
    return Math.max(opened, Date.parse(request.holdUntil) - inventory.policy.holdDays * DAY_MS)
}

/** The hold's end for an approval at `now`: `holdDays` whole days later. */
function holdEnd(inventory: AnyAppPersonalData, now: Date): Date {
    const { holdDays } = inventory.policy
    if (!Number.isInteger(holdDays) || holdDays < 0) {
        throw new Error(
            `SSSB personal data: policy.holdDays must be a whole number of days, 0 or more (got ${holdDays})`,
        )
    }
    return new Date(now.getTime() + holdDays * DAY_MS)
}

/** The request, or NotFoundError when the tenant has no such erase request. */
async function eraseRequest(db: DbPort, tenantId: string, requestId: string): Promise<PersonalDataRequest> {
    const request = await getPersonalDataRequest(db, tenantId, requestId)
    if (!request || request.kind !== 'erase') throw new NotFoundError('no such erase request')
    return request
}

/**
 * Moves an erase request, or throws: NotFoundError when there is no such request, PreconditionFailedError (a route
 * answers 409) when it is not in one of the states `from` names, someone else having moved it first included. Losing a
 * race is never a silent success.
 */
async function move(
    db: DbPort,
    tenantId: string,
    requestId: string,
    from: readonly PersonalDataRequestState[],
    to: PersonalDataRequestState,
    fields: PersonalDataRequestFields,
    alongside: Alongside<PersonalDataRequest>,
): Promise<PersonalDataRequest> {
    const current = await eraseRequest(db, tenantId, requestId)
    if (from.includes(current.state)) {
        const moved = await transitionPersonalDataRequest(db, tenantId, requestId, { from, to, fields }, alongside)
        if (moved) return moved
    }
    const after = await getPersonalDataRequest(db, tenantId, requestId)
    throw new PreconditionFailedError(
        `SSSB personal data: the request is ${after?.state ?? 'gone'}, so it cannot move from ${from.join(' or ')} to ${to}`,
    )
}

/** Whether the person started the request themselves (after `done`, the pseudonym stands in their place). */
function selfStarted(request: PersonalDataRequest): boolean {
    return (
        (request.subjectUserId !== null && request.requestedBy === request.subjectUserId) ||
        (request.pseudonym !== null && request.requestedBy === request.pseudonym)
    )
}

/** Who an audit row names: the actor, the person as the pseudonym, or for the tick, whoever started the request. */
function auditActor(
    request: PersonalDataRequest,
    actor: PersonalDataActor | null,
): { actorUserId: string; credential: Credential | null } {
    if (actor === null) {
        return {
            actorUserId: selfStarted(request) ? (request.pseudonym ?? request.requestedBy) : request.requestedBy,
            credential: null,
        }
    }
    const isSubject = request.subjectUserId !== null && actor.userId === request.subjectUserId
    return {
        actorUserId: isSubject ? (request.pseudonym ?? actor.userId) : actor.userId,
        credential: actor.credential ?? null,
    }
}

/**
 * The org a request's events are recorded in: that of its `-requested` event. A request that has none (opened by a
 * later slice's replay, or by a version that recorded it after opening the request, and failed between) falls back to the tenant's operator org, or its
 * first org; so does the `-requested` event a later move or the run then writes for it (`recordMissingStart`), unless
 * its caller names the org.
 */
async function requestOrg(trx: Transaction<DB>, tenantId: string, requestId: string, started: Verb): Promise<string> {
    const audited = await auditedRequestOrgIn(trx, tenantId, requestId, started)
    if (audited) return audited
    const orgs = await tenantOrgsIn(trx, tenantId)
    const org = orgs.find((o) => o.slug === staffOrgSlug) ?? orgs[0]
    if (!org) throw new Error('SSSB personal data: the tenant has no org to record the event in')
    return org.id
}

/** Whether the request has an event `verb` recorded: `-held` is the mark that the hold's notices went out. */
async function recorded(db: DbPort, tenantId: string, requestId: string, verb: Verb): Promise<boolean> {
    return (await auditedRequestOrg(db, tenantId, requestId, verb)) !== null
}

interface AuditOptions {
    orgId?: string
    detail?: Record<string, string | number | boolean>
    /**
     * The request whose run made the move, when it is not `request` (an erasure ending the person's export): with
     * no actor, its rule names who is recorded.
     */
    movedBy?: PersonalDataRequest
}

/**
 * Records a request's event through `trx`, the tenant transaction that makes the move it describes, so both commit or
 * neither does (safeinsights/sssb#613). Everything it reads, it reads through `trx` too.
 */
async function auditIn(
    db: DbPort,
    trx: Transaction<DB>,
    tenantId: string,
    request: PersonalDataRequest,
    verb: Verb,
    actor: PersonalDataActor | null,
    options: AuditOptions = {},
): Promise<void> {
    const orgId = options.orgId ?? (await requestOrg(trx, tenantId, request.id, startVerb(request)))
    await recordAuditEventIn(db, trx, { orgId, ...eventOf(request, verb, actor, options) })
}

/** The verb a request of its kind starts with. */
const startVerb = (request: PersonalDataRequest): Verb =>
    request.kind === 'export' ? EXPORT_VERB.requested : VERB.requested

/** The event itself, whichever writer records it. */
const eventOf = (request: PersonalDataRequest, verb: Verb, actor: PersonalDataActor | null, options: AuditOptions) => ({
    ...auditActor(options.movedBy ?? request, actor),
    action: verb,
    subjectType: 'PersonalDataRequest' as const,
    subjectId: request.id,
    ...(options.detail && { detail: options.detail }),
})

/**
 * Records an event in a transaction of its own: one that marks work done outside the database (the hold's notices, an
 * erasure's steps, a copy's files), after that work, so the run that finds it missing does the work again.
 */
async function audit(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    verb: Verb,
    actor: PersonalDataActor | null,
    options: AuditOptions = {},
): Promise<void> {
    const orgId =
        options.orgId ??
        (await db.withTenant(tenantId, (trx) => requestOrg(trx, tenantId, request.id, startVerb(request))))
    await recordAuditEvent(db, { tenantId, orgId, ...eventOf(request, verb, actor, options) })
}

/**
 * Tells who the app's `notifyDuringHold` names that the person's erasure is held: under `team-admins`, the admins of
 * every team of the tenant the person is an active member of, and the operators; under `operators`, the operators
 * only; under `none`, nobody. The operators are the active members of the tenant's operator org (`staffOrgSlug`) with
 * standing, who wield `manageAll` acting there (`abilityActorFromUser`). Neither the person nor `actorUserId` (whoever
 * made the move; for the run's repair, whoever started the request) is told, and each recipient once, in the first of
 * the orgs (by slug) that names them. The notice names the person by
 * the address the recipient already sees when the erasure erases it: theirs in that org's member list if the request
 * holds it, else (and for an operator when the person is not in the operator org) the request's first address.
 *
 * NOT best-effort: a failure (listing the members, or a notice the fan-out could not deliver) throws, so the `-held`
 * event, written after this, is never recorded while a notice that was due did not go out, and the run announces it
 * again once `PERSONAL_DATA_ANNOUNCE_GRACE_MS` has passed (`runPersonalDataRequest`). A recipient told before the
 * failure is then told twice. Under `none`, with `notify: null`, or with nobody to tell, it sends nothing and the
 * `-held` event is still written. Returns how many were notified.
 */
async function notifyHold(
    db: DbPort,
    deps: PersonalDataRunDeps,
    tenantId: string,
    request: PersonalDataRequest,
    holdUntil: Date,
    actorUserId: string | null,
): Promise<number> {
    // Checked at run time too: a caller outside the type checker that leaves `notify` out must not get a hold marked
    // announced that nobody was told about.
    if (deps.notify === undefined) throw new Error('SSSB personal data: `notify` is required (null: nobody is told)')
    const policy = inventoryOf(deps).policy.notifyDuringHold
    const subjectId = request.subjectUserId
    if (policy === 'none' || !deps.notify || subjectId === null) return 0
    const erased = request.subjectEmails ?? []
    const orgs = (await tenantOrgs(db, tenantId)).filter((org) => org.slug === staffOrgSlug || policy === 'team-admins')
    // A few teams at once (the tick's window is not spent one provider call after another, nor the provider's rate limit
    // on a tenant of many teams); the first failure throws.
    const lists = await mapBounded(orgs, MEMBER_LISTS_AT_ONCE, (org) => deps.auth.listMembers(org.slug, { tenantId }))
    const recipients = new Map<string, { orgId: string; member: Membership; email: string }>()
    for (const [i, org] of orgs.entries()) {
        const operators = org.slug === staffOrgSlug
        const members = lists[i] ?? []
        const subject = members.find((m) => m.status === 'active' && m.id === subjectId)
        const active = members.filter((m) => m.status === 'active' && m.id !== subjectId && m.id !== actorUserId)
        const chosen = [
            ...(policy === 'team-admins' && subject ? active.filter((m) => canManageOrg(m.role)) : []),
            ...(operators ? active.filter((m) => hasStanding(m.role)) : []),
        ]
        // Only an address the erasure erases: the member list's identifier may be one it does not hold (a username, a
        // phone, a primary address changed since), which the notice would then keep after the person is gone.
        const listed = subject?.email.toLowerCase()
        const email = listed !== undefined && erased.includes(listed) ? listed : (erased[0] ?? '')
        for (const member of chosen) {
            if (!recipients.has(member.id)) recipients.set(member.id, { orgId: org.id, member, email })
        }
    }
    if (recipients.size === 0) return 0
    const notifyDeps = typeof deps.notify === 'function' ? await deps.notify() : deps.notify
    const { notifyMember } = await import('./notify')
    // The instant, not its UTC day: the bell shows the day in its reader's display zone, and the email in the zone the
    // fan-out resolves for its recipient (`server-lib/notify.ts`, `recipientDisplay`).
    const until = holdUntil.toISOString()
    for (const { orgId, member, email } of recipients.values()) {
        // `notifyMember` swallows its own failure and answers false; the member is the active one it was handed, so
        // false means a notice due to them was not delivered (one due nothing answers true).
        const reached = await notifyMember(notifyDeps, {
            members: [member],
            tenantId,
            orgId,
            recipientUserId: member.id,
            kind: NOTICE.held,
            payload: { requestId: request.id, email, holdUntil: until },
        })
        if (!reached) throw new Error('SSSB personal data: a notice of the hold could not be sent')
    }
    return recipients.size
}

/**
 * Tells the tenant's operators, once, that an erasure keeps failing (safeinsights/sssb#379): a notice to each active
 * member of the operator org (`staffOrgSlug`) with standing, but the person being erased, naming the request and the
 * step's code (`code`: the failing step's, `erase.deadline.kept` for one that never fits in a tick, `erase.replay` for one
 * the replay after a backup restore has not reached in `ERASURE_STUCK_AFTER_MS`), never the person; THEN the
 * `-stuck` event, the mark that they went out, so a later run of the same request tells nobody again. The request
 * keeps being retried: nothing here moves it.
 *
 * A warning is logged on every run that starts after a stuck request's failure, this one and each after it (the
 * caller logs one where the tick has no time left to report), so an alarm on the server's log sees the request for as
 * long as it stays stuck: the notice goes out once to each operator. The warning says how many operators were told;
 * the event records it (`told`), and is the mark that the request was reported, told to anyone or not. The notice's
 * kind is not opt-out: an operator's preferences never turn it off (`resolveEnabledChannels`), no preferences grid
 * offers it, and it is delivered in-app whatever the app's `notificationChannels` says.
 *
 * Best-effort, and never thrown: a failure here (listing the operators, a notice not delivered, the event) is logged
 * and leaves the event unwritten, so the next run of the request tries again, telling only the operators who do not hold
 * the notice yet: it is delivered in-app whatever the app's channels say, and an operator counts as told once its row
 * is written (safeinsights/sssb#568). Under a fixed org source there are no operators and under
 * `notify: null` no notice is sent: the event is written with `told: 0`, and the warning says nobody was told, and
 * why.
 */
async function reportStuckErasure(
    db: DbPort,
    deps: PersonalDataRunDeps,
    tenantId: string,
    request: PersonalDataRequest,
    stuck: { code: string; attempts: number },
): Promise<void> {
    try {
        if (await recorded(db, tenantId, request.id, VERB.stuck)) {
            console.warn(
                `SSSB personal data: erasure ${request.id} keeps failing (${stuck.code}, ${stuck.attempts} attempt(s)); it was reported on an earlier run. It is still retried.`,
            )
            return
        }
        // As `notifyHold`: a caller outside the type checker that leaves `notify` out must not have the request marked
        // reported with nobody told.
        if (deps.notify === undefined)
            throw new Error('SSSB personal data: `notify` is required (null: nobody is told)')
        const operators = (await tenantOrgs(db, tenantId)).find((org) => org.slug === staffOrgSlug)
        const members =
            operators && deps.notify ? await deps.auth.listMembers(operators.slug, { tenantId }) : ([] as Membership[])
        const chosen = members.filter(
            (m) => m.status === 'active' && hasStanding(m.role) && m.id !== request.subjectUserId,
        )
        if (operators && deps.notify && chosen.length > 0) {
            // An operator an earlier run reached before another's notice failed holds its in-app row: told once, never again.
            const already = await notifiedOfRequest(db, tenantId, operators.id, NOTICE.stuck, request.id)
            const notifyDeps = typeof deps.notify === 'function' ? await deps.notify() : deps.notify
            const { notifyMember } = await import('./notify')
            for (const member of chosen.filter((m) => !already.has(m.id))) {
                const reached = await notifyMember(notifyDeps, {
                    members: [member],
                    tenantId,
                    orgId: operators.id,
                    recipientUserId: member.id,
                    kind: NOTICE.stuck,
                    payload: { requestId: request.id, code: stuck.code, attempts: stuck.attempts },
                })
                if (!reached) throw new Error('a notice could not be sent')
            }
        }
        const told = operators && deps.notify ? chosen.length : 0
        console.warn(
            `SSSB personal data: erasure ${request.id} keeps failing (${stuck.code}, ${stuck.attempts} attempt(s)); ${
                told > 0
                    ? `told ${told} of the tenant's operators`
                    : deps.notify
                      ? 'told nobody: the tenant has no operator to tell'
                      : 'told nobody: notices are off (notify: null)'
            }. It is still retried.`,
        )
        await audit(db, tenantId, request, VERB.stuck, null, {
            detail: { code: stuck.code, attempts: stuck.attempts, told },
        })
    } catch (error) {
        // The database being unavailable too: the run's own next statement meets it and stops the tick
        // (safeinsights/sssb#394); thrown from here, it would be recorded under the run's first step, not the failing one.
        console.warn(
            `SSSB personal data: erasure ${request.id} keeps failing, and telling the operators failed (a later run tries again): ${
                error instanceof Error ? error.message : String(error)
            }`,
        )
    }
}

/**
 * The warning of a stuck request's run that has no time left to report it (`reportStuckErasure` logs every other run's):
 * a log line needs none, and an alarm on the log keeps seeing the request.
 */
function warnStuckWithoutTime(requestId: string, stuck: { code: string; attempts: number }): void {
    console.warn(
        `SSSB personal data: erasure ${requestId} keeps failing (${stuck.code}, ${stuck.attempts} attempt(s)); no time left in this tick to report it. It is still retried.`,
    )
}

/**
 * Announces a hold: the hold's notices, THEN the `-held` event, the mark that they went out. A failure in either
 * throws, and leaves the request held without the event: a retry of the call returns the request as it is, and the run
 * announces it once the grace is over (`runPersonalDataRequest`), never erasing it before.
 */
async function announceHold(
    deps: PersonalDataDeps,
    tenantId: string,
    request: PersonalDataRequest,
    actor: PersonalDataActor | null,
    orgId?: string,
): Promise<void> {
    if (request.holdUntil !== null) {
        await notifyHold(deps.db, deps, tenantId, request, new Date(request.holdUntil), actor?.userId ?? null)
    }
    await audit(deps.db, tenantId, request, VERB.held, actor, orgId === undefined ? {} : { orgId })
}

/**
 * Records the request's `-requested` event if it has none, as whoever started it (`auditActor` with no actor: the
 * person as the pseudonym, `by: 'self'`; else the operator), in `orgId`, else the org `requestOrg` falls back to. A
 * start records it in the transaction that opens the request, so only a request an older version opened, or one opened
 * some other way, lacks it.
 */
async function recordMissingStartIn(
    db: DbPort,
    trx: Transaction<DB>,
    tenantId: string,
    request: PersonalDataRequest,
    orgId?: string,
): Promise<void> {
    const started = startVerb(request)
    if ((await auditedRequestOrgIn(trx, tenantId, request.id, started)) !== null) return
    await auditIn(db, trx, tenantId, request, started, null, {
        ...(orgId !== undefined && { orgId }),
        detail: { by: selfStarted(request) ? 'self' : 'operator' },
    })
}

/** {@link recordMissingStartIn}, in a transaction of its own. */
async function recordMissingStart(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    orgId?: string,
): Promise<void> {
    await db.withTenant(tenantId, (trx) => recordMissingStartIn(db, trx, tenantId, request, orgId))
}

/**
 * What an operator's approval records in the transaction of its guarded `requested → held` move (`approveRequest`, or
 * an operator's start of the person's own request), so both commit or neither does: a `-requested` event that is
 * missing (in `orgId`, else where `requestOrg` falls back to), then `-approved`, naming the operator
 * (safeinsights/sssb#644). The hold's notices and `-held` follow the move (`announceHold`); when they fail, the run
 * announces the hold as whoever started the request, and `-approved` is the record of who approved it.
 */
function recordApproval(
    deps: PersonalDataDeps,
    tenantId: string,
    actor: PersonalDataActor,
    orgId?: string,
): Alongside<PersonalDataRequest> {
    return async (trx, moved) => {
        await recordMissingStartIn(deps.db, trx, tenantId, moved, orgId)
        await auditIn(deps.db, trx, tenantId, moved, VERB.approved, actor)
    }
}

/** The input of {@link requestErasure}. */
export interface RequestErasureInput {
    /** The tenant: the auth port finds the person by its slug, read from the tenant's own row. */
    tenantId: string
    /** The acting session's active org, one of the tenant's: the org every event of the request is recorded in. */
    orgId: string
    actor: PersonalDataActor
    /**
     * `self`: the person asks to be erased (the actor must be the subject), under the app's `selfErase`; `operator`: an
     * operator (`manageAll`) erases someone, whatever `selfErase` says.
     */
    by: 'self' | 'operator'
    subjectUserId: string
    /** The request's time: the hold is counted from it. Now unless a test passes its own. */
    now?: Date | undefined
}

/**
 * Opens an erasure of a person, or converges on the one already open (`created: false`: a double click, two operators
 * at once, the retry of a call that failed, an operator starting what the person asked for). The person must be one the
 * auth port finds in the tenant (verified addresses only); NotFoundError otherwise, as for a tenant that does not
 * exist; an `orgId` that is not one of the tenant's is refused (ForbiddenError). Both replacements are minted here, so the first event can already name the
 * pseudonym.
 *
 * - The person's own request under `selfErase: 'none'` is refused (ForbiddenError), as is a `self` request whose actor
 *   is not the subject.
 * - Their own request under `selfErase: 'request'` waits, `requested`, for an operator's `approveRequest`.
 * - Under `immediate`, and an operator's request always, it is `held` for `holdDays` days at once: the
 *   `-requested` event, the hold's notices, then the `-held` event.
 *
 * Converging returns the open request unchanged, and records and sends nothing, with one exception: an operator's start
 * of the person's own `requested` request approves it, as `approveRequest` does (held from `now`; a missing
 * `-requested` event, as theirs, and `-approved` as the operator, committed with the move; the notices; `-held` as the
 * operator), when its move to `held` wins. One
 * whose move lost (another operator came first) returns the request as it now is, if it is still open, and throws
 * PreconditionFailedError if it is not (the person cancelled it meanwhile).
 *
 * The `-requested` event commits with the request, or neither does: a start that fails there opened nothing, and its
 * retry starts anew. Only the call that wins a move writes. A failure after that (a notice, the `-held` event) throws to
 * the caller, and a retry repairs nothing: it finds the request open and returns it. The run repairs it
 * (`runPersonalDataRequest`).
 *
 * Nothing is erased here: `runPersonalDataRequest` does that once the hold is over.
 */
export async function requestErasure(
    deps: PersonalDataDeps,
    input: RequestErasureInput,
): Promise<{ request: PersonalDataRequest; created: boolean }> {
    const inventory = inventoryOf(deps)
    const self = input.by === 'self'
    if (self && input.actor.userId !== input.subjectUserId) {
        throw new ForbiddenError('a person may ask only for their own erasure')
    }
    if (self && inventory.policy.selfErase === 'none') {
        throw new ForbiddenError('this app does not let a person erase themselves')
    }
    const now = input.now ?? new Date()
    const tenantSlug = await tenantSlugForId(deps.db, input.tenantId)
    if (!tenantSlug) throw new NotFoundError('no such tenant')
    if (!(await tenantOrgs(deps.db, input.tenantId)).some((org) => org.id === input.orgId)) {
        throw new ForbiddenError("the org is not one of the tenant's")
    }
    const account = await deps.auth.findAccount(tenantSlug, { id: input.subjectUserId })
    if (!account) throw new NotFoundError('no such person in this tenant')
    // The run takes an id of this form for a person with no account and asks the provider nothing about it: a real
    // account never carries one (safeinsights/sssb#400).
    if (isNoAccountSubject(account.id)) throw new ForbiddenError('the id is of a form SSSB reserves')
    const held = !(self && inventory.policy.selfErase === 'request')
    const holdUntil = held ? holdEnd(inventory, now) : null
    const { request, created } = await openPersonalDataRequest(
        deps.db,
        input.tenantId,
        {
            kind: 'erase',
            subjectUserId: account.id,
            subjectEmails: [...new Set(account.emails.map((email) => email.toLowerCase()))],
            requestedBy: input.actor.userId,
            state: held ? 'held' : 'requested',
            pseudonym: newErasureToken(),
            unlinked: newErasureToken(),
            createdAt: now,
            ...(holdUntil && { holdUntil, nextRunAt: holdUntil }),
        },
        (trx, opened) =>
            auditIn(deps.db, trx, input.tenantId, opened, VERB.requested, input.actor, {
                orgId: input.orgId,
                detail: { by: input.by },
            }),
    )
    if (created) {
        if (request.state === 'held') await announceHold(deps, input.tenantId, request, input.actor, input.orgId)
        return { request, created }
    }
    if (request.state !== 'requested' || self) return { request, created }
    // An operator's start of the person's own request approves it. A converged request's events are recorded in the org
    // of its `-requested` one (this caller's, if it has none).
    const until = holdEnd(inventory, now)
    const moved = await transitionPersonalDataRequest(
        deps.db,
        input.tenantId,
        request.id,
        { from: ['requested'], to: 'held', fields: { holdUntil: until, nextRunAt: until } },
        recordApproval(deps, input.tenantId, input.actor, input.orgId),
    )
    if (!moved) {
        // Another move came first (another operator's start or approval, a pause): converge on where it is now, and leave
        // its announcement to the call that made it. A request that is no longer open (the person cancelled it) is not
        // this start's to return.
        const after = await getPersonalDataRequest(deps.db, input.tenantId, request.id)
        if (!after || !(OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(after.state)) {
            throw new PreconditionFailedError(
                `SSSB personal data: the request is ${after?.state ?? 'gone'}, so it cannot be started`,
            )
        }
        return { request: after, created: false }
    }
    await announceHold(deps, input.tenantId, moved, input.actor)
    return { request: moved, created: false }
}

/**
 * Of `emails`, those an active member of one of the tenant's teams goes by in the provider's member lists: a person the
 * provider holds, though `findAccount` does not find them by the address (an account whose tenant claim was never
 * written, or whose matching address is not verified). An invitation still pending is not a member, so an invitee's
 * address is never among them. A few lists at once; the first failure throws.
 */
async function memberAddresses(
    auth: PersonalDataAuth,
    tenantId: string,
    orgSlugs: readonly string[],
    emails: readonly string[],
    before?: () => void,
): Promise<Set<string>> {
    const wanted = new Set(emails)
    const lists = await mapBounded(
        orgSlugs,
        MEMBER_LISTS_AT_ONCE,
        (slug) => auth.listMembers(slug, { tenantId }),
        before,
    )
    const found = new Set<string>()
    for (const member of lists.flat()) {
        const email = member.email.toLowerCase()
        if (member.status === 'active' && wanted.has(email)) found.add(email)
    }
    return found
}

/**
 * The subject id of an erasure of a person the identity provider does not hold (`requestErasureWithoutAccount`): this
 * prefix and a fresh token. The run never asks the provider about such an id (it would be asked of an id the provider
 * never issued): no teams to leave, no account to look up or delete. Clerk's ids start with `user_`, and `requestErasure`
 * refuses an account whose id takes this form, so only a stand-in carries it.
 */
const NO_ACCOUNT_PREFIX = 'no-account-'

/** Whether `userId` is a stand-in `requestErasureWithoutAccount` minted, for a person with no account. */
const isNoAccountSubject = (userId: string): boolean => userId.startsWith(NO_ACCOUNT_PREFIX)

/** The input of {@link requestErasureWithoutAccount}. */
export interface RequestErasureWithoutAccountInput {
    /** The tenant: the auth port is asked by its slug, read from the tenant's own row. */
    tenantId: string
    /** The acting session's active org, one of the tenant's: the org the request's events are recorded in. */
    orgId: string
    /** The operator, already authorized for `manageAll` by the caller (the route authorizes `approve`). */
    actor: PersonalDataActor
    /** The person's addresses, at least one: their rows are erased by these. */
    emails: readonly string[]
    /** Why: a code (`^[a-z0-9._-]{1,64}$`, `PERSONAL_DATA_NO_ACCOUNT_REASONS` on SSSB's screen), on the `-requested` event. */
    reason: string
    /** The request's time: the hold is counted from it. Now unless a test passes its own. */
    now?: Date | undefined
}

/**
 * Opens an operator's erasure, by address, of a person the identity provider does not hold in the tenant
 * (safeinsights/sssb#400): an invitee who never signed up, an outside sender of inbound mail. The request names a
 * stand-in id no row holds (`no-account-<token>`), as the replay after a backup restore does, and the person's rows are
 * erased by the addresses given. Never by an id: the erasers match an id against records as well as people, and only an
 * id the provider vouches for is known to be a person's. So it is not for an account deleted at the provider directly:
 * everything keyed by that account's id (its directory row, notices, preferences, audit actor, acceptances, an app's
 * `match: 'id'` rows) would stay while the request reads `done`; that waits for an erasure by the old id
 * (safeinsights/sssb#804).
 *
 * Refused (PreconditionFailedError, a 409) where the provider holds an account in the tenant for any of the addresses,
 * or an active member of one of the tenant's teams goes by one (`memberAddresses`: an account the lookup does not place
 * in the tenant): that person is erased through `requestErasure`, which takes their account and every address it has. An address two
 * accounts hold throws the port's AmbiguousAccountError. A reason that is not a code, an address that is not one, and no
 * address at all are refused (ForbiddenError), as a pause's bad reason is.
 *
 * Converges (`created: false`, unchanged, nothing recorded or sent) on another open erasure without an account that holds
 * every address: a second click, a second operator. An open erasure of anyone else that holds any of the addresses (a
 * person's own, still listing one) is refused (PreconditionFailedError) rather than taken for this one. Otherwise the
 * request opens `held` for `holdDays`, its `-requested` event (detail `by: 'operator'`, `account: 'none'` and the
 * `reason`) committed with it, then the hold's notices and `-held`, as an operator's `requestErasure` does.
 *
 * Its run is the ordinary one (`runPersonalDataRequest`), but for the provider's half: it asks the provider nothing about
 * the stand-in id (no teams, no account: `-erased` says `account: absent`), while each address's invitations are still
 * revoked in every team of the tenant (an invitee's are the provider's copy of them). Where an account or a team member
 * holds any address it was opened by when its first pass runs, it is blocked before it erases anything (`last_error`
 * `account-exists`) for an operator to cancel and erase the person by their account, or fails at `subject` on a retry
 * once it has started (its settle pass is not asked); a request the replay after a backup restore resumed is not asked.
 * The caller
 * authorizes: only an operator (`manageAll`) may open one. Whether an address is the requester's is for the operator to
 * establish before, outside the app.
 */
export async function requestErasureWithoutAccount(
    deps: PersonalDataDeps,
    input: RequestErasureWithoutAccountInput,
): Promise<{ request: PersonalDataRequest; created: boolean }> {
    if (!CODE.test(input.reason)) throw new ForbiddenError('a reason is a short code: a-z, 0-9, ".", "_", "-"')
    const emails = [
        ...new Set(input.emails.map((email) => (typeof email === 'string' ? email.trim().toLowerCase() : ''))),
    ]
    if (emails.length === 0) throw new ForbiddenError('an address is required')
    if (!emails.every(isErasableAddress)) throw new ForbiddenError('each address must be one address')
    const now = input.now ?? new Date()
    const inventory = inventoryOf(deps)
    const tenantSlug = await tenantSlugForId(deps.db, input.tenantId)
    if (!tenantSlug) throw new NotFoundError('no such tenant')
    if (!(await tenantOrgs(deps.db, input.tenantId)).some((org) => org.id === input.orgId)) {
        throw new ForbiddenError("the org is not one of the tenant's")
    }
    const held = new PreconditionFailedError(
        'SSSB personal data: the identity provider holds this person in the tenant: erase them by their account',
    )
    for (const email of emails) {
        if (await deps.auth.findAccount(tenantSlug, { email })) throw held
    }
    // A member of one of the tenant's teams by the address, whom the lookup above does not place in the tenant.
    const orgSlugs = (await tenantOrgs(deps.db, input.tenantId)).map((org) => org.slug)
    if ((await memberAddresses(deps.auth, input.tenantId, orgSlugs, emails)).size > 0) throw held
    // A fresh stand-in never meets the open index: an open erasure that holds any of the addresses is looked for here.
    // Another erasure without an account that holds all of them is this one again (a second click, a second operator),
    // and is converged on; any other (a person's own erasure that still lists an address, one holding only some of them)
    // is not this one, and is refused rather than taken for it.
    const sharing = (await openErasures(deps.db, input.tenantId)).filter((open) =>
        open.subjectEmails.some((email) => emails.includes(email)),
    )
    const same = sharing.find(
        (open) =>
            open.subjectUserId !== null &&
            isNoAccountSubject(open.subjectUserId) &&
            emails.every((email) => open.subjectEmails.includes(email)),
    )
    if (same) {
        const request = await getPersonalDataRequest(deps.db, input.tenantId, same.id)
        if (request) return { request, created: false }
    }
    if (sharing.length > 0) {
        throw new PreconditionFailedError(
            'SSSB personal data: an open erasure of someone else already holds one of these addresses',
        )
    }
    const holdUntil = holdEnd(inventory, now)
    const { request, created } = await openPersonalDataRequest(
        deps.db,
        input.tenantId,
        {
            kind: 'erase',
            subjectUserId: `${NO_ACCOUNT_PREFIX}${randomUUID()}`,
            subjectEmails: emails,
            requestedBy: input.actor.userId,
            state: 'held',
            pseudonym: newErasureToken(),
            unlinked: newErasureToken(),
            createdAt: now,
            holdUntil,
            nextRunAt: holdUntil,
        },
        (trx, opened) =>
            auditIn(deps.db, trx, input.tenantId, opened, VERB.requested, input.actor, {
                orgId: input.orgId,
                detail: { by: 'operator', account: 'none', reason: input.reason },
            }),
    )
    if (created) await announceHold(deps, input.tenantId, request, input.actor, input.orgId)
    return { request, created }
}

/** The input every later move takes. */
export interface PersonalDataMoveInput {
    tenantId: string
    requestId: string
    actor: PersonalDataActor
}

/**
 * An operator approves a person's own request: `requested` → `held` for `holdDays` days from now, committed with a
 * `-requested` event that is missing and `-approved`, naming the operator; then (only the approval whose move won) the
 * hold's notices and the `-held` event. A failure there throws, and the run announces the hold once the grace is over;
 * `-approved` still names who approved it (safeinsights/sssb#644). A request already `held` is returned
 * unchanged, announced or not (another approval came first, or this one's retry). PreconditionFailedError in any other
 * state.
 */
export async function approveRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { now?: Date | undefined },
): Promise<PersonalDataRequest> {
    const current = await eraseRequest(deps.db, input.tenantId, input.requestId)
    if (current.state === 'requested') {
        const holdUntil = holdEnd(inventoryOf(deps), input.now ?? new Date())
        const moved = await transitionPersonalDataRequest(
            deps.db,
            input.tenantId,
            input.requestId,
            { from: ['requested'], to: 'held', fields: { holdUntil, nextRunAt: holdUntil } },
            recordApproval(deps, input.tenantId, input.actor),
        )
        if (moved) {
            await announceHold(deps, input.tenantId, moved, input.actor)
            return moved
        }
    }
    const after = current.state === 'requested' ? await eraseRequest(deps.db, input.tenantId, input.requestId) : current
    if (after.state === 'held') return after
    throw new PreconditionFailedError(
        `SSSB personal data: the request is ${after.state}, so it cannot move from requested to held`,
    )
}

/** Who pauses: an operator, or a team admin acting as one of their teams (`orgId`, the admin's active org). */
export type PauseBy = { by: 'operator' } | { by: 'team-admin'; orgId: string }

/**
 * Pauses a request before it runs, with a reason code (`^[a-z0-9._-]{1,64}$`, such as `handover`; ForbiddenError
 * otherwise), and records `-paused`. A paused request waits for `resumeRequest` or `cancelRequest`. Nobody pauses an
 * erasure of themselves, an operator included: ForbiddenError when the actor is the person (`manageAll` passes an
 * operator's ability check, so the service refuses it here).
 *
 * - An operator pauses a `requested` or `held` one; PreconditionFailedError in any other state.
 * - A team admin pauses only a `held` one, and only as a team of the tenant (`orgId`) the person is an active member
 *   of, as the auth port lists its members: ForbiddenError otherwise. The ability rule checked the admin manages that
 *   org; this checks the person is in it, which the request row cannot say.
 */
export async function pauseRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { reason: string } & PauseBy,
): Promise<PersonalDataRequest> {
    if (!CODE.test(input.reason)) throw new ForbiddenError('a pause reason is a short code: a-z, 0-9, ".", "_", "-"')
    const current = await eraseRequest(deps.db, input.tenantId, input.requestId)
    if (current.subjectUserId !== null && current.subjectUserId === input.actor.userId) {
        throw new ForbiddenError('nobody may pause the erasure of themselves')
    }
    let from: readonly PersonalDataRequestState[] = ['requested', 'held']
    if (input.by === 'team-admin') {
        if (current.state !== 'held') throw new ForbiddenError('a team admin may pause only a held erasure')
        const org = (await tenantOrgs(deps.db, input.tenantId)).find((candidate) => candidate.id === input.orgId)
        if (!org) throw new ForbiddenError("the org is not one of the tenant's")
        const subject = current.subjectUserId
        const members = await deps.auth.listMembers(org.slug, { tenantId: input.tenantId })
        if (subject === null || !members.some((m) => m.status === 'active' && m.id === subject)) {
            throw new ForbiddenError('a team admin may pause only the erasure of a member of their team')
        }
        from = ['held']
    }
    return move(
        deps.db,
        input.tenantId,
        input.requestId,
        from,
        'paused',
        { pauseReason: input.reason },
        async (trx, moved) => {
            // The winner of a move writes a start's event that is missing: a request paused for good would otherwise
            // never get one.
            await recordMissingStartIn(deps.db, trx, input.tenantId, moved)
            await auditIn(deps.db, trx, input.tenantId, moved, VERB.paused, input.actor, {
                detail: { reason: input.reason },
            })
        },
    )
}

/**
 * Resumes a paused request where it was: `held`, keeping its `hold_until` (a hold that has run out meanwhile is due
 * from the resume, `input.now`, the wall clock by default: its next tick runs it), or `requested` when it was paused
 * before anyone approved it (it has no hold yet). Records `-resumed`. PreconditionFailedError when it is not `paused`.
 */
export async function resumeRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & { now?: Date | undefined },
): Promise<PersonalDataRequest> {
    const current = await eraseRequest(deps.db, input.tenantId, input.requestId)
    const to = current.holdUntil === null ? 'requested' : 'held'
    // Due at its hold's end, or from now if that has passed: a request paused past it is due from its resume, not
    // counted as waiting since its hold ended (the drain's `overdue`, safeinsights/sssb#485).
    const resumeAt = input.now ?? new Date()
    return move(
        deps.db,
        input.tenantId,
        input.requestId,
        ['paused'],
        to,
        {
            pauseReason: null,
            nextRunAt:
                current.holdUntil === null || Date.parse(current.holdUntil) >= resumeAt.getTime()
                    ? current.holdUntil
                    : resumeAt,
        },
        (trx, moved) => auditIn(deps.db, trx, input.tenantId, moved, VERB.resumed, input.actor, { detail: { to } }),
    )
}

/**
 * Cancels a request that has not started erasing (`requested`, `held`, `paused` or `blocked` → `cancelled`; a request is
 * `blocked` only before anything is erased) and records `-cancelled`. One that is `running` or `settling` cannot be
 * cancelled: PreconditionFailedError, as for any other state.
 *
 * Who may cancel is the caller's ability check alone (`cancel` on the `PersonalDataRequest`: the person only a request
 * they started, while it is `requested` or `held`; an operator any): this function does not look at the actor.
 */
export async function cancelRequest(
    deps: PersonalDataDeps,
    input: PersonalDataMoveInput & {
        /**
         * Cancels only if the request is still in one of these states: a route passes the state its `authorize` judged
         * (the person may cancel a request that is `requested` or `held`, not one an operator paused a moment later).
         * Absent, any state a request can be cancelled from.
         */
        from?: readonly PersonalDataRequestState[]
    },
): Promise<PersonalDataRequest> {
    const cancellable: readonly PersonalDataRequestState[] = ['requested', 'held', 'paused', 'blocked']
    return move(
        deps.db,
        input.tenantId,
        input.requestId,
        input.from ? cancellable.filter((state) => input.from?.includes(state)) : cancellable,
        'cancelled',
        { nextRunAt: null },
        async (trx, moved) => {
            // No run reaches a cancelled request, so its winner records a start's event that is missing.
            await recordMissingStartIn(deps.db, trx, input.tenantId, moved)
            await auditIn(deps.db, trx, input.tenantId, moved, VERB.cancelled, input.actor)
        },
    )
}

/** How a run ended. */
export type PersonalDataRunOutcome =
    /**
     * Nothing to do: no such request, not due, another run claimed it first (or since: this run's lease ran out and
     * its write missed; for an export, also a move an erasure made first), or a held erasure with no `-held` event
     * whose hold started within `PERSONAL_DATA_ANNOUNCE_GRACE_MS` (its start may still be announcing it; left due).
     */
    | {
          outcome: 'skipped'
          state: PersonalDataRequestState | null
          /**
           * `export.replay`: an export to make that waits for its tenant's erasure log to be replayed, in full and with
           * a second of the tick left for its build: nothing of the person read, no attempt spent, still due, and
           * `last_error` `export.replay` on its row. `export.deadline`: an export to make whose run started with less than
           * its `exportMinBudgetMs` left before its `exportDeadline`: not claimed, nothing written, still due. `erase.deadline`: an erasure whose run reached its `eraseDeadline`
           * between steps, released where it was, no attempt spent, due at once (or, released again straight after a
           * release with none of step 3's calls finished, its attempt kept and backed off), `last_error`
           * `erase.deadline`. `erase.replay`: an erasure the
           * backup held from before its first pass, whose own entry is in the erasure log (`replaysLoggedErasure`):
           * left to the replay after a backup restore to resume (./personal-data-replay.ts), nothing recorded or
           * erased, no attempt spent, due at once, `last_error` `erase.replay`. The tick counts each `deferred`.
           */
          reason?: 'export.replay' | 'export.deadline' | 'erase.deadline' | 'erase.replay'
      }
    /**
     * A held request whose hold was never announced (no `-held` event): its missing `-requested` recorded, announced
     * now, and its hold restarted from now, so it is always counted from a notice that went out. Nothing erased.
     */
    | { outcome: 'announced' }
    /**
     * The app's precheck said not yet: `blocked`, retried after a backoff. For an export: its copy was past the size
     * bound (`export.too-large`) or it ran out of attempts (`export.timeout`); not retried, and cancelled 7 days on
     * unless the person asks again (`requestExport`).
     */
    | { outcome: 'blocked'; reason: string }
    /**
     * The app's erase hook is not finished: the request stays where it was, resumed after a backoff. For an ended
     * export: its cleanup run deleted what it found, and it stays due until its copies are confirmed gone (`deleted`).
     */
    | { outcome: 'pending'; state: PersonalDataRequestState }
    /** The first pass is done: `settling`, the settle pass due in 15 minutes. */
    | { outcome: 'settling' }
    /**
     * The settle pass is done: `done`, the `personal-data.erased` event recorded. For an export: its copy is stored,
     * the export `done`, and the person told.
     */
    | { outcome: 'done' }
    /**
     * A step threw: the request stays where it was (an export, where the run had moved it: an end whose delete failed
     * stays ended), with the step's code in `last_error`, backed off. A blocked export whose delete failed keeps its
     * reason in `last_error` and its next run.
     */
    | { outcome: 'failed'; state: PersonalDataRequestState; code: string }
    /**
     * An export the run cancelled: `erasure` (an erasure of the person is running or settling), `no-account` (the auth
     * port no longer finds them), `no-storage` (the app stores no files any more) or `blocked` (blocked 7 days ago, and
     * nobody asked for it again).
     */
    | { outcome: 'cancelled'; reason: string }
    /**
     * A done export whose copy's time was up, or one beside an erasure of the person that is running or settling: the
     * copy deleted, the export `expired`.
     */
    | { outcome: 'expired' }
    /**
     * A cancelled or expired export's cleanup run found its copies gone after the settle window
     * (`PERSONAL_DATA_EXPORT_SETTLE_MS`): its key, its next run and its subject are cleared, and nothing runs for it
     * again. Before that, a cleanup run that deleted what it found answers `pending`, the export still due.
     */
    | { outcome: 'deleted' }

/** Whether a request is due at `now`: a held one once its hold is over, any other by its next run. */
function isDue(request: PersonalDataRequest, now: Date): boolean {
    if (request.state === 'held') return request.holdUntil !== null && Date.parse(request.holdUntil) <= now.getTime()
    if (request.state === 'running' || request.state === 'blocked' || request.state === 'settling') {
        return request.nextRunAt === null || Date.parse(request.nextRunAt) <= now.getTime()
    }
    return false
}

/** When a request that has failed `attempts` times runs again: the webhook deliveries' backoff (1m, 5m, 30m, 2h, 6h). */
const backoff = (now: Date, attempts: number): Date => new Date(now.getTime() + backoffDelayMs(attempts))

/**
 * How much longer than its backoff a run's claim (and an ended export's cleanup run) is put off: `deps.leaseExtraMs`,
 * else the deployment's server limit less 30 seconds (`SERVER_TIMEOUT_SECONDS`, safeinsights/sssb#951), so a run a route
 * starts after its response is held as long as the tick's are; none under a 30-second server.
 */
const leaseExtraMs = (deps: Pick<PersonalDataRunDeps, 'leaseExtraMs'>): number =>
    Math.max(0, deps.leaseExtraMs ?? deploymentServerTimeoutMs() - SERVER_TIMEOUT_DEFAULT_MS)

/**
 * Until when a run claims a request: the backoff of one more failure (a run cut off by the server's limit runs again
 * then), later by `leaseExtraMs` under a server whose limit is longer than 30 seconds (safeinsights/sssb#951).
 */
const claimLease = (now: Date, attempts: number, deps: Pick<PersonalDataRunDeps, 'leaseExtraMs'>): Date =>
    new Date(backoff(now, attempts).getTime() + leaseExtraMs(deps))

/**
 * Removes a finished export's copy from storage. Nothing to do when the deployment has no storage: it holds no copy.
 */
async function deleteCopy(storage: StoragePort | null | undefined, key: string): Promise<void> {
    if (!storage) return
    try {
        await storage.delete([key])
    } catch (error) {
        // `ports.storage: 'none'` (an absent port) stores nothing, so there is nothing to delete.
        if (error instanceof Error && error.name === 'AbsentPortError') return
        throw error
    }
}

// Where an export's copies are stored, how long a copy is kept, and the cleanup's settle window: in a module of their
// own, which a storage lifecycle rule's check reads (./personal-data-export-keys.ts, safeinsights/sssb#388).
export { PERSONAL_DATA_EXPORT_SETTLE_MS, PERSONAL_DATA_EXPORT_TTL_MS }

/** When an export moved to an end (`cancelled`, `expired`) first runs its cleanup: the first backoff, 1 minute. */
const cleanupAt = (now: Date, deps: Pick<PersonalDataRunDeps, 'leaseExtraMs'>): Date =>
    new Date(backoff(now, 1).getTime() + leaseExtraMs(deps))

/** Every object under an export's prefix. None when the deployment has no storage: it holds no copy. */
async function listCopies(
    storage: StoragePort | null | undefined,
    tenantId: string,
    requestId: string,
): Promise<string[]> {
    if (!storage) return []
    try {
        return await storage.list(exportPrefix(tenantId, requestId))
    } catch (error) {
        if (error instanceof Error && error.name === 'AbsentPortError') return []
        throw error
    }
}

/**
 * Removes every copy of an export: the object its row names, and every object under its prefix (a copy stored by a run
 * that was cut off before it could say so, or whose key a later run replaced). A missing object is no error; a
 * deployment with no storage holds no copy.
 */
async function deleteCopies(
    storage: StoragePort | null | undefined,
    tenantId: string,
    requestId: string,
    artifactKey: string | null,
): Promise<void> {
    if (!storage) return
    try {
        const keys = new Set(await listCopies(storage, tenantId, requestId))
        if (artifactKey !== null) keys.add(artifactKey)
        if (keys.size > 0) await storage.delete([...keys])
    } catch (error) {
        if (error instanceof Error && error.name === 'AbsentPortError') return
        throw error
    }
}

/** The export states an erasure ends: every open one (cancelled), and `done` (expired). */
const DROPPABLE_EXPORT_STATES: readonly PersonalDataRequestState[] = [...OPEN_PERSONAL_DATA_REQUEST_STATES, 'done']

/** How many times step 2 reads the person's exports again while one of them moved under it, or held a copy. */
const DROP_ROUNDS = 5

/**
 * Step 2: every export of the person, whatever its state, ended and its copies confirmed gone; the step THROWS while
 * any of them may still hold one, so the erasure is retried after its backoff and never reaches step 5 meanwhile.
 *
 * For each export that still names the person (an ended one keeps its subject until its own cleanup confirms its copies
 * gone): an open one is moved to `cancelled` and a done one to `expired` FIRST, guarded by the state it was read in, so
 * a run of it whose key write comes later misses and stores nothing, and a download is refused; each move records
 * `-export-cancelled` (`erasure`) or `-export-expired` as the erasure's own move, and leaves the export due for its
 * cleanup run (`cleanupAt`). Then the object its row names and everything under its prefix are deleted. Then each prefix
 * is listed again.
 *
 * A move that misses (a run moved the export meanwhile: made it done, say), or a prefix that is not empty (a put that
 * landed after the delete), reads them all again, at most `DROP_ROUNDS` times, then the step fails. Each move commits
 * with its event (safeinsights/sssb#683): a move whose event fails is not made, and that export's copies wait for the
 * step's retry. A delete or a move that fails fails the step once every export has been handled, but for the database
 * being unavailable, which stops it at once. A put that lands after the step passed is the export's cleanup run's to
 * delete (`runExportRequest`).
 */
async function dropExports(
    db: DbPort,
    tenantId: string,
    erasure: PersonalDataRequest,
    userId: string,
    deps: PersonalDataRunDeps,
    now: Date,
): Promise<void> {
    for (let round = 0; ; round += 1) {
        const found = await exportsOfPerson(db, tenantId, userId)
        let failure: unknown = null
        let again = false
        for (const each of found) {
            let key = each.artifactKey
            if (DROPPABLE_EXPORT_STATES.includes(each.state)) {
                const to = each.state === 'done' ? 'expired' : 'cancelled'
                let moved: PersonalDataRequest | null
                try {
                    // The move and its event commit together (safeinsights/sssb#683): one that fails leaves the export
                    // where it was, its copies too, for the step's retry.
                    moved = await transitionPersonalDataRequest(
                        db,
                        tenantId,
                        each.id,
                        {
                            from: each.state,
                            to,
                            fields: { nextRunAt: cleanupAt(now, deps), lastError: null },
                            completedAt: now,
                        },
                        (trx, ended) =>
                            auditIn(
                                db,
                                trx,
                                tenantId,
                                ended,
                                to === 'expired' ? EXPORT_VERB.expired : EXPORT_VERB.cancelled,
                                null,
                                {
                                    movedBy: erasure,
                                    ...(to === 'cancelled' && { detail: { reason: 'erasure' } }),
                                },
                            ),
                    )
                } catch (error) {
                    // The database, not this export (safeinsights/sssb#394): stop the step now, as before the move
                    // carried its event, rather than ask it again for every other export.
                    if (error instanceof DatabaseUnavailableError) throw error
                    failure ??= error
                    continue
                }
                if (!moved) {
                    again = true
                    continue
                }
                key = moved.artifactKey
            }
            try {
                await deleteCopies(deps.storage, tenantId, each.id, key)
            } catch (error) {
                failure ??= error
            }
        }
        if (failure !== null) throw failure
        for (const each of found) {
            if ((await listCopies(deps.storage, tenantId, each.id)).length > 0) again = true
        }
        if (!again) return
        if (round >= DROP_ROUNDS) {
            throw new Error(
                "SSSB personal data: the person's exports kept moving, or kept a copy, while the erasure dropped them",
            )
        }
    }
}

/** A step's error code, recorded in `last_error`: never the error's own message, which may name the person. */
const STEP_CODES = [
    'storage',
    'announce',
    'subject',
    'app-context',
    'precheck',
    'step-2.exports',
    'step-3.auth',
    'step-4.inventory',
    'step-4.hook',
    'step-5.framework',
    'step-6.account',
    'log',
    'finish',
] as const
type StepCode = (typeof STEP_CODES)[number]
/** The codes a run that failed leaves in `last_error`: a step's, or a release at the deadline that kept its attempt. */
const FAILURE_CODES: ReadonlySet<string> = new Set<string>([...STEP_CODES, 'erase.deadline.kept'])

/**
 * The person's addresses for a run: those the request holds, less any another account now holds (the provider finds a
 * different account by it: erasing it would touch someone else), plus (`present`) any the provider still has verified
 * for the person. A lookup that throws fails the run, to be retried: the port throws both when several accounts hold an
 * address and when the provider is unreachable, and dropping an address on a passing error would leave the rows it
 * names. The deadline is checked before each lookup.
 *
 * `logged` keeps a stored address for the rows whoever holds it now: one the log entry of a restored erasure holds the
 * hash of, on a pass whose rows predate that erasure (`keptLoggedAddresses`, safeinsights/sssb#101, A-2). A replay
 * takes none of the account's present addresses (`present` false): they are not the erased person's.
 *
 * Two lists: `emails`, every address the rows are erased by, and `revocable`, those step 3 revokes invitations to: only
 * an address the provider places with no other account (held by nobody, or by the person), and the account's present
 * ones. An address the log alone kept is for the rows only: an invitation to it now may be its new holder's. A replay
 * runs no step 3 (`present` false), so a logged address is not asked about there; elsewhere it is, for step 3, and one
 * whose lookup throws is kept for the rows and left out of step 3, rather than failing the run.
 */
async function runAddresses(
    auth: PersonalDataAuth,
    tenantSlug: string,
    userId: string,
    stored: readonly string[],
    options: { logged: (email: string) => boolean; present: boolean; account: boolean; beforeDeadline: () => void },
): Promise<{ emails: string[]; revocable: string[] }> {
    const { logged, present, account: held, beforeDeadline } = options
    const distinct = (list: readonly string[]) => [...new Set(list.map((email) => email.toLowerCase()))]
    const kept: string[] = []
    const theirs: string[] = []
    for (const email of stored) {
        const fromLog = logged(email)
        if (fromLog && !present) {
            kept.push(email)
            continue
        }
        beforeDeadline()
        let holder: Awaited<ReturnType<PersonalDataAuth['findAccount']>>
        try {
            holder = await auth.findAccount(tenantSlug, { email })
        } catch (error) {
            // Two accounts hold it: for a stand-in, someone does, so it is not this person's (`runPersonalDataRequest`
            // then blocks or fails the erasure, rather than fail the lookup on every run).
            if (!held && error instanceof AmbiguousAccountError) continue
            // Kept for the rows whoever holds it, so whose it is decides only step 3: not knowing, it is not revoked.
            if (!fromLog) throw error
            kept.push(email)
            continue
        }
        const placed = holder === null || holder.id === userId
        if (placed) theirs.push(email)
        if (placed || fromLog) kept.push(email)
    }
    if (!present) return { emails: distinct(kept), revocable: [] }
    // A stand-in for a person with no account (`requestErasureWithoutAccount`): nothing of the provider's to add.
    if (!held) return { emails: distinct(kept), revocable: distinct(theirs) }
    beforeDeadline()
    const account = await auth.findAccount(tenantSlug, { id: userId })
    const own = account?.emails ?? []
    return { emails: distinct([...kept, ...own]), revocable: distinct([...theirs, ...own]) }
}

/** Thrown when an erasure's run reaches `eraseDeadline` between steps: the run releases the request. */
class EraseDeadlinePassed extends Error {
    constructor() {
        super('SSSB personal data: the erasure reached its deadline')
        this.name = 'EraseDeadlinePassed'
    }
}

/** Thrown when a fenced write of a run misses: another run has claimed the request since. */
class ClaimLost extends Error {
    constructor() {
        super('SSSB personal data: another run claimed the request')
        this.name = 'ClaimLost'
    }
}

/** One invitation revocation of step 3: an address, in one team. */
interface Step3Pair {
    slug: string
    email: string
}

/**
 * A pair as `step3Done` holds it: the team's slug, a space, the address. Only ever computed from the pair, never read
 * back into one (the call is made from the pair itself), so a slug may hold a space; two pairs share a key only where
 * an address holds one too.
 */
const step3Key = ({ slug, email }: Step3Pair): string => `${slug} ${email}`

/** What an erasure released at its deadline says, as its `last_error` and its run's reason. */
const ERASE_DEADLINE = 'erase.deadline'
/**
 * A release at the deadline straight after another with none of step 3's calls finished, which keeps its attempt and
 * is backed off as a failure is (safeinsights/sssb#379): its own code, so a request that never fits in a tick can be
 * told from one that is getting through (`erase.deadline`, its attempt given back), and is reported when it is stuck.
 */
const ERASE_DEADLINE_KEPT = 'erase.deadline.kept'
/**
 * What an erasure without an account is blocked with, before it erases anything, once someone holds any address it was
 * opened by (`requestErasureWithoutAccount`): never a failure code, so a blocked one is not reported as stuck.
 */
const ACCOUNT_EXISTS = 'account-exists'
/** A precheck's "not yet" whose reason is not a code, or is one of the run's own failure codes. */
const PRECHECK_NOT_YET = 'precheck.not-yet'

/** What an erasure left for the replay after a backup restore says, as its `last_error` and its run's reason. */
const ERASE_REPLAY = 'erase.replay'

/**
 * What a first pass records of the account after `deleteAccount` answered `answer`. `before`: null for the erasure's
 * first call, whose answer stands as it is; for a later one, what the row holds just before it (`unknown` where it held
 * `kept`: the run writes that first, since the call may delete the account). Then only an answer that says more:
 * `deleted` replaces anything (the account went on this call); `kept` replaces `unknown`; and `absent` replaces
 * nothing, since an earlier call that failed or was cut off (`unknown`) may have deleted the account.
 */
function accountOutcomeAfter(before: ErasureAccountOutcome | null, answer: AccountDeletion): ErasureAccountOutcome {
    if (before === null || answer === 'deleted') return answer
    if (before === 'unknown' && answer === 'kept') return answer
    return before
}

/**
 * Runs a request once, if it is due at `now`. An EXPORT is `runExportRequest`'s (below); the rest of this says what it
 * does with an ERASE request.
 *
 * Runs an erase request once, if it is due at `now`: a `held` one whose hold is over, or a `running`, `blocked` or
 * `settling` one whose next run has come. It claims the request first (its next run moved to a lease, and its attempts
 * counted up, as an export's claim counts them: a run the server cuts off never returns to count its failure), so a
 * request two callers run at once runs once. A run that ends otherwise than in a failure (`blocked`, `pending` and
 * `failed` are failures) gives the attempt back.
 *
 * THE RUN IS THE ONE REPAIRER of a start whose events or notices failed (a request function never repairs), and only
 * once it has claimed the request. Its writes to the request are fenced on that claim, so of two runs (one whose lease
 * ran out mid-repair, and one that claimed the request since) only the later restarts the hold and records `-held`; the
 * earlier may already have sent its notices (a recipient told twice) or recorded the missing `-requested`, which
 * `recordMissingStart` checks for first:
 *
 * - A `held` request with no `-held` event is not run: its hold was never announced. Within
 *   `PERSONAL_DATA_ANNOUNCE_GRACE_MS` of the hold's start, the call that started it may still be announcing it, so it is
 *   released, due again (`skipped`). After it, its missing `-requested` is recorded (as whoever started it), the hold is
 *   announced (the notices), restarted for `holdDays` from now, and marked `-held` (`announced`).
 * - Any other request it runs gets a missing `-requested` recorded first: a `held` one (it has its `-held`) at once, a
 *   `running`, `blocked` or `settling` one once `PERSONAL_DATA_ANNOUNCE_GRACE_MS` after it opened.
 *
 * The steps, each idempotent:
 *
 * 1. the app's `precheck`, only on a run that starts from `held` or `blocked`, before anything is erased: not ok →
 *    `blocked`, `last_error` its reason, attempts + 1, backed off; ok → `running`. A run that starts from `running`
 *    (one that failed or was cut off after the precheck) or `settling` skips it: an erasure that has started is
 *    finished, so a request is never `blocked` (and cancellable) once step 2 has run;
 * 2. the person's exports dropped (`dropExports`): open ones cancelled, a done one expired, and the copies of every
 *    export that still names them deleted; the step throws until their prefixes list empty, so an erasure never
 *    reaches step 5 while a copy of the person's data is stored;
 * 3. the person removed from the tenant's orgs they belong to (`auth.memberOrgs`, then `auth.removeFromOrgs`), and every
 *    invitation to each of their addresses revoked in every one of the tenant's orgs (`auth.revokeInvites`, an address
 *    and an org per call, `MEMBER_LISTS_AT_ONCE` at once), the orgs read from the tenant's own `organizations` rows;
 *    not to an address only the log entry kept (below), which may be someone else's now. Each call's end is kept on
 *    the row (`step3Done`, fenced on the claim), so a later run of the same pass asks only what is left; cleared when
 *    the request moves to `settling` and to `done`. So the settle pass asks every one again, unless it fails after
 *    step 3 and is retried: the retry skips those the settle pass finished. Until it is cleared, it keeps an address a
 *    later run of the first pass dropped from `subjectEmails`;
 * 4. the inventory's tables (`eraseInventoryTables`), then the app's `erase` hook (`pending` → resumed after a
 *    backoff, the request unchanged);
 * 5. the framework's tables (`erasePersonRows`);
 * 6. the provider's account (`auth.deleteAccount`), on the first pass only, and last.
 *
 * The first pass then writes the person's entry to the erasure log (`deps.erasureLog`, ./erasure-log.ts; step code
 * `log`) and ends `settling`, its settle pass due 15 minutes later, which runs steps 2 to 5 again (an export or a write
 * from a request authenticated just before the erasure), checks the stored entry is this key's (it never replaces
 * one), and ends `done`, with the `personal-data.erased` event. A run that replays a logged erasure after a backup
 * restore (`replaysLoggedErasure`) skips the provider's half, steps 3 and 6 and the account's present addresses, and on
 * its first pass keeps every stored address its entry holds the hash of (`keptLoggedAddresses`). An erasure of a person
 * the provider does not hold (a `no-account-` stand-in, `requestErasureWithoutAccount`) asks the provider nothing about
 * its id (no team removal in step 3, no step 6: `absent`) and still revokes its addresses' invitations; where someone
 * holds one of its addresses, it is blocked (`account-exists`) before step 2, or its run fails (`subject`) after, but
 * for a request the replay resumed, which is not asked (the erasure it replays passed it on its first pass, after the
 * backup it was restored from). A
 * request the backup
 * held from before its first pass, whose own entry is stored and which the replay has not resumed yet, is not run at
 * all: released untouched for the replay to resume, the attempt given back, due at once, `last_error` `erase.replay`
 * (`skipped`, reason `erase.replay`), before anything is recorded or repaired. A step that
 * throws leaves the request where it was, the attempt counted, `last_error` the step's code (`step-3.auth`, never the
 * error's message), and its next run backed off (or, for a held request whose hold this run restarted, due at the hold's
 * end). With `eraseDeadline` given, the run checks it before the repair of an unannounced hold, before and between the
 * lookups of the person's addresses, before each of steps 2 to 6 and between step 3's provider calls: past it, it
 * releases the request where it is, due at once, the attempt given back, `last_error` `erase.deadline` (`skipped`,
 * reason `erase.deadline`); a release straight after a release that finished none of step 3's calls keeps the attempt
 * and backs off as a failure does.
 * Before the steps, the codes are `storage` (the run-time guard on `deps.storage`), `announce` (repairing the start)
 * and `subject` (reading the log entry, the person and their addresses). The person's addresses are those the request holds, less any
 * another account now holds, plus any the provider still has verified for them; the request is updated to that list
 * first, since the erasers refuse an address it does not hold.
 */
export async function runPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    requestId: string,
    deps: PersonalDataRunDeps,
    now: Date = new Date(),
): Promise<PersonalDataRunOutcome> {
    const inventory = inventoryOf(deps)
    const found = await getPersonalDataRequest(db, tenantId, requestId)
    if (found?.kind === 'export') return runExportRequest(db, tenantId, found, deps, now)
    if (!found || found.kind !== 'erase' || !isDue(found, now))
        return { outcome: 'skipped', state: found?.state ?? null }
    // Claimed until the backoff of one more failure: a run cut off (the server's limit) runs again then. Claimed in its
    // own state: a held one moves on only once its precheck passes, so a pause or a cancel meanwhile wins. The claim
    // counts the attempt, as an export's does: a run cut off never returns to count its failure, and must still back
    // off further each time and show on the row. A run that ends otherwise than in a failure gives it back (`spared`).
    const lease = claimLease(now, found.attempts + 1, deps)
    const claimed = await claimPersonalDataRequest(db, tenantId, requestId, {
        state: found.state,
        now,
        leaseUntil: lease,
        countAttempt: true,
    })
    if (!claimed) return { outcome: 'skipped', state: found.state }
    let request: PersonalDataRequest = claimed
    const settle = request.state === 'settling'
    const prechecked = request.state === 'held' || request.state === 'blocked'
    // Moves the request within its own state (or on), guarded by the state it is in and fenced on this run's claim: once
    // the lease has run out and another run has claimed the request, this one's writes all miss, so two runs never both
    // restart a hold or move it on.
    let fence: Date | null = lease
    // The hold's end as this run last wrote it: a restarted hold is not due again before it ends.
    let heldUntil = request.holdUntil
    const update = async (to: PersonalDataRequestState, fields: PersonalDataRequestFields) => {
        const moved = await transitionPersonalDataRequest(db, tenantId, requestId, {
            from: request.state,
            to,
            fields,
            ifNextRunAt: fence,
        })
        if (moved) {
            fence = moved.nextRunAt === null ? null : new Date(moved.nextRunAt)
            heldUntil = moved.holdUntil
        }
        return moved
    }
    // A failure keeps the attempt the claim counted; any other end gives it back.
    const failure = { attempts: claimed.attempts, nextRunAt: backoff(now, claimed.attempts) }
    const spared = { attempts: Math.max(0, claimed.attempts - 1) }
    const deadline = deps.eraseDeadline
    /** Whether `margin` ms are left before `eraseDeadline`: for work the run may leave to a later run (the stuck report). */
    const timeLeft = (margin = 0): boolean => deadline === undefined || Date.now() + margin < deadline
    /** Throws `EraseDeadlinePassed` once `eraseDeadline` has passed: checked before steps 2 to 6, and within step 3. */
    const beforeDeadline = (): void => {
        if (deadline !== undefined && Date.now() >= deadline) throw new EraseDeadlinePassed()
    }
    // Step 3's progress in this pass (`step3Done` on the row): what earlier runs of the pass finished, and this one's.
    const step3Done = new Set(claimed.step3Done ?? [])
    let step3Unsaved = 0
    let step3Saving: Promise<void> = Promise.resolve()
    /** Writes step 3's progress, one write at a time; a write that misses (the claim lost) stops the run. */
    const saveStep3 = (): Promise<void> => {
        step3Saving = step3Saving.then(async () => {
            if (step3Unsaved === 0) return
            const count = step3Unsaved
            const saved = await update(request.state, { step3Done: [...step3Done] })
            if (!saved) throw new ClaimLost()
            step3Unsaved -= count
            request = saved
        })
        return step3Saving
    }
    /** Step 3's progress not yet on the row, for a write that ends the run where it is. */
    const unsavedStep3 = (): PersonalDataRequestFields => (step3Unsaved > 0 ? { step3Done: [...step3Done] } : {})
    let step: StepCode = 'storage'
    try {
        if (deadline !== undefined && Number.isNaN(deadline)) {
            throw new Error('SSSB personal data: eraseDeadline must be an instant (got NaN)')
        }
        // Checked at run time too: a caller outside the type checker that leaves `storage` out must not have the app's
        // hooks told there is no storage, and leave the person's files behind.
        if (deps.storage === undefined) throw new Error('SSSB personal data: `storage` is required (null: none)')
        if (deps.erasureLog === undefined) {
            throw new Error('SSSB personal data: `erasureLog` is required (null: no log)')
        }
        // An erasure that holds `ERASURE_STUCK_ATTEMPTS` attempts and whose last run failed (a step's code, or a release
        // at the deadline that kept its attempt) is told to the tenant's operators, once, at the start of the run after,
        // while the tick has time for it (safeinsights/sssb#379): a failing run is often late in its window, past the
        // deadline, or failing for the identity provider the notice's recipients are listed from. A precheck's "not yet"
        // and a release that gave its attempt back never hold a failure's code. It is still retried.
        const before = claimed.attempts - 1
        const lastFailure = claimed.lastError
        if (lastFailure !== null && FAILURE_CODES.has(lastFailure) && before >= ERASURE_STUCK_ATTEMPTS) {
            if (timeLeft(STUCK_REPORT_MIN_MS)) {
                await reportStuckErasure(db, deps, tenantId, request, { code: lastFailure, attempts: before })
            } else warnStuckWithoutTime(request.id, { code: lastFailure, attempts: before })
        }
        step = 'subject'
        // A replay after a backup restore of an erasure that finished once (./personal-data-replay.ts): the provider was
        // not restored, so its half (step 3, step 6, the present addresses) was done then and is not done again.
        const replay = await replaysLoggedErasure(db, tenantId, request, deps.erasureLog, settle)
        if (replay?.found === 'restored') {
            // Restored from before its first pass, its own entry stored: the replay resumes it (the addresses the entry
            // matched, the same-person check, its `-replayed` event), and it runs as the replay's from then on. Until
            // then it waits, untouched, as an export waits for its tenant's log.
            // The wait spends no attempt and leaves it due at once, so its start is kept apart (`replay_waiting_since`,
            // 0030): set by the first run that leaves it to the replay, kept by every later one, and once the wait is
            // `ERASURE_STUCK_AFTER_MS` long the operators are told, while the tick has time (safeinsights/sssb#379).
            const waitingSince =
                claimed.lastError === ERASE_REPLAY && claimed.replayWaitingSince !== null
                    ? new Date(claimed.replayWaitingSince)
                    : now
            const released = await update(request.state, {
                ...spared,
                nextRunAt: now,
                lastError: ERASE_REPLAY,
                replayWaitingSince: waitingSince,
            })
            if (released && now.getTime() - waitingSince.getTime() >= ERASURE_STUCK_AFTER_MS) {
                const stuck = { code: ERASE_REPLAY, attempts: released.attempts }
                if (timeLeft(STUCK_REPORT_MIN_MS)) await reportStuckErasure(db, deps, tenantId, released, stuck)
                else warnStuckWithoutTime(released.id, stuck)
            }
            return released
                ? { outcome: 'skipped', state: request.state, reason: ERASE_REPLAY }
                : { outcome: 'skipped', state: request.state }
        }
        step = 'announce'
        if (request.state === 'held' && !(await recorded(db, tenantId, requestId, VERB.held))) {
            if (inGrace(holdStart(request, inventory), now)) {
                // The call that started the hold may still be announcing it: released, due again at its end.
                await update('held', { ...spared, nextRunAt: request.holdUntil ?? now })
                return { outcome: 'skipped', state: request.state }
            }
            beforeDeadline()
            await recordMissingStart(db, tenantId, request)
            const holdUntil = holdEnd(inventory, now)
            // Whoever started the request is not told, as the one who makes a move never is.
            await notifyHold(db, deps, tenantId, request, holdUntil, request.requestedBy)
            // Restarted before it is marked: a `-held` whose restart then failed would let the next run erase on a hold
            // counted from before the notices.
            const restarted = await update('held', { ...spared, holdUntil, nextRunAt: holdUntil, lastError: null })
            if (!restarted) return { outcome: 'skipped', state: request.state }
            await audit(db, tenantId, restarted, VERB.held, null)
            return { outcome: 'announced' }
        }
        // A missing `-requested` (`recordMissingStartIn`): a held one has its `-held`, so nothing of its start is still in
        // flight; any other, once the grace after it opened is over.
        if (request.state === 'held' || !inGrace(Date.parse(request.createdAt), now)) {
            await recordMissingStart(db, tenantId, request)
        }

        beforeDeadline()
        step = 'subject'

        const tenantSlug = await tenantSlugForId(db, tenantId)
        const { subjectUserId: userId, pseudonym, unlinked } = request
        if (!tenantSlug || userId === null || pseudonym === null || unlinked === null) {
            throw new Error('SSSB personal data: the request has no subject or no replacements')
        }
        const stored = request.subjectEmails ?? []
        // Marked with how it was found, so its retries and its settle pass (which find the entry its own first pass
        // wrote, and cannot tell) take it alike.
        if (replay?.fresh)
            await audit(db, tenantId, request, VERB.replayed, null, {
                detail: { from: request.state, logged: requestId, found: replay.found },
            })
        const replayed = replay !== null
        // A person the provider does not hold, under a stand-in id (`requestErasureWithoutAccount`): the provider is
        // asked about their addresses only, never about the id.
        const noAccount = isNoAccountSubject(userId)
        const { emails, revocable } = await runAddresses(deps.auth, tenantSlug, userId, stored, {
            logged: await keptLoggedAddresses(db, tenantId, request, replay, deps.erasureLog, settle),
            present: !replayed,
            account: !noAccount,
            beforeDeadline,
        })
        if (noAccount && !settle && replay?.found !== 'marked') {
            // An address it was opened by that someone now holds (an invitee who signed up during the hold, an account the
            // lookup did not place in the tenant, two accounts at once) is not this person's: erasing the rest and calling
            // it done would tell the operator the person is gone. Before anything is erased (a run from held or blocked)
            // it is blocked, its addresses kept, for an operator to cancel and erase the person by their account; once it
            // has started erasing, the step fails, backs off, and in time is reported stuck. The settle pass, after the
            // first pass erased them all, narrows and finishes as any run does. A request the replay after a backup
            // restore resumed (`marked`; one it reopens or revives never has a `no-account-` subject) is not asked: the
            // erasure it was restored from got past this check before it erased and logged anything, so its addresses
            // were nobody else's then, and the rows it erases again were restored from before that (or written since
            // the restore, which a replay erases with them, `keptLoggedAddresses`); a replayed request cannot be
            // cancelled, so failing it here would leave the restored rows for good. A first pass retried after it wrote
            // its own entry (`log`) is asked as any run: its rows may be the new holder's.
            const orgSlugs = (await tenantOrgs(db, tenantId)).map((org) => org.slug)
            const members = await memberAddresses(deps.auth, tenantId, orgSlugs, emails, beforeDeadline)
            if (emails.filter((email) => !members.has(email)).length < stored.length) {
                if (!prechecked) {
                    throw new Error('SSSB personal data: an address of this erasure without an account is held now')
                }
                const blocked = await update('blocked', { ...failure, lastError: ACCOUNT_EXISTS })
                return blocked
                    ? { outcome: 'blocked', reason: ACCOUNT_EXISTS }
                    : { outcome: 'skipped', state: request.state }
            }
        }
        if (emails.length !== stored.length || emails.some((email, i) => email !== stored[i])) {
            const narrowed = await update(request.state, { subjectEmails: emails })
            if (!narrowed) return { outcome: 'skipped', state: request.state }
            request = narrowed
        }
        const input = { userId, emails, pseudonym, unlinked }
        const subject: PersonalDataSubject = { tenantId, tenantSlug, requestId, ...input }
        // The app's own services, from its server-only seam, loaded only for an app with a hook to hand them to. A seam
        // that fails to load fails the step: a hook would otherwise run without what it erases through.
        step = 'app-context'
        const app = inventory.precheck || inventory.erase ? await appContextOf(deps) : undefined
        const context: PersonalDataHookContext = {
            subject,
            db,
            storage: deps.storage,
            ...(app === undefined ? {} : { app }),
            now,
            pass: settle ? 'settle' : 'first',
        }

        if (prechecked) {
            step = 'precheck'
            const verdict = inventory.precheck ? await inventory.precheck(context) : { ok: true as const }
            if (!verdict.ok) {
                // Never one of the run's failure codes, which the stuck report reads as a failure (safeinsights/sssb#379).
                const reason =
                    CODE.test(verdict.reason) && !FAILURE_CODES.has(verdict.reason) ? verdict.reason : PRECHECK_NOT_YET
                const blocked = await update('blocked', { ...failure, lastError: reason })
                return blocked ? { outcome: 'blocked', reason } : { outcome: 'skipped', state: request.state }
            }
            const running = await update('running', { nextRunAt: lease })
            if (!running) return { outcome: 'skipped', state: request.state }
            request = running
        }

        beforeDeadline()
        step = 'step-2.exports'
        await dropExports(db, tenantId, request, userId, deps, now)

        beforeDeadline()
        step = 'step-3.auth'
        const orgSlugs = (await tenantOrgs(db, tenantId)).map((org) => org.slug)
        if (!replayed) {
            // Off the tenant's teams the person is in, asked of the provider once (not a membership list per team of
            // the tenant), then those few teams' bindings checked by the configured port (safeinsights/sssb#839); then
            // every invitation to each address the provider places with them (`revocable`: not one the log alone
            // kept), a call per address and team (each call lists one team's invitations, so a tenant of many teams
            // cannot carry a call far past the deadline), a few at once; the deadline checked before each call, none
            // cut short. Each call reads its team's row and checks the binding against the id Clerk's adapter remembers
            // for 10 s, then the adapter looks the team's id up afresh by its slug: as many fresh lookups as when one
            // call took every team.
            const theirs = noAccount ? [] : await deps.auth.memberOrgs(tenantSlug, userId, orgSlugs)
            beforeDeadline()
            if (theirs.length > 0) {
                await deps.auth.removeFromOrgs(tenantSlug, userId, theirs)
                beforeDeadline()
            }
            // Only those this pass has not finished yet (`step3Done`): a run released at its deadline, or failing,
            // goes on where it stopped. Each call's end is kept on the row, a few at a time and at the step's end,
            // fenced on the claim; what is not kept yet goes with the release or the failure's write.
            const pairs = revocable
                .flatMap((email): Step3Pair[] => orgSlugs.map((slug) => ({ slug, email })))
                .filter((pair) => !step3Done.has(step3Key(pair)))
            await mapBounded(
                pairs,
                MEMBER_LISTS_AT_ONCE,
                async (pair) => {
                    await deps.auth.revokeInvites(pair.email, [pair.slug], tenantSlug)
                    step3Done.add(step3Key(pair))
                    step3Unsaved += 1
                    if (step3Unsaved >= MEMBER_LISTS_AT_ONCE) await saveStep3()
                },
                beforeDeadline,
            )
            await saveStep3()
        }

        beforeDeadline()
        step = 'step-4.inventory'
        await eraseInventoryTables(db, tenantId, input, inventory)
        step = 'step-4.hook'
        if (inventory.erase && (await inventory.erase(context)) === 'pending') {
            const waiting = await update(request.state, { ...failure, lastError: 'step-4.pending' })
            return waiting ? { outcome: 'pending', state: waiting.state } : { outcome: 'skipped', state: request.state }
        }

        beforeDeadline()
        step = 'step-5.framework'
        await erasePersonRows(db, tenantId, input)

        if (!settle) {
            beforeDeadline()
            step = 'step-6.account'
            if (!replayed && noAccount) {
                // No account to delete, and none asked about: recorded as the provider would answer for one it lacks.
                if (request.accountOutcome !== 'absent') {
                    const marked = await update(request.state, { accountOutcome: 'absent' })
                    if (!marked) return { outcome: 'skipped', state: request.state }
                    request = marked
                }
            } else if (!replayed) {
                // Kept for the settle pass's `-erased` event, never stated wrongly: `unknown` before a call that may
                // delete the account (one that fails or is cut off may still have), so before every call while nothing
                // or `kept` is stored, then the answer, as far as it says more than what is stored
                // (`accountOutcomeAfter`). After `deleted` or `absent`, no call can delete it.
                const first = request.accountOutcome === null
                if (first || request.accountOutcome === 'kept') {
                    const marked = await update(request.state, { accountOutcome: 'unknown' })
                    if (!marked) return { outcome: 'skipped', state: request.state }
                    request = marked
                }
                const answer = await deps.auth.deleteAccount(tenantSlug, userId, orgSlugs)
                const outcome = accountOutcomeAfter(first ? null : request.accountOutcome, answer)
                if (outcome !== request.accountOutcome) {
                    const marked = await update(request.state, { accountOutcome: outcome })
                    if (!marked) return { outcome: 'skipped', state: request.state }
                    request = marked
                }
            }
            // The log entry the replay acts on after a backup restore, written once the person's rows are erased and
            // before the request moves on: a restore in the 15 minutes before the settle pass must find it. Never earlier,
            // when an erasure may still be cancelled: an entry for one that never ran would have the replay erase someone
            // who was never erased. After step 6, not between it and step 5 (safeinsights/sssb#101, C-L1): a first pass
            // retried after its entry was written is taken for the replay of a logged erasure (`replaysLoggedErasure`,
            // `log`), which skips the provider's half, so an entry written before step 6 would leave a step 6 that then
            // failed never run again. A write that fails leaves the request where it is, to be retried.
            step = 'log'
            if (deps.erasureLog) {
                await writeErasureLogEntry(deps.erasureLog, { tenantId, requestId, userId, emails, pseudonym, now })
            }
            step = 'finish'
            const settling = await update('settling', {
                ...spared,
                lastError: null,
                nextRunAt: new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS),
                step3Done: null,
            })
            return settling ? { outcome: 'settling' } : { outcome: 'skipped', state: request.state }
        }

        // Again before `done`, which keeps the entry the first pass wrote (`writeErasureLogEntry` never replaces one): this
        // finishes a request whose first pass ran before the log existed, and checks the stored entry is this key's.
        step = 'log'
        if (deps.erasureLog) {
            await writeErasureLogEntry(deps.erasureLog, { tenantId, requestId, userId, emails, pseudonym, now })
        }

        step = 'finish'
        // Recorded before the move: a move that then fails runs the settle pass again and records it twice, which is
        // better than a done erasure with no event. Recorded as the request still names its subject (`auditActor`).
        // With what became of the account on the first pass (`deleted`, `kept`, `absent`, or `unknown`), where this
        // request's own first pass reached it: not on a replay of a request restored from before then.
        await audit(db, tenantId, request, VERB.erased, null, {
            ...(request.accountOutcome !== null && { detail: { account: request.accountOutcome } }),
        })
        const done = await update('done', { ...spared, lastError: null, nextRunAt: null, step3Done: null })
        return done ? { outcome: 'done' } : { outcome: 'skipped', state: request.state }
    } catch (error) {
        // Another run claimed the request since: its writes are that run's now.
        if (error instanceof ClaimLost) return { outcome: 'skipped', state: request.state }
        if (error instanceof EraseDeadlinePassed) {
            // Released where it is, due at once for a later tick, the attempt given back: running out of the tick once
            // is not the request's failure. Every step is idempotent, and step 3 keeps its progress, so the next run
            // goes on where this one stopped. A run released again straight after a release (its `last_error` still
            // `erase.deadline`) that finished none of step 3's calls keeps its attempt and backs off as a failure does:
            // a request that never fits in a tick shows, and stops taking every tick's erase window. One that finished
            // some is getting through step 3, and is due at once again.
            const again =
                (claimed.lastError === ERASE_DEADLINE || claimed.lastError === ERASE_DEADLINE_KEPT) &&
                step3Done.size === (claimed.step3Done?.length ?? 0)
            try {
                const released = await update(
                    request.state,
                    again
                        ? { ...failure, lastError: ERASE_DEADLINE_KEPT, ...unsavedStep3() }
                        : { ...spared, nextRunAt: now, lastError: ERASE_DEADLINE, ...unsavedStep3() },
                )
                return released
                    ? { outcome: 'skipped', state: request.state, reason: ERASE_DEADLINE }
                    : { outcome: 'skipped', state: request.state }
            } catch {
                // The claim put the next run at its backoff, the attempt counted: the request runs again then.
                return { outcome: 'failed', state: request.state, code: ERASE_DEADLINE }
            }
        }
        if (error instanceof DatabaseUnavailableError && error.reason !== 'timed-out') {
            // The database, not the request (safeinsights/sssb#394): released where it is, its attempt given back and due
            // at once (a held one at its hold's end), then thrown, so the tick stops and answers 503 rather than count it
            // failed. Every step is idempotent, and step 3 keeps its progress. A release the database refuses too leaves
            // the claim's lease. A statement that ran past its limit (`timed-out`) may be the request's own (a heavy
            // erase): it is recorded as the step's failure below, its attempt kept and backed off, so one that recurs
            // shows on the row and reaches the operators (safeinsights/sssb#379), and is thrown after.
            const holdEndsLater =
                request.state === 'held' && heldUntil !== null && Date.parse(heldUntil) > now.getTime()
            try {
                await update(request.state, {
                    ...spared,
                    nextRunAt: holdEndsLater && heldUntil !== null ? new Date(heldUntil) : now,
                    ...unsavedStep3(),
                })
            } catch {
                // The claim put the next run at its backoff, the attempt counted: the request runs again then.
            }
            throw error
        }
        try {
            // A held request is never due before its hold ends, so it is not listed every tick until then.
            const holdEndsLater =
                request.state === 'held' && heldUntil !== null && Date.parse(heldUntil) > failure.nextRunAt.getTime()
            await update(request.state, {
                ...failure,
                ...(holdEndsLater && heldUntil !== null && { nextRunAt: new Date(heldUntil) }),
                lastError: step,
                ...unsavedStep3(),
            })
        } catch {
            // The claim already put the next run at the backoff: the request runs again then.
        }
        // A statement past its limit, recorded as the step's failure: still the database's answer, so the tick stops.
        if (error instanceof DatabaseUnavailableError) throw error
        return { outcome: 'failed', state: request.state, code: step }
    }
}

// ── Exports: a copy of a person's data ─────────────────────────────────────────────────────────────────────────────

/** The largest copy the run makes unless told otherwise: 25 MiB of zip. */
export const PERSONAL_DATA_EXPORT_MAX_BYTES = 25 * 1024 * 1024

/** How long a download link `downloadExport` answers stays valid: 5 minutes. */
export const PERSONAL_DATA_EXPORT_URL_SECONDS = 300

/**
 * A copy of a person's data cannot be made here: the app declared storage `none` (`params.ports.storage`), so there is
 * nowhere to keep one. `requestExport` throws it, before anything is written. A route answers it as the feature being
 * unavailable (501 or 503, its own body), never as the person's fault.
 */
export class PersonalDataExportUnavailableError extends Error {
    constructor(message = "a copy of a person's data cannot be made here: the app stores no files (storage `none`)") {
        super(message)
        this.name = 'PersonalDataExportUnavailableError'
    }
}

/** The key one run stores its copy at: under the export's prefix, its own. */
const exportKey = (tenantId: string, requestId: string): string =>
    `${exportPrefix(tenantId, requestId)}${randomUUID()}.zip`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The input of {@link requestExport}: the shape of {@link RequestErasureInput}. */
export interface RequestExportInput {
    tenantId: string
    /** The acting session's active org, one of the tenant's: the org every event of the export is recorded in. */
    orgId: string
    actor: PersonalDataActor
    /**
     * `self`: the person asks for a copy of their own data (the actor must be the subject), under the app's
     * `selfExport`; `operator`: an operator (`manageAll`) asks for one for the person, whatever `selfExport` says. The
     * copy is the person's either way: only they can download it (`downloadExport`).
     */
    by: 'self' | 'operator'
    subjectUserId: string
    /** The request's time: the export is due from it. Now unless a test passes its own. */
    now?: Date | undefined
}

/**
 * Asks for a copy of a person's data, or converges on the export already open (`created: false`, unchanged), and
 * records `personal-data.export-requested` for the one it opens. The export opens `requested` and due at once
 * (`next_run_at = now`): the scheduled tick's run makes the copy (`runPersonalDataRequest`), or a route after its
 * response, never this call. An export has no replacements (`pseudonym`, `unlinked` NULL).
 *
 * - ForbiddenError: a `self` request for someone else, or under `selfExport: false`; an `orgId` that is not one of the
 *   tenant's.
 * - PersonalDataExportUnavailableError: the app stores no files (`storage: null`).
 * - NotFoundError: no such tenant, or the auth port does not find the person in it.
 * - PreconditionFailedError: an erasure of the person is open. A copy made while they are being erased would outlive
 *   the erasure; the run checks again for one running or settling (`ERASING_STATES`: one only held leaves the person
 *   the copy they asked for before it) before it reads anything, once the copy is stored, and once the export is done.
 *   Also a `blocked` export that ended (cancelled by its run, or by an erasure) before this call could ask for it again.
 *
 * Converging on an export `blocked` (its copy was past the size bound, `export.too-large`, or it ran out of attempts,
 * `export.timeout`) asks for it again: back to `requested`, due now, its attempts reset, its addresses those the
 * auth port finds for the person now, and the `-requested` event recorded again; for a bound raised since, an app
 * whose data shrank, or a slow moment that passed.
 */
export async function requestExport(
    deps: PersonalDataDeps,
    input: RequestExportInput,
): Promise<{ request: PersonalDataRequest; created: boolean }> {
    const inventory = inventoryOf(deps)
    const self = input.by === 'self'
    if (self && input.actor.userId !== input.subjectUserId) {
        throw new ForbiddenError('a person may ask only for a copy of their own data')
    }
    if (self && !inventory.policy.selfExport) {
        throw new ForbiddenError('this app does not let a person ask for a copy of their data')
    }
    // Checked at run time too, as the run does: a caller outside the type checker that leaves `storage` out must not be
    // told the app stores no files.
    if (deps.storage === undefined) throw new Error('SSSB personal data: `storage` is required (null: none)')
    if (deps.storage === null) throw new PersonalDataExportUnavailableError()
    const now = input.now ?? new Date()
    const tenantSlug = await tenantSlugForId(deps.db, input.tenantId)
    if (!tenantSlug) throw new NotFoundError('no such tenant')
    if (!(await tenantOrgs(deps.db, input.tenantId)).some((org) => org.id === input.orgId)) {
        throw new ForbiddenError("the org is not one of the tenant's")
    }
    const account = await deps.auth.findAccount(tenantSlug, { id: input.subjectUserId })
    if (!account) throw new NotFoundError('no such person in this tenant')
    if (await openRequestOf(deps.db, input.tenantId, 'erase', account.id)) {
        throw new PreconditionFailedError(
            'SSSB personal data: an erasure of the person is open, so no copy of their data can be made',
        )
    }
    // Recorded in the transaction that makes the request due, whichever it is, so the run never finds it without its event.
    const recordRequested =
        (detail: { by: 'self' | 'operator'; again?: true }): Alongside<PersonalDataRequest> =>
        (trx, due) =>
            auditIn(deps.db, trx, input.tenantId, due, EXPORT_VERB.requested, input.actor, {
                orgId: input.orgId,
                detail,
            })
    const { request, created } = await openPersonalDataRequest(
        deps.db,
        input.tenantId,
        {
            kind: 'export',
            subjectUserId: account.id,
            subjectEmails: [...new Set(account.emails.map((email) => email.toLowerCase()))],
            requestedBy: input.actor.userId,
            state: 'requested',
            createdAt: now,
            nextRunAt: now,
        },
        recordRequested({ by: input.by }),
    )
    if (created || request.state !== 'blocked') return { request, created }
    const again = await transitionPersonalDataRequest(
        deps.db,
        input.tenantId,
        request.id,
        {
            from: ['blocked'],
            to: 'requested',
            // The addresses the person has now: the run reads by them.
            fields: {
                attempts: 0,
                lastError: null,
                nextRunAt: now,
                subjectEmails: [...new Set(account.emails.map((email) => email.toLowerCase()))],
            },
        },
        recordRequested({ by: input.by, again: true }),
    )
    if (!again) {
        const after = await getPersonalDataRequest(deps.db, input.tenantId, request.id)
        if (!after || !(OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(after.state)) {
            throw new PreconditionFailedError(
                `SSSB personal data: the export is ${after?.state ?? 'gone'}, so it cannot be asked for again`,
            )
        }
        return { request: after, created: false }
    }
    return { request: again, created: false }
}

/** The input of {@link downloadExport}. */
export interface DownloadExportInput {
    tenantId: string
    requestId: string
    /** The person asking: only the person the copy is about gets it. */
    actor: PersonalDataActor
    /** The time the copy's expiry is judged at. Now unless a test passes its own. */
    now?: Date | undefined
}

/**
 * A link the person downloads their copy from: a signed GET URL of the stored copy, valid for
 * `PERSONAL_DATA_EXPORT_URL_SECONDS` (5 minutes), and the `personal-data.export-downloaded` event, recorded as the
 * person (their id: an export has no pseudonym).
 *
 * Only for an EXPORT of the tenant that is `done`, not yet expired (`expires_at` after `now`), has a stored copy, is
 * about the actor (`subject_user_id === actor.userId`), and whose person has no erasure running or settling
 * (`ERASING_STATES`: during an erasure's hold the person may still download it). Every other case, an
 * operator, another person, another tenant, a copy that expired or is not made yet, a person being erased, an id that
 * names nothing, and storage `none`, throws the SAME NotFoundError
 * (the guide's same-answer rule): the answer never says that a copy exists for someone else.
 */
export async function downloadExport(
    deps: Pick<PersonalDataDeps, 'db' | 'storage'>,
    input: DownloadExportInput,
): Promise<{ url: string }> {
    const now = input.now ?? new Date()
    const missing = () => new NotFoundError('no such copy of your data')
    if (!deps.storage || !UUID.test(input.tenantId) || !UUID.test(input.requestId)) throw missing()
    const request = await getPersonalDataRequest(deps.db, input.tenantId, input.requestId)
    if (
        !request ||
        request.kind !== 'export' ||
        request.state !== 'done' ||
        request.artifactKey === null ||
        request.expiresAt === null ||
        Date.parse(request.expiresAt) <= now.getTime() ||
        request.subjectUserId === null ||
        request.subjectUserId !== input.actor.userId
    ) {
        throw missing()
    }
    // Nothing is handed out while the person is being erased (a copy a backup restore brought back, say, which the
    // export's next run expires): the same answer.
    if (await openRequestOf(deps.db, input.tenantId, 'erase', request.subjectUserId, ERASING_STATES)) throw missing()
    const url = await deps.storage.getSignedDownloadUrl(request.artifactKey, PERSONAL_DATA_EXPORT_URL_SECONDS)
    await audit(deps.db, input.tenantId, request, EXPORT_VERB.downloaded, input.actor)
    return { url }
}

/** The export states a run starts from (`runExportRequest`): every one but an erasure's own. */
const EXPORT_RUN_STATES: readonly PersonalDataRequestState[] = [
    'requested',
    'running',
    'done',
    'blocked',
    'cancelled',
    'expired',
]

/**
 * Whether an export is due at `now`: one to make (`requested`, `running`), one whose copy's time is up (`done`), a
 * `blocked` one nobody asked for again in time, or a `cancelled` or `expired` one whose copies are still to delete.
 */
function isExportDue(request: PersonalDataRequest, now: Date): boolean {
    if (!EXPORT_RUN_STATES.includes(request.state)) return false
    return request.nextRunAt !== null && Date.parse(request.nextRunAt) <= now.getTime()
}

/**
 * How long a run may take to make a copy unless told otherwise: 10 seconds, and never past the tick's `exportDeadline`
 * (../db/drain-budget.ts).
 */
const PERSONAL_DATA_EXPORT_BUDGET_MS = 10_000

/**
 * The least time left until `exportDeadline` in which a run starts making a copy unless its `exportMinBudgetMs` says
 * more, and what its replay of its tenant's log always leaves the build: a second.
 */
const PERSONAL_DATA_EXPORT_MIN_BUDGET_MS = 1_000

/**
 * The most stale entries of its tenant's erasure log a run replays before it makes a copy, and the most time it takes
 * over them (never past a second before `exportDeadline`): with more left, it makes no copy this time.
 */
const PERSONAL_DATA_EXPORT_REPLAY_MAX_ITEMS = 20
const PERSONAL_DATA_EXPORT_REPLAY_MS = 3_000

/** What an export waiting for its tenant's erasure log to be replayed says, as its `last_error` and its run's reason. */
const EXPORT_REPLAY_WAIT = 'export.replay'

/** The reason of a run that left an export to make unclaimed, with too little of the tick left (`exportMinBudgetMs`). */
const EXPORT_DEADLINE = 'export.deadline'

/**
 * Says that no export is made in a tenant for now: once per tenant per tick where the tick's verdicts are given
 * (`replayVerdicts`), on every such run otherwise.
 */
function sayNoExport(deps: PersonalDataRunDeps, tenantId: string): void {
    const verdict = deps.replayVerdicts?.get(tenantId)
    if (verdict?.told === true) return
    if (verdict) verdict.told = true
    console.warn(
        `SSSB personal data: no export is made in tenant ${tenantId} for now: its erasure log could not be replayed in full`,
    )
}

/** How many runs an export to make gets: the next claim blocks it (`export.timeout`). */
const PERSONAL_DATA_EXPORT_MAX_ATTEMPTS = 5

/** How long a blocked export waits for the person to ask again before it is cancelled: 7 days. */
const PERSONAL_DATA_EXPORT_BLOCKED_MS = 7 * DAY_MS

/** An export step's error code, recorded in `last_error`: never the error's own message. */
type ExportStepCode =
    | 'storage'
    | 'announce'
    | 'export.erasure'
    | 'subject'
    | 'export.read'
    | 'export.hook'
    | 'export.build'
    | 'export.store'
    | 'export.timeout'
    | 'export.delete'
    | 'finish'
    | 'export.expire'

/** The notification fan-out's dependencies, built if the run was handed a function; null when nobody is told. */
async function notifyDepsOf(deps: PersonalDataRunDeps): Promise<NotifyDeps | null> {
    if (deps.notify === null || deps.notify === undefined) return null
    return typeof deps.notify === 'function' ? deps.notify() : deps.notify
}

/** The run's size bound, checked: a whole number of bytes above 0. */
function exportMaxBytesOf(deps: PersonalDataRunDeps): number {
    const max = deps.exportMaxBytes ?? PERSONAL_DATA_EXPORT_MAX_BYTES
    if (!Number.isSafeInteger(max) || max <= 0) {
        throw new Error(`SSSB personal data: exportMaxBytes must be a whole number of bytes above 0 (got ${max})`)
    }
    return max
}

/**
 * Tells the person their copy is ready: `personal-data.export-ready`, in the org the export was asked for in, to them
 * alone, its email linking to the page they download it from (`personalDataPagePath`), never to the copy. Best-effort:
 * the copy is made, and the person finds it on that page whether or not this reaches them.
 */
async function tellExportReady(
    db: DbPort,
    deps: PersonalDataRunDeps,
    notifyDeps: NotifyDeps | null,
    tenantId: string,
    request: PersonalDataRequest,
    person: { userId: string; name: string | null; email: string; locale: Locale },
    expiresAt: Date,
): Promise<void> {
    if (!notifyDeps) return
    const orgId = await db.withTenant(tenantId, (trx) => requestOrg(trx, tenantId, request.id, EXPORT_VERB.requested))
    let actionUrl: string | undefined
    try {
        if (deps.publicOrigin)
            actionUrl = new URL(personalDataPagePath(servedLocale(person.locale)), deps.publicOrigin()).toString()
    } catch {
        // No origin to build a link on (no PUBLIC_ORIGIN outside a request): the email says where to look.
    }
    const { notifyMember } = await import('./notify')
    await notifyMember(notifyDeps, {
        members: [{ id: person.userId, name: person.name, email: person.email, role: 'member', status: 'active' }],
        tenantId,
        orgId,
        recipientUserId: person.userId,
        kind: 'personal-data.export-ready',
        payload: { requestId: request.id, expiresAt: expiresAt.toISOString() },
        ...(actionUrl !== undefined && { actionUrl }),
    })
}

/** The least time left until `exportDeadline` at a run's start to claim a copy: `exportMinBudgetMs`, checked, or a second. */
function exportMinBudgetOf(deps: PersonalDataRunDeps): number {
    const least = deps.exportMinBudgetMs ?? PERSONAL_DATA_EXPORT_MIN_BUDGET_MS
    if (!Number.isFinite(least) || least < 0) {
        throw new Error(
            `SSSB personal data: exportMinBudgetMs must be a number of milliseconds, 0 or more (got ${least})`,
        )
    }
    return least
}

/**
 * The run's time budget for its build from `started` (`Date.now`'s: the end of its replay of its tenant's log, or the
 * run's start where it replays none), checked: `exportBudgetMs` (a number of milliseconds, 0 or more), or what is left
 * until `exportDeadline` (an instant, or an infinity) when that is less.
 */
function exportBudgetOf(deps: PersonalDataRunDeps, started: number): number {
    const budget = deps.exportBudgetMs ?? PERSONAL_DATA_EXPORT_BUDGET_MS
    if (!Number.isFinite(budget) || budget < 0) {
        throw new Error(
            `SSSB personal data: exportBudgetMs must be a number of milliseconds, 0 or more (got ${budget})`,
        )
    }
    const deadline = deps.exportDeadline
    if (deadline === undefined) return budget
    if (Number.isNaN(deadline)) throw new Error('SSSB personal data: exportDeadline must be an instant (got NaN)')
    return Math.min(budget, deadline - started)
}

/**
 * Runs an export once, if it is due at `now` (`runPersonalDataRequest` hands it every export). It claims the export
 * first, as an erasure's run does, counting the claim as an attempt (a run cut off by the server's limit never returns
 * to count its failure), and every later write is fenced on that claim.
 *
 * MAKING THE COPY (`requested` or `running`):
 * 0. where an erasure log is kept (`deps.erasureLog`, which a caller may not leave out), the tenant's stale entries
 *    replayed first (`replayTenantErasureLog`, ./personal-data-replay.ts: at most
 *    `PERSONAL_DATA_EXPORT_REPLAY_MAX_ITEMS`, starting nothing after `PERSONAL_DATA_EXPORT_REPLAY_MS` from the run's
 *    start, the listing and the read of the tenant's values included, though no query and no store's call is cut
 *    short, nor an entry's work once its read of the values is done), so every erasure a backup restore undid there is
 *    open again; unless that comes back clean (the log listed, every stale
 *    entry replayed, none left) with `PERSONAL_DATA_EXPORT_MIN_BUDGET_MS` still left before `exportDeadline`, the claim
 *    is released (`attempts` back to what the claim found, the export due as it was, `last_error` `export.replay`;
 *    outcome `skipped`, reason `export.replay`), nothing is read, and a warning names the tenant when the log was not
 *    clean. In a tick, a tenant's verdict is kept for the tick (`replayVerdicts`): a clean one is not replayed again, and
 *    in one that is not, an export is not even claimed (its row says `export.replay`). The build's time budget runs
 *    from the end of the replay. Then a claim past `PERSONAL_DATA_EXPORT_MAX_ATTEMPTS` (5) attempts → `blocked`,
 *    `last_error` `export.timeout`;
 * 1. an erasure of the person running or settling (`ERASING_STATES`; one only held leaves the person their copy, and
 *    its step 2 deletes the copy when it runs) → `cancelled` (`erasure`), nothing read; the app storing no files →
 *    `cancelled` (`no-storage`); the auth port no longer finding the person → `cancelled` (`no-account`); each records
 *    `personal-data.export-cancelled` with its reason;
 * 2. `running`; the framework's sections (`readFrameworkExport`), the inventory's (`readInventoryExport`) and the
 *    app's export hook, for the person's id and the addresses the provider has verified for them now;
 * 3. the zip (`buildArchive`), in the person's locale (the notify deps' `resolveLocale`, else, or when the app does not serve
 *    it, the default); past
 *    `exportMaxBytes` → `blocked`, `last_error` `export.too-large`, nobody told;
 * 4. an earlier attempt's copy (the key the row names) deleted, a fresh key of this run's own
 *    (`personal-data/<tenantId>/<requestId>/<uuid>.zip`) written to the row, and only then the copy put there
 *    (`application/zip`); an erasure running meanwhile → `cancelled` (`erasure`);
 * 5. `personal-data.exported`, then `done` with that key, `expires_at` 7 days on, and `next_run_at` at it (the tick's
 *    drain finds it there to expire it); an erasure running by then → the copy deleted and the export `expired`
 *    (`personal-data.export-expired`); else (and when that last check throws) the person is told
 *    (`personal-data.export-ready`), best-effort.
 * The run stops as a failed attempt (`export.timeout`, backed off), storing nothing, once it has taken longer than its
 * budget, `exportBudgetMs` or what is left until `exportDeadline` if less (checked after the sections are read, after
 * the hook returns, and before the put). With less than its `exportMinBudgetMs` (a second unless given) left until
 * `exportDeadline` it does not start: nothing claimed, no attempt spent, the export still due (`export.deadline`).
 *
 * A step that throws leaves the export where it was, `last_error` the step's code, backed off; a copy it had put is
 * deleted. A move that misses (another run claimed it, or an erasure moved it) deletes the copy this run put, if any,
 * writes nothing more, and answers `skipped`.
 *
 * ENDING IT. Moving to `cancelled` or `expired` deletes the export's copies: the object its row names and every object
 * under its prefix. Moving to `blocked` deletes only the copies this run knows of (the row's key and its own), since
 * asking again lets a new run store one under the prefix meanwhile. The export is moved first, fenced on this run's
 * claim, so only the run that holds it deletes anything; then the copies. The move to `cancelled` or `expired` commits
 * with its event (safeinsights/sssb#683): one whose event fails is not made, and the export stays where it was, backed
 * off as a failure, for its next run to end it. A delete that fails leaves a cancelled or
 * expired export moved, `last_error` `export.delete`, due at the claim's backoff (its cleanup run, below, deletes it); a
 * blocked one keeps its reason and its next run, and its copy goes with its cancel, a re-armed run, or an erasure.
 *
 * AN ENDED EXPORT (`cancelled`, `expired`, by its own run or an erasure's step 2) keeps its subject and stays due for a
 * cleanup run, a minute after the end and then at each claim's backoff, until its copies are confirmed gone: each
 * cleanup run deletes the row's key and everything under the prefix (a put by a run cut off before the end may land
 * late), records the end's event if it is missing, and, once the prefix lists empty after
 * `PERSONAL_DATA_EXPORT_SETTLE_MS` since the end, makes the final write: no key, no next run, no subject (`deleted`;
 * before that, `pending`).
 *
 * EXPIRING A COPY (`done`, its `expires_at` passed, or before then once an erasure of the person is running: the run
 * brings it due first, unless an earlier such run failed and backed it off): `expired`, the
 * `personal-data.export-expired` event, and the copies deleted. A BLOCKED export (too large, or out of attempts) nobody
 * asked for again (`requestExport`) within 7 days is `cancelled` (`blocked`).
 */
async function runExportRequest(
    db: DbPort,
    tenantId: string,
    listed: PersonalDataRequest,
    deps: PersonalDataRunDeps,
    now: Date,
): Promise<PersonalDataRunOutcome> {
    const started = Date.now()
    let found = listed
    if (
        found.state === 'done' &&
        !isExportDue(found, now) &&
        // Backed off by a failed run (its move to `expired` threw, say): it waits for its backoff, as any failure does.
        found.lastError === null &&
        found.subjectUserId !== null &&
        (await openRequestOf(db, tenantId, 'erase', found.subjectUserId, ERASING_STATES))
    ) {
        // A copy its person is being erased beside (a backup restore brought the export back): expired now, rather
        // than at the erasure's own run, a tick later. Brought due first, fenced on the next run it had.
        const due = await transitionPersonalDataRequest(db, tenantId, found.id, {
            from: 'done',
            to: 'done',
            fields: { nextRunAt: now },
            ifNextRunAt: found.nextRunAt === null ? null : new Date(found.nextRunAt),
        })
        if (!due) return { outcome: 'skipped', state: found.state }
        found = due
    }
    if (!isExportDue(found, now)) return { outcome: 'skipped', state: found.state }
    // Checked on every run, whether or not it is read below, so a bad value fails the same way wherever it is passed.
    const minBudget = exportMinBudgetOf(deps)
    if (
        (found.state === 'requested' || found.state === 'running') &&
        deps.exportDeadline !== undefined &&
        deps.exportDeadline - started < minBudget
    ) {
        // Too little of the tick left to make a copy: not claimed, so no attempt is spent, and a later tick runs it.
        return { outcome: 'skipped', state: found.state, reason: EXPORT_DEADLINE }
    }
    if (
        (found.state === 'requested' || found.state === 'running') &&
        deps.erasureLog &&
        deps.replayVerdicts?.get(tenantId)?.clean === false
    ) {
        // A replay of the tenant's log this tick did not come back clean: no copy there this tick, and nothing claimed
        // (no attempt spent). The row says why it waits, fenced on the next run it had.
        if (found.lastError !== EXPORT_REPLAY_WAIT) {
            await transitionPersonalDataRequest(db, tenantId, found.id, {
                from: found.state,
                to: found.state,
                fields: { lastError: EXPORT_REPLAY_WAIT },
                ifNextRunAt: found.nextRunAt === null ? null : new Date(found.nextRunAt),
            })
        }
        sayNoExport(deps, tenantId)
        return { outcome: 'skipped', state: found.state, reason: EXPORT_REPLAY_WAIT }
    }
    const lease = claimLease(now, found.attempts + 1, deps)
    const claimed = await claimPersonalDataRequest(db, tenantId, found.id, {
        state: found.state,
        now,
        leaseUntil: lease,
        countAttempt: true,
    })
    if (!claimed) return { outcome: 'skipped', state: found.state }
    let request: PersonalDataRequest = claimed
    let fence: Date | null = lease
    // Set once the export is where this run leaves it (blocked, done, its copies deleted): a failure after it writes
    // nothing more.
    let settled = false
    const update = async (
        to: PersonalDataRequestState,
        fields: PersonalDataRequestFields,
        forgetSubject = false,
        alongside?: Alongside<PersonalDataRequest>,
    ) => {
        const moved = await transitionPersonalDataRequest(
            db,
            tenantId,
            request.id,
            {
                from: request.state,
                to,
                fields,
                ifNextRunAt: fence,
                // An end is counted from the run's own time: the cleanup's settle window runs from it.
                completedAt: now,
                forgetSubject,
            },
            alongside,
        )
        if (moved) {
            fence = moved.nextRunAt === null ? null : new Date(moved.nextRunAt)
            request = moved
        }
        return moved
    }
    const skipped = (): PersonalDataRunOutcome => ({ outcome: 'skipped', state: request.state })
    // When the export runs again after a failure (the claim's own lease: the claim counted the attempt).
    const retry = backoff(now, claimed.attempts)
    // The copy this run put, until the export is done with it or the copy is deleted.
    let stored: string | null = null
    const dropStored = async () => {
        if (stored === null) return
        const current = await getPersonalDataRequest(db, tenantId, request.id)
        // The export is done with this very copy: a move that reported failure but took.
        if (current?.state === 'done' && current.artifactKey === stored) return
        await deleteCopy(deps.storage, stored)
        stored = null
    }
    let step: ExportStepCode = 'storage'
    /**
     * Moves the export to an end (`cancelled`, `expired`) or to `blocked`, its copies still to delete: its key kept, a
     * cancelled or expired one due for its cleanup run a minute on (`cleanupAt`; a run cut off here leaves it to that
     * run). Null when the move misses: another run or an erasure moved it first, and this run deletes only its own copy.
     * An end's event (`alongside`) commits with the move (safeinsights/sssb#683): one that fails throws, and the export
     * stays where it was.
     */
    const end = async (
        to: 'cancelled' | 'expired' | 'blocked',
        fields: PersonalDataRequestFields,
        alongside?: Alongside<PersonalDataRequest>,
    ): Promise<PersonalDataRequest | null> => {
        const moved = await update(
            to,
            { nextRunAt: to === 'blocked' ? retry : cleanupAt(now, deps), ...fields },
            false,
            alongside,
        )
        if (!moved) {
            await dropStored()
            return null
        }
        // A blocked export's failed delete is left for its cancel, a re-arm's run, or an erasure: it is not due sooner.
        settled = to === 'blocked'
        return moved
    }
    /** Deletes the copies of an export `end` blocked that this run knows of, then says so on the row. */
    const clearBlocked = async () => {
        step = 'export.delete'
        // Only the copies this run knows of: asking again lets a new run store one under the prefix meanwhile.
        const known = new Set([request.artifactKey, stored].filter((key): key is string => key !== null))
        for (const key of known) await deleteCopy(deps.storage, key)
        stored = null
        await update(request.state, { artifactKey: null })
        settled = true
    }
    /**
     * The cleanup of an ended (`cancelled`, `expired`) export this run holds: the object its row names and everything
     * under its prefix deleted; the end's event recorded if it is missing (an end made before safeinsights/sssb#683,
     * whose event failed after the move); then, if the prefix lists empty and `PERSONAL_DATA_EXPORT_SETTLE_MS` has passed
     * since it ended, the final write: no key, no next run, no subject (`final`). Otherwise it stays due (`due`): at the end's `cleanupAt`, or the claim's lease. A
     * failed delete throws, and the run backs off as a failure. `missed`: the final write lost the claim.
     */
    const cleanup = async (): Promise<'final' | 'due' | 'missed'> => {
        step = 'export.delete'
        await deleteCopies(deps.storage, tenantId, request.id, request.artifactKey)
        stored = null
        step = 'announce'
        const verb = request.state === 'expired' ? EXPORT_VERB.expired : EXPORT_VERB.cancelled
        if (!(await recorded(db, tenantId, request.id, verb))) await audit(db, tenantId, request, verb, null)
        step = 'export.delete'
        const left = await listCopies(deps.storage, tenantId, request.id)
        const ended = request.completedAt === null ? now.getTime() : Date.parse(request.completedAt)
        if (left.length === 0 && now.getTime() - ended >= PERSONAL_DATA_EXPORT_SETTLE_MS) {
            const final = await update(request.state, { artifactKey: null, nextRunAt: null, lastError: null }, true)
            settled = true
            return final ? 'final' : 'missed'
        }
        if (request.lastError !== null && !(await update(request.state, { lastError: null }))) {
            settled = true
            return 'missed'
        }
        settled = true
        return 'due'
    }
    const cancel = async (reason: string): Promise<PersonalDataRunOutcome> => {
        const cancelled = await end('cancelled', { lastError: null }, (trx, moved) =>
            auditIn(db, trx, tenantId, moved, EXPORT_VERB.cancelled, null, { detail: { reason } }),
        )
        if (!cancelled) return skipped()
        await cleanup()
        return { outcome: 'cancelled', reason }
    }
    const expiredEvent: Alongside<PersonalDataRequest> = (trx, moved) =>
        auditIn(db, trx, tenantId, moved, EXPORT_VERB.expired, null)
    const block = async (reason: string): Promise<PersonalDataRunOutcome> => {
        const blocked = await end('blocked', {
            lastError: reason,
            nextRunAt: new Date(now.getTime() + PERSONAL_DATA_EXPORT_BLOCKED_MS),
        })
        if (!blocked) return skipped()
        await clearBlocked()
        return { outcome: 'blocked', reason }
    }
    // The build's time runs from here, or from the end of the replay of the tenant's log: the replay's is not the build's.
    let buildStarted = started
    const withinBudget = () => {
        if (Date.now() - buildStarted > exportBudgetOf(deps, buildStarted)) {
            step = 'export.timeout'
            throw new Error('SSSB personal data: the export ran past its time budget')
        }
    }
    try {
        if (deps.storage === undefined) throw new Error('SSSB personal data: `storage` is required (null: none)')
        // As the erasure's run: a caller outside the type checker that leaves it out must not have a copy made unreplayed.
        if (deps.erasureLog === undefined) {
            throw new Error('SSSB personal data: `erasureLog` is required (null: no log)')
        }

        if (request.state === 'cancelled' || request.state === 'expired') {
            const cleaned = await cleanup()
            if (cleaned === 'missed') return skipped()
            return cleaned === 'final' ? { outcome: 'deleted' } : { outcome: 'pending', state: request.state }
        }

        if (request.state === 'blocked') {
            step = 'export.delete'
            return await cancel('blocked')
        }

        if (request.state === 'done') {
            step = 'export.expire'
            if (!(await end('expired', { lastError: null }, expiredEvent))) return skipped()
            await cleanup()
            return { outcome: 'expired' }
        }

        const known = deps.replayVerdicts?.get(tenantId)
        if (deps.erasureLog && known?.clean !== true) {
            // Before anything of the person is read, whoever runs it (the tick, or any other caller: a route after its
            // response, say): every
            // erasure a backup restore undid in the tenant open again, whether or not the tick's replay got to it. In a
            // tick, once per tenant: a verdict this tick already holds is kept.
            step = 'export.erasure'
            let clean = false
            let late = false
            if (!known) {
                const { replayTenantErasureLog } = await import('./personal-data-replay')
                clean = await replayTenantErasureLog(
                    db,
                    tenantId,
                    now,
                    { erasureLog: deps.erasureLog, auth: deps.auth, inventory: deps.inventory },
                    {
                        maxItems: PERSONAL_DATA_EXPORT_REPLAY_MAX_ITEMS,
                        deadline: Math.min(
                            started + PERSONAL_DATA_EXPORT_REPLAY_MS,
                            (deps.exportDeadline ?? Number.POSITIVE_INFINITY) - PERSONAL_DATA_EXPORT_MIN_BUDGET_MS,
                        ),
                    },
                )
                deps.replayVerdicts?.set(tenantId, { clean, told: false })
                // A replay that ran long (an entry's work after its read of the values is never cut short) may have left
                // the build too little of the tick.
                late =
                    deps.exportDeadline !== undefined &&
                    deps.exportDeadline - Date.now() < PERSONAL_DATA_EXPORT_MIN_BUDGET_MS
            }
            if (!clean || late) {
                // Released: the attempt the claim counted given back (the claimed row's, whatever this run first read),
                // due as it was, for a later run to replay the rest or build in time of its own; the row says why.
                await update(request.state, {
                    attempts: claimed.attempts - 1,
                    nextRunAt: found.nextRunAt,
                    lastError: EXPORT_REPLAY_WAIT,
                })
                settled = true
                if (!clean) sayNoExport(deps, tenantId)
                return { outcome: 'skipped', state: request.state, reason: EXPORT_REPLAY_WAIT }
            }
            buildStarted = Date.now()
        }

        if (claimed.attempts > PERSONAL_DATA_EXPORT_MAX_ATTEMPTS) {
            step = 'export.timeout'
            return await block('export.timeout')
        }

        step = 'announce'
        // A missing `-requested` (`recordMissingStartIn`), once the grace after it opened is over.
        if (!inGrace(Date.parse(request.createdAt), now)) await recordMissingStart(db, tenantId, request)

        step = 'export.erasure'
        const userId = request.subjectUserId
        if (userId === null) throw new Error('SSSB personal data: the export has no subject')
        // Running or settling: one only held (asked for after this export) leaves the person the copy they asked for
        // first, and its step 2 deletes it when it runs.
        if (await openRequestOf(db, tenantId, 'erase', userId, ERASING_STATES)) return await cancel('erasure')
        if (deps.storage === null) return await cancel('no-storage')
        const storage = deps.storage

        step = 'subject'
        const tenantSlug = await tenantSlugForId(db, tenantId)
        if (!tenantSlug) throw new Error('SSSB personal data: the export names no tenant')
        const account = await deps.auth.findAccount(tenantSlug, { id: userId })
        if (!account) return await cancel('no-account')
        // Only the addresses the provider has verified for the person now: one they no longer hold is not theirs to read.
        const emails = [...new Set(account.emails.map((email) => email.toLowerCase()))]
        if (request.state === 'requested') {
            // Building now: a wait for the replay (`export.replay`), or an earlier step's failure, is over.
            const running = await update('running', { nextRunAt: lease, lastError: null })
            if (!running) return skipped()
        }

        step = 'export.read'
        const inventory = inventoryOf(deps)
        const framework = await readFrameworkExport(db, tenantId, { userId, emails })
        const app = await readInventoryExport(db, tenantId, { userId, emails }, inventory)
        withinBudget()
        step = 'export.hook'
        const subject: PersonalDataSubject = {
            tenantId,
            tenantSlug,
            requestId: request.id,
            userId,
            emails,
            // An export writes nothing in the person's place.
            pseudonym: '',
            unlinked: '',
        }
        const appServices = inventory.export ? await appContextOf(deps) : undefined
        const contribution = inventory.export
            ? await inventory.export({
                  subject,
                  db,
                  storage,
                  ...(appServices === undefined ? {} : { app: appServices }),
                  now,
                  pass: 'first',
              })
            : {}
        withinBudget()

        step = 'export.build'
        const max = exportMaxBytesOf(deps)
        const notifyDeps = await notifyDepsOf(deps)
        const locale = servedLocale(notifyDeps?.resolveLocale?.(userId))
        const bytes = await buildArchive({
            locale,
            account: { name: account.name, emails },
            framework,
            app,
            contribution,
            now,
        })
        // Not retried, and nobody told: asking again within 7 days re-arms it (`requestExport`).
        if (bytes.byteLength > max) return await block('export.too-large')
        withinBudget()

        step = 'export.store'
        // An earlier attempt's copy goes; this run's key is on the row before its copy is stored, so whatever happens
        // to this run from here, the copy is found by the export's row (or under its prefix) and deleted with it.
        if (request.artifactKey !== null) await deleteCopy(storage, request.artifactKey)
        const key = exportKey(tenantId, request.id)
        if (!(await update('running', { artifactKey: key }))) return skipped()
        stored = key
        await storage.put(key, bytes, 'application/zip')
        step = 'export.erasure'
        // Checked again with the copy stored: an erasure that started running during the build must not find a copy it
        // never saw.
        if (await openRequestOf(db, tenantId, 'erase', userId, ERASING_STATES)) return await cancel('erasure')

        step = 'finish'
        const expiresAt = new Date(now.getTime() + PERSONAL_DATA_EXPORT_TTL_MS)
        // Recorded before the move, as an erasure's `-erased`: a move that then fails makes the copy again and records it
        // twice, which is better than a done export with no event.
        await audit(db, tenantId, request, EXPORT_VERB.exported, null)
        const done = await update('done', { artifactKey: key, expiresAt, nextRunAt: expiresAt, lastError: null })
        if (!done) {
            await dropStored()
            return skipped()
        }
        stored = null
        settled = true

        step = 'export.erasure'
        // And once more after the move: an erasure that started running between the check and the move may have read
        // the person's exports before this one was done; the copy goes, and the export expires. A check that throws is
        // logged and the export stays done: its expiry, or the erasure's step 2, deals with the copy; the person is told.
        // An expiry that fails (its event, say) leaves it done too, backed off as a failure: its next run expires it.
        let erasing = false
        try {
            erasing = (await openRequestOf(db, tenantId, 'erase', userId, ERASING_STATES)) !== null
        } catch (error) {
            console.warn(
                `SSSB personal data: export ${request.id} is done, but the check for an erasure after it failed` +
                    ` (${error instanceof Error ? error.name : 'error'})`,
            )
        }
        if (erasing) {
            // Done is no longer where this run leaves it: an expiry that fails (its event, say) is backed off below, and
            // its next run expires it.
            settled = false
            if (!(await end('expired', { lastError: null }, expiredEvent))) return skipped()
            await cleanup()
            return { outcome: 'expired' }
        }
        try {
            await tellExportReady(
                db,
                deps,
                notifyDeps,
                tenantId,
                done,
                { userId, name: account.name, email: emails[0] ?? '', locale },
                expiresAt,
            )
        } catch {
            // Best-effort: the copy is on the person's page whether or not the notice reached them.
        }
        return { outcome: 'done' }
    } catch (error) {
        try {
            await dropStored()
        } catch {
            // The row names the copy (its key was written before the put): the next run, or the export's end, deletes it.
        }
        if (error instanceof DatabaseUnavailableError) {
            // The database, not the export (safeinsights/sssb#394): released, its attempt given back and due at once,
            // then thrown, so the tick stops and answers 503 rather than count it failed. Not for a statement that ran
            // past its limit, which may be the export's own: the claim's counted attempt and backoff stand.
            if (!settled && error.reason !== 'timed-out') {
                try {
                    await update(request.state, { attempts: Math.max(0, claimed.attempts - 1), nextRunAt: now })
                } catch {
                    // The claim put the next run at its backoff: the export runs again then.
                }
            }
            throw error
        }
        if (!settled) {
            try {
                await update(request.state, { nextRunAt: retry, lastError: step })
            } catch {
                // The claim already put the next run at the backoff: the export runs again then.
            }
        }
        return { outcome: 'failed', state: request.state, code: step }
    }
}

/**
 * Records an event of the replay after a backup restore (./personal-data-replay.ts) on a request it opened or moved on:
 * `-requested` for one it opened, `-replayed` for one it found already there in a state before its erasure finished,
 * each through a port over the transaction that opens or moves it, so both commit or neither does. The
 * actor is the request's starter, as for the tick's events (`auditActor`); the org that of its `-requested` event, else
 * the operator org or the tenant's first.
 */
export async function recordReplayEvent(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    event: 'requested' | 'replayed',
    detail: Record<string, string | number | boolean>,
): Promise<void> {
    await audit(db, tenantId, request, VERB[event], null, { detail })
}

/**
 * The replay's batch of reopenings (./personal-data-replay.ts, safeinsights/sssb#842): each logged erasure whose request
 * the restored database does not hold, and whose person the scan matched by id, reopened under the entry's id,
 * `running` and due at once, with its `-requested` event (`by: 'replay'`, `matched: true`), all in ONE tenant
 * transaction: every request commits with its event, or none does. A row a unique index refuses (an id another tick
 * took, a person with another open erasure, in the batch or not) is skipped, not an error; the requests returned are
 * those it opened, and the caller takes the rest one by one. The events are recorded in the tenant's operator org, else
 * its first, as `requestOrg` does for a request with no `-requested` event: a request just opened under an id no row
 * held has none.
 */
export async function reopenReplayedErasures(
    db: DbPort,
    tenantId: string,
    inputs: readonly {
        id: string
        subjectUserId: string
        subjectEmails: readonly string[]
        pseudonym: string
        unlinked: string
        now: Date
    }[],
): Promise<PersonalDataRequest[]> {
    if (inputs.length === 0) return []
    return db.withTenant(tenantId, async (trx) => {
        const opened = await insertPersonalDataRequestsIn(
            trx,
            tenantId,
            inputs.map(({ id, subjectUserId, subjectEmails, pseudonym, unlinked, now }) => ({
                id,
                kind: 'erase' as const,
                subjectUserId,
                subjectEmails,
                requestedBy: ERASURE_REPLAY_ACTOR,
                state: 'running' as const,
                pseudonym,
                unlinked,
                nextRunAt: now,
                createdAt: now,
            })),
        )
        if (opened.length === 0) return []
        const orgs = await tenantOrgsIn(trx, tenantId)
        const org = orgs.find((o) => o.slug === staffOrgSlug) ?? orgs[0]
        if (!org) throw new Error('SSSB personal data: the tenant has no org to record the event in')
        await recordAuditEventsIn(
            db,
            trx,
            opened.map((request) => ({
                orgId: org.id,
                ...eventOf(request, VERB.requested, null, { detail: { by: 'replay', matched: true } }),
            })),
        )
        return opened
    })
}

export { type ErasureLogDeps, findErasedPseudonyms } from './erasure-log'

/** The states a request is in before its first pass: a run that starts from one of them moves it to `running` first. */
const BEFORE_FIRST_PASS: readonly PersonalDataRequestState[] = ['requested', 'held', 'paused', 'blocked']

/** How a run knows a replay (`replaysLoggedErasure`). */
type ReplayFound = 'marked' | 'restored' | 'log'

/**
 * Whether a run is the replay of a logged erasure (./personal-data-replay.ts), and its entry where one is read:
 *
 * - `marked`: a request the replay reopened (`requested_by` the replay) or moved on (a `-replayed` event of the
 *   replay's, naming this very request);
 * - `restored`: a request found before its first pass (`held`, `blocked`), not yet marked, with a signed entry of its
 *   own already stored: only a restore does that (a first pass moves to `running` before it writes its entry), the
 *   backup having held it from before its run, and the drain reaching it before the replay resumed it. The run does
 *   not run it: it leaves it, untouched, to the replay, which resumes it (`resumeRestored`: the addresses the entry
 *   matched, the same-person check, its `-replayed` event), after which it is `marked`;
 * - `log`: a first pass found `running` with a signed entry of its own stored: a first pass retried after it wrote its
 *   entry, whose provider half had already run (step 6 comes before the write), or a restore of one caught mid-pass,
 *   which cannot be told from it.
 *
 * The run records `log` in a `-replayed` event (`found`, `fresh` here), so its retries and its settle pass take it the
 * same way, whatever state they start from. Not one the replay converged on, another open erasure of the person
 * (opened since the restore, or held by the backup): that one is theirs, provider half included. Null for a run that is
 * no replay. `entry`: the request's own entry, signed with this key, or null where none is read (no log kept, none
 * stored, not this key's, or not needed: `log` keeps nothing by it). An entry this key did not write is no evidence:
 * the run's `log` step refuses it.
 */
async function replaysLoggedErasure(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    log: ErasureLogDeps | null,
    settle: boolean,
): Promise<{ found: ReplayFound; entry: ErasureLogEntry | null; fresh: boolean } | null> {
    const signedEntry = async (): Promise<ErasureLogEntry | null> => {
        if (!log) return null
        const entry = await readErasureLogEntry(log.storage, erasureLogObjectKey(tenantId, request.id))
        return entry !== null && entrySignedWith(await log.key(), entry) ? entry : null
    }
    if (request.requestedBy === ERASURE_REPLAY_ACTOR)
        return { found: 'marked', entry: await signedEntry(), fresh: false }
    const own = (await auditDetails(db, tenantId, request.id, VERB.replayed)).filter(
        (detail) => detail['logged'] === request.id,
    )
    // The replay's own events carry no `found`; a run's carry how it found the entry (`log`).
    if (own.some((detail) => detail['found'] === undefined)) {
        return { found: 'marked', entry: await signedEntry(), fresh: false }
    }
    if (own.length > 0) return { found: 'log', entry: null, fresh: false }
    if (settle) return null
    const entry = await signedEntry()
    if (!entry) return null
    return { found: BEFORE_FIRST_PASS.includes(request.state) ? 'restored' : 'log', entry, fresh: true }
}

/**
 * Which stored addresses a run keeps for the rows whoever holds them now (`runAddresses`, safeinsights/sssb#101 A-2):
 * those a log entry signed with the deployment's key holds the hash of, and only on the FIRST pass of a request the
 * replay after a backup restore opened or resumed (its own entry, `marked`), or that the replay converged on (another
 * open erasure of the person: the entries its `-replayed` events name, `logged`). There every row naming such an address predates the erasure the entry
 * logged, so it is the erased person's, whoever has registered the address since (an account deleted under
 * `accountErasure: 'delete'`, its address taken up by someone else). Never on a settle pass (a row written since the
 * first pass may be the new holder's), nor on a first pass found `running` with its own entry (`log`: a first pass
 * retried after its entry was written, whose rows may be the new holder's). None where no signed entry is read.
 */
async function keptLoggedAddresses(
    db: DbPort,
    tenantId: string,
    request: PersonalDataRequest,
    replay: { found: ReplayFound; entry: ErasureLogEntry | null } | null,
    log: ErasureLogDeps | null | undefined,
    settle: boolean,
): Promise<(email: string) => boolean> {
    if (settle || !log || replay?.found === 'log') return () => false
    const entries: ErasureLogEntry[] = []
    if (replay) {
        if (replay.entry) entries.push(replay.entry)
    } else {
        const converged = new Set(
            (await auditDetails(db, tenantId, request.id, VERB.replayed))
                .map((detail) => detail['logged'])
                .filter((id): id is string => typeof id === 'string' && id !== request.id),
        )
        for (const id of converged) {
            const entry = await readErasureLogEntry(log.storage, erasureLogObjectKey(tenantId, id))
            if (entry !== null && entrySignedWith(await log.key(), entry)) entries.push(entry)
        }
    }
    if (entries.length === 0) return () => false
    const key = await log.key()
    const hashes = new Set(entries.flatMap((entry) => entry.emails))
    return (email) => hashes.has(hashErasedAddress(key, tenantId, email))
}
