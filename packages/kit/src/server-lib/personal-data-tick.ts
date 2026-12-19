import type { DrainBudget } from '../db/drain-budget'
import { type PersonalDataDrainResult, runDuePersonalDataRequests } from '../db/personal-data-drain'
import type { DbPort } from '../ports/db'
import { type ErasureLogVerdicts, type PersonalDataRunDeps, runPersonalDataRequest } from './personal-data'
import { type ErasureReplayResult, runErasureReplay } from './personal-data-replay'
import { type RestoreGuardResult, runPersonalTokenRestoreGuard } from './personal-token-restore-guard'

/** What the scheduled tick's personal-data work did, and left, half by half. */
export interface PersonalDataTickResult {
    /**
     * The erasure half of the drain; an erasure released at its deadline (`erase.deadline`), or left for the replay to
     * resume (`erase.replay`), counts as `deferred`.
     */
    erasures: PersonalDataDrainResult
    /** The replay after a backup restore; null where no erasure log is kept (storage `none`). */
    erasureReplay: ErasureReplayResult | null
    /**
     * The export half of the drain; an export waiting for its tenant's log to be replayed (`export.replay`), or left
     * unclaimed with too little of the tick left to make its copy (`export.deadline`), counts as `deferred`; the
     * latter are also warned of, once per tick.
     */
    exports: PersonalDataDrainResult
    /**
     * Exports to make left unclaimed this tick with too little of it left for the copy (`export.deadline`): counted in
     * `exports.deferred` too, and said apart here, since such an export writes nothing to its row (safeinsights/sssb#485).
     */
    exportsLeftForTime: number
    /**
     * The personal API tokens' restore guard (./personal-token-restore-guard.ts, safeinsights/sssb#991), run last; null
     * where no erasure log is kept (storage `none`), beside which it keeps its counter, or where listing the tenants
     * failed (a warning says so).
     */
    tokenRestoreGuard: RestoreGuardResult | null
}

/**
 * The scheduled tick's personal-data work (safeinsights/sssb#101, #388), in its fixed order, each part in its own
 * budget (`runScheduledTick` passes the windows of ../db/drain-budget.ts; a part given none is unbounded):
 *
 * 1. the due ERASURES (`runDuePersonalDataRequests`, kind `erase`): a hold that is over, a backoff that ran out, a
 *    settle pass;
 * 2. the REPLAY after a backup restore (`runErasureReplay`, ./personal-data-replay.ts), where an erasure log is kept:
 *    everyone a restore brought back gets an erasure, `running` and due at once (run by the next tick's erasure half);
 * 3. the due EXPORTS (kind `export`): a copy to make, one to expire, a blocked one to cancel, an ended one's cleanup;
 * 4. the personal API tokens' RESTORE GUARD (`runPersonalTokenRestoreGuard`, ./personal-token-restore-guard.ts), where
 *    an erasure log is kept, in a budget of its own (the scheduled tick passes the audit purge's window), so it never
 *    takes the erasures' time: it revokes every live token of a tenant whose database was restored to before a
 *    revocation it had counted.
 *
 * Exports come after the replay so that an export a restore brought back in `requested` or `running`, for a person
 * erased after the backup, meets the erase request the replay has just reopened (`running`), and the run's own check
 * for an erasure running or settling cancels it (`erasure`) before anything is read. The tick's replay is not what
 * guards it, though: it may be cut by its bound or its window, and an export is run outside the tick too. Where a log
 * is kept, every run that would make a copy first replays its own tenant's log (`runPersonalDataRequest`), unless the
 * tick already holds a clean verdict on it, and makes the copy only once that comes back clean, so that every erasure
 * a restore undid in the tenant is open again before that check runs and before anything of the person is read. A
 * `done` export whose person has an erasure running (one the replay has just reopened, say) is expired in the same
 * half, unless an earlier such expiry failed and backed it off. Erasures come before the replay so that the replay's
 * listing, which grows with every erasure ever made, never takes their window.
 *
 * ONE VERDICT PER TENANT PER TICK. The tick keeps each tenant's verdict on its log (`ErasureLogVerdicts`, the runs'
 * `replayVerdicts`): the replay records the tenants it found clean or failing, and the first export run in a tenant it
 * did not finish records its own. A clean tenant's log is not listed again in the tick; in one that is not clean, the
 * tick's other exports are not claimed (their rows say `export.replay`), one "no export" warning says so, and each
 * counts as `deferred`, as does an export whose run released it.
 *
 * A SLOW ERASURE does not take the rest of the tick: given `eraseDeadline` (the scheduled tick passes its start plus
 * `PERSONAL_DATA_ERASE_DEADLINE_MS`, moved later with the windows after drains that overran: ../db/drain-budget.ts), an
 * erasure's run past it starts no further step or
 * provider call and releases its request, due again, which counts as `deferred`; the replay and the exports then run in
 * what is left of their windows.
 */
export async function runPersonalDataTick(
    db: DbPort,
    now: Date,
    deps: PersonalDataRunDeps,
    budgets: {
        erasures?: DrainBudget
        replay?: DrainBudget
        exports?: DrainBudget
        tokenRestoreGuard?: DrainBudget
    } = {},
): Promise<PersonalDataTickResult> {
    const verdicts: ErasureLogVerdicts = new Map()
    // `deps` with the tick's verdicts, and not a spread of it: the scheduled tick reads the registry's ports through
    // getters, only when a run first needs them, and a spread would read them all now.
    const runDeps = Object.create(deps, {
        replayVerdicts: { value: verdicts, enumerable: true },
    }) as PersonalDataRunDeps
    // Exports left unclaimed with too little of the tick left (`export.deadline`): said once, after the export half.
    let leftForTime = 0
    const run = async (tenantId: string, requestId: string) => {
        const outcome = await runPersonalDataRequest(db, tenantId, requestId, runDeps, now)
        if (outcome.outcome === 'failed') return 'failed' as const
        if (outcome.outcome === 'skipped' && outcome.reason === 'export.deadline') leftForTime++
        // Left due for a later tick, nothing spent: an export waiting for its tenant's log, or left unclaimed with too
        // little of the tick left; an erasure released at its deadline, or left to the replay.
        return outcome.outcome === 'skipped' && outcome.reason !== undefined ? ('deferred' as const) : ('ran' as const)
    }
    const erasures = await runDuePersonalDataRequests(db, now, run, budgets.erasures, ['erase'])
    let erasureReplay: ErasureReplayResult | null = null
    if (deps.erasureLog) {
        erasureReplay = await runErasureReplay(
            db,
            now,
            { erasureLog: deps.erasureLog, auth: deps.auth, inventory: deps.inventory },
            budgets.replay,
            verdicts,
        )
    }
    // Only now, with every erasure a restore undid that the replay reached reopened (`running`): the run cancels an
    // export whose person has one running, and replays its own tenant's log first where the replay left no verdict.
    const exports = await runDuePersonalDataRequests(db, now, run, budgets.exports, ['export'])
    if (leftForTime > 0) {
        // Nothing else records it: the run writes nothing to the row, and no attempt is spent, so an export left on
        // every tick that reaches it late waits for as long as that recurs (safeinsights/sssb#471).
        console.warn(
            `SSSB personal data: ${leftForTime} export(s) left due on this tick with too little of it left to make a copy (export.deadline); they stay due, and a tick that reaches them in time makes them`,
        )
    }
    // A half whose window had closed before it started lists nothing, so it counts nothing overdue either: said on
    // every tick it happens, since on a deployment where every tick does, due requests are never run
    // (safeinsights/sssb#485; the app guide's jobs rules).
    const closed = [
        ...(erasures.closedBeforeListing ? ['erasures'] : []),
        ...(exports.closedBeforeListing ? ['exports'] : []),
    ]
    if (closed.length > 0) {
        console.warn(
            `SSSB personal data: the ${closed.join(' and ')}' window had closed before this tick reached them, so it ran and counted none; due requests wait for a tick that reaches them in time`,
        )
    }
    const overdue = erasures.overdue + exports.overdue
    if (overdue > 0) {
        // Every tick while it lasts, so an alarm on the server's log can watch for it (safeinsights/sssb#485).
        console.warn(
            `SSSB personal data: ${overdue} request(s) have been due for a day or more (erasures ${erasures.overdue}, exports ${exports.overdue}); each is run on a tick that has time for it`,
        )
    }
    let tokenRestoreGuard: RestoreGuardResult | null = null
    if (deps.erasureLog) {
        try {
            tokenRestoreGuard = await runPersonalTokenRestoreGuard(db, deps.erasureLog, budgets.tokenRestoreGuard)
        } catch (error) {
            // Only listing the tenants throws: a later tick guards again.
            console.warn(
                `SSSB personal tokens: the restore guard did not run: ${error instanceof Error ? error.message : String(error)}`,
            )
        }
    }
    return { erasures, erasureReplay, exports, exportsLeftForTime: leftForTime, tokenRestoreGuard }
}
