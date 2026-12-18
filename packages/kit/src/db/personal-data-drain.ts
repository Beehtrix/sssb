import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
    listingLimit,
    resolveDrainBudget,
} from './drain-budget'
import { type PersonalDataRequestKind, type PersonalDataRequestState } from './personal-data'
import { ERASING_STATES } from './personal-data-export'
import { allTenantIds } from './tenant-lookup'

/**
 * The scheduled tick's personal-data drain (safeinsights/sssb#101): it starts every request that is due, an erasure or
 * an export, in every tenant, bounded and fair across tenants as the tick's other drains are (./drain-budget.ts).
 *
 * What runs a request is injected (`run`: the service's `runPersonalDataRequest`,
 * `@sssb/kit/server-lib/personal-data`), as `runDueDeliveries` takes its dispatch, so this module stays in the db
 * layer. A request is due when its `next_run_at` has passed: a held erasure's is its `hold_until` (the service sets
 * both), a running, blocked or settling one's is its backoff or its settle time; an export asked for is due at once, a
 * running one at its backoff, a done one at its copy's expiry, a blocked one 7 days after it blocked (to be cancelled),
 * and an ended (`cancelled`, `expired`) one at its cleanup run, until that has confirmed its copies gone. The run claims
 * the request before it works on it, so a request two overlapping ticks both list runs once.
 *
 * The tick calls it twice, a kind at a time (`kinds`, which every caller names), around the replay after a backup
 * restore (../server-lib/personal-data-tick.ts, safeinsights/sssb#388): erasures before the replay, exports after it,
 * so an export a restore brought back meets the erasure the replay has just reopened and is cancelled. Whether a copy
 * may be made is its run's to say, though: where the tick's replay did not finish its tenant, the run replays that
 * tenant's log itself first (../server-lib/personal-data.ts). The export half also lists a `done` export whose person
 * has an erasure running even before its copy's time is up (its run expires it), unless an earlier such run failed and
 * backed it off.
 */

/** The states the drain starts an erasure from. */
const DUE_STATES: readonly PersonalDataRequestState[] = ['held', 'running', 'blocked', 'settling']

/**
 * The states the drain starts an export from: one to make; a done one whose copy is to be deleted; a blocked one nobody
 * asked for again in time, to be cancelled; and a cancelled or expired one, due for its cleanup run until that has
 * confirmed its copies gone.
 */
const EXPORT_DUE_STATES: readonly PersonalDataRequestState[] = [
    'requested',
    'running',
    'done',
    'blocked',
    'cancelled',
    'expired',
]

/**
 * How one run ended, as the drain counts it. `failed`: a step threw, and the request is backed off. `deferred`: a run
 * that left its request for a later tick, skipped with a reason: an export that waits for its tenant's erasure log to
 * be replayed (`last_error` `export.replay`, nothing of the person read, no attempt spent); an export to make left
 * unclaimed with too little of the tick left for its copy (`export.deadline`, nothing written); an erasure released at its
 * deadline (`last_error` `erase.deadline`: no attempt spent and due at once, but for a release straight after a
 * release that finished none of step 3's calls, which keeps its attempt and is backed off); or an erasure left for the
 * replay after a backup restore to resume (`last_error` `erase.replay`, no attempt spent).
 */
export type PersonalDataRunCount = 'ran' | 'failed' | 'deferred'

/**
 * How long a request may stay due before the drain counts it overdue (safeinsights/sssb#485): a day. A request is due
 * from its `next_run_at`; one a run moved on, or backed off after a failure, has a later one, so what stays due past a
 * day is one that no tick ran: a tick whose windows were always spent before it, an export left for time on every tick
 * that reached it (`export.deadline`, which writes nothing), or one waiting for its tenant's erasure log to be replayed
 * (`export.replay`, which keeps its `next_run_at`). An erasure a run released due at once (`erase.deadline`,
 * `erase.replay`) is due from that run, and one that keeps failing or waits for the replay is the operators' notice's
 * (safeinsights/sssb#379).
 */
export const PERSONAL_DATA_OVERDUE_MS = 24 * 60 * 60_000

/** What the drain did, and what it left. */
export interface PersonalDataDrainResult extends DrainLeft {
    /**
     * Requests a run moved on (blocked, still pending, settling, or done; an export made, blocked, cancelled, expired or
     * cleaned up),
     * announced (a hold its start never announced, restarted), or found nothing to do with (`skipped`).
     */
    ran: number
    /** Requests whose run failed: each stays where it was, backed off, with its error code. */
    failed: number
    /**
     * Due rows the drain listed and did not start, and those whose run left them due for a later tick (`deferred`); the
     * next tick lists them again. A lower bound, as `DrainLeft`'s.
     */
    deferred: number
    /**
     * Due requests the drain listed whose `next_run_at` is `PERSONAL_DATA_OVERDUE_MS` or more before `now`, run this tick
     * or not (safeinsights/sssb#485). A lower bound, as `deferred`: a tenant the drain did not list is not counted, nor a
     * request past the listing's limit, which takes each tenant's oldest first. Counted on every tick while it lasts, so
     * an alarm can be put on it; the tick warns when it is not 0.
     */
    overdue: number
    /**
     * The drain's window had closed before it listed any tenant: it ran, listed and counted nothing, whatever was due
     * (safeinsights/sssb#485). Not set by a drain that listed some tenants and ran out of window with others unlisted.
     */
    closedBeforeListing: boolean
}

/**
 * Starts every due request of every tenant, of the `kinds` given, at most `budget.maxItems` of them and none after its
 * deadline, one tenant's in turn. A `done` export whose person has an erasure running is listed before its copy's time
 * is up, unless a failed run backed it off (`last_error` set). A run that throws, which the service's own isolation
 * should never let happen, counts as failed and stops nothing: the request stays due and a later tick takes it again.
 * One that throws `DatabaseUnavailableError` stops the drain and is thrown, as in the tick's other drains
 * (safeinsights/sssb#394).
 */
export async function runDuePersonalDataRequests(
    db: DbPort,
    now: Date,
    run: (tenantId: string, requestId: string) => Promise<PersonalDataRunCount>,
    budget: DrainBudget | undefined,
    kinds: readonly PersonalDataRequestKind[],
): Promise<PersonalDataDrainResult> {
    const limit = resolveDrainBudget(budget)
    const due = [
        ...(kinds.includes('erase') ? [{ kind: 'erase' as const, states: DUE_STATES }] : []),
        ...(kinds.includes('export') ? [{ kind: 'export' as const, states: EXPORT_DUE_STATES }] : []),
    ]
    const counts = { ran: 0, failed: 0, deferred: 0, overdue: 0 }
    if (!beforeDeadline(limit)) return { ...counts, stoppedBy: 'time', closedBeforeListing: true }
    let listed = 0
    const overdueBefore = now.getTime() - PERSONAL_DATA_OVERDUE_MS
    await db.ready()
    const tenants = await allTenantIds(db)
    const perTenant = listingLimit(limit)
    const left = await drainFairly(
        tenants,
        limit,
        async (tenantId) => {
            listed += 1
            const rows = await db.withTenant(tenantId, (trx) =>
                trx
                    .selectFrom('personal_data_requests')
                    .select(['id', 'next_run_at'])
                    .where('tenant_id', '=', tenantId)
                    .where((eb) =>
                        eb.or([
                            eb.and([
                                eb.or(
                                    due.map(({ kind, states }) =>
                                        eb.and([eb('kind', '=', kind), eb('state', 'in', states)]),
                                    ),
                                ),
                                eb('next_run_at', 'is not', null),
                                eb('next_run_at', '<=', now),
                            ]),
                            // A copy kept for a person being erased (a backup restore brought the export back): its run
                            // expires it now, not at the erasure's own run; one whose early expiry failed waits for its
                            // backoff, as any failure does.
                            ...(kinds.includes('export')
                                ? [
                                      eb.and([
                                          eb('kind', '=', 'export'),
                                          eb('state', '=', 'done'),
                                          eb('last_error', 'is', null),
                                          eb(
                                              'subject_user_id',
                                              'in',
                                              eb
                                                  .selectFrom('personal_data_requests as erasure')
                                                  .select('erasure.subject_user_id')
                                                  .where('erasure.tenant_id', '=', tenantId)
                                                  .where('erasure.kind', '=', 'erase')
                                                  .where('erasure.state', 'in', ERASING_STATES),
                                          ),
                                      ]),
                                  ]
                                : []),
                        ]),
                    )
                    .orderBy('next_run_at', 'asc')
                    .orderBy('id', 'asc')
                    .$if(perTenant !== null, (qb) => qb.limit(perTenant ?? 0))
                    .execute(),
            )
            for (const row of rows) {
                if (row.next_run_at !== null && new Date(row.next_run_at).getTime() <= overdueBefore)
                    counts.overdue += 1
            }
            return rows
        },
        (row) => row.id,
        async (row, tenantId) => {
            try {
                counts[await run(tenantId, row.id)] += 1
            } catch (error) {
                if (error instanceof DatabaseUnavailableError) throw error
                counts.failed += 1
            }
        },
    )
    return {
        ran: counts.ran,
        failed: counts.failed,
        deferred: left.deferred + counts.deferred,
        stoppedBy: left.stoppedBy,
        overdue: counts.overdue,
        closedBeforeListing: left.stoppedBy === 'time' && listed === 0,
    }
}
