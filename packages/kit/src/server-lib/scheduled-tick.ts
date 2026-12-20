import { worldNow } from '../adapters/fake/clock'
import { publicOrigin } from '../adapters/edge-headers'
import { auditRetentionDays, auditRetentionDaysDeclared } from '../adapters/audit-retention'
import { auth, db, erasureLog, isSimulated, jobs, personalDataExportMaxBytes, storageInUse } from '../adapters/index'
import {
    beforeDeadline,
    DEFAULT_DRAIN_MAX_ITEMS,
    DEFAULT_ERASURE_REPLAY_MAX_ITEMS,
    DELIVERIES_WINDOW_MS,
    LOGIN_SWEEP_SLICE_MS,
    PERSONAL_DATA_EXPORT_MIN_START_MS,
    PERSONAL_DATA_MAX_SHIFT_MS,
    PERSONAL_DATA_WINDOW_MS,
    START_LEEWAY_MS,
    resolveDrainBudget,
    type DrainBudget,
    tickWindowsFor,
} from '../db/drain-budget'
import { serverSeam, warnSeamFailed } from '../adapters/server-seam'
import { deploymentServerTimeoutMs } from '../adapters/server-timeout'
import { SERVER_TIMEOUT_DEFAULT_MS } from '../core/server-timeout'
import { runDueRetries } from '../db/jobs'
import type { PersonalDataDrainResult } from '../db/personal-data-drain'
import { runDueSchedules } from '../db/schedules'
import { runDueDeliveries } from '../db/webhooks'
import type { DbPort } from '../ports/db'
import type { SweepOutcome } from '../ports/jobs'
import { DatabaseUnavailableError } from '../ports/errors'
import type { PersonalDataRunDeps } from './personal-data'
import type { ErasureReplayResult } from './personal-data-replay'
import { runPersonalDataTick } from './personal-data-tick'
import { type AuditRetentionResult, runAuditRetention } from './audit-retention'
import { type LoginSweepResult, runLoginSweep } from './login-sweep'
import type { RestoreGuardResult } from './personal-token-restore-guard'
import { dispatchWebhook } from './webhook-dispatch'

/**
 * The scheduled-work tick: drains every due `job_schedules` row (spawning its job) and every due outbound
 * webhook delivery, and says how many of each. It is the whole body of an app's `/api/webhooks/cron` route, through
 * `scheduledTickResponse` (below), so that route is one line (`withWebhookSecret(() => scheduledTickResponse())`) and
 * every app gets the same behaviour.
 *
 * Real world: an EventBridge rule POSTs that route on a fixed cadence with the shared secret in `x-sssb-webhook-secret`
 * (cutover row `scheduled-tick`; @sssb/cdk's `SssbApp` does it with `scheduledTick`). Nothing else ticks the scheduler: in `pnpm dev` an app with no Simulator has no
 * tick source until something POSTs the route (docs/adopting-reference.md, "The scheduled tick").
 *
 * "Now" is the trigger source's clock: real time in a real build; in a simulated world the Simulator's world clock
 * (real time plus the offset a demo advanced), so a tick honours a clock the demo moved. `worldNow()` is called
 * only behind `isSimulated`, so that offset is structurally unreachable in a real build.
 *
 * The same tick starts due job retries (safeinsights/sssb#135: a failed attempt of a kind that retries, once its delay
 * has run out) and drains due webhook deliveries: a scheduled digest that spawns a job whose status change enqueues a
 * delivery, and any delivery retry whose backoff has elapsed, both fire from one tick.
 *
 * The same tick runs due personal-data erasures (safeinsights/sssb#101): a held one whose hold is over, a failed or
 * blocked one whose backoff has run out, and a settling one's settle pass (`runPersonalDataRequest`,
 * ./personal-data.ts). Then, where an erasure log is kept (storage is not `none`), it replays the log after a backup
 * restore (`runErasureReplay`, ./personal-data-replay.ts): everyone the restore brought back gets an erasure due at
 * once. Last, due exports: a copy of a person's data to make (or to try again after a backoff), one whose 7 days are up
 * to delete, a blocked one nobody asked for again in 7 days to cancel, and an ended one's cleanup run. Exports come
 * after the replay so that one a restore brought back meets the erasure the replay reopened, and is cancelled; where
 * the replay did not reach its tenant, the export's run replays that tenant's log itself before it makes a copy
 * (`runPersonalDataTick`, ./personal-data-tick.ts, safeinsights/sssb#388).
 *
 * Then it sweeps the command-line logins' dead rows (`runLoginSweep`, ./login-sweep.ts, safeinsights/sssb#1003), and
 * last, where the deployment keeps its audit trail for a period, it purges what is older (./audit-retention.ts).
 *
 * A tick is BOUNDED (safeinsights/sssb#97): each drain starts at most a set number of rows and none after its window,
 * taking each tenant's due rows in turn so one tenant's backlog or slow endpoint cannot starve the rest
 * (../db/drain-budget.ts). What a tick leaves stays due and the next tick takes it; the result says how much was left
 * (`deferred`) and why (`stoppedBy`), for schedules, for job retries, for deliveries and for each part of the
 * personal-data work.
 *
 * A tick WAKES THE DATABASE FIRST (safeinsights/sssb#361): one small read, through whatever wait the transport makes
 * for a paused database (the RDS Data API driver's resume wait, `DATABASE_RESUME_BUDGET_MS`, 18 seconds by default), and
 * the windows count from when it answers, so a cluster that takes 14 seconds to resume costs the drains none of theirs.
 * Each window keeps its length after the wake, but no sweep, spawn or retry starts later than `START_LEEWAY_MS` after
 * the deliveries' window, and the deliveries' window still counts from the request's start, since what follows its last
 * delivery (the POST's 10 seconds) fills the rest of the server's limit (30 seconds unless the deployment declares a
 * longer one, from which every window but the sweep's is derived: safeinsights/sssb#951). The personal-data work's windows count from the
 * request's start too, for the same reason, and it runs only after the wake answered. When the drains before it ran past
 * the deliveries' window (a long wake, a slow delivery, or a job the in-process jobs runner ran inline from a schedule or
 * a retry), its windows move later by as much, at most 4 seconds (safeinsights/sssb#471). On a database that answers at
 * once the tick is the one it was before. A wake that fails, or does not answer before the last start, throws `DatabaseUnavailableError`
 * before anything runs. A drain that meets the database unavailable on a row throws it too, stopping the tick there
 * with what ran before it done (safeinsights/sssb#394: each drain isolates a row's own failure, but not that one, which
 * every row after it would meet too). A tick that ran but cannot say it did its work (a drain or a sweep the wake left no time to start anything, a
 * sweep that ran out of time before it read any tenant's jobs, or a sweep that threw, which SSSB's runners do when they
 * cannot list the tenants or meet the database unavailable) throws `ScheduledTickIncompleteError` after it. Either way
 * the scheduler is told and tries again: `scheduledTickResponse` answers both with a 503.
 */
export interface ScheduledTickResult {
    /** Jobs spawned from due schedules. */
    spawned: number
    /**
     * Due schedules whose spawn failed. One that failed inside the spawn transaction is backed off, or turned off when
     * its spec does not parse (safeinsights/sssb#215); one that failed after it committed (the audit write, the
     * runner's start) is not retried: its job is already queued and the schedule has moved to its next slot
     * (../db/schedules.ts, "Fault isolation").
     */
    failed: number
    /** Due schedules this tick listed and left for the next one (a lower bound: ../db/drain-budget.ts). */
    deferred: number
    /** What stopped the schedules drain early: `'items'` (its row bound), `'time'` (its window), or null. */
    stoppedBy: 'items' | 'time' | null
    /** What the job-retry drain did, and left (`runDueRetries`'s own result): retries started, and ones that failed to. */
    retries: Awaited<ReturnType<typeof runDueRetries>>
    /** What the delivery drain did, and left (`runDueDeliveries`'s own result). */
    deliveries: Awaited<ReturnType<typeof runDueDeliveries>>
    /**
     * What the personal-data drain's erasure half did, and left (`runDuePersonalDataRequests`'s own result). Until
     * safeinsights/sssb#388 it counted exports too; they are `personalDataExports` now.
     */
    personalData: PersonalDataDrainResult
    /**
     * What the replay after a backup restore did, and left (`runErasureReplay`, ./personal-data-replay.ts); null where
     * no erasure log is kept (storage `none`).
     */
    erasureReplay: ErasureReplayResult | null
    /** What the personal-data drain's export half, after the replay, did, and left (safeinsights/sssb#388). */
    personalDataExports: PersonalDataDrainResult
    /**
     * Exports to make the export half left unclaimed with too little of the tick left for the copy (`export.deadline`),
     * also counted in `personalDataExports.deferred` (safeinsights/sssb#485).
     */
    exportsLeftForTime: number
    /**
     * How far the personal-data work's windows, and its erasures' deadline, moved later because the drains before it ran
     * past the deliveries' window: 0 to 4000 milliseconds (safeinsights/sssb#471, #485).
     */
    personalDataShiftMs: number
    /**
     * How long the tick's first database call, the wake, took, in milliseconds on the tick's clock: a few on a database
     * that is up, the resume on one that was paused (safeinsights/sssb#361).
     */
    wakeMs: number
    /**
     * What the login sweep did in this tick (safeinsights/sssb#1003, ./login-sweep.ts): absent only where it could not
     * list the tenants (a warning says so).
     */
    loginSweep?: LoginSweepResult
    /**
     * What the audit purge did in this tick (safeinsights/sssb#982, ./audit-retention.ts): present only where the
     * deployment sets a period (`AUDIT_RETENTION_DAYS`) and the purge ran.
     */
    auditRetention?: AuditRetentionResult
    /**
     * What the personal API tokens' restore guard did in this tick (safeinsights/sssb#991,
     * ./personal-token-restore-guard.ts): present only where storage keeps the erasure log, beside which it keeps its
     * counter, and the guard ran.
     */
    tokenRestoreGuard?: RestoreGuardResult
}

/** The parts of a tick, in the order it runs them. */
export type TickDrain = 'sweep' | 'schedules' | 'retries' | 'deliveries'

/**
 * A tick that ran, and must not be reported as done (safeinsights/sssb#361): the wake took long enough
 * (`COLD_WAKE_MS` or more) that some drain started nothing because its window had closed, or the sweep judged nothing
 * because its window closed before it read any tenant's jobs (`starved`), or the jobs port's sweep threw
 * (`sweepFailed`; SSSB's runners throw when they cannot list the tenants: safeinsights/sssb#394). What it did is in `result`. Running the tick again is safe (each drain re-checks what it
 * claims, so two ticks never run one row twice), and the database the wake woke is up for the next one, so the
 * scheduler should try again: `scheduledTickResponse` answers it with a 503 and `Retry-After: retryAfterSeconds`.
 */
export class ScheduledTickIncompleteError extends Error {
    readonly retryAfterSeconds = 5
    readonly result: ScheduledTickResult
    /** The drains the wake left no time to start anything, in the order the tick runs them. */
    readonly starved: readonly TickDrain[]
    /** The jobs port's sweep threw (its error was logged); the drains ran after it. */
    readonly sweepFailed: boolean

    constructor(result: ScheduledTickResult, shortfall: { starved: readonly TickDrain[]; sweepFailed: boolean }) {
        const said = [
            ...(shortfall.starved.length > 0
                ? [`the ${result.wakeMs} ms wake left no time to start: ${shortfall.starved.join(', ')}`]
                : []),
            ...(shortfall.sweepFailed ? ["the jobs port's sweep failed"] : []),
        ]
        super(`SSSB tick: incomplete (${said.join('; ')})`)
        this.name = 'ScheduledTickIncompleteError'
        this.result = result
        this.starved = shortfall.starved
        this.sweepFailed = shortfall.sweepFailed
    }
}

/**
 * How long a wake takes before the tick counts the database as having been asleep: a second, when the RDS Data API
 * driver's resume wait sends its first probe (a database that is up answers a one-row read in milliseconds, a pool's
 * first connection in a few hundred). Below it, a drain that started nothing for want of time is the bound working as on
 * any tick, and the next tick takes its rows; at or above it, the next tick is likely to find the database asleep again
 * and lose the same window, so the tick answers 503 instead, and is tried again while the database is still up.
 */
const COLD_WAKE_MS = 1_000

/**
 * The longest the tick waits for its wake, whatever the server's limit (safeinsights/sssb#1016). The wake is given up
 * on at the tick's last start, 18 seconds under the default 30-second limit, which a paused cluster's resume (12 to 14
 * seconds measured) fits in. A longer limit moves the last start later with the windows, but a database that has not
 * answered in 30 seconds is not resuming: waiting on to 168 seconds under a 180-second limit would spend the whole
 * invocation on a silent database. Past this the tick answers 503, nothing having run, and the scheduler tries again.
 * A deployment that raised its transport's resume wait past it moves it later (`wakeGiveUpMs`).
 */
export const WAKE_GIVE_UP_CEILING_MS = 30_000

/**
 * The room the wake leaves after a resume wait the deployment raised (`DATABASE_RESUME_BUDGET_MS`, on the RDS Data API
 * transport): the budget counts from the transport's first wait, after a call the paused cluster refused.
 */
const WAKE_RESUME_MARGIN_MS = 5_000

/**
 * When the tick gives up on its wake: at its last start (`untilLastStartMs` from the tick's start; `Infinity` unbounds
 * it, as it unbounds the deliveries' drain), and never after {@link WAKE_GIVE_UP_CEILING_MS}, unless the deployment
 * raised its transport's resume wait past that (`resumeBudgetMs`): then the ceiling is that wait and a margin, so a
 * slow resume the deployer allowed for is still waited out.
 */
export function wakeGiveUpMs(untilLastStartMs: number, resumeBudgetMs?: number): number {
    if (!Number.isFinite(untilLastStartMs)) return untilLastStartMs
    const ceiling = Math.max(WAKE_GIVE_UP_CEILING_MS, (resumeBudgetMs ?? 0) + WAKE_RESUME_MARGIN_MS)
    return Math.min(untilLastStartMs, ceiling)
}

/**
 * The resume wait a real deployment's database transport makes, when it says one (the RDS Data API transport, with
 * `DATABASE_RESUME_BUDGET_MS` set); undefined in simulated mode, on `pg`, and when unset. Loaded only in real mode, from
 * the adapters that read the deployment's environment.
 */
async function deploymentResumeBudgetMs(): Promise<number | undefined> {
    if (isSimulated) return undefined
    const { databaseTransport, databaseResumeBudgetMs } = await import('../adapters/real/database-transport')
    return databaseTransport() === 'data-api' ? databaseResumeBudgetMs() : undefined
}

/** The erasures' window after deliveries that stopped on time, with the defaults: 16 to 18 seconds. */
const PERSONAL_DATA_ERASURES_KEPT_MS = PERSONAL_DATA_WINDOW_MS - DELIVERIES_WINDOW_MS

/** The longest delay Node's `setTimeout` honours (2^31 - 1 ms); a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647

/**
 * How much one tick may start (../db/drain-budget.ts, safeinsights/sssb#97). The default windows are derived from the
 * server's time limit, 30 seconds unless the deployment declares a longer one (`params.server.timeoutSeconds`, which
 * `SssbApp` passes as `SERVER_TIMEOUT_SECONDS`; safeinsights/sssb#951): change them only to drain less per tick.
 */
export interface TickBudget {
    /** The most lost jobs one tick's sweep fails (safeinsights/sssb#252); optional, so a full budget written before it still is one. */
    maxSweep?: number
    /**
     * Milliseconds from the wake's end (below) after which the sweep judges no more jobs; optional, as `maxSweep`.
     */
    sweepWindowMs?: number
    /** The most due schedules one tick spawns. */
    maxSchedules: number
    /** The most due job retries one tick starts. */
    maxRetries: number
    /** The most due webhook deliveries one tick attempts. */
    maxDeliveries: number
    /**
     * Milliseconds from the wake's end after which no schedule is spawned. The sweep's, the schedules' and the retries'
     * windows count from when the tick's first database call answered, never closing earlier than they would from the
     * tick's start and never later than `START_LEEWAY_MS` after the deliveries' window.
     */
    schedulesWindowMs: number
    /** Milliseconds from the wake's end after which no job retry is started (as `schedulesWindowMs`). */
    retriesWindowMs: number
    /**
     * Milliseconds from the tick's start, the request's, after which no delivery is attempted: what follows the last
     * delivery (its POST's 10 seconds) has to fit in the server's limit however long the wake took. By default the
     * server's limit less 14 seconds (16 under a 30-second limit); the latest start of the sweep, the schedules and the
     * retries (`START_LEEWAY_MS` after it) moves with it.
     */
    deliveriesWindowMs: number
    /** The most due personal-data erasures one tick runs (safeinsights/sssb#101); optional, as `maxSweep`. */
    maxPersonalData?: number
    /**
     * Milliseconds from the tick's start after which no personal-data erasure is run; optional, as `maxSweep`. This and
     * the other two personal-data windows move later by as much as the drains before them ran past
     * `deliveriesWindowMs`, at most 4 seconds (safeinsights/sssb#471).
     */
    personalDataWindowMs?: number
    /** The most due personal-data exports one tick runs (safeinsights/sssb#388); optional, as `maxSweep`. */
    maxPersonalDataExports?: number
    /**
     * Milliseconds from the tick's start after which no personal-data export is run, moved as `personalDataWindowMs`;
     * optional, as `maxSweep`.
     */
    personalDataExportsWindowMs?: number
    /** The most erasure-log entries one tick replays (safeinsights/sssb#101); optional, as `maxSweep`. */
    maxErasureReplay?: number
    /**
     * Milliseconds from the tick's start after which no erasure-log entry is replayed, moved as `personalDataWindowMs`;
     * optional, as `maxSweep`.
     */
    erasureReplayWindowMs?: number
    /** The most batches one tick's login sweep starts, a tenant's further ones included (safeinsights/sssb#1003); optional, as `maxSweep`. */
    maxLoginSweep?: number
    /** Milliseconds from the tick's start after which the login sweep starts no batch; optional, as `maxSweep`. */
    loginSweepWindowMs?: number
    /** The most tenants one tick's audit purge gives a batch (safeinsights/sssb#982); optional, as `maxSweep`. */
    maxAuditRetention?: number
    /** Milliseconds from the tick's start after which the audit purge starts no batch; optional, as `maxSweep`. */
    auditRetentionWindowMs?: number
}

/**
 * The tick's default budget for a server whose time limit is `serverTimeoutMs` (safeinsights/sssb#951): the windows of
 * `tickWindowsFor` (../db/drain-budget.ts), the same as SSSB's constants at 30 seconds, and the item bounds, which a
 * longer limit does not raise (a drain's bound on what it starts is about one tick's share of the work, not its time).
 */
function defaultTickBudget(serverTimeoutMs: number): Required<TickBudget> {
    const windows = tickWindowsFor(serverTimeoutMs)
    return {
        maxSweep: DEFAULT_DRAIN_MAX_ITEMS,
        sweepWindowMs: windows.sweepWindowMs,
        maxSchedules: DEFAULT_DRAIN_MAX_ITEMS,
        maxRetries: DEFAULT_DRAIN_MAX_ITEMS,
        maxDeliveries: DEFAULT_DRAIN_MAX_ITEMS,
        schedulesWindowMs: windows.schedulesWindowMs,
        retriesWindowMs: windows.retriesWindowMs,
        deliveriesWindowMs: windows.deliveriesWindowMs,
        maxPersonalData: DEFAULT_DRAIN_MAX_ITEMS,
        personalDataWindowMs: windows.personalDataWindowMs,
        maxPersonalDataExports: DEFAULT_DRAIN_MAX_ITEMS,
        personalDataExportsWindowMs: windows.personalDataExportsWindowMs,
        maxErasureReplay: DEFAULT_ERASURE_REPLAY_MAX_ITEMS,
        erasureReplayWindowMs: windows.erasureReplayWindowMs,
        maxLoginSweep: DEFAULT_DRAIN_MAX_ITEMS,
        loginSweepWindowMs: windows.loginSweepWindowMs,
        maxAuditRetention: DEFAULT_DRAIN_MAX_ITEMS,
        auditRetentionWindowMs: windows.auditRetentionWindowMs,
    }
}

/** The options `runScheduledTick` and `scheduledTickResponse` take. */
export interface ScheduledTickOptions {
    /** The bounds, field by field; a field left out or given as `undefined` is its default. */
    budget?: { [K in keyof TickBudget]?: TickBudget[K] | undefined }
    /** The wall clock the wake and the windows are read against: `Date.now` unless a test passes its own. */
    clock?: () => number
    /** The draws that shuffle the tenants and their rows: `Math.random` unless a test passes its own. */
    random?: () => number
    /**
     * The server's time limit in milliseconds, which the default windows and the personal-data work's deadlines are
     * derived from (safeinsights/sssb#951): the deployment's `SERVER_TIMEOUT_SECONDS` (30 seconds when unset) unless a
     * test passes its own. A whole number of seconds from 30 to 180, or the tick throws a RangeError before the
     * database is touched.
     */
    serverTimeoutMs?: number
}

/**
 * Runs one tick: the wake, then the jobs port's sweep, then the due schedules, then the due job retries, then the due
 * deliveries, then the due personal-data erasures, the replay after a backup restore, the due exports and the personal
 * API tokens' restore guard (in the audit purge's window), then the login sweep and the audit purge, each drain
 * bounded by `options.budget` (the defaults, for any value
 * left out) and fair across tenants.
 * `options.clock` is the wall clock the wake and the windows are read against, `Date.now` unless a test passes its own;
 * it never sets "now" for what is due. `options.random` is the draws that shuffle the tenants and their rows,
 * `Math.random` unless a test passes its own.
 *
 * Throws `DatabaseUnavailableError` when the wake fails or does not answer before the tick's last start, having run
 * nothing, and `ScheduledTickIncompleteError` when the tick ran and cannot say it did its work (the error's doc). A
 * budget that is not a usable bound throws a RangeError before the database is touched.
 */
export async function runScheduledTick(options: ScheduledTickOptions = {}): Promise<ScheduledTickResult> {
    // The wall clock at the start, which the server's time limit counts from whatever `clock` a test passes: an export's
    // run may be making its copy until `PERSONAL_DATA_EXPORT_DEADLINE_MS` after it, and an erasure's run starts no step
    // after `PERSONAL_DATA_ERASE_DEADLINE_MS` (later by the personal-data work's shift, below), however long the wake took.
    const wallStart = Date.now()
    const clock = options.clock ?? Date.now
    const startedAt = clock()
    // The server's limit, and what it sets: the default windows and the deadlines no budget field names.
    const serverTimeoutMs = options.serverTimeoutMs ?? deploymentServerTimeoutMs()
    const windows = tickWindowsFor(serverTimeoutMs)
    const defaults = defaultTickBudget(serverTimeoutMs)
    // Field by field, so a field given as `undefined` (an unset environment value, say) means the default, never a hole.
    const given = options.budget ?? {}
    const budget: Required<TickBudget> = {
        maxSweep: given.maxSweep ?? defaults.maxSweep,
        sweepWindowMs: given.sweepWindowMs ?? defaults.sweepWindowMs,
        maxSchedules: given.maxSchedules ?? defaults.maxSchedules,
        maxRetries: given.maxRetries ?? defaults.maxRetries,
        maxDeliveries: given.maxDeliveries ?? defaults.maxDeliveries,
        schedulesWindowMs: given.schedulesWindowMs ?? defaults.schedulesWindowMs,
        retriesWindowMs: given.retriesWindowMs ?? defaults.retriesWindowMs,
        deliveriesWindowMs: given.deliveriesWindowMs ?? defaults.deliveriesWindowMs,
        maxPersonalData: given.maxPersonalData ?? defaults.maxPersonalData,
        personalDataWindowMs: given.personalDataWindowMs ?? defaults.personalDataWindowMs,
        maxPersonalDataExports: given.maxPersonalDataExports ?? defaults.maxPersonalDataExports,
        personalDataExportsWindowMs: given.personalDataExportsWindowMs ?? defaults.personalDataExportsWindowMs,
        maxErasureReplay: given.maxErasureReplay ?? defaults.maxErasureReplay,
        erasureReplayWindowMs: given.erasureReplayWindowMs ?? defaults.erasureReplayWindowMs,
        maxLoginSweep: given.maxLoginSweep ?? defaults.maxLoginSweep,
        loginSweepWindowMs: given.loginSweepWindowMs ?? defaults.loginSweepWindowMs,
        maxAuditRetention: given.maxAuditRetention ?? defaults.maxAuditRetention,
        auditRetentionWindowMs: given.auditRetentionWindowMs ?? defaults.auditRetentionWindowMs,
    }
    const random = options.random && { random: options.random }
    // Every bound is checked before the database is touched, so a malformed one (NaN, 0) throws rather than unbounding a
    // drain or stopping it for good, and wakes nothing.
    for (const [maxItems, windowMs] of [
        [budget.maxSweep, budget.sweepWindowMs],
        [budget.maxSchedules, budget.schedulesWindowMs],
        [budget.maxRetries, budget.retriesWindowMs],
        [budget.maxDeliveries, budget.deliveriesWindowMs],
        [budget.maxPersonalData, budget.personalDataWindowMs],
        [budget.maxErasureReplay, budget.erasureReplayWindowMs],
        [budget.maxPersonalDataExports, budget.personalDataExportsWindowMs],
        [budget.maxLoginSweep, budget.loginSweepWindowMs],
        [budget.maxAuditRetention, budget.auditRetentionWindowMs],
    ] as const) {
        resolveDrainBudget({ maxItems, deadline: startedAt + windowMs })
    }

    // No sweep, spawn or retry starts after this (the deliveries' own window ends earlier): what follows the last start
    // still fits in the server's limit. The wake is given up on there too, since nothing could run after it, or at its
    // ceiling, whichever comes first (`wakeGiveUpMs`).
    const lastStart = startedAt + budget.deliveriesWindowMs + START_LEEWAY_MS
    await wakeDatabase(db, wakeGiveUpMs(lastStart - startedAt, await deploymentResumeBudgetMs()))
    const woke = clock()
    const wakeMs = woke - startedAt
    // A window counts from the wake's end, but closes no earlier than it would from the tick's start (so a tick on a
    // database that is up is the tick it always was) and no later than the last start.
    const fromWake = (windowMs: number): number => Math.max(startedAt + windowMs, Math.min(woke + windowMs, lastStart))

    // "Now", for what is due, is read once the database is up: a 14-second resume does not leave the schedules that fell
    // due in it for the next tick.
    const now = isSimulated ? worldNow() : new Date()
    // A runner that can lose a job (JOBS_RUNNER=in-process mid-run, or codebuild, whose build can end unreported) fails
    // the lost ones first, inside a window of its own; its count is not reported here, the failed jobs' errors say it.
    const sweepBudget = resolveDrainBudget({
        maxItems: budget.maxSweep,
        deadline: fromWake(budget.sweepWindowMs),
        clock,
        ...random,
    })
    let sweepFailed = false
    // How the sweep ended, when it says (a `SweepOutcome`: SSSB's runners do; a port's own may answer a count alone).
    let swept: SweepOutcome | null = null
    const sweepRan = beforeDeadline(sweepBudget)
    if (sweepRan) {
        try {
            const outcome = await jobs.sweep?.(now, sweepBudget)
            if (typeof outcome === 'object' && outcome !== null) swept = outcome
        } catch (error) {
            // A sweep that fails must not stop the schedules and deliveries behind it; the tick reports it when they are done.
            sweepFailed = true
            console.warn(
                `SSSB tick: the jobs port's sweep failed: ${error instanceof Error ? error.message : String(error)}`,
            )
        }
    }
    // Each drain keeps the part of its window the ones before it leave.
    const { spawned, failed, deferred, stoppedBy } = await runDueSchedules(db, jobs, now, {
        maxItems: budget.maxSchedules,
        deadline: fromWake(budget.schedulesWindowMs),
        clock,
        ...random,
    })
    const retries = await runDueRetries(
        db,
        jobs,
        now,
        { maxItems: budget.maxRetries, deadline: fromWake(budget.retriesWindowMs), clock, ...random },
        notifyRetryEnd,
    )
    const deliveries = await runDueDeliveries(
        db,
        now,
        dispatchWebhook,
        { maxItems: budget.maxDeliveries, deadline: startedAt + budget.deliveriesWindowMs, clock, ...random },
        // A delivery claimed late in a longer tick keeps its claim past its POST (safeinsights/sssb#951).
        { leaseExtraMs: serverTimeoutMs - SERVER_TIMEOUT_DEFAULT_MS },
    )
    // An erasure waits days in its hold, and an export one tick leaves a later tick runs, so the personal-data work comes
    // after the deliveries (../db/drain-budget.ts): the erasures, the replay after a backup restore (a request it reopens
    // is due at once, for the next tick's erasures), then the exports, so that one a restore brought back meets the
    // erasure the replay reopened, or its run replays its tenant's log first where the replay did not reach it
    // (./personal-data-tick.ts). Its windows count from the tick's start, as the deliveries' does, not from the wake:
    // what follows their last start (an erasure's run until `PERSONAL_DATA_ERASE_DEADLINE_MS`, an export's copy until
    // `PERSONAL_DATA_EXPORT_DEADLINE_MS`) has to fit in the server's limit however long the wake took. When the drains
    // before it ran past the deliveries' window (a long wake, a slow delivery, or a job a schedule or a retry ran inline
    // under the in-process jobs runner: safeinsights/sssb#471), its windows and its erasures' deadline move later by as
    // much, at most `PERSONAL_DATA_MAX_SHIFT_MS`, so it keeps the windows it has after deliveries that stopped on time.
    // The export's copy deadline does not move: it is the server's limit less what follows the copy. It runs only after
    // the wake answered, so never against a database that is not up.
    // Measured from the later of the deliveries' window and two seconds before the erasures' window (the same instant with
    // the defaults), so a budget whose deliveries' window closes early does not move the work for nothing.
    const onTime = Math.max(budget.deliveriesWindowMs, budget.personalDataWindowMs - PERSONAL_DATA_ERASURES_KEPT_MS)
    const overran = clock() - (startedAt + onTime)
    const shift = Math.min(PERSONAL_DATA_MAX_SHIFT_MS, Math.max(0, overran))
    const drainBudget = (maxItems: number, windowMs: number) => ({
        maxItems,
        deadline: startedAt + windowMs + shift,
        clock,
        ...random,
    })
    const personal = await runPersonalDataTick(
        db,
        now,
        tickPersonalDataDeps(
            wallStart + windows.personalDataExportDeadlineMs,
            wallStart + windows.personalDataEraseDeadlineMs + shift,
            // Only where the windows moved: an unmoved tick's exports run as they always did, with a second's floor.
            shift > 0 ? PERSONAL_DATA_EXPORT_MIN_START_MS : undefined,
            // A run's claim outlasts what a longer limit lets it run (safeinsights/sssb#951); none at 30 seconds.
            serverTimeoutMs - SERVER_TIMEOUT_DEFAULT_MS,
        ),
        {
            erasures: drainBudget(budget.maxPersonalData, budget.personalDataWindowMs),
            replay: drainBudget(budget.maxErasureReplay, budget.erasureReplayWindowMs),
            exports: drainBudget(budget.maxPersonalDataExports, budget.personalDataExportsWindowMs),
            // The tokens' restore guard, after the exports, in the audit purge's window (which counts from the tick's
            // start and is not moved): it never takes the erasures' time.
            tokenRestoreGuard: { maxItems: 1, deadline: startedAt + budget.auditRetentionWindowMs, clock, ...random },
        },
    )
    // Then the command-line logins' dead rows (safeinsights/sssb#1003), in a window of their own that closes a second
    // before the purge's. Like the purge it never fails the tick: a sweep that stopped is a line in the log, and a later
    // tick sweeps what this one left.
    // Where the purge will run after it, at most `LOGIN_SWEEP_SLICE_MS` of it, from where it starts: an empty tenant's
    // batch still costs a transaction, so many tenants would otherwise take the purge's time. Where it will not (no
    // period, or one that does not parse), nothing after the sweep needs that time, and it keeps its whole window.
    const retentionDays = await auditRetentionSetting()
    const loginSweepWindowEnd = startedAt + budget.loginSweepWindowMs
    const loginSweep = await sweepLogins({
        maxItems: budget.maxLoginSweep,
        deadline:
            retentionDays === null
                ? loginSweepWindowEnd
                : Math.min(loginSweepWindowEnd, clock() + LOGIN_SWEEP_SLICE_MS),
        clock,
        ...random,
    })
    // Last, on whatever time the rest left: the audit purge, where the deployment keeps its trail for a period
    // (safeinsights/sssb#982). It never fails the tick: a period that does not parse, or a purge that stopped, is a line
    // in the log, and a later tick purges what this one left.
    const auditRetention = await purgeAuditTrail(retentionDays, now, {
        maxItems: budget.maxAuditRetention,
        deadline: startedAt + budget.auditRetentionWindowMs,
        clock,
        ...random,
    })
    const result: ScheduledTickResult = {
        spawned,
        failed,
        deferred,
        stoppedBy,
        retries,
        deliveries,
        personalData: personal.erasures,
        erasureReplay: personal.erasureReplay,
        personalDataExports: personal.exports,
        exportsLeftForTime: personal.exportsLeftForTime,
        personalDataShiftMs: shift,
        wakeMs,
        ...(loginSweep && { loginSweep }),
        ...(auditRetention && { auditRetention }),
        ...(personal.tokenRestoreGuard && { tokenRestoreGuard: personal.tokenRestoreGuard }),
    }

    // A drain that stopped on its window having started nothing, after a wake that waited for the database.
    const starved: TickDrain[] = []
    if (wakeMs >= COLD_WAKE_MS) {
        const startedNothing = (left: { stoppedBy: string | null }, startedCount: number) =>
            left.stoppedBy === 'time' && startedCount === 0
        // A sweep the wake left no time to start, or one that started and ran out of time before it read any tenant's
        // jobs (listing the tenants took its window: safeinsights/sssb#394), judged nothing.
        if ((!sweepRan && jobs.sweep) || (swept?.stoppedBy === 'time' && swept.tenantsRead === 0)) starved.push('sweep')
        if (startedNothing(result, spawned + failed)) starved.push('schedules')
        if (startedNothing(retries, retries.started + retries.failed)) starved.push('retries')
        if (startedNothing(deliveries, deliveries.delivered + deliveries.failed + deliveries.dead)) {
            starved.push('deliveries')
        }
        // Not the personal-data work: its windows count from the request's start (moved later after drains that overran)
        // and, with the defaults, close no earlier than the wake is given up on, so a wake that answered leaves them open,
        // and what closes them is the drains before it; a later tick runs what it leaves (../db/drain-budget.ts).
    }
    if (starved.length > 0 || sweepFailed) throw new ScheduledTickIncompleteError(result, { starved, sweepFailed })
    return result
}

/**
 * The login sweep (./login-sweep.ts) over the registry's database, or null when it could not list the tenants (it
 * isolates each tenant's failures itself, so only that can throw): a warning, which costs the tick's answer nothing.
 */
async function sweepLogins(budget: DrainBudget): Promise<LoginSweepResult | null> {
    try {
        return await runLoginSweep(db, { budget })
    } catch (error) {
        console.warn(`SSSB tick: the login sweep stopped: ${error instanceof Error ? error.message : String(error)}`)
        return null
    }
}

/**
 * The audit retention period in days, or null where the trail is kept forever or its setting does not parse: the purge
 * does not run then, and a setting that does not parse says so on every tick, as an error line. A deployment's is
 * `AUDIT_RETENTION_DAYS` (`auditRetentionDays()`), which `SssbApp` sets from `params.audit.retentionDays`. Nothing sets it
 * under `pnpm dev`, so the simulated world, with the variable unset, reads the app's own declaration: the server-only
 * seam's `auditRetentionDays` (`src/app-config/server.ts`), and so ages audit rows out as the world clock advances. Real
 * mode reads the variable alone.
 */
async function auditRetentionSetting(): Promise<number | null> {
    try {
        const deployed = auditRetentionDays()
        if (deployed !== null || !isSimulated) return deployed
    } catch (error) {
        console.error(`SSSB tick: no audit purge: ${error instanceof Error ? error.message : String(error)}`)
        return null
    }
    let seam: Record<string, unknown>
    try {
        seam = (await serverSeam()) as Record<string, unknown>
    } catch (error) {
        warnSeamFailed(error, 'no audit purge runs in the simulated world')
        return null
    }
    try {
        return auditRetentionDaysDeclared(seam['auditRetentionDays'])
    } catch (error) {
        console.error(`SSSB tick: no audit purge: ${error instanceof Error ? error.message : String(error)}`)
        return null
    }
}

/**
 * The audit purge (./audit-retention.ts) over the registry's database, with the deployment's period, or null when it
 * keeps its trail forever. A period that does not parse (`AUDIT_RETENTION_DAYS` set by hand: `SssbApp` checks the one it
 * sets) purges nothing and says so on every tick, as an error line; a purge that throws (it isolates each tenant's
 * failures itself, so only listing the tenants can) is a warning. Neither costs the tick's answer: the rest of its work
 * is done by then.
 */
async function purgeAuditTrail(
    retentionDays: number | null,
    now: Date,
    budget: DrainBudget,
): Promise<AuditRetentionResult | null> {
    if (retentionDays === null) return null
    try {
        return await runAuditRetention(db, { retentionDays, now, budget })
    } catch (error) {
        console.warn(`SSSB tick: the audit purge stopped: ${error instanceof Error ? error.message : String(error)}`)
        return null
    }
}

/**
 * The tick's wake: one small read of `tenants` (the table every drain lists first), through the transport's wait for a
 * database that is resuming, given up on after `giveUpMs` (wall-clock milliseconds). Any failure is a
 * `DatabaseUnavailableError`: a read that small failing says only that the database cannot be used now. A wake given up
 * on may still settle later, and nothing waits for it.
 */
async function wakeDatabase(database: DbPort, giveUpMs: number): Promise<void> {
    const started = Date.now()
    const woken = (async () => {
        await database.ready()
        await database
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .limit((eb) => eb.lit(1))
            .execute()
    })()
    woken.catch(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        const answered = await Promise.race([
            woken.then(() => true),
            new Promise<false>((resolve) => {
                // No bound to give up at (a deliveries window of `Infinity`): no timer, since Node fires one whose delay
                // is past 2^31 - 1 ms after 1 ms. A finite one past that is held to it.
                if (Number.isFinite(giveUpMs)) {
                    timer = setTimeout(() => resolve(false), Math.min(Math.max(0, giveUpMs), MAX_TIMER_MS))
                }
            }),
        ])
        if (!answered) {
            throw new DatabaseUnavailableError(
                'timed-out',
                `SSSB tick: the database did not answer the tick's wake within ${giveUpMs} ms`,
            )
        }
    } catch (error) {
        if (error instanceof DatabaseUnavailableError) throw error
        const detail = error instanceof Error ? error.message : String(error)
        throw new DatabaseUnavailableError(
            'unavailable',
            `SSSB tick: the database could not be reached (after ${Date.now() - started} ms): ${detail}`,
            { cause: error },
        )
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Runs one tick (`runScheduledTick`) and answers it as an app's cron route does: 200 with `{ ok: true, ...result }`; or,
 * for a tick the scheduler should try again, a 503 with `Retry-After`: `{ ok: false, error: 'database-unavailable',
 * reason }` when the wake failed (nothing ran) or a drain met the database unavailable (what ran before it is not
 * reported), and `{ ok: false, error: 'tick-incomplete', starved, sweepFailed, ...result }` when the tick ran and cannot
 * say it did its work. Both are logged as a warning. Any other error is thrown, for the route's own wrapper (or Next's
 * 500).
 *
 * The route is `export const POST = withWebhookSecret(() => scheduledTickResponse())`. SSSB's scheduled-tick function
 * (`@sssb/cdk`'s `scheduledTick`) invokes the server once more on a 503 (or a 500), after its `Retry-After`, and fails
 * when that answer is not a 200 either; the next tick then runs on schedule.
 */
export async function scheduledTickResponse(options?: ScheduledTickOptions): Promise<Response> {
    try {
        return Response.json({ ok: true, ...(await runScheduledTick(options)) })
    } catch (error) {
        if (error instanceof ScheduledTickIncompleteError) {
            console.warn(error.message)
            return Response.json(
                {
                    ok: false,
                    error: 'tick-incomplete',
                    starved: error.starved,
                    sweepFailed: error.sweepFailed,
                    ...error.result,
                },
                { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
            )
        }
        if (error instanceof DatabaseUnavailableError) {
            console.warn(`SSSB tick: database unavailable (${error.reason}): ${error.message}`)
            return Response.json(
                { ok: false, error: 'database-unavailable', reason: error.reason },
                { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
            )
        }
        throw error
    }
}

/**
 * A retry whose start threw has been recorded failed; when it was the last attempt, that is the job's end, so it notifies
 * as every runner's failure does (`notifyJobTerminal` skips one that armed a further attempt). The Simulator's clock and
 * run-due controls pass it to `runDueRetries` too. Loaded when it is needed:
 * the notifier reaches the adapter registry's auth port, which a tick that starts every retry never touches.
 */
export async function notifyRetryEnd(input: { tenantId: string; jobId: string }): Promise<void> {
    const [{ notifyJobTerminal }, { makeNotifyDeps }, { auth }] = await Promise.all([
        import('./notify'),
        import('./notify-deps'),
        import('../adapters/index'),
    ])
    await notifyJobTerminal(await makeNotifyDeps(), auth, { ...input, status: 'failed' })
}

/**
 * What a run of the tick's personal-data work needs, from the registry (safeinsights/sssb#101): the scheduled tick
 * passes its export and erasure deadlines and the least time a copy is started with, and the Simulator's clock and
 * run-due controls none, as they run under no
 * server limit. The fan-out's dependencies are built only when a notice is to go out. An export's size bound and the
 * origin its email links on are the server's (`PUBLIC_ORIGIN`: the tick has no request to read one from). The
 * registry's ports are read when a run (or the replay) first needs them, never before: an app's route test that mocks
 * the registry with only the database and the jobs port still runs a tick with nothing personal due.
 */
export function tickPersonalDataDeps(
    exportDeadline?: number,
    eraseDeadline?: number,
    exportMinBudgetMs?: number,
    leaseExtraMs?: number,
): PersonalDataRunDeps {
    return {
        get auth() {
            return auth
        },
        get storage() {
            return storageInUse
        },
        get erasureLog() {
            return erasureLog
        },
        notify: async () => (await import('./notify-deps')).makeNotifyDeps(),
        get exportMaxBytes() {
            return personalDataExportMaxBytes
        },
        ...(exportDeadline !== undefined && { exportDeadline }),
        ...(eraseDeadline !== undefined && { eraseDeadline }),
        ...(exportMinBudgetMs !== undefined && { exportMinBudgetMs }),
        ...(leaseExtraMs !== undefined && leaseExtraMs > 0 && { leaseExtraMs }),
        publicOrigin: () => publicOrigin(),
    }
}
