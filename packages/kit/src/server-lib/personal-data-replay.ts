import { createHash } from 'node:crypto'
import { personalData } from '@sssb/app-config/personal-data'
import type { Transaction } from 'kysely'
import type { AnyAppPersonalData } from '../core/personal-data'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
    LISTING_SHARE,
    listingLimit,
    resolveDrainBudget,
    shuffled,
} from '../db/drain-budget'
import {
    findOpenPersonalDataRequest,
    getPersonalDataRequest,
    newErasureToken,
    openPersonalDataRequest,
    reviveCancelledErasure,
    type PersonalDataRequest,
    type PersonalDataRequestState,
    transitionPersonalDataRequest,
} from '../db/personal-data'
import { allTenantIds } from '../db/tenant-lookup'
import {
    addReplayTargets,
    advanceReplayScan,
    clearReplayProgress,
    dropReplayTargets,
    FRAMEWORK_PERSON_COLUMNS,
    inventoryPersonColumns,
    loggedRequestStates,
    loggedRequests,
    type PersonRead,
    personReads,
    readReplayProgress,
    type ReplayScanRow,
    type ReplayScanSlice,
    type ReplayTargetRow,
    type ScanPosition,
    scanPersonValues,
} from '../db/personal-data-replay'
import { family } from '../db/family'
import { tenantSlugForId } from '../db/personal-data-lookups'
import type { DB } from '../db/schema'
import type { AuthPort } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
import {
    type ErasureLogDeps,
    type ErasureLogEntry,
    ErasureLogKeyMismatchError,
    entrySignedWith,
    erasureLogObjectKey,
    hashErasedAddress,
    hashErasedId,
    listErasureLog,
    openReplayValue,
    parseErasureLogEntry,
    readErasureLogEntry,
    sealReplayValue,
} from './erasure-log'
import {
    ERASURE_REPLAY_ACTOR,
    type ErasureLogVerdicts,
    recordReplayEvent,
    reopenReplayedErasures,
} from './personal-data'

/**
 * THE REPLAY AFTER A BACKUP RESTORE (safeinsights/sssb#101, ADR-0016 decision 7). A restore brings back everyone erased
 * since the backup was taken. The erasure log (./erasure-log.ts) lives in storage, which a database restore does not
 * touch, so it still names each of them. The scheduled tick runs this between the personal-data drain's erasure half
 * and its export half (`runErasureReplay`, called by ./personal-data-tick.ts), and a request it reopens is erased
 * through the normal run (`runPersonalDataRequest`, ./personal-data.ts) by the next tick's drain. An export's run also
 * replays its own tenant's log, the same way, before it makes a copy (`replayTenantErasureLog`), wherever it runs: in
 * a tick where the tick's replay left that tenant without a verdict, and on every run outside a tick
 * (safeinsights/sssb#388).
 *
 * WHAT IS CURRENT. A request's entry is written at the end of its first pass, once the person's rows are erased, and
 * kept as it is by the settle pass (`writeErasureLogEntry` never replaces one). So in a database that was not restored to
 * before it, the entry's request is `running` (between the write and the move to `settling`), `settling` or `done`. An
 * entry whose request is missing, or there in a state before its run (`requested`, `held`, `paused`, `blocked`, or
 * `cancelled`, which only someone acting on the restored request can have made it), means the database was restored to
 * before that erasure ran.
 *
 * WHAT IT DOES, per such entry. First the entry must be one this deployment wrote: an object that is not an entry, and
 * one whose MAC does not verify under the key (a changed key, or an object someone else put in the bucket), count as
 * `failed` with a warning, and are never taken for "nothing to erase". Then:
 *
 * - The request is there, before its run (the backup caught it during its hold, say): it must name the entry's person
 *   (its subject's id, or one of its addresses, hashes to one the entry holds), and is moved to `running` at once, due
 *   now, with the addresses the entry matched among the tenant's values added to its own and a `-replayed` event, the
 *   move and the event in one transaction (where the event cannot be written, the request stays where it was, and a
 *   later tick resumes it). The person already had their hold and was erased once, so it is neither held again nor
 *   prechecked, and nobody can cancel it. A cancelled one whose person has opened another erasure since is left, and
 *   that one is run instead.
 * - It is there, cancelled, with its subject nulled by another erasure of the person since: whatever the tenant still
 *   holds that the entry names (an address the person no longer has, say) is erased under it again (revived, with a
 *   `-replayed` event); with nothing left, it is closed `done`.
 * - It is missing: the replay hashes every value of the tenant that could name a person (the framework's person
 *   columns, the request table's own, and each inventory entry's `match` columns) under the log's key, finds the id and
 *   the addresses the entry's hashes are of, and reopens the request UNDER THE ENTRY'S ID, `running` and due now, with
 *   the logged pseudonym (the person's evidence rows get the same pseudonym again, and the operator's lookup still finds
 *   them: `findErasedPseudonyms`), a fresh unlinked token, the addresses found, `requested_by` the replay
 *   (`system:erasure-replay`) and a `-requested` event. Reopening under the entry's id makes the entry current again,
 *   and a second tick that reopens it at once finds the id taken and converges on that row.
 * - Only addresses matched, not the id: the provider is asked whose account holds each address now, and that account's
 *   id is taken only when it hashes to the id the entry logged (an account the provider kept, `accountErasure: 'keep'`).
 *   Otherwise the request names a stand-in id (`replay-<uuid>`) that no row holds, and only the rows naming the
 *   addresses are erased. A lookup that fails, with no address resolved, fails the entry (retried).
 * - Nothing matched (the backup is from before the person had any rows): the request is reopened and closed `done` at
 *   once, with a `-requested` event that says `matched: false`.
 *
 * THE RUN OF A REPLAY leaves the provider alone (no team removal, no invitation revoked, no account deleted, none of the
 * account's present addresses taken): the provider was not restored, so its half was done when the person was first
 * erased, and whatever the provider holds now (a membership the person took up again) is not the erased one's. Its first
 * pass keeps every address the entry holds the hash of, even one another account holds now (an account deleted under
 * `accountErasure: 'delete'`, its address registered since by someone else): in a restored database every row naming it
 * predates the erasure, so it is the erased person's (safeinsights/sssb#101, A-2). Rows written since the restore by
 * the address's new holder, before that first pass, are erased with them; its settle pass asks the provider again, as
 * any does. The first pass of another open erasure of the person that the replay converged on keeps them alike. The run
 * knows a replay by `requested_by`, or by a `-replayed` event naming the request itself. A request the backup held
 * from before its first pass, which the drain reaches before the replay has resumed it, the run knows by a signed entry
 * already stored for it, and does not run: it leaves it, untouched and due, for this replay to resume (`erase.replay`).
 * The first pass of another open erasure revokes no invitation to an address the entry alone kept: it may be the
 * address's new holder's.
 *
 * WHAT IT NEVER DOES. It acts only on an entry this deployment's key wrote for its own tenant and request, only on values
 * whose keyed hashes the entry holds, and only in the entry's tenant: the hashes are scoped to the tenant, and every read
 * filters it. It erases nobody itself.
 *
 * BOUNDED AND FAIR as the tick's drains are (../db/drain-budget.ts): each tenant's log is listed (one list call, then one
 * query per `LOGGED_REQUESTS_CHUNK` ids for which are current), its stale entries are queued (shuffled, then bounded),
 * and they run one tenant's in turn until `maxItems` or the deadline. A tenant whose listing fails counts as `failed` and
 * is listed again next tick. The listing grows with every erasure ever logged, restore or not.
 *
 * PROGRESS ACROSS TICKS (safeinsights/sssb#401). Before a tenant's entries can run, every value of the tenant that could
 * name a person (the framework's person columns, the request table's own, and each inventory entry's `match` columns)
 * must be read and hashed under the log's key, and in a large tenant that takes more than one tick's window. So the
 * replay keeps its progress in the database (migration 0034, `prepareTenant`): each stale entry it has read from the
 * store and verified (a target), the scan's position, and what the scan has matched to each target, sealed under a key
 * derived from the log's (`sealReplayValue`), so nothing in it is a person's id or address in the clear. Each tick goes
 * on from there: it reads the stale entries it does not hold yet (eight at a time), then advances the scan, in one
 * transaction with the scan's row locked, until it is done or the deadline passes; only then are the tenant's entries
 * run, each with what the scan matched, and each one replayed loses its target (the scan goes with the tenant's last).
 * A target added while a scan is under way starts the scan again, since what it read was not matched against it.
 * Progress that does not open under the key (it changed) is deleted, and the scan starts again. The progress is read
 * with the scan's row locked, so a target another replay adds is never read beside a scan still marked done. The scan
 * reads each table whose primary key is `id` alone by its id, every person column of the table in one pass, so the
 * table is read in time linear in its rows (`PersonRead`, ../db/personal-data-replay.ts); any other table by value.
 * Among several tenants, preparing one (reading its entries, advancing its scan) takes at most the listing's share of
 * what is left of the window (`LISTING_SHARE`), so a tenant whose scan takes many ticks never keeps the others' entries
 * from running. The deadline is checked between tenants and between entries, within a tenant's listing after the
 * store's list call and before each query for which entries are current, before each batch of entries read from the
 * store, and within the scan before each page but its first: past it, that tenant's entries do not run (they count as
 * `deferred`), and it is not clean. No query, and no store's call, is cut short (safeinsights/sssb#101, C-H2). A slice
 * of the scan that starts reads at least one page, so every tick that reaches the scan moves it on.
 *
 * THE TICK'S VERDICTS. Given the tick's verdicts (`ErasureLogVerdicts`, ./personal-data.ts), the replay records each
 * tenant it found clean (listed, every stale entry replayed) and each where a listing or an entry failed, so the tick's
 * export runs there neither list the log again nor try what just failed. A tenant it did not finish (its bound, its
 * deadline) gets no verdict: the first export run there replays the rest itself, going on from the same progress.
 */

/** Who the replay is, as a request's `requested_by` and its events' actor (./personal-data.ts, where the run reads it). */
export { ERASURE_REPLAY_ACTOR } from './personal-data'

/** The states of a request whose log entry needs nothing: its erasure has finished, or is finishing. */
const CURRENT_STATES: readonly PersonalDataRequestState[] = ['running', 'settling', 'done']

/**
 * The states a restored request is found in before its erasure ran, which the replay moves to `running`. `cancelled`
 * too: a request the log names reached `done` once, so it was never cancelled before the backup; it is cancelled only
 * when someone cancelled the restored one since, which the log overrules.
 */
const BEFORE_RUN_STATES: readonly PersonalDataRequestState[] = ['requested', 'held', 'paused', 'blocked', 'cancelled']

/** What the replay needs. */
export interface ErasureReplayDeps {
    erasureLog: ErasureLogDeps
    /**
     * The provider, asked only where the restored database holds the person's addresses and not their id: whose account
     * holds each address now. Its id is the subject only when it hashes to the id the entry logged, so the account is
     * the erased person's own (kept by the provider under `accountErasure: 'keep'`), never someone the address passed to.
     */
    auth: Pick<AuthPort, 'findAccount'>
    /** The app's inventory; the seam's `personalData` unless a test passes one. */
    inventory?: AnyAppPersonalData | undefined
}

/** How one entry's replay ended. */
export type ErasureReplayOutcome =
    /** Its request is current after all (another tick got there first). */
    | 'current'
    /** Its request was missing, and was reopened `running` for the person the hashes matched. */
    | 'reopened'
    /** Its request was there before it ran, and was moved to `running`. */
    | 'resumed'
    /** Its request was missing and nothing in the tenant matched: reopened and closed `done`. */
    | 'reconciled'
    /** The entry could not be read as one: left alone. */
    | 'unreadable'

/** What the replay did, and left. */
export interface ErasureReplayResult extends DrainLeft {
    reopened: number
    resumed: number
    reconciled: number
    /** Entries that turned out current, or could not be read. */
    skipped: number
    /** Entries whose replay threw: each stays stale, and a later tick takes it again. */
    failed: number
}

/** A tenant's values, keyed by their hashes under the log's key. */
interface HashedCandidates {
    ids: ReadonlyMap<string, string>
    emails: ReadonlyMap<string, string>
}

/**
 * Replays every stale entry of every tenant's erasure log, at most `budget.maxItems` of them and none after its
 * deadline, one tenant's in turn. Returns what it did.
 */
export async function runErasureReplay(
    db: DbPort,
    now: Date,
    deps: ErasureReplayDeps,
    budget?: DrainBudget,
    verdicts?: ErasureLogVerdicts,
): Promise<ErasureReplayResult> {
    const limit = resolveDrainBudget(budget)
    if (!beforeDeadline(limit)) {
        return { reopened: 0, resumed: 0, reconciled: 0, skipped: 0, failed: 0, deferred: 0, stoppedBy: 'time' }
    }
    const tenants = await allTenantIds(db)
    const { counts, drained, left, failedIn, cut } = await replayTenants(db, now, deps, tenants, limit)
    if (verdicts) {
        for (const { id } of tenants) {
            // Failed: not clean, and not tried again this tick. Clean: not listed again this tick. Neither (left by the
            // bound or the deadline, or never listed): no verdict, for the tick's export runs to replay the rest.
            if (failedIn.has(id)) verdicts.set(id, { clean: false, told: false })
            else if (left.get(id) === 0 && !cut.has(id)) verdicts.set(id, { clean: true, told: false })
        }
    }
    return { ...counts, ...drained }
}

/**
 * Replays the stale entries of one tenant's erasure log, at most `budget.maxItems` of them and none after its deadline:
 * what an export's run does before it makes a copy (`runPersonalDataRequest`, safeinsights/sssb#388). True only when
 * the tenant is CLEAN: its log listed without failure, and every stale entry replayed (reopened, resumed, reconciled,
 * or found current), none left by the bound or the deadline and none failed; so every erasure a restore undid in the
 * tenant is open again.
 */
export async function replayTenantErasureLog(
    db: DbPort,
    tenantId: string,
    now: Date,
    deps: ErasureReplayDeps,
    budget: DrainBudget,
): Promise<boolean> {
    const limit = resolveDrainBudget(budget)
    if (!beforeDeadline(limit)) return false
    const { left, failedIn, cut } = await replayTenants(db, now, deps, [{ id: tenantId }], limit)
    return left.get(tenantId) === 0 && !failedIn.has(tenantId) && !cut.has(tenantId)
}

/**
 * How many entries one batch of the replay takes (`replayBatch`): one transaction reopens those of them in the common
 * case, a statement for their requests and one for their events, so each batch stays far under the RDS Data API's
 * parameter and response limits.
 */
const REPLAY_BATCH = 25

/** How many log entries the replay reads from the store at once, before it checks its deadline again. */
const ENTRY_READS_AT_ONCE = 8

/** A tenant's replay, ready to run its entries: its targets' entries, and what its finished scan matched to them. */
interface ReadyTenant {
    key: string
    entries: ReadonlyMap<string, ErasureLogEntry>
    candidates: HashedCandidates
}

/**
 * What preparing a tenant came to: ready to run its entries; or stopped, by its deadline (`time`), or because another
 * replay finished the tenant's scan and dropped it meanwhile (`raced`), with what it did kept for the next run.
 */
type Prepared = { ready: ReadyTenant } | { stopped: 'time' | 'raced' }

/** Thrown inside a scan's slice when the progress stored for a tenant does not open under the key: it starts again. */
class ReplayProgressUnreadableError extends Error {
    override name = 'ReplayProgressUnreadableError'
}

/**
 * The replay of `tenants`, one tenant's entries in turn, within `limit`: its counts, what it left (`drained`), and per
 * tenant the stale entries not replayed (`left`; a tenant never listed has none there), whether its listing or an
 * entry failed (`failedIn`), and whether it is unfinished for any other reason (`cut`: its listing, its reading of
 * entries or its scan stopped at the deadline, or another replay was finishing it).
 */
async function replayTenants(
    db: DbPort,
    now: Date,
    deps: ErasureReplayDeps,
    tenants: readonly { id: string }[],
    limit: DrainBudget,
): Promise<{
    counts: Omit<ErasureReplayResult, keyof DrainLeft>
    drained: DrainLeft
    left: ReadonlyMap<string, number>
    failedIn: ReadonlySet<string>
    cut: ReadonlySet<string>
}> {
    const counts = { reopened: 0, resumed: 0, reconciled: 0, skipped: 0, failed: 0 }
    const left = new Map<string, number>()
    const failedIn = new Set<string>()
    const cut = new Set<string>()
    // Whether a tenant was left unfinished by the deadline, not only by a race: what the result says stopped it.
    let timedOut = false
    const replayed = (tenantId: string) => left.set(tenantId, (left.get(tenantId) ?? 0) - 1)
    const perTenant = listingLimit(limit)
    const clock = limit.clock ?? Date.now
    // Entries left stale because their tenant was not ready to run them.
    let stopped = 0
    const ready = new Map<string, ReadyTenant>()
    // Per tenant, the entries whose replay ended: their targets are dropped once the drain is done.
    const finished = new Map<string, string[]>()
    const fail = (tenantId: string, warning: string) => {
        counts.failed += 1
        failedIn.add(tenantId)
        console.warn(warning)
    }
    // Entries listed to run, and started: the item bound counts entries (`run` below), so the drain is given none.
    let queuedEntries = 0
    let startedEntries = 0
    let stoppedByItems = false
    const drained = await drainFairly(
        tenants,
        { ...limit, maxItems: Number.POSITIVE_INFINITY },
        async (tenantId) => {
            try {
                // The item bound spent (it counts entries, which the drain does not see): nothing more is listed.
                if (Number.isFinite(limit.maxItems) && startedEntries >= limit.maxItems) {
                    stoppedByItems = true
                    return []
                }
                const listed = await staleEntriesWithin(db, deps.erasureLog, tenantId, limit)
                if (listed === null) {
                    // Listed past the deadline: nothing of it runs now, and it is not clean (a later run lists it again).
                    cut.add(tenantId)
                    timedOut = true
                    return []
                }
                const { stale, progress } = listed
                // All of them, listed or not: an entry the listing limit leaves keeps the tenant from being clean.
                left.set(tenantId, stale.length)
                if (stale.length === 0) {
                    // Progress an earlier replay left (its entries replayed, its targets never dropped: a run cut off in
                    // between) holds what its scan matched, sealed: deleted.
                    if (progress) await clearReplayProgress(db, tenantId)
                    return []
                }
                // Among several tenants, preparing one takes at most the listing's share of what is left of the window,
                // so a tenant whose scan takes many ticks never keeps the others' entries from being listed and run.
                const until =
                    tenants.length > 1 && Number.isFinite(limit.deadline)
                        ? clock() + (limit.deadline - clock()) * LISTING_SHARE
                        : limit.deadline
                const failedBefore = counts.failed
                const prepared = await prepareTenant(
                    db,
                    tenantId,
                    stale,
                    progress,
                    deps,
                    { ...limit, deadline: until },
                    fail,
                )
                if ('stopped' in prepared) {
                    // What it did is kept for the next run; the entries stay stale, and the tenant is not clean. An
                    // entry that failed to be read is counted as failed, not as deferred too.
                    stopped += stale.length - (counts.failed - failedBefore)
                    cut.add(tenantId)
                    if (prepared.stopped === 'time') timedOut = true
                    return []
                }
                const tenant = prepared.ready
                ready.set(tenantId, tenant)
                // Only the entries read and verified: one that could not be read failed above, and stays stale.
                const queue = stale.filter((id) => tenant.entries.has(id))
                // Shuffled before the bound, so entries that stay stale (one failing every tick) cannot take a tenant's
                // whole share tick after tick.
                const taken = perTenant === null ? queue : shuffled(queue, limit, (id) => id).slice(0, perTenant)
                queuedEntries += taken.length
                // In batches, each one transaction for its common case (`replayBatch`).
                const batches: string[][] = []
                for (let i = 0; i < taken.length; i += REPLAY_BATCH) batches.push(taken.slice(i, i + REPLAY_BATCH))
                return batches
            } catch (error) {
                // The database being unavailable is every tenant's: the tick stops and answers 503 (safeinsights/sssb#394).
                if (error instanceof DatabaseUnavailableError) throw error
                // One tenant's listing (the store, or the database) failing must not fail the tick, nor the drains after
                // the replay: counted, said, and listed again next tick.
                fail(
                    tenantId,
                    `SSSB personal data: the erasure log of tenant ${tenantId} could not be listed (${error instanceof Error ? error.name : 'error'})`,
                )
                return []
            }
        },
        (batch) => batch[0]!,
        async (batch, tenantId) => {
            const tenant = ready.get(tenantId)!
            // The item bound counts entries, not batches: a batch past it is cut, and what it leaves is deferred.
            const allowed = Number.isFinite(limit.maxItems) ? limit.maxItems - startedEntries : batch.length
            const taking = batch.slice(0, Math.max(0, allowed))
            if (taking.length < batch.length) stoppedByItems = true
            if (taking.length === 0) return
            startedEntries += taking.length
            const results = await replayBatch(
                db,
                tenantId,
                taking.map((requestId) => tenant.entries.get(requestId)!),
                deps,
                now,
                tenant,
                limit,
            )
            for (const result of results) {
                const { requestId } = result
                if ('unstarted' in result) {
                    // Its turn came past the deadline: not started, so deferred, and still stale.
                    startedEntries -= 1
                    timedOut = true
                    continue
                }
                if ('error' in result) {
                    const { error } = result
                    // The ids only: never a value of the entry, nor the error's message, which may quote one.
                    fail(
                        tenantId,
                        `SSSB personal data: the replay of erasure ${requestId} in tenant ${tenantId} failed (${error instanceof Error ? error.name : 'error'})`,
                    )
                    continue
                }
                replayed(tenantId)
                finished.set(tenantId, [...(finished.get(tenantId) ?? []), requestId])
                if (result.outcome === 'reopened') counts.reopened += 1
                else if (result.outcome === 'resumed') counts.resumed += 1
                else if (result.outcome === 'reconciled') counts.reconciled += 1
                else counts.skipped += 1
            }
        },
    )
    // A replayed entry's target goes: what the scan matched to it is now on its request. One that failed keeps it, so a
    // later run retries it without scanning again. Not said when it fails: a later replay that lists the tenant drops a
    // target whose entry is current, or the whole progress once nothing is stale.
    for (const [tenantId, requestIds] of finished) {
        try {
            await dropReplayTargets(db, tenantId, requestIds)
        } catch (error) {
            if (error instanceof DatabaseUnavailableError) throw error
        }
    }
    // A listing, a reading or a scan the deadline stopped is the deadline stopping the replay, whatever else was left.
    return {
        counts,
        drained: {
            // Every listed entry not started, by the deadline or the item bound, and those of tenants not ready.
            deferred: queuedEntries - startedEntries + stopped,
            stoppedBy: stoppedByItems ? 'items' : (drained.stoppedBy ?? (timedOut ? 'time' : null)),
        },
        left,
        failedIn,
        cut,
    }
}

/** The tenant's log entries whose request is not current, by request id, in id order. */
export async function staleEntries(db: DbPort, log: ErasureLogDeps, tenantId: string): Promise<string[]> {
    // Never null: with no deadline, nothing stops the listing.
    return (await staleEntriesWithin(db, log, tenantId, resolveDrainBudget(undefined)))!.stale
}

/**
 * `staleEntries`, within `limit`'s deadline: checked once the store has listed the log and before each query for which
 * of its entries are current; null once it has passed (the store's own list call is not cut short). With them, whether
 * the tenant holds replay progress (`progress`).
 */
async function staleEntriesWithin(
    db: DbPort,
    log: ErasureLogDeps,
    tenantId: string,
    limit: DrainBudget,
): Promise<{ stale: string[]; progress: boolean } | null> {
    const ids = await listErasureLog(log.storage, tenantId)
    if (!beforeDeadline(limit)) return null
    if (ids.length === 0) return { stale: [], progress: false }
    const found = await loggedRequestStates(db, tenantId, ids, () => !beforeDeadline(limit))
    if (found === null) return null
    const stale = ids.filter((id) => {
        const state = found.states.get(id)
        return state === undefined || !CURRENT_STATES.includes(state)
    })
    return { stale: stale.sort(), progress: found.progress }
}

/** The scan's reads, in order, and their digest. */
interface ScanPlan {
    reads: readonly PersonRead[]
    plan: string
}

/** Each database's scan plan, per inventory: computed once, since it changes only with the schema. */
const scanPlans = new WeakMap<DbPort, WeakMap<object, Promise<ScanPlan>>>()

/**
 * The scan's reads, in their fixed order (the framework's person columns, then each inventory entry's `match` columns),
 * and their digest. A table whose `id` is its primary key, alone (`family.idKeyedTables`: every framework table, and an
 * app's that copies the tenant-table pattern) is read by `id`; any other by value (`PersonRead`). Read from the
 * database's catalog once per process, inside a transaction of `tenantId`'s; a schema changed under a running server
 * (an index added) is seen when it restarts, as a deployment does.
 */
function scanPlanOf(db: DbPort, inventory: AnyAppPersonalData, tenantId: string): Promise<ScanPlan> {
    let byInventory = scanPlans.get(db)
    if (!byInventory) {
        byInventory = new WeakMap()
        scanPlans.set(db, byInventory)
    }
    const cache = byInventory
    let found = cache.get(inventory)
    if (!found) {
        found = db.withTenant(tenantId, async (trx) => {
            const columns = [...FRAMEWORK_PERSON_COLUMNS, ...inventoryPersonColumns(inventory)]
            const keyed = await family.idKeyedTables(trx, [...new Set(columns.map(({ table }) => table))])
            const reads = personReads(columns, (table) => keyed.has(table))
            return { reads, plan: createHash('sha256').update(JSON.stringify(reads)).digest('hex') }
        })
        cache.set(inventory, found)
        // Not kept when it fails: a later run asks again.
        found.catch(() => cache.delete(inventory))
    }
    return found
}

/** What a target's scan matched, as sealed in `found_sealed`. */
interface Found {
    user: string | null
    emails: string[]
}

/** The context a target's matches are sealed under: its tenant and request. */
const foundContext = (tenantId: string, requestId: string) => `found:${tenantId}:${requestId}`
/** The context a scan's position is sealed under: its tenant and the read it is in. */
const afterContext = (tenantId: string, readIndex: number) => `after:${tenantId}:${readIndex}`

/** A target's entry and matches, opened under `key`; throws `ReplayProgressUnreadableError` when either does not open. */
function openTarget(key: string, tenantId: string, target: ReplayTargetRow): { entry: ErasureLogEntry; found: Found } {
    const entry = parseErasureLogEntry(target.entry, { tenantId, requestId: target.requestId })
    if (!entry || !entrySignedWith(key, entry)) throw new ReplayProgressUnreadableError()
    if (target.foundSealed === null) return { entry, found: { user: null, emails: [] } }
    const opened = openReplayValue(key, foundContext(tenantId, target.requestId), target.foundSealed)
    if (opened === null) throw new ReplayProgressUnreadableError()
    const found = JSON.parse(opened) as Found
    return { entry, found: { user: found.user ?? null, emails: [...(found.emails ?? [])] } }
}

/** Says that a tenant's progress does not open under the key, and deletes it, to start again. */
async function restartUnreadableProgress(db: DbPort, tenantId: string): Promise<void> {
    console.warn(
        `SSSB personal data: the replay's progress in tenant ${tenantId} does not open under the erasure log's key; it starts again`,
    )
    await clearReplayProgress(db, tenantId)
}

/**
 * The tenant's replay up to its entries' run, going on from wherever an earlier one left it (safeinsights/sssb#401),
 * within `limit` (the caller's share of the window):
 *
 * 1. its progress is read (where `hasProgress` says there is any); a target whose entry is no longer stale is dropped,
 *    and progress that does not open under the key (it changed) is deleted, to start again;
 * 2. each stale entry it does not hold yet is read from the store (`ENTRY_READS_AT_ONCE` at a time, the deadline
 *    checked before each batch) and verified, and added as a target, which starts the scan again; one that is not an
 *    entry, or not one this key wrote, or that the store fails to give, fails, is said, and is read again next run;
 * 3. unless its scan is done for the targets it holds, the scan goes on from where it stopped, in one transaction, until
 *    it is done or the deadline passes.
 *
 * Returns the tenant ready to run its entries, with what the scan matched; or why it stopped.
 */
async function prepareTenant(
    db: DbPort,
    tenantId: string,
    stale: readonly string[],
    hasProgress: boolean,
    deps: ErasureReplayDeps,
    limit: DrainBudget,
    fail: (tenantId: string, warning: string) => void,
): Promise<Prepared> {
    if (!beforeDeadline(limit)) return { stopped: 'time' }
    const key = await deps.erasureLog.key()
    const staleIds = new Set(stale)
    let progress = hasProgress ? await readReplayProgress(db, tenantId) : { scan: null, targets: [] }
    let held: Map<string, { entry: ErasureLogEntry; found: Found }>
    try {
        held = new Map(progress.targets.map((target) => [target.requestId, openTarget(key, tenantId, target)]))
    } catch (error) {
        if (!(error instanceof ReplayProgressUnreadableError)) throw error
        await restartUnreadableProgress(db, tenantId)
        progress = { scan: null, targets: [] }
        held = new Map()
    }
    const gone = [...held.keys()].filter((id) => !staleIds.has(id))
    if (gone.length > 0) {
        await dropReplayTargets(db, tenantId, gone)
        for (const id of gone) held.delete(id)
    }

    const missing = stale.filter((id) => !held.has(id))
    const added: { requestId: string; entry: ErasureLogEntry }[] = []
    let reachedDeadline = false
    for (let i = 0; i < missing.length; i += ENTRY_READS_AT_ONCE) {
        if (!beforeDeadline(limit)) {
            reachedDeadline = true
            break
        }
        const batch = missing.slice(i, i + ENTRY_READS_AT_ONCE)
        const read = await Promise.allSettled(
            batch.map((requestId) =>
                readErasureLogEntry(deps.erasureLog.storage, erasureLogObjectKey(tenantId, requestId)),
            ),
        )
        read.forEach((result, n) => {
            const requestId = batch[n]!
            if (result.status === 'rejected') {
                const error = result.reason as unknown
                fail(
                    tenantId,
                    `SSSB personal data: the replay of erasure ${requestId} in tenant ${tenantId} failed (${error instanceof Error ? error.name : 'error'})`,
                )
            } else if (result.value === null) {
                // Never taken for "nothing to do": the person it logged would stay back after a restore.
                fail(
                    tenantId,
                    `SSSB personal data: erasure ${requestId} in tenant ${tenantId} has a log object that is not an entry`,
                )
            } else if (!entrySignedWith(key, result.value)) {
                // A changed key, or an object not written here: never taken for "nothing matched" (the entry stays
                // stale, and a later run reads it again).
                fail(
                    tenantId,
                    `SSSB personal data: the replay of erasure ${requestId} in tenant ${tenantId} failed (${ErasureLogKeyMismatchError.name})`,
                )
            } else {
                added.push({ requestId, entry: result.value })
            }
        })
    }
    const { reads, plan } = await scanPlanOf(db, deps.inventory ?? personalData, tenantId)
    if (added.length > 0) {
        await addReplayTargets(db, tenantId, plan, added)
        for (const { requestId, entry } of added) held.set(requestId, { entry, found: { user: null, emails: [] } })
    }
    if (reachedDeadline) return { stopped: 'time' }
    if (held.size === 0)
        return { ready: { key, entries: new Map(), candidates: { ids: new Map(), emails: new Map() } } }

    // A scan done for every target held, under this plan, reads nothing more: the entries run on what it matched.
    const scanDone = added.length === 0 && progress.scan?.done === true && progress.scan.plan === plan
    if (!scanDone) {
        if (!beforeDeadline(limit)) return { stopped: 'time' }
        let slice: Awaited<ReturnType<typeof advanceReplayScan>>
        try {
            slice = await advanceReplayScan(db, tenantId, (trx, scan, targets) =>
                scanSlice(trx, tenantId, key, { reads, plan }, scan, targets, held, limit),
            )
        } catch (error) {
            if (!(error instanceof ReplayProgressUnreadableError)) throw error
            await restartUnreadableProgress(db, tenantId)
            return { stopped: 'raced' }
        }
        // Its scan's row went with its last target meanwhile (another replay finished the tenant): the next run lists it
        // again.
        if (slice === null) return { stopped: 'raced' }
        if (!slice.done) return { stopped: 'time' }
    }
    const entries = new Map<string, ErasureLogEntry>()
    const ids = new Map<string, string>()
    const emails = new Map<string, string>()
    for (const [requestId, { entry, found }] of held) {
        if (!staleIds.has(requestId)) continue
        entries.set(requestId, entry)
        if (found.user !== null) ids.set(entry.user, found.user)
        for (const email of found.emails) emails.set(hashErasedAddress(key, tenantId, email), email)
    }
    return { ready: { key, entries, candidates: { ids, emails } } }
}

/**
 * One slice of a tenant's scan, inside the transaction `advanceReplayScan` opened with the scan's row locked: the
 * targets as they are now (another replay may have added some, or matched more), the scan from its stored position
 * (from the start under another plan), every value it reads hashed under `key` and matched against the targets' hashes,
 * until the scan is done or `limit`'s deadline passes. Updates `held` with every target's matches. A scan already done
 * under this plan (another replay finished it) reads nothing.
 */
async function scanSlice(
    trx: Transaction<DB>,
    tenantId: string,
    key: string,
    { reads, plan }: ScanPlan,
    scan: ReplayScanRow,
    targets: readonly ReplayTargetRow[],
    held: Map<string, { entry: ErasureLogEntry; found: Found }>,
    limit: DrainBudget,
): Promise<ReplayScanSlice> {
    const current = new Map(targets.map((target) => [target.requestId, openTarget(key, tenantId, target)]))
    for (const [requestId, target] of current) held.set(requestId, target)
    const samePlan = scan.plan === plan
    if (samePlan && scan.done) return { ...scan, plan, found: new Map() }
    let position: ScanPosition = { readIndex: 0, after: null }
    if (samePlan && scan.afterSealed !== null) {
        const after = openReplayValue(key, afterContext(tenantId, scan.readIndex), scan.afterSealed)
        if (after === null) throw new ReplayProgressUnreadableError()
        position = { readIndex: scan.readIndex, after }
    } else if (samePlan) {
        position = { readIndex: scan.readIndex, after: null }
    }
    // What each target's hashes are of: `entry.user` for its id, each of `entry.emails` for its addresses.
    const byId = new Map<string, string[]>()
    const byEmail = new Map<string, string[]>()
    for (const [requestId, { entry }] of current) {
        byId.set(entry.user, [...(byId.get(entry.user) ?? []), requestId])
        for (const hash of entry.emails) byEmail.set(hash, [...(byEmail.get(hash) ?? []), requestId])
    }
    const changed = new Set<string>()
    const next = await scanPersonValues(
        trx,
        tenantId,
        reads,
        position,
        ({ ids, emails }) => {
            for (const id of new Set(ids)) {
                for (const requestId of byId.get(hashErasedId(key, tenantId, id)) ?? []) {
                    current.get(requestId)!.found.user = id
                    changed.add(requestId)
                }
            }
            for (const email of new Set(emails)) {
                for (const requestId of byEmail.get(hashErasedAddress(key, tenantId, email)) ?? []) {
                    const { found } = current.get(requestId)!
                    if (!found.emails.includes(email)) {
                        found.emails.push(email)
                        changed.add(requestId)
                    }
                }
            }
        },
        () => !beforeDeadline(limit),
    )
    return {
        plan,
        readIndex: next === null ? reads.length : next.readIndex,
        afterSealed:
            next === null || next.after === null
                ? null
                : sealReplayValue(key, afterContext(tenantId, next.readIndex), next.after),
        done: next === null,
        found: new Map(
            [...changed].map((requestId) => [
                requestId,
                sealReplayValue(key, foundContext(tenantId, requestId), JSON.stringify(current.get(requestId)!.found)),
            ]),
        ),
    }
}

/**
 * Replays one entry of the tenant's log (the module's comment says what each case does), read and verified under `key`
 * already (`prepareTenant`), with what the tenant's finished scan matched (`candidates`). Throws what the database or
 * the provider throws: the entry stays stale, the tick warns, and a later tick takes it again.
 */
async function replayEntry(
    db: DbPort,
    tenantId: string,
    entry: ErasureLogEntry,
    deps: ErasureReplayDeps,
    now: Date,
    tenant: Pick<ReadyTenant, 'key' | 'candidates'>,
): Promise<ErasureReplayOutcome> {
    const { requestId } = entry
    const { key, candidates } = tenant
    const there = await loggedRequests(db, tenantId, [requestId], [entry.pseudonym])
    const own = there.find((row) => row.id === requestId) ?? there.find((row) => row.pseudonym === entry.pseudonym)
    if (own && CURRENT_STATES.includes(own.state)) return 'current'
    let userId = candidates.ids.get(entry.user) ?? null
    const emails = matchedEmails(entry, candidates)

    const revive = own?.state === 'cancelled' && own.subjectUserId === null
    if (own && !revive) return resumeRestored(db, tenantId, own.id, { entry, key, emails, now })

    const matched = userId !== null || emails.length > 0
    if (userId === null && emails.length > 0) userId = await loggedHolder(db, tenantId, deps, key, entry, emails)
    // An id no row holds where only addresses matched (the module's comment says why).
    const subjectUserId = userId ?? `replay-${newErasureToken().slice('erased:'.length)}`

    if (own && revive) {
        // Cancelled after the restore, and the person erased since by another request (which nulls the subject of
        // their finished ones). Whatever the restored database still holds that the entry names (an address the person
        // had then and not since, say) is erased under this request again; with nothing left, it is closed. Either
        // way the entry is current, and read no more.
        // Each move and its `-replayed` event are one transaction (`withEvent`): both are written, or neither is.
        const replayed = { from: 'cancelled', logged: entry.requestId }
        if (!matched) {
            const closed = await withEvent(db, tenantId, replayed, (port) =>
                transitionPersonalDataRequest(port, tenantId, own.id, { from: 'cancelled', to: 'done' }),
            )
            return closed ? 'reconciled' : 'current'
        }
        const moving = { event: false }
        const reviveAs = (subject: string) =>
            withEvent(
                db,
                tenantId,
                replayed,
                (port) =>
                    reviveCancelledErasure(port, tenantId, own.id, {
                        subjectUserId: subject,
                        subjectEmails: emails,
                        unlinked: newErasureToken(),
                        nextRunAt: now,
                    }),
                moving,
            )
        let revived: Awaited<ReturnType<typeof reviveAs>>
        try {
            revived = await reviveAs(subjectUserId)
        } catch (error) {
            // The person has another erasure open (the open index admits one per subject), which erases them by their
            // id: this one takes the addresses alone, under a stand-in. Not where the event failed: the revival was
            // rolled back with it, and a later tick revives it again. Not the database being unavailable, which says
            // nothing of another erasure (safeinsights/sssb#394): the tick stops, and a later one revives it.
            if (userId === null || moving.event || error instanceof DatabaseUnavailableError) throw error
            revived = await reviveAs(`replay-${newErasureToken().slice('erased:'.length)}`)
        }
        return revived ? 'resumed' : 'current'
    }
    let opened: Awaited<ReturnType<typeof openPersonalDataRequest>>
    try {
        // Reopened with its `-requested` event, in one transaction (safeinsights/sssb#683): a reopened request without
        // it would be taken by the run for one an operator started, and recorded so.
        opened = await openPersonalDataRequest(
            db,
            tenantId,
            {
                id: requestId,
                kind: 'erase',
                subjectUserId,
                subjectEmails: emails,
                requestedBy: ERASURE_REPLAY_ACTOR,
                state: 'running',
                pseudonym: entry.pseudonym,
                unlinked: newErasureToken(),
                nextRunAt: now,
                createdAt: now,
            },
            (trx, reopened) =>
                recordReplayEvent(portIn(db, tenantId, trx), tenantId, reopened, 'requested', {
                    by: 'replay',
                    matched,
                    ...(userId === null && matched && { matchedId: false }),
                }),
        )
    } catch (error) {
        // Another tick reopened this entry first (its id is taken): converge on that row. Where the event failed,
        // nothing was written, and a later tick reopens it.
        if (!(await getPersonalDataRequest(db, tenantId, requestId))) throw error
        return resumeRestored(db, tenantId, requestId, { entry, key, emails, now })
    }
    const { request, created } = opened
    if (!created) {
        // Another open erasure of the same person (one the backup holds from before this one, or another tick's
        // reopening of this entry): it is the one to run.
        return resumeRestored(db, tenantId, request.id, { entry, key, emails, now })
    }
    if (matched) return 'reopened'
    const closed = await transitionPersonalDataRequest(db, tenantId, request.id, {
        from: 'running',
        to: 'done',
        fields: { nextRunAt: null },
        ifNextRunAt: now,
    })
    // A run that claimed it first (this tick's drain, reached before the close) erases nothing, and ends it as well.
    return closed ? 'reconciled' : 'current'
}

/** The addresses the tenant's values hold whose hashes the entry holds, sorted. */
function matchedEmails(entry: ErasureLogEntry, candidates: HashedCandidates): string[] {
    return [
        ...new Set(
            entry.emails.flatMap((hash) => {
                const email = candidates.emails.get(hash)
                return email === undefined ? [] : [email]
            }),
        ),
    ].sort()
}

/**
 * How one entry of a batch ended: its outcome, the error its replay threw, or `unstarted` when the deadline had passed
 * before its turn (it stays stale, and counts as deferred).
 */
type BatchResult = { requestId: string } & (
    { outcome: ErasureReplayOutcome } | { error: unknown } | { unstarted: true }
)

/**
 * Replays a batch of a tenant's entries (safeinsights/sssb#842). The common case after a restore, an entry whose
 * request the database does not hold (by its id or its pseudonym) and whose person the scan matched by id, is reopened
 * with the batch's others like it in ONE transaction (`reopenReplayedErasures`), each with its `-requested` event, as
 * `replayEntry` would reopen it. Every other entry, and any the batch's insert skipped (an id another tick took, a person
 * with another open erasure), is replayed on its own by `replayEntry`, which converges as it always did. Where the
 * batch's lookup or its transaction fails, nothing of it was written, and each entry is replayed on its own. The deadline
 * is checked before each entry replayed on its own, as the drain checks it before each batch: one past it is left
 * `unstarted`. So only the batch's one transaction can start after the deadline (when its lookup ran past it); no
 * entry's own replay does, though one started before it may run past it. Throws only
 * `DatabaseUnavailableError`; each entry's own failure is in its result.
 */
async function replayBatch(
    db: DbPort,
    tenantId: string,
    entries: readonly ErasureLogEntry[],
    deps: ErasureReplayDeps,
    now: Date,
    tenant: Pick<ReadyTenant, 'key' | 'candidates'>,
    limit: DrainBudget,
): Promise<BatchResult[]> {
    const results: BatchResult[] = []
    const alone: ErasureLogEntry[] = []
    const batch: { entry: ErasureLogEntry; userId: string; emails: string[] }[] = []
    let there: Awaited<ReturnType<typeof loggedRequests>> | null = null
    try {
        there = await loggedRequests(
            db,
            tenantId,
            entries.map((entry) => entry.requestId),
            entries.map((entry) => entry.pseudonym),
        )
    } catch (error) {
        if (error instanceof DatabaseUnavailableError) throw error
    }
    for (const entry of entries) {
        const own =
            there === null
                ? undefined
                : (there.find((row) => row.id === entry.requestId) ??
                  there.find((row) => row.pseudonym === entry.pseudonym))
        const userId = tenant.candidates.ids.get(entry.user)
        if (there === null || own !== undefined || userId === undefined) alone.push(entry)
        else batch.push({ entry, userId, emails: matchedEmails(entry, tenant.candidates) })
    }
    if (batch.length > 0) {
        let opened: ReadonlySet<string> = new Set()
        try {
            const requests = await reopenReplayedErasures(
                db,
                tenantId,
                batch.map(({ entry, userId, emails }) => ({
                    id: entry.requestId,
                    subjectUserId: userId,
                    subjectEmails: emails,
                    pseudonym: entry.pseudonym,
                    unlinked: newErasureToken(),
                    now,
                })),
            )
            opened = new Set(requests.map((request) => request.id))
        } catch (error) {
            // Nothing of the batch was written: each entry is replayed on its own below.
            if (error instanceof DatabaseUnavailableError) throw error
        }
        for (const { entry } of batch) {
            if (opened.has(entry.requestId)) results.push({ requestId: entry.requestId, outcome: 'reopened' })
            else alone.push(entry)
        }
    }
    for (const entry of alone) {
        if (!beforeDeadline(limit)) {
            results.push({ requestId: entry.requestId, unstarted: true })
            continue
        }
        try {
            results.push({
                requestId: entry.requestId,
                outcome: await replayEntry(db, tenantId, entry, deps, now, tenant),
            })
        } catch (error) {
            if (error instanceof DatabaseUnavailableError) throw error
            results.push({ requestId: entry.requestId, error })
        }
    }
    return results
}

/**
 * A request the log names that the database holds: current (`running`, `settling`, `done`) needs nothing; one before its
 * run is moved to `running`, due now, with a `-replayed` event naming the entry (`logged`), and the addresses the entry
 * matched among the tenant's values added to its own (the person may have had an address since the request opened,
 * which the first run found through the provider and the provider may no longer have). It must be the entry's person:
 * its subject's id, or one of its addresses, hashes to one the entry holds; anything else is refused, as is a state that
 * cannot precede a finished erasure.
 */
async function resumeRestored(
    db: DbPort,
    tenantId: string,
    id: string,
    found: { entry: ErasureLogEntry; key: string; emails: readonly string[]; now: Date; convergeOnce?: boolean },
): Promise<ErasureReplayOutcome> {
    const { entry, key, emails, now } = found
    // Converged on another open request at most once: that one is resumed on its own terms.
    const mayConverge = found.convergeOnce !== false
    const row = await getPersonalDataRequest(db, tenantId, id)
    if (!row) throw new Error("SSSB personal data: a logged erasure's request vanished while the replay read it")
    if (CURRENT_STATES.includes(row.state)) return 'current'
    if (!BEFORE_RUN_STATES.includes(row.state) || row.subjectUserId === null) {
        throw new Error(
            `SSSB personal data: a logged erasure's request is ${row.state}, which no erasure finishes from`,
        )
    }
    const own = row.subjectEmails ?? []
    const samePerson =
        hashErasedId(key, tenantId, row.subjectUserId) === entry.user ||
        own.some((email) => entry.emails.includes(hashErasedAddress(key, tenantId, email)))
    if (!samePerson) {
        throw new Error("SSSB personal data: a logged erasure's request names someone the entry does not")
    }
    let moved: Awaited<ReturnType<typeof transitionPersonalDataRequest>>
    // The move and its `-replayed` event are one transaction (`withEvent`): a request the run finds `running` carries
    // the event that marks it the replay's, or the move was rolled back with the event and the request is still where
    // it was, for a later tick to resume. The same holds on the request the replay converges on, whose event names this
    // entry (`logged`).
    const moving = { event: false }
    try {
        moved = await withEvent(
            db,
            tenantId,
            { from: row.state, logged: entry.requestId },
            (port) =>
                transitionPersonalDataRequest(port, tenantId, row.id, {
                    from: row.state,
                    to: 'running',
                    fields: {
                        nextRunAt: now,
                        pauseReason: null,
                        lastError: null,
                        attempts: 0,
                        subjectEmails: [...new Set([...own.map((email) => email.toLowerCase()), ...emails])].sort(),
                        // A fresh unlinked token: nothing was written with the old one in this database (the erasure
                        // never ran here), and a cancelled request no longer has one.
                        unlinked: newErasureToken(),
                    },
                }),
            moving,
        )
    } catch (error) {
        // The event failed: nothing was written, and a later tick resumes the request.
        if (moving.event) throw error
        // A cancelled request whose person has opened another erasure since: the open index admits one. That one is
        // the person's erasure to run; this entry is replayed under its own row once it is no longer open.
        const open =
            row.state === 'cancelled'
                ? await findOpenPersonalDataRequest(db, tenantId, 'erase', row.subjectUserId)
                : null
        if (!open || open.id === row.id || !mayConverge) throw error
        return resumeRestored(db, tenantId, open.id, { ...found, convergeOnce: false })
    }
    if (!moved) {
        // Moved meanwhile: by another tick's replay (now `running`), or by a person or an operator (a pause, a cancel),
        // which a later tick reads again.
        const after = await getPersonalDataRequest(db, tenantId, row.id)
        if (after && CURRENT_STATES.includes(after.state)) return 'current'
        throw new Error("SSSB personal data: a logged erasure's request moved while the replay resumed it")
    }
    return 'resumed'
}

/**
 * A move of the replay's (`move`, given a port) and, when it moved a request, that request's `-replayed` event with
 * `detail`, in ONE tenant transaction: both commit, or neither does. A request the replay moved on without its event
 * would be taken by the run for a first pass of its own (`log`, ./personal-data.ts), which keeps no address by the
 * entry. Sets `moving.event` once the move is done and the event is being written, so a caller can tell a failed event
 * (nothing written, retried by a later tick) from a failed move.
 */
async function withEvent(
    db: DbPort,
    tenantId: string,
    detail: Record<string, string>,
    move: (port: DbPort) => Promise<PersonalDataRequest | null>,
    moving: { event: boolean } = { event: false },
): Promise<PersonalDataRequest | null> {
    return inOneTransaction(db, tenantId, async (port) => {
        const moved = await move(port)
        if (!moved) return null
        moving.event = true
        await recordReplayEvent(port, tenantId, moved, 'replayed', detail)
        return moved
    })
}

/**
 * `work` inside one transaction of `tenantId`'s: the port it is handed runs every `withTenant` in that transaction (and
 * refuses another tenant), so the db functions it calls with that port commit together or not at all.
 */
async function inOneTransaction<T>(db: DbPort, tenantId: string, work: (port: DbPort) => Promise<T>): Promise<T> {
    return db.withTenant(tenantId, (trx) => work(portIn(db, tenantId, trx)))
}

/** A port whose every `withTenant` runs in `trx`, an open transaction of `tenantId`'s, and refuses another tenant. */
function portIn(db: DbPort, tenantId: string, trx: Transaction<DB>): DbPort {
    const now = db.now?.bind(db)
    return {
        isolation: db.isolation,
        getDb: () => trx,
        withTenant: <U>(id: string, fn: (inner: Transaction<DB>) => Promise<U>): Promise<U> => {
            if (id !== tenantId) {
                return Promise.reject(new Error('SSSB personal data: one transaction holds one tenant'))
            }
            return fn(trx)
        },
        ready: () => db.ready(),
        migrateToLatest: () => db.migrateToLatest(),
        ...(now && { now }),
    }
}

/**
 * The erased person's own account where the restored database holds only their addresses: the provider is asked whose
 * account holds each, and its id is taken only when it hashes to the id the entry logged (an account the provider kept,
 * `accountErasure: 'keep'`). An address now held by someone else gives null: that person was never erased.
 */
async function loggedHolder(
    db: DbPort,
    tenantId: string,
    deps: ErasureReplayDeps,
    key: string,
    entry: ErasureLogEntry,
    emails: readonly string[],
): Promise<string | null> {
    const tenantSlug = await tenantSlugForId(db, tenantId)
    if (!tenantSlug) return null
    let failure: unknown = null
    for (const email of emails) {
        let holder: Awaited<ReturnType<typeof deps.auth.findAccount>>
        try {
            holder = await deps.auth.findAccount(tenantSlug, { email })
        } catch (error) {
            // Several accounts hold it (the port refuses to choose), or the provider failed: the next address may
            // still name the kept account.
            failure = error
            continue
        }
        if (holder && hashErasedId(key, tenantId, holder.id) === entry.user) return holder.id
    }
    // None named it, and one could not be asked: thrown, so the entry stays stale and a later tick asks again, rather
    // than settling for the stand-in id for good (the run would then keep none of the kept account's addresses).
    if (failure !== null) throw failure
    return null
}
