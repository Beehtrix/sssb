import { createHash, randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { SCHEDULER_AUDIT_ACTOR } from '../core/audit'
import { teamScheduleEntries } from '../core/jobs'
import { computeNextRunAt, parseScheduleSpec, type ScheduleSpec } from '../core/schedules'
import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError, NotFoundError } from '../ports/errors'
import type { JobsPort } from '../ports/jobs'
import { backoffDelayMs } from '../core/webhook-events'
import { recordAuditEventIn } from './audit'
import {
    beforeDeadline,
    type DrainBudget,
    type DrainLeft,
    drainFairly,
    listingLimit,
    resolveDrainBudget,
} from './drain-budget'
import { family } from './family'
import { allTenantIds } from './tenant-lookup'
import { toIso } from './jobs'
import type { DB } from './schema'

/** Opaque actor id for the system-initiated scheduler in the audit trail (no user drives a tick). */
const SCHEDULER_ACTOR = SCHEDULER_AUDIT_ACTOR

/**
 * Safety bound on the coalesce loop (see computeNextRunAt's drift note). A pathological combination —
 * a 1-minute interval and a world-clock jump of years — is capped here; beyond it we anchor the next
 * run to `now` (losing phase, the acceptable degenerate case) rather than spin.
 */
const MAX_COALESCE = 100_000

/**
 * THE scheduled-work drain. Finds every enabled schedule whose next_run_at is due at `now`,
 * and for each: spawns a job through the EXISTING jobs machinery (the same jobs row + queued timeline
 * the export job uses), records an audit event, and advances next_run_at.
 *
 * `now` is supplied by the caller so the trigger source owns the clock: the real EventBridge tick
 * passes real time; the fake Simulator controls pass the simulated world-clock time (worldNow). A
 * tick belongs to no one tenant, so it enumerates tenants through the raw handle (the `tenants`
 * table carries no RLS — the packages/kit/src/db/tenant-lookup.ts precedent) and then reads each tenant's due
 * schedules INSIDE db.withTenant. That per-tenant shape is load-bearing, not style: `job_schedules`
 * is FORCE RLS, so a raw cross-tenant scan of it would return zero rows on a real Postgres role
 * (only pglite's superuser default made it appear to work), and the tick would silently never fire.
 * Scanning under withTenant needs no privileged role in any mode, and RLS contains every read and
 * write the same way.
 *
 * IDEMPOTENCY. The spawn, its audit event and the next_run_at advance commit in ONE tenant-scoped transaction that
 * locks the schedule row FOR UPDATE (the recordJobStatus pattern). A second tick racing the same row
 * blocks on the lock, then sees next_run_at already advanced past `now` and skips — a tick that fires
 * twice can never double-spawn. Missed slots (a late tick, or a demo clock-jump across several
 * periods) coalesce: the row advances to the first slot after `now` and fires ONCE, never one job per
 * skipped period. jobs.start() runs only AFTER that transaction commits, exactly as submitJob does, so
 * a handler never observes a job — or a schedule state — that isn't durable yet.
 *
 * FAULT ISOLATION. One bad row must not stall every other schedule: each schedule drains inside its
 * own try/catch, counted in `failed`, but for the database being unavailable (`DatabaseUnavailableError`: a throttled
 * statement, a resume that ended a transaction), which is no fault of the row and would be every other row's too: it
 * stops the drain and is thrown, so the tick answers 503 and the scheduler tries again (safeinsights/sssb#394), and
 * the schedule is not backed off for it. What any other failure leaves depends on where it happens. A failure
 * INSIDE the transaction (a malformed spec that parseScheduleSpec rejects, a failed insert, the audit event's included)
 * rolls it back, so next_run_at never advanced; `recordSpawnFailure` then turns off a schedule whose spec does not parse and
 * backs off any other, so it is tried again later, ever less often (safeinsights/sssb#215). A failure AFTER it
 * commits (jobs.start()) is NOT retried: the job row is already `queued` and the
 * schedule has already moved on to its next slot, so that period's run is not started by this code.
 * Retrying would make the spawn at-least-once for handlers written to run at most once. The job left
 * `queued` is the runner's to deal with: the in-process runner's sweep fails a job left queued too
 * long, and the CodeBuild runner's sweep one whose build never started; under any other runner it stays queued.
 *
 * BOUND. With a budget, one call spawns at most `budget.maxItems` schedules and starts none after `budget.deadline`,
 * taking one due schedule from each tenant in turn, the tenants and each tenant's listed schedules in a fresh random
 * order (./drain-budget.ts); `runScheduledTick` always passes one. Without a budget it drains every due schedule,
 * each tenant's oldest first. The result says how many due schedules it left for a later tick and why.
 */
export async function runDueSchedules(
    db: DbPort,
    jobs: JobsPort,
    now: Date,
    budget?: DrainBudget,
): Promise<{ spawned: number; failed: number } & DrainLeft> {
    const limit = resolveDrainBudget(budget)
    let spawned = 0
    let failed = 0
    // BOUNDED AND FAIR (./drain-budget.ts, safeinsights/sssb#97): at most `limit.maxItems` spawns, none started after
    // its deadline, one tenant's schedule at a time in turn. A due schedule left over is untouched, so the next tick
    // lists it again.
    if (!beforeDeadline(limit)) return { spawned, failed, deferred: 0, stoppedBy: 'time' }
    await db.ready()
    const tenants = await allTenantIds(db)
    const perTenant = listingLimit(limit)
    const teamSchedules = teamScheduleEntries()
    const left = await drainFairly(
        tenants,
        limit,
        async (tenantId) => {
            // The listing also asks which teams lack a schedule of a kind the jobs seam's `teamSchedules` names (none,
            // once every team has its schedules): only then does a transaction of its own give them one, first due at
            // its next slot after `now`, for at most RECONCILE_WINDOW_MS and never past the drain's deadline.
            const listed = await db.withTenant(tenantId, async (trx) => ({
                missing:
                    teamSchedules.length > 0 ? (await missingTeamSchedules(trx, tenantId, teamSchedules, 1)).length : 0,
                rows: await trx
                    .selectFrom('job_schedules')
                    .select('id')
                    .where('enabled', '=', true)
                    .where('next_run_at', '<=', now)
                    .orderBy('next_run_at', 'asc')
                    .orderBy('id', 'asc')
                    .$if(perTenant !== null, (qb) => qb.limit(perTenant ?? 0))
                    .execute(),
            }))
            if (listed.missing > 0 && beforeDeadline(limit)) {
                const started = Date.now()
                const keepGoing = () => beforeDeadline(limit) && Date.now() - started < RECONCILE_WINDOW_MS
                await reconcileForTick(db, tenantId, now, teamSchedules, keepGoing)
            }
            return listed.rows
        },
        (row) => row.id,
        async (row, tenantId) => {
            try {
                spawned += await drainOne(db, jobs, now, { id: row.id, tenant_id: tenantId })
            } catch (error) {
                if (error instanceof DatabaseUnavailableError) throw error
                failed += 1
            }
        },
    )
    return { spawned, failed, ...left }
}

/** Drains one due schedule (the locked spawn+audit+advance transaction, then start). Returns the
 *  number of jobs spawned (0 when the under-lock re-check skips the row). */
async function drainOne(
    db: DbPort,
    jobs: JobsPort,
    now: Date,
    schedule: { id: string; tenant_id: string },
): Promise<number> {
    const result = await spawnInTransaction(db, jobs, now, schedule).catch(async (error: unknown) => {
        // The spawn transaction rolled back, so the schedule is still due: back it off, or turn it off (#215). Not for
        // the database being unavailable, which says nothing about the schedule (safeinsights/sssb#394): the tick stops
        // and the schedule stays due for the scheduler's next try.
        if (!(error instanceof DatabaseUnavailableError)) await recordSpawnFailure(db, now, schedule, error)
        throw error
    })
    if (!result) return 0

    await jobs.start({
        id: result.jobId,
        kind: result.kind,
        tenantId: schedule.tenant_id,
        orgId: result.orgId,
        payload: { scheduleId: schedule.id },
    })
    return 1
}

/** The locked spawn+audit+advance transaction; null when the under-lock re-check finds nothing to do. */
async function spawnInTransaction(
    db: DbPort,
    jobs: JobsPort,
    now: Date,
    schedule: { id: string; tenant_id: string },
): Promise<{ jobId: string; kind: string; orgId: string } | null> {
    return db.withTenant(schedule.tenant_id, async (trx) => {
        const locked = await trx
            .selectFrom('job_schedules')
            .select(['enabled', 'spec', 'kind', 'org_id', 'next_run_at'])
            .where('id', '=', schedule.id)
            .$call(family.lockRow)
            .executeTakeFirst()
        // Re-check under the lock: enabled may have flipped, or a concurrent tick may have already
        // advanced next_run_at past `now` — either way this tick does nothing for the row.
        if (!locked || !locked.enabled || new Date(locked.next_run_at) > now) return null
        const spec = parseScheduleSpec(locked.spec)

        const job = await trx
            .insertInto('jobs')
            .values({
                tenant_id: schedule.tenant_id,
                org_id: locked.org_id,
                kind: locked.kind,
                payload: { scheduleId: schedule.id },
                // The runner's starting ref, in the spawn's own insert (#251).
                runner_ref: jobs.startingRef ?? null,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        await trx
            .insertInto('job_status_changes')
            .values({ tenant_id: schedule.tenant_id, job_id: job.id, status: 'queued', message: 'scheduled' })
            .execute()

        // A system-initiated firing, attributed to the scheduler actor.
        await recordAuditEventIn(db, trx, {
            orgId: locked.org_id,
            actorUserId: SCHEDULER_ACTOR,
            action: 'schedule.fired',
            subjectType: 'JobSchedule',
            subjectId: schedule.id,
            // Which job kind ran and the job it spawned (safeinsights/sssb#455): the schedule row alone is no record of
            // what a firing did, since `app_user` may change its kind or delete it (migration 0009's grant).
            detail: { jobKind: locked.kind, jobId: job.id },
        })

        // Advance from the schedule's OWN scheduled time (anti-drift), coalescing past `now`.
        let next = computeNextRunAt(spec, new Date(locked.next_run_at))
        for (let i = 0; next.getTime() <= now.getTime() && i < MAX_COALESCE; i++) {
            next = computeNextRunAt(spec, next)
        }
        if (next.getTime() <= now.getTime()) next = computeNextRunAt(spec, now)
        await trx
            .updateTable('job_schedules')
            .set({ next_run_at: next, failure_count: 0, last_error: null })
            .where('id', '=', schedule.id)
            .execute()

        return { jobId: job.id, kind: locked.kind, orgId: locked.org_id }
    })
}

/** How many characters (code points) of a failure's message a schedule keeps in `last_error`. */
const LAST_ERROR_MAX = 500

/** The first `max` code points of `text`: never half a surrogate pair. */
function clip(text: string, max: number): string {
    return Array.from(text).slice(0, max).join('')
}

/**
 * A schedule's spawn failed INSIDE its transaction, which rolled back, so the schedule is still due (safeinsights/sssb
 * #215). Left so, it would fail again on every tick and take one of its tenant's turns each time. In a transaction of
 * its own, under the row lock, this counts the failure and keeps its message (`failure_count`, `last_error`), then:
 *
 * - a spec that does not parse can never spawn, so the schedule is DISABLED and an audit event (`schedule.disabled`,
 *   saying so) records it; the
 *   error is the schedule's `last_error`. Someone must fix the spec and enable it again.
 * - any other failure may pass (an insert the database refused for a moment), so the schedule BACKS OFF: its
 *   `next_run_at` moves to `now` plus the webhook deliveries' backoff for that many failures in a row (one minute, then
 *   five, thirty, two hours, six hours, and six hours on). A schedule that fails every time is therefore due ever less
 *   often, and never holds its tenant's oldest due slot for long.
 *
 * The next spawn that commits resets both columns. A schedule another tick fired, advanced or turned off meanwhile is
 * left alone. A failure here is logged, never thrown: the spawn's own error is what the drain counts.
 */
async function recordSpawnFailure(
    db: DbPort,
    now: Date,
    schedule: { id: string; tenant_id: string },
    error: unknown,
): Promise<void> {
    const message = clip(error instanceof Error ? error.message : String(error), LAST_ERROR_MAX)
    try {
        await db.withTenant(schedule.tenant_id, async (trx) => {
            const row = await trx
                .selectFrom('job_schedules')
                .select(['enabled', 'spec', 'kind', 'org_id', 'next_run_at', 'failure_count'])
                .where('id', '=', schedule.id)
                .$call(family.lockRow)
                .executeTakeFirst()
            if (!row || !row.enabled || new Date(row.next_run_at) > now) return
            const failures = row.failure_count + 1
            const unparseable = (() => {
                try {
                    parseScheduleSpec(row.spec)
                    return false
                } catch {
                    return true
                }
            })()
            await trx
                .updateTable('job_schedules')
                .set({
                    failure_count: failures,
                    last_error: message,
                    ...(unparseable
                        ? { enabled: false }
                        : { next_run_at: new Date(now.getTime() + backoffDelayMs(failures)) }),
                })
                .where('id', '=', schedule.id)
                .execute()
            if (!unparseable) return
            await recordAuditEventIn(db, trx, {
                orgId: row.org_id,
                actorUserId: SCHEDULER_ACTOR,
                action: 'schedule.disabled',
                subjectType: 'JobSchedule',
                subjectId: schedule.id,
                // The reason and the job kind (safeinsights/sssb#455), never the error: it echoes the stored spec,
                // whatever it holds, which the audit log may refuse (an address, a token). The error itself is the
                // schedule's `last_error`.
                detail: { reason: 'spec does not parse', jobKind: row.kind },
            })
        })
    } catch (failure) {
        console.warn(
            `SSSB scheduler: schedule ${schedule.id} failed to spawn, and recording that failed too: ${
                failure instanceof Error ? failure.message : String(failure)
            }`,
        )
    }
}

/**
 * The id of the schedule the framework keeps for one team and one kind: derived from the two, so two ticks (or a tick
 * and the seeder) that both find the team without one insert the same row, and the second insert does nothing. A
 * schedule someone else created for the team and kind (the seed's, an app's) has another id; the reconcile adds none
 * beside it.
 */
function teamScheduleId(orgId: string, kind: string): string {
    const hex = createHash('sha256').update(`sssb-team-schedule:${orgId}:${kind}`).digest('hex')
    // A version-8 (custom) RFC 9562 UUID: its version and variant bits set, the rest the digest's.
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        `8${hex.slice(13, 16)}`,
        `${((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
        hex.slice(20, 32),
    ].join('-')
}

/**
 * Gives one team of `tenantId` a schedule of `kind` unless it already has one, inside the caller's `withTenant`
 * transaction (`trx`, whose tenant must be `tenantId`), and says whether it did. The schedule's first run is the first
 * slot of `spec` after `now`, and it is attributed to `createdBy` (a person's id, or a system actor). `spec` is checked
 * with `parseScheduleSpec` first, so a spec that would never run throws here, before anything is written, and a team
 * that is not the tenant's is a `NotFoundError`.
 *
 * For a kind a team opts into (a route of the app's, after it authorizes): a kind every team runs belongs in the jobs
 * seam's `teamSchedules`, which the scheduled tick keeps for every team. A schedule this leaves is the team's: turn it
 * off with `enabled = false` rather than deleting it, so a kind `teamSchedules` names is not given back on the next tick.
 */
export async function ensureTeamSchedule(
    trx: Kysely<DB>,
    input: { tenantId: string; orgId: string; kind: string; spec: ScheduleSpec; createdBy: string; now: Date },
): Promise<boolean> {
    const spec = parseScheduleSpec(input.spec)
    // `organizations` is readable across tenants and `job_schedules` ties its org to no tenant, so a team of another
    // tenant would be accepted and its jobs spawned under this one: refuse it.
    const team = await trx
        .selectFrom('organizations')
        .select('id')
        .where('id', '=', input.orgId)
        .where('tenant_id', '=', input.tenantId)
        .executeTakeFirst()
    if (!team) throw new NotFoundError(`no team ${input.orgId} in this tenant`)
    const existing = await trx
        .selectFrom('job_schedules')
        .select('id')
        .where('tenant_id', '=', input.tenantId)
        .where('org_id', '=', input.orgId)
        .where('kind', '=', input.kind)
        .executeTakeFirst()
    if (existing) return false
    const inserted = await trx
        .insertInto('job_schedules')
        .values({
            id: teamScheduleId(input.orgId, input.kind),
            tenant_id: input.tenantId,
            org_id: input.orgId,
            kind: input.kind,
            spec,
            next_run_at: computeNextRunAt(spec, input.now),
            enabled: true,
            created_by: input.createdBy,
        })
        .onConflict((oc) => oc.column('id').doNothing())
        .returning('id')
        .executeTakeFirst()
    return inserted !== undefined
}

/**
 * How many missing schedules one reconcile of a tenant creates at most, how many one insert carries, and how long the
 * tick lets one tenant's reconcile take before it leaves the rest to a later tick (asked before each insert).
 */
const RECONCILE_MAX = 500
const RECONCILE_CHUNK = 100
const RECONCILE_WINDOW_MS = 1_000

/**
 * Gives every team of `tenantId` a schedule of each kind the jobs seam's `teamSchedules` names, where it has none of
 * that kind yet, and returns how many it created. The scheduled tick calls it, in a transaction of its own, for each
 * tenant whose listing found a team without one, and the seeder once the seed's teams exist, so a kind every team runs
 * needs no seed row and runs in a deployment, which has no seed. A team created later gets its schedules on the next
 * tick, its first run at the first slot after that tick. Attributed to the scheduler (`system:scheduler`); no audit
 * row, as for the seed's, since the declaration in code is the record. With no `teamSchedules`, it reads nothing.
 *
 * BOUNDED. One statement per kind finds the missing (team, kind) pairs (none, once every team has them), at most
 * `RECONCILE_MAX` of them, and they are inserted `RECONCILE_CHUNK` to a statement, each under the id derived from its
 * team and kind (`ON CONFLICT DO NOTHING`, so a reconcile racing another inserts each row once; only a pair whose
 * derived id another row holds gets a fresh one). `keepGoing` is asked (and awaited) before each insert:
 * the tick passes its deadline and a window of its own, and what is left is created by a later tick.
 */
export async function reconcileTeamSchedules(
    trx: Kysely<DB>,
    tenantId: string,
    now: Date,
    entries: readonly { kind: string; spec: ScheduleSpec }[] = teamScheduleEntries(),
    keepGoing: () => boolean | Promise<boolean> = () => true,
): Promise<number> {
    if (entries.length === 0) return 0
    const specs = new Map(entries.map((entry) => [entry.kind, entry.spec]))
    const missing = await missingTeamSchedules(trx, tenantId, entries, RECONCILE_MAX)
    let created = 0
    for (let at = 0; at < missing.length && (await keepGoing()); at += RECONCILE_CHUNK) {
        const chunk = missing.slice(at, at + RECONCILE_CHUNK).map((row) => ({
            ...row,
            id: teamScheduleId(row.org_id, row.kind),
        }))
        // A row already under a pair's derived id is either the pair's own schedule, which a reconcile racing this one
        // committed after this one's listing (skip it: inserting under a fresh id would make a second), or one that no
        // longer holds the pair (app_user may change a schedule's kind or team), which would make every insert of the
        // pair a conflict and the pair missing for good: that pair alone takes a fresh id.
        const holders = new Map(
            (
                await trx
                    .selectFrom('job_schedules')
                    .select(['id', 'org_id', 'kind'])
                    .where(
                        'id',
                        'in',
                        chunk.map((row) => row.id),
                    )
                    .execute()
            ).map((row) => [row.id, `${row.org_id}:${row.kind}`]),
        )
        const rows = chunk.flatMap((row) => {
            const holder = holders.get(row.id)
            if (holder === `${row.org_id}:${row.kind}`) return []
            const spec = specs.get(row.kind)!
            return [
                {
                    id: holder === undefined ? row.id : randomUUID(),
                    tenant_id: tenantId,
                    org_id: row.org_id,
                    kind: row.kind,
                    spec,
                    next_run_at: computeNextRunAt(spec, now),
                    enabled: true,
                    created_by: SCHEDULER_ACTOR,
                },
            ]
        })
        if (rows.length === 0) continue
        const inserted = await trx
            .insertInto('job_schedules')
            .values(rows)
            .onConflict((oc) => oc.column('id').doNothing())
            .returning('id')
            .execute()
        created += inserted.length
    }
    return created
}

/**
 * The (team, kind) pairs of `tenantId` that have no schedule yet, of the kinds `entries` names: at most `limit`, in a
 * fixed order (by kind as `entries` lists them, then by team id), so two reconciles insert in the same order and cannot
 * deadlock. One statement per kind, through the query builder (the database family's fence); none once every team has
 * its schedules.
 */
async function missingTeamSchedules(
    trx: Kysely<DB>,
    tenantId: string,
    entries: readonly { kind: string }[],
    limit: number,
): Promise<{ org_id: string; kind: string }[]> {
    const missing: { org_id: string; kind: string }[] = []
    for (const { kind } of entries) {
        if (missing.length >= limit) break
        const teams = await trx
            .selectFrom('organizations as o')
            .select('o.id')
            .where('o.tenant_id', '=', tenantId)
            .where((eb) =>
                eb.not(
                    eb.exists(
                        eb
                            .selectFrom('job_schedules as s')
                            .select('s.id')
                            .where('s.tenant_id', '=', tenantId)
                            .whereRef('s.org_id', '=', 'o.id')
                            .where('s.kind', '=', kind),
                    ),
                ),
            )
            .orderBy('o.id')
            .limit(limit - missing.length)
            .execute()
        for (const team of teams) missing.push({ org_id: team.id, kind })
    }
    return missing
}

/**
 * The tick's reconcile of one tenant, in a transaction of its own so a failure cannot take the listing (or the tick)
 * with it: the database being unavailable is thrown, as the drain throws it, and anything else (a deadlock with a
 * racing tick, a team deleted meanwhile) is logged and left for the next tick.
 */
async function reconcileForTick(
    db: DbPort,
    tenantId: string,
    now: Date,
    entries: readonly { kind: string; spec: ScheduleSpec }[],
    keepGoing: () => boolean,
): Promise<void> {
    try {
        await db.withTenant(tenantId, (trx) => reconcileTeamSchedules(trx, tenantId, now, entries, keepGoing))
    } catch (error) {
        if (error instanceof DatabaseUnavailableError) throw error
        // An error, logged on every tick it recurs: while it does, no team of the tenant gets its declared schedules, so
        // alert on the line (`SSSB scheduler: teamSchedules`).
        console.error(
            `SSSB scheduler: teamSchedules for tenant ${tenantId}: giving its teams their schedules failed, and the next tick tries again: ${
                error instanceof Error ? error.message : String(error)
            }`,
        )
    }
}

/** One schedule as the Simulator Jobs tab sees it, joined to tenant/org slugs (NOT a product view). */
export interface WorldSchedule {
    id: string
    kind: string
    /** Null when the stored spec does not parse: such a schedule is shown, turned off, with its `lastError` (#215). */
    spec: ScheduleSpec | null
    nextRunAt: string
    enabled: boolean
    /** Spawns in a row that failed inside the spawn transaction, and the latest one's message (#215). */
    failureCount: number
    lastError: string | null
    tenantSlug: string
    orgSlug: string
}

/**
 * Every schedule across ALL tenants, joined to tenant/org slugs, ordered by next fire — the Simulator
 * Jobs tab's schedule view. A raw cross-tenant read like the Jobs god-view (simulated-mode-only surface;
 * the route gates it), reaching past the tenant RLS scope on purpose.
 */
export async function listSchedulesForWorld(db: DbPort): Promise<WorldSchedule[]> {
    await db.ready()
    const rows = await db
        .getDb()
        .selectFrom('job_schedules')
        .innerJoin('tenants', 'tenants.id', 'job_schedules.tenant_id')
        .innerJoin('organizations', 'organizations.id', 'job_schedules.org_id')
        .select([
            'job_schedules.id as id',
            'job_schedules.kind as kind',
            'job_schedules.spec as spec',
            'job_schedules.next_run_at as next_run_at',
            'job_schedules.enabled as enabled',
            'job_schedules.failure_count as failure_count',
            'job_schedules.last_error as last_error',
            'tenants.slug as tenant_slug',
            'organizations.slug as org_slug',
        ])
        .orderBy('job_schedules.next_run_at', 'asc')
        .execute()
    return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        spec: specOrNull(r.spec),
        nextRunAt: toIso(r.next_run_at),
        enabled: r.enabled,
        failureCount: r.failure_count,
        lastError: r.last_error,
        tenantSlug: r.tenant_slug,
        orgSlug: r.org_slug,
    }))
}

/** The spec if it parses, else null: one bad row must not take the whole world view down with it. */
function specOrNull(value: unknown): ScheduleSpec | null {
    try {
        return parseScheduleSpec(value)
    } catch {
        return null
    }
}
