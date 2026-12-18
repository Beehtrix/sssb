import { personalData } from '@sssb/app-config/personal-data'
import type { Transaction } from 'kysely'
import type { AnyAppPersonalData } from '../core/personal-data'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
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
    CandidateScanStoppedError,
    FRAMEWORK_PERSON_COLUMNS,
    inventoryPersonColumns,
    LOGGED_REQUESTS_CHUNK,
    loggedRequests,
    personCandidates,
} from '../db/personal-data-replay'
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
    readErasureLogEntry,
} from './erasure-log'
import { ERASURE_REPLAY_ACTOR, type ErasureLogVerdicts, recordReplayEvent } from './personal-data'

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
 * is listed again next tick. A tenant's values are read (in pages, `CANDIDATES_PAGE`) and hashed at most once per
 * replay (the tick's, or an export run's of its tenant), when it has a stale entry, each (table, column) once for the
 * ids and the addresses it may hold. The listing grows with every erasure ever logged, restore or not. The deadline is
 * checked between tenants and between entries, within a tenant's listing after the store's list call and before each
 * query for which entries are current, and within the read of a tenant's values before each page: past it, that
 * tenant's listing or read stops, nothing more of it is replayed (an entry whose values were being read is left stale,
 * never taken for "nothing matched", and counts as `deferred`), and it is not clean. No query, and no store's list
 * call, is cut short (safeinsights/sssb#101, C-H2).
 *
 * THE TICK'S VERDICTS. Given the tick's verdicts (`ErasureLogVerdicts`, ./personal-data.ts), the replay records each
 * tenant it found clean (listed, every stale entry replayed) and each where a listing or an entry failed, so the tick's
 * export runs there neither list the log again nor try what just failed. A tenant it did not finish (its bound, its
 * deadline) gets no verdict: the first export run there replays the rest itself.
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
 * The replay of `tenants`, one tenant's entries in turn, within `limit`: its counts, what it left (`drained`), and per
 * tenant the stale entries not replayed (`left`; a tenant never listed has none there), whether its listing or an
 * entry failed (`failedIn`), and whether its listing stopped at the deadline (`cut`).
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
    const replayed = (tenantId: string) => left.set(tenantId, (left.get(tenantId) ?? 0) - 1)
    const perTenant = listingLimit(limit)
    // Entries left stale because the read of their tenant's values stopped at the deadline.
    let stopped = 0
    const hashed = new Map<string, Promise<HashedCandidates>>()
    const candidatesOf = (tenantId: string, key: string): Promise<HashedCandidates> => {
        let found = hashed.get(tenantId)
        if (!found) {
            found = hashCandidates(db, tenantId, deps, key, () => !beforeDeadline(limit))
            hashed.set(tenantId, found)
        }
        return found
    }
    const drained = await drainFairly(
        tenants,
        limit,
        async (tenantId) => {
            try {
                const stale = await staleEntriesWithin(db, deps.erasureLog, tenantId, limit)
                if (stale === null) {
                    // Listed past the deadline: nothing of it runs now, and it is not clean (a later run lists it again).
                    cut.add(tenantId)
                    return []
                }
                // All of them, listed or not: an entry the listing limit leaves keeps the tenant from being clean.
                left.set(tenantId, stale.length)
                // Shuffled before the bound, so entries that stay stale (one failing every tick) cannot take a tenant's
                // whole share tick after tick.
                return perTenant === null ? stale : shuffled(stale, limit, (id) => id).slice(0, perTenant)
            } catch (error) {
                // The database being unavailable is every tenant's: the tick stops and answers 503 (safeinsights/sssb#394).
                if (error instanceof DatabaseUnavailableError) throw error
                // One tenant's listing (the store, or the database) failing must not fail the tick, nor the drains after
                // the replay: counted, said, and listed again next tick.
                counts.failed += 1
                failedIn.add(tenantId)
                console.warn(
                    `SSSB personal data: the erasure log of tenant ${tenantId} could not be listed (${error instanceof Error ? error.name : 'error'})`,
                )
                return []
            }
        },
        (requestId) => requestId,
        async (requestId, tenantId) => {
            try {
                const outcome = await replayEntry(db, tenantId, requestId, deps, now, candidatesOf)
                if (outcome !== 'unreadable') replayed(tenantId)
                if (outcome === 'reopened') counts.reopened += 1
                else if (outcome === 'resumed') counts.resumed += 1
                else if (outcome === 'reconciled') counts.reconciled += 1
                else if (outcome === 'unreadable') {
                    // Never taken for "nothing to do": the person it logged would stay back after a restore.
                    counts.failed += 1
                    failedIn.add(tenantId)
                    console.warn(
                        `SSSB personal data: erasure ${requestId} in tenant ${tenantId} has a log object that is not an entry`,
                    )
                } else counts.skipped += 1
            } catch (error) {
                if (error instanceof DatabaseUnavailableError) throw error
                if (error instanceof CandidateScanStoppedError) {
                    // The deadline, not a failure: the entry stays stale, the tenant is not clean, and a later replay
                    // reads its values again.
                    stopped += 1
                    cut.add(tenantId)
                    return
                }
                counts.failed += 1
                failedIn.add(tenantId)
                // The ids only: never a value of the entry, nor the error's message, which may quote one.
                console.warn(
                    `SSSB personal data: the replay of erasure ${requestId} in tenant ${tenantId} failed (${error instanceof Error ? error.name : 'error'})`,
                )
            }
        },
    )
    // A listing or a read the deadline stopped is the deadline stopping the replay, whatever else was left.
    return {
        counts,
        drained: {
            deferred: drained.deferred + stopped,
            stoppedBy: cut.size > 0 && drained.stoppedBy === null ? 'time' : drained.stoppedBy,
        },
        left,
        failedIn,
        cut,
    }
}

/** The tenant's log entries whose request is not current, by request id, in id order. */
export async function staleEntries(db: DbPort, log: ErasureLogDeps, tenantId: string): Promise<string[]> {
    // Never null: with no deadline, nothing stops the listing.
    return (await staleEntriesWithin(db, log, tenantId, resolveDrainBudget(undefined)))!
}

/**
 * `staleEntries`, within `limit`'s deadline: checked once the store has listed the log and before each query for which
 * of its entries are current; null once it has passed (the store's own list call is not cut short).
 */
async function staleEntriesWithin(
    db: DbPort,
    log: ErasureLogDeps,
    tenantId: string,
    limit: DrainBudget,
): Promise<string[] | null> {
    const ids = await listErasureLog(log.storage, tenantId)
    if (!beforeDeadline(limit)) return null
    if (ids.length === 0) return []
    const current = new Set<string>()
    for (let i = 0; i < ids.length; i += LOGGED_REQUESTS_CHUNK) {
        if (i > 0 && !beforeDeadline(limit)) return null
        for (const row of await loggedRequests(db, tenantId, ids.slice(i, i + LOGGED_REQUESTS_CHUNK))) {
            if (CURRENT_STATES.includes(row.state)) current.add(row.id)
        }
    }
    return ids.filter((id) => !current.has(id)).sort()
}

/**
 * Every value of the tenant that could name a person, keyed by its hash under the log's `key` (the entry's caller has
 * read it). Throws `CandidateScanStoppedError` once `stop` says so before a read.
 */
async function hashCandidates(
    db: DbPort,
    tenantId: string,
    deps: ErasureReplayDeps,
    key: string,
    stop?: () => boolean,
): Promise<HashedCandidates> {
    const inventory = deps.inventory ?? personalData
    const found = await personCandidates(
        db,
        tenantId,
        [...FRAMEWORK_PERSON_COLUMNS, ...inventoryPersonColumns(inventory)],
        undefined,
        stop,
    )
    return {
        ids: new Map([...found.ids].map((id) => [hashErasedId(key, tenantId, id), id])),
        emails: new Map([...found.emails].map((email) => [hashErasedAddress(key, tenantId, email), email])),
    }
}

/**
 * Replays one entry of the tenant's log (the module's comment says what each case does). Throws what the store or the
 * database throws, and `ErasureLogKeyMismatchError` for an entry whose MAC does not verify under the deployment's key (a
 * changed key, or an object not written here), which is never taken for "nothing matched": the entry stays stale, the
 * tick warns, and a later tick takes it again.
 */
async function replayEntry(
    db: DbPort,
    tenantId: string,
    requestId: string,
    deps: ErasureReplayDeps,
    now: Date,
    candidatesOf: (tenantId: string, key: string) => Promise<HashedCandidates> = (id, key) =>
        hashCandidates(db, id, deps, key),
): Promise<ErasureReplayOutcome> {
    const entry = await readErasureLogEntry(deps.erasureLog.storage, erasureLogObjectKey(tenantId, requestId))
    if (!entry) return 'unreadable'
    const key = await deps.erasureLog.key()
    if (!entrySignedWith(key, entry)) {
        throw new ErasureLogKeyMismatchError('SSSB erasure log: an entry was not written with this key')
    }

    const there = await loggedRequests(db, tenantId, [requestId], [entry.pseudonym])
    const own = there.find((row) => row.id === requestId) ?? there.find((row) => row.pseudonym === entry.pseudonym)
    if (own && CURRENT_STATES.includes(own.state)) return 'current'
    const candidates = await candidatesOf(tenantId, key)
    let userId = candidates.ids.get(entry.user) ?? null
    const emails = [
        ...new Set(
            entry.emails.flatMap((hash) => {
                const email = candidates.emails.get(hash)
                return email === undefined ? [] : [email]
            }),
        ),
    ].sort()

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
