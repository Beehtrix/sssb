import { checkServerTimeoutMs, SERVER_TIMEOUT_DEFAULT_MS } from '../core/server-timeout'

/**
 * How much one drain of the scheduled tick may start, and the order it starts it in (safeinsights/sssb#97). Every
 * drain, `runDueSchedules` (./schedules.ts), `runDueRetries` (./jobs.ts), `runDueDeliveries` (./webhooks.ts) and
 * `runDuePersonalDataRequests` (./personal-data-drain.ts), lists each tenant's due rows and hands them here.
 *
 * THE BOUND. A drain stops starting rows once it has started `maxItems`, or once its `deadline` has passed on the
 * wall clock (`clock`, `Date.now` by default: the server's time limit is wall-clock time, so a simulated world clock
 * never moves it). The deadline is checked before each row, so past it a drain starts nothing more. Listing has a
 * deadline of its own, `LISTING_SHARE` of what is left of the window, checked before each tenant's listing query: past
 * it the drain runs what it has listed, then, with time to spare, lists on from where it stopped (`drainFairly`). So a
 * drain over more tenants than its window can list still starts work every tick (the tenants it does not reach are a
 * fresh random set each tick), and one that runs out of listed rows early goes back for the rest. Work already started is never cut short; the bound is on what is
 * STARTED, so the deadline has to leave room for the longest item after it (`runScheduledTick` sets each drain's
 * deadline with that margin). A drain called with no budget at all is unbounded, as every drain was before the bound:
 * the tick always passes one, and the Simulator's own controls, which run no server limit, pass none.
 *
 * FAIRNESS. Each tenant's listed due rows form a queue; the drain takes one row from each tenant in turn
 * (round-robin), so no tenant gets a second turn while another with due work has had none, and a tenant with a
 * thousand due rows, or one slow endpoint, costs every other tenant at most one of its turns per round. The order of the
 * tenants is a fresh uniform shuffle every tick (`random`, `Math.random` by default), the same order for the listing and
 * for the turns, so a tick that can serve only some of the tenants with due work serves each with the same chance,
 * whatever the others hold and wherever their ids fall. Under a bound a tenant's own listed rows (its oldest due, up to
 * the listing limit) are shuffled too, so a row that fails every time and stays due cannot take that tenant's first
 * turn every tick; with no bound every row runs, and each tenant's keep their oldest-first order. Nothing about the
 * order is stored.
 *
 * THE REMAINDER. A row the drain does not start is not touched: no claim, no lock, no write. It is still due, and the
 * next tick lists it again. Nothing is lost, and nothing runs twice, since running twice is what each drain's own
 * locked re-check already prevents (two ticks that overlap included).
 */

/** What one drain may start in a tick. */
export interface DrainBudget {
    /** The most due rows the drain starts: a positive whole number, or `Infinity` for no bound. */
    maxItems: number
    /** The instant, in `clock`'s milliseconds, after which the drain starts nothing new; `Infinity` for no bound. */
    deadline: number
    /** The clock `deadline` is read against: `Date.now` unless a test passes its own. */
    clock?: () => number
    /** The draws, from [0, 1), that shuffle the tick's order: `Math.random` unless a test passes its own. */
    random?: () => number
}

/** Why a drain stopped before it ran out of due rows: it started `maxItems`, or its deadline passed. */
export type DrainStop = 'items' | 'time'

/** What a drain left for a later tick. */
export interface DrainLeft {
    /**
     * Due rows the drain listed and did not start, which the next tick lists again. A lower bound: a drain lists at
     * most one row more than `maxItems` for each tenant (enough to know it stopped on its bound, since no tick could
     * start more of one tenant's), and lists no tenant once its listing deadline (`LISTING_SHARE`) has passed.
     */
    deferred: number
    /** What stopped the drain, or null when it started every due row there was. */
    stoppedBy: DrainStop | null
}

/** One tenant's listed due rows, in the order the drain takes them. */
export interface TenantQueue<T> {
    tenantId: string
    rows: readonly T[]
}

/** The most due rows of each kind one tick starts, unless the caller says otherwise. */
export const DEFAULT_DRAIN_MAX_ITEMS = 100

/**
 * The most erasure-log entries one tick's replay after a backup restore takes, unless the caller says otherwise
 * (safeinsights/sssb#842). Higher than the other drains': the replay reopens its common case in batches of 25, one
 * transaction each (`replayBatch`, ../server-lib/personal-data-replay.ts), about a millisecond an entry on local Postgres
 *, so its window bounds it long before 100 would, and a thousand erasures a restore undid would otherwise take
 * ten ticks at the least. An entry the batch cannot reopen (a restored held request, a person matched by address alone)
 * still takes a few transactions of its own, the deadline checked before each such entry.
 */
export const DEFAULT_ERASURE_REPLAY_MAX_ITEMS = 1_000

/*
 * The default windows in which each drain may START work. The numbers below are for a server with a 30-second limit
 * (@sssb/cdk's `SssbApp`'s default; the tick runs inside the cron route's request). For a longer limit the deployment
 * declares (`params.server.timeoutSeconds`, 30 to 180, ../core/server-timeout.ts; safeinsights/sssb#951), every window
 * and deadline but the sweep's moves later by as much as the limit exceeds 30 seconds (`tickWindowsFor`, below), so each
 * keeps its distance from the end of the server's time, which is what has to hold what follows its last start, and the
 * time gained goes to what a job a schedule or a retry runs inline may take. The jobs port's sweep first (`SWEEP_WINDOW_MS`, its first 2 seconds,
 * safeinsights/sssb#252), then schedules, then job retries, then deliveries, then personal-data erasures, then the replay
 * after a backup restore, then exports, so schedules may start work until 6 seconds, retries until 10, deliveries until
 * 16, erasures until 18, the replay until 20 and exports until 21. A delivery started at 16 seconds may take the POST's 10 (`WEBHOOK_TIMEOUT_MS`, ../server-lib/webhook-dispatch.ts) plus
 * its claim, record and audit transactions, which leaves about four seconds for those, the drain's other queries (its
 * listing stops halfway, `LISTING_SHARE`), and the response. Giving each drain a window of its own means none can spend
 * the whole tick: retries always get from where schedules stopped until 10 seconds, deliveries from there until 16.
 *
 * The personal-data work comes last: an erasure waits days in its hold and backs off for minutes after a failure, and an
 * export a tick leaves is run by a later one, so a tick whose deliveries ran long costs them little, while a delivery is
 * waited on now. Its windows count from the request's start, as the deliveries' does, not from the wake, since what
 * follows their starts has to fit in the server's limit (below): erasures until 18 seconds, the replay until 20, exports
 * until 21. When the drains before it ran past the deliveries' window, they count instead from where the personal-data
 * work starts, later by at most `PERSONAL_DATA_MAX_SHIFT_MS` (4 seconds; safeinsights/sssb#471): so the work keeps the
 * 2, 4 and 5 seconds it has after deliveries that stopped at 16, whether what ran long was a long wake, a slow delivery or
 * a job that a schedule or a retry ran inline under the in-process jobs runner, which no window can bound (below). With
 * the most shift, erasures may start until 22 seconds, the replay until 24 and exports until 25, but a copy is started
 * only until 21 (`PERSONAL_DATA_EXPORT_MIN_START_MS`, below); past each, that part starts nothing on that tick, and a
 * later tick runs it. Running it before the schedules was rejected (docs/decision-log.md,
 * 2026-12-06): every drain lists every tenant, so on a deployment with many tenants any drain placed first spends its whole
 * window listing, on every tick, which the schedules, the retries and the deliveries would then lose. With the defaults
 * its windows close no earlier than the wake is given up on (18 seconds), so a wake that answered leaves them open; what
 * a tick leaves, a later one runs, and they are not among the drains a cold tick reports as starved
 * (`ScheduledTickIncompleteError`, ../server-lib/scheduled-tick.ts). It is one
 * drain run in two halves around the replay (../server-lib/personal-data-tick.ts, safeinsights/sssb#388): erasures
 * first, so the replay's listing never takes their window; exports last, so an export a restore brought back meets the
 * erasure the replay has just reopened (and where the replay did not reach its tenant, the export's run replays that
 * tenant's log itself first). An erasure's run checks `PERSONAL_DATA_ERASE_DEADLINE_MS` (19 seconds from the tick's
 * start, moved by the same shift, so 23 at most) between its steps and between its identity-provider calls, and past it
 * releases the request, due again, with no attempt spent (unless it was released straight before and finished none of
 * step 3's calls since: then it backs off): one started at the end of its window has a second before it, and whatever
 * slow provider it meets, the replay and the exports keep part of their windows (one provider call, or one step, may run
 * past it: none is cut short; after the most shift that leaves it 7 seconds of the server's limit, not 11, as it leaves a
 * replay entry (or a batch's one transaction of reopenings) 6, not 10, and an export's run that makes no copy 5, not
 * 9). An export
 * run that would make a copy may first replay its tenant's erasure log (at most 20 entries, starting none after 3
 * seconds from the run's start; ../server-lib/personal-data.ts), then makes its copy (its reads, the app's export hook
 * and the zip, checked between them and before the put) in at most its `exportBudgetMs` (10 seconds by default),
 * counted from the end of that replay, and never past `PERSONAL_DATA_EXPORT_DEADLINE_MS` (27 seconds from the tick's
 * start, which no shift moves), which leaves `PERSONAL_DATA_EXPORT_FINISH_MS` (3) for the put of a copy no larger than
 * its size bound, the move to `done`, its audit, the notice and the response: one started at 21 seconds has at most 6
 * for its replay and its copy together. One with under a second left at its start, or after its replay, does not start
 * its build; in a tick whose windows moved, one with under 6 seconds left at its start does not
 * (`PERSONAL_DATA_EXPORT_MIN_START_MS`), so no copy is started after about 21 seconds in any tick (in an unmoved tick, a
 * run started just before its window closes may begin its copy a few milliseconds after it).
 * None of it can a window bound (`runPersonalDataRequest`, ../server-lib/personal-data.ts), as a POST cannot be; a run
 * cut off by the server's limit stays claimed until its backoff (later by as much as a longer limit exceeds 30 seconds:
 * `leaseExtraMs`, ../server-lib/personal-data.ts), then runs again, every step being idempotent.
 *
 * The tick wakes the database before any drain (safeinsights/sssb#361), and the sweep's, the schedules' and the
 * retries' windows count from when it answered, so a paused cluster's resume (12 to 14 seconds measured) does not use
 * them up; on a database that is up that is the tick's start. They still close by `START_LEEWAY_MS` after the
 * deliveries' window, counted from the request's start, and the deliveries' window always counts from there: what
 * follows a delivery's start is the longest tail of any item, and it is what has to fit in the server's limit. A
 * schedule's spawn and a retry's start under the in-process jobs runner run the job itself (`jobs.start`), which no
 * window can bound: a job that runs past a later drain's window leaves that drain nothing on that tick (the retries'
 * and the deliveries' windows do not move; safeinsights/sssb#475), and one that ends after about 20 seconds leaves the
 * personal-data work less than its windows: after 21 it starts no copy, after 22 no erasure, after 25 nothing (under a
 * longer limit, each later by as much as the limit exceeds 30 seconds). Such work belongs on a runner with
 * compute of its own (the app guide's job rules, safeinsights/sssb#356). A longer server limit moves every window but
 * the sweep's with it (`tickWindowsFor`), so nothing here is re-derived by hand.
 */
/**
 * How long after the wake the jobs port's sweep may judge lost jobs (safeinsights/sssb#252): two seconds, the first part
 * of the schedules' window, so a sweep that finds many lost jobs leaves the drains most of theirs.
 */
export const SWEEP_WINDOW_MS = 2_000
/** How long after the wake the schedules drain may start a spawn. */
export const SCHEDULES_WINDOW_MS = 6_000
/** How long after the wake the job-retry drain may start a retry (safeinsights/sssb#135). */
export const RETRIES_WINDOW_MS = 10_000
/** How long after the tick's start, the request's, the deliveries drain may start a delivery. */
export const DELIVERIES_WINDOW_MS = 16_000
/**
 * How much later than the deliveries' window a sweep, a spawn or a retry may still start, after a long wake: two
 * seconds. What follows a delivery's start is its POST's 10 seconds and about four of transactions; what follows a
 * spawn's or a retry's start is its transactions, the runner's start call and, for a retry that fails to start, the
 * notification of its end, and on a tick that found the database asleep the server is often new too. Twelve seconds
 * leaves room for that, and for a transaction's start that the RDS Data API driver holds through a throttle
 * (`mayResend`, ../adapters/real/rds-data-dialect.ts). So with the defaults no sweep, spawn or retry starts after 18
 * seconds. The personal-data work's windows are its own, from the tick's start (above).
 */
export const START_LEEWAY_MS = 2_000
/**
 * How long after the tick's start the personal-data drain's erasure half may start an erasure's run
 * (safeinsights/sssb#101), later by the tick's shift after drains that overran (`PERSONAL_DATA_MAX_SHIFT_MS`). Until
 * safeinsights/sssb#388 it bounded exports too; they have their own window now, `PERSONAL_DATA_EXPORTS_WINDOW_MS`.
 */
export const PERSONAL_DATA_WINDOW_MS = 18_000
/**
 * How long after the tick's start, on the wall clock, an erasure's run may start its next step, or its next
 * identity-provider call within step 3 (safeinsights/sssb#101): 19 seconds, later by the tick's shift after drains that
 * overran (`PERSONAL_DATA_MAX_SHIFT_MS`), a second before the replay's window closes, so a provider slower than the
 * tick cannot take the replay's and the exports' windows, nor run the tick into the server's limit (the tick
 * passes it as the runs' `eraseDeadline`, ../server-lib/personal-data.ts). Past it the run releases the request
 * (`last_error` `erase.deadline`, no attempt spent, due at once; a release straight after a release, with none of step
 * 3's calls finished between them, keeps its attempt and backs off), and a later tick goes on where it stopped, every
 * step being idempotent. What it does not bound is the step or call already started when it passes.
 */
export const PERSONAL_DATA_ERASE_DEADLINE_MS = 19_000
/**
 * How long after the tick's start the replay after a backup restore may replay an erasure-log entry
 * (`runErasureReplay`, ../server-lib/personal-data-replay.ts), later by the tick's shift after drains that overran
 * (`PERSONAL_DATA_MAX_SHIFT_MS`): it runs after the erasures, in what they leave until 20 seconds, so its work (a
 * listing of every tenant's log, which grows with the erasures ever made, and after a restore a read of each tenant's
 * distinct person values) never takes the erasures' window. It starts no erasure: a request it reopens is run by the
 * next tick's erasure half.
 */
export const ERASURE_REPLAY_WINDOW_MS = 20_000
/**
 * How long after the tick's start the personal-data drain's export half may start an export's run
 * (safeinsights/sssb#388): last, after the replay, in what it leaves until 21 seconds, later by the tick's shift after
 * drains that overran (`PERSONAL_DATA_MAX_SHIFT_MS`; a run that would make a copy then needs
 * `PERSONAL_DATA_EXPORT_MIN_START_MS`). What a run started in it may spend making its copy is bounded by
 * `PERSONAL_DATA_EXPORT_DEADLINE_MS`.
 */
export const PERSONAL_DATA_EXPORTS_WINDOW_MS = 21_000

/**
 * How much later the personal-data work's windows and its erasures' deadline may move when the drains before it ran past
 * the deliveries' window (safeinsights/sssb#471): 4 seconds. The tick moves them by as much as those drains overran, up
 * to this, so the work keeps the windows it has after deliveries that stopped on time. With it, an erasure step starts
 * no later than 23 seconds, which leaves 7 of a 30-second server's limit for one that runs past it, the replay and the exports; a
 * replay entry (or a batch's one transaction of reopenings) no later than 24, which leaves 6; and an export's run no
 * later than 25, which leaves 5 (none of them is
 * cut short once started), two before `PERSONAL_DATA_EXPORT_DEADLINE_MS` (27), which does not move; a run that
 * would make a copy starts no later than 21 (`PERSONAL_DATA_EXPORT_MIN_START_MS`).
 */
export const PERSONAL_DATA_MAX_SHIFT_MS = 4_000

/**
 * What an export's run needs of the server's limit once its copy is made (safeinsights/sssb#388): 3 seconds, for
 * the put of a copy no larger than its size bound, the move to `done`, its audit, the notice and the response.
 */
const PERSONAL_DATA_EXPORT_FINISH_MS = 3_000

/**
 * How long after the tick's start, on the wall clock, an export's run may still be making its copy: the server's 30
 * seconds less `PERSONAL_DATA_EXPORT_FINISH_MS`, so 27 (under a longer limit, that limit less 3: `tickWindowsFor`) (the tick passes it as the runs' `exportDeadline`,
 * ../server-lib/personal-data.ts). A run's time for its copy is the lesser of its `exportBudgetMs`, counted from the
 * end of its replay of its tenant's erasure log, and what is left until then; with under a second left (or, in a tick
 * whose windows moved, under `PERSONAL_DATA_EXPORT_MIN_START_MS` at its start) it does not start its build, and the
 * export stays due for a later tick.
 */
export const PERSONAL_DATA_EXPORT_DEADLINE_MS = SERVER_TIMEOUT_DEFAULT_MS - PERSONAL_DATA_EXPORT_FINISH_MS

/**
 * The least time an export's run started by the tick must have left before `PERSONAL_DATA_EXPORT_DEADLINE_MS`, at its
 * start, to claim an export and make its copy (safeinsights/sssb#471): 6 seconds, what a run started at the close of
 * an unmoved exports' window (21 seconds) has. The tick passes it only when its windows moved (as the run's
 * `exportMinBudgetMs`, ../server-lib/personal-data.ts), so an unmoved tick runs its exports exactly as before, and a
 * moved one starts no copy with less time than an unmoved one gives it: an export to make (`requested` or `running`)
 * reached after 21 seconds is left due for a later tick, with no attempt spent, and so is a cancel of one, which its
 * run decides after claiming it. The runs on other states, which make no copy (a `done` export's expiry, a `blocked`
 * one's cancel, an ended one's cleanup), still run until the exports' window closes.
 */
export const PERSONAL_DATA_EXPORT_MIN_START_MS = PERSONAL_DATA_EXPORT_DEADLINE_MS - PERSONAL_DATA_EXPORTS_WINDOW_MS

/**
 * How long after the tick's start the login sweep (safeinsights/sssb#1003, ../server-lib/login-sweep.ts) may start a
 * tenant's batch: 24 seconds under the server's 30-second limit (later by as much as a longer limit exceeds it:
 * `tickWindowsFor`), after the personal-data work and before the audit purge, on what they leave; where the purge runs,
 * also at most `LOGIN_SWEEP_SLICE_MS` from where the sweep starts. A batch is one transaction of three bounded DELETEs
 * (`LOGIN_SWEEP_BATCH` rows of each table at most, found by an index), a transaction even for a tenant with nothing
 * dead, and what it deletes lived minutes, so a tenant has few rows or none: the one started last is expected to end
 * well inside the server's limit, with the purge's window still a second away. It comes before the purge because what
 * it deletes names a person and lived minutes, where an audit row a tick leaves is a day past its period at most; and
 * it leaves the purge at least the last second of its window, as each drain leaves the next. What a tick leaves, the
 * next sweeps: a dead row stays dead.
 */
export const LOGIN_SWEEP_WINDOW_MS = 24_000
/**
 * The most wall-clock time one tick's login sweep may spend starting batches, from when it starts, where the audit purge
 * runs after it (the deployment sets a period): 2 seconds, inside `LOGIN_SWEEP_WINDOW_MS`. A tenant's batch is a
 * transaction even when it has nothing dead (about four calls on the RDS Data API), so on a deployment with many tenants
 * the window alone would let the sweep spend from the end of the personal-data work to 24 seconds on tenants that are
 * mostly empty, and leave the audit purge one second. Under the slice it serves a fresh random set of tenants each tick
 * and the purge keeps the rest of its window; a tenant it does not reach is swept by a later tick, so with T tenants
 * and k swept a tick, a tenant waits about T/k ticks on average. Where no purge runs, nothing after the sweep needs the
 * time, and it keeps its whole window.
 */
export const LOGIN_SWEEP_SLICE_MS = 2_000
/**
 * The most rows of each login table (`cli_login_codes`, `device_logins`, `device_login_rates`) one batch deletes in one
 * tenant: `sssb_sweep_logins`'s limit (migration 0045, at most 10,000). A tenant's dead rows are a few minutes' worth of
 * logins and rate windows, far under it. A burst the caps let through (rate windows are a row per IPv4 address, and per
 * IPv6 /64 a /48 lets through, about 120 a minute) can leave more: a tenant whose batch came back full gets further
 * batches in the same tick, after every tenant's first, while the sweep's window, slice and bound allow, so a tick
 * deletes as many as its time allows rather than one batch's worth.
 */
export const LOGIN_SWEEP_BATCH = 1_000
/**
 * How long after the tick's start the audit purge (safeinsights/sssb#982, ../server-lib/audit-retention.ts) may start a
 * tenant's batch: 25 seconds under the server's 30-second limit (later by as much as a longer limit exceeds it:
 * `tickWindowsFor`), after everything else the tick does, on what it leaves. A batch is one transaction: one bounded
 * DELETE (`AUDIT_RETENTION_BATCH` rows at most, found by an index) and one INSERT of its audit rows, so the one started
 * last is expected to end well inside the server's limit. What a tick leaves, the next
 * purges: the rows stay old enough.
 */
export const AUDIT_RETENTION_WINDOW_MS = 25_000

/**
 * The most audit rows one batch deletes in one tenant (`sssb_purge_audit_events`'s limit, migration 0038, which takes
 * at most 10,000): one tenant's turn in a tick. At one tick every five minutes that is 288,000 rows a day per tenant,
 * far above what a team writes, so a trail falls behind its period only on the first ticks after the setting is turned
 * on over years of rows, which then take days rather than one long statement.
 */
export const AUDIT_RETENTION_BATCH = 1_000

/**
 * The scheduled tick's windows and deadlines for a server whose time limit is `serverTimeoutMs` (safeinsights/sssb#951),
 * in milliseconds: the sweep's, the schedules' and the retries' from the wake's end, the rest from the tick's start.
 */
export interface TickWindows {
    sweepWindowMs: number
    schedulesWindowMs: number
    retriesWindowMs: number
    deliveriesWindowMs: number
    personalDataWindowMs: number
    personalDataEraseDeadlineMs: number
    erasureReplayWindowMs: number
    personalDataExportsWindowMs: number
    personalDataExportDeadlineMs: number
    loginSweepWindowMs: number
    auditRetentionWindowMs: number
}

/**
 * The tick's windows for a server whose time limit is `serverTimeoutMs` (safeinsights/sssb#951): at 30 seconds exactly
 * the constants above; under a longer limit every one but the sweep's later by as much as the limit exceeds 30 seconds,
 * so each keeps its distance from the end of the server's time (a delivery's window closes 14 seconds before it, an
 * export's copy stops 3 before it). The sweep keeps its 2 seconds after the wake: it is the small first part of the
 * schedules' window, and a longer limit gives it nothing more to do. `START_LEEWAY_MS`, `PERSONAL_DATA_MAX_SHIFT_MS`
 * and `PERSONAL_DATA_EXPORT_MIN_START_MS` are lengths, not instants, and do not move. A limit that is not a whole
 * number of seconds from 30 to 180 (../core/server-timeout.ts) throws a RangeError.
 */
export function tickWindowsFor(serverTimeoutMs: number): TickWindows {
    const later = checkServerTimeoutMs(serverTimeoutMs) - SERVER_TIMEOUT_DEFAULT_MS
    return {
        sweepWindowMs: SWEEP_WINDOW_MS,
        schedulesWindowMs: SCHEDULES_WINDOW_MS + later,
        retriesWindowMs: RETRIES_WINDOW_MS + later,
        deliveriesWindowMs: DELIVERIES_WINDOW_MS + later,
        personalDataWindowMs: PERSONAL_DATA_WINDOW_MS + later,
        personalDataEraseDeadlineMs: PERSONAL_DATA_ERASE_DEADLINE_MS + later,
        erasureReplayWindowMs: ERASURE_REPLAY_WINDOW_MS + later,
        personalDataExportsWindowMs: PERSONAL_DATA_EXPORTS_WINDOW_MS + later,
        personalDataExportDeadlineMs: PERSONAL_DATA_EXPORT_DEADLINE_MS + later,
        loginSweepWindowMs: LOGIN_SWEEP_WINDOW_MS + later,
        auditRetentionWindowMs: AUDIT_RETENTION_WINDOW_MS + later,
    }
}

/**
 * The share of a bounded drain's window, from the moment it starts to its deadline, in which it may list tenants: half.
 * Listing every tenant before running any row (one `withTenant` each, even a tenant with nothing due) could otherwise
 * spend the whole window once there are enough tenants, and the drain would start nothing, every tick. The other half
 * is for running; a pass that finishes its rows early lists on with half of what is then left (`drainFairly`). A stopgap that keeps a drain making progress: listing only the tenants with work due is the fix that
 * removes the per-tenant cost (safeinsights/sssb#202).
 */
export const LISTING_SHARE = 0.5

/** No bound: what a drain called without a budget does (every due row, as before the bound). */
const UNBOUNDED: DrainBudget = { maxItems: Number.POSITIVE_INFINITY, deadline: Number.POSITIVE_INFINITY }

/** The caller's budget, checked, or no bound when it passes none. */
export function resolveDrainBudget(budget: DrainBudget | undefined): DrainBudget {
    const resolved = budget ?? UNBOUNDED
    const { maxItems, deadline } = resolved
    if (!(maxItems === Number.POSITIVE_INFINITY || (Number.isInteger(maxItems) && maxItems >= 1))) {
        throw new RangeError(`a drain budget's maxItems must be a whole number, at least 1 (got ${maxItems})`)
    }
    if (Number.isNaN(deadline) || deadline === Number.NEGATIVE_INFINITY) {
        throw new RangeError(`a drain budget's deadline must be an instant or Infinity (got ${deadline})`)
    }
    return resolved
}

/** How many rows to list per tenant: one more than the bound, or all of them when there is none. */
export function listingLimit(budget: DrainBudget): number | null {
    return Number.isFinite(budget.maxItems) ? budget.maxItems + 1 : null
}

/** Whether the deadline has not passed yet. */
export function beforeDeadline(budget: DrainBudget): boolean {
    return (budget.clock ?? Date.now)() < budget.deadline
}

/**
 * `items` in a uniformly random order (Fisher–Yates, drawing from `budget.random`), starting from id order so a given
 * sequence of draws always gives the same order. Every order is equally likely, so no item's chance of coming first
 * depends on its neighbours, idle tenants included.
 */
export function shuffled<T>(items: readonly T[], budget: DrainBudget, idOf: (item: T) => string): T[] {
    const random = budget.random ?? Math.random
    const out = [...items].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0))
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))))
        const swap = out[i]!
        out[i] = out[j]!
        out[j] = swap
    }
    return out
}

/**
 * Lists each tenant's due rows, the tenants in a random order (`listOne` runs one tenant's query; `rowKey` is a row's
 * id), shuffles each tenant's rows, then runs `run` over them round-robin until the rows or the budget run out. Under a
 * deadline it does that in passes: each lists for at most `LISTING_SHARE` of what is left of the window, then runs what
 * it listed; when that is done with time to spare, the next pass lists on from where the last stopped, in the same
 * order. So a drain over more tenants than it can list starts work in every tick, and one over fewer that runs out of
 * listed rows early goes back for the rest. `run` isolates its own failures (each drain counts them); one that throws
 * anyway stops the drain, as an unhandled error did before. Every drain's `run` throws `DatabaseUnavailableError` on
 * purpose (safeinsights/sssb#394): the database is one for every tenant, so the rows after it would fail the same way.
 */
export async function drainFairly<T>(
    tenants: readonly { id: string }[],
    budget: DrainBudget,
    listOne: (tenantId: string) => Promise<readonly T[]>,
    rowKey: (row: T) => string,
    run: (row: T, tenantId: string) => Promise<void>,
): Promise<DrainLeft> {
    const bounded = Number.isFinite(budget.maxItems) || Number.isFinite(budget.deadline)
    const clock = budget.clock ?? Date.now
    const order = shuffled(tenants, budget, (t) => t.id)
    let next = 0
    let started = 0
    for (;;) {
        // Each pass's listing stops part of the way to the deadline, so running always gets the rest of the window.
        const passStart = clock()
        const listUntil = Number.isFinite(budget.deadline)
            ? passStart + (budget.deadline - passStart) * LISTING_SHARE
            : budget.deadline
        const queues: TenantQueue<T>[] = []
        while (next < order.length && clock() < listUntil) {
            const tenantId = order[next]!.id
            next += 1
            const rows = await listOne(tenantId)
            // Under a bound a tenant's own rows are shuffled too, so one that fails every time without advancing (and so
            // is listed first every tick, being the oldest) does not take that tenant's turn tick after tick. With no
            // bound every row runs, so they keep their oldest-first order.
            if (rows.length > 0) queues.push({ tenantId, rows: bounded ? shuffled(rows, budget, rowKey) : rows })
        }
        const left = await runRoundRobin(queues, { ...budget, maxItems: budget.maxItems - started }, run)
        if (left.stoppedBy !== null || next >= order.length) return left
        // Every listed row started, and tenants are still unlisted: list on, if the budget has room for more.
        started += queues.reduce((sum, q) => sum + q.rows.length, 0)
        if (started >= budget.maxItems) return { deferred: 0, stoppedBy: 'items' }
        if (clock() >= budget.deadline) return { deferred: 0, stoppedBy: 'time' }
    }
}

/** The turns: one row from each queue in order, round after round, until the rows or the budget run out. */
export async function runRoundRobin<T>(
    queues: readonly TenantQueue<T>[],
    budget: DrainBudget,
    run: (row: T, tenantId: string) => Promise<void>,
): Promise<DrainLeft> {
    const clock = budget.clock ?? Date.now
    const total = queues.reduce((sum, q) => sum + q.rows.length, 0)
    const rounds = queues.reduce((most, q) => Math.max(most, q.rows.length), 0)
    let started = 0
    for (let round = 0; round < rounds; round++) {
        for (const queue of queues) {
            const row = queue.rows[round]
            if (row === undefined) continue
            if (started >= budget.maxItems) return { deferred: total - started, stoppedBy: 'items' }
            if (clock() >= budget.deadline) return { deferred: total - started, stoppedBy: 'time' }
            started += 1
            await run(row, queue.tenantId)
        }
    }
    return { deferred: 0, stoppedBy: null }
}
