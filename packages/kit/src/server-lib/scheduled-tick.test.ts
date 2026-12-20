import type { KyselyPlugin } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { DbPort } from '../ports/db'
import { DatabaseUnavailableError } from '../ports/errors'
import { logLineMatches } from '../core/log-terms'
import type { JobsPort, SubmittedJob, SweepOutcome } from '../ports/jobs'

// The registry is the one thing `runScheduledTick` takes from '../adapters/index' (a real import trips
// server-only in a test env), so hand it the fake database and a jobs port that records what the tick spawns.
const state = vi.hoisted(() => ({
    calls: [] as SubmittedJob[],
    simulated: true,
    sweeps: [] as string[],
    startThrows: false,
    /** What the runner's start throws, when a test gives it an error of its own. */
    startError: undefined as Error | undefined,
    /** What the sweep answers: its count (0) unless a test gives it an outcome. */
    sweepAnswer: 0 as number | SweepOutcome,
    sweepBudget: undefined as unknown,
    /** Runs inside the sweep: a test moves its clock there, or makes the sweep throw. */
    onSweep: undefined as (() => void) | undefined,
    /** Runs inside the runner's start: a test moves its clock there, as an in-process job that runs inline would. */
    onStart: undefined as (() => void) | undefined,
    /** The database the tick is handed, when a test wants another than the fake one. */
    db: undefined as unknown,
}))
/** What the app's server-only seam (`src/app-config/server.ts`) declares as `auditRetentionDays`, for a case to set. */
const seam = vi.hoisted(() => ({ days: undefined as unknown }))
vi.mock('@sssb/app-config/server', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    get auditRetentionDays() {
        return seam.days
    },
}))
vi.mock('../adapters/index', async () => {
    const { fakeDb } = await import('../adapters/fake/db')
    const jobs: JobsPort = {
        async start(job) {
            if (state.startError) throw state.startError
            if (state.startThrows) throw new Error('the runner refused it')
            state.sweeps.push('start')
            state.calls.push(job)
            state.onStart?.()
        },
        async sweep(_now, budget) {
            state.sweeps.push('sweep')
            state.sweepBudget = budget
            state.onSweep?.()
            return state.sweepAnswer
        },
    }
    const { fakeAuth } = await import('../adapters/fake/auth')
    const { fakeEmail } = await import('../adapters/fake/email')
    const { fakeStorage } = await import('../adapters/fake/storage')
    return {
        get db() {
            return state.db ?? fakeDb
        },
        jobs,
        auth: fakeAuth,
        email: fakeEmail,
        storage: fakeStorage,
        storageInUse: fakeStorage,
        personalDataExportMaxBytes: undefined,
        erasureLog: { storage: fakeStorage, key: async () => 'k'.repeat(48) },
        get isSimulated() {
            return state.simulated
        },
    }
})

const tmp = makeTestTmpDir('app-scheduled-tick-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(async () => {
    state.calls.length = 0
    state.sweeps.length = 0
    state.simulated = true
    state.startThrows = false
    state.startError = undefined
    state.sweepAnswer = 0
    state.onSweep = undefined
    state.onStart = undefined
    state.db = undefined
    vi.restoreAllMocks()
    vi.useRealTimers()
    const { resetClock } = await import('../adapters/fake/clock')
    resetClock()
})

const DAY_MS = 86_400_000

/** A schedule on the fixture's harbor/depot org whose next run is `nextRunAt`; returns its id. */
async function insertSchedule(nextRunAt: Date): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const org = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    const row = await fakeDb
        .getDb()
        .insertInto('job_schedules')
        .values({
            tenant_id: tenant.id,
            org_id: org.id,
            kind: 'digest-email',
            spec: { type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 },
            next_run_at: nextRunAt,
            enabled: true,
            created_by: 'test',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

/**
 * A held erasure of harbor whose hold ended at `holdUntil`, for a person the identity provider does not know (so the
 * fixture's seeded people stay as they are for the other tests), its hold announced (the `-held` event) unless
 * `announced` is false; returns its id.
 */
async function insertErasure(holdUntil: Date, announced = true, subject = 'fixture-departed'): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    const { newErasureToken } = await import('../db/personal-data')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const row = await fakeDb
        .getDb()
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenant.id,
            kind: 'erase',
            state: 'held',
            subject_user_id: subject,
            subject_emails: [`${subject.replace('fixture-', '')}@example.test`],
            pseudonym: newErasureToken(),
            unlinked: newErasureToken(),
            requested_by: 'fixture-steward',
            // Opened a day before its hold ends: past the grace in which a missing `-held` may still be on its way.
            created_at: new Date(holdUntil.getTime() - 86_400_000).toISOString(),
            hold_until: holdUntil,
            next_run_at: holdUntil,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    if (announced) {
        const { recordAuditEvent } = await import('../db/audit')
        const org = await fakeDb
            .getDb()
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .executeTakeFirstOrThrow()
        await recordAuditEvent(fakeDb, {
            tenantId: tenant.id,
            orgId: org.id,
            actorUserId: 'fixture-steward',
            action: 'personal-data.erasure-held',
            subjectType: 'PersonalDataRequest',
            subjectId: row.id,
        })
    }
    return row.id
}

/** How many attempts a personal-data request has spent. */
async function attemptsOf(id: string): Promise<number> {
    const { fakeDb } = await import('../adapters/fake/db')
    const row = await fakeDb
        .getDb()
        .selectFrom('personal_data_requests')
        .select('attempts')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    return row.attempts
}

/** An export of harbor asked for a minute ago, of a person the identity provider does not know; returns its id. */
async function insertExport(subject: string): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const row = await fakeDb
        .getDb()
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenant.id,
            kind: 'export',
            state: 'requested',
            subject_user_id: subject,
            subject_emails: [],
            requested_by: subject,
            next_run_at: new Date(Date.now() - 60_000),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

async function erasureState(id: string): Promise<string | undefined> {
    const { fakeDb } = await import('../adapters/fake/db')
    const row = await fakeDb
        .getDb()
        .selectFrom('personal_data_requests')
        .select('state')
        .where('id', '=', id)
        .executeTakeFirst()
    return row?.state
}

/**
 * The fake database, with its first query (the tick's wake) answered by `onFirst` before it: a test moves its clock there
 * to stand for a paused cluster's resume, or throws.
 */
async function slowFirstQuery(onFirst: () => void): Promise<DbPort> {
    const { fakeDb } = await import('../adapters/fake/db')
    let first = true
    const plugin: KyselyPlugin = {
        transformQuery: (args) => args.node,
        async transformResult(args) {
            if (first) {
                first = false
                onFirst()
            }
            return args.result
        },
    }
    return { ...fakeDb, getDb: () => fakeDb.getDb().withPlugin(plugin) }
}

const firedFor = (scheduleId: string) =>
    state.calls.filter((call) => (call.payload as { scheduleId?: string }).scheduleId === scheduleId).length

describe('runScheduledTick', () => {
    test('spawns the job of a schedule that is due, once, and says how many it spawned', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))

        const first = await runScheduledTick()
        const second = await runScheduledTick() // the row advanced past now in the first tick

        expect(first.spawned).toBeGreaterThanOrEqual(1)
        expect(first.failed).toBe(0)
        expect(firedFor(id)).toBe(1)
        expect(second.spawned).toBe(0)
        expect(firedFor(id)).toBe(1)
    })

    test('leaves a schedule that is not yet due alone', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() + 2 * DAY_MS))

        await runScheduledTick()

        expect(firedFor(id)).toBe(0)
    })

    test("in a simulated world it ticks on the Simulator's world clock, so advancing the clock fires the schedule", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { advanceClockMs } = await import('../adapters/fake/clock')
        const id = await insertSchedule(new Date(Date.now() + 2 * DAY_MS))

        await runScheduledTick()
        expect(firedFor(id), 'not due in real time').toBe(0)

        advanceClockMs(3 * DAY_MS)
        await runScheduledTick()
        expect(firedFor(id), 'due once the world clock is three days on').toBe(1)
    })

    test('in a real build it ticks on REAL time, whatever a world clock says (the clock is a simulated-world thing)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { advanceClockMs } = await import('../adapters/fake/clock')
        const id = await insertSchedule(new Date(Date.now() + 2 * DAY_MS))
        state.simulated = false
        advanceClockMs(3 * DAY_MS) // a stray offset file: three days on in world time, nothing in real time

        await runScheduledTick()

        expect(firedFor(id), 'due only in world time, so a real tick must leave it').toBe(0)
    })

    test("sweeps the jobs port's lost jobs, when it has a sweep, before it spawns anything", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        await insertSchedule(new Date(Date.now() - DAY_MS))
        await runScheduledTick()
        expect(state.sweeps[0]).toBe('sweep')
        expect(state.sweeps.filter((call) => call === 'start').length).toBeGreaterThan(0)
    })

    test('spawns no more schedules than its bound, and the next tick spawns the rest (safeinsights/sssb#97)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const ids = [
            await insertSchedule(new Date(Date.now() - 2 * 60_000)),
            await insertSchedule(new Date(Date.now() - 60_000)),
        ]

        const first = await runScheduledTick({ budget: { maxSchedules: 1 } })
        expect(first).toMatchObject({ spawned: 1, failed: 0, stoppedBy: 'items' })
        expect(first.deferred).toBeGreaterThanOrEqual(1)
        expect(ids.map(firedFor).sort()).toEqual([0, 1])

        const second = await runScheduledTick({ budget: { maxSchedules: 1 } })
        expect(second).toMatchObject({ spawned: 1, deferred: 0, stoppedBy: null })
        expect(ids.map(firedFor)).toEqual([1, 1])
    })

    test("on a database that is up, measures each drain's window from the tick's start, and a spent schedules window leaves the deliveries theirs", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        // The wake answers at once (0), and the sweep takes until 5 seconds: past a 4-second schedules window, inside the
        // default deliveries one.
        let t = 0
        state.onSweep = () => {
            t = 5_000
        }

        const result = await runScheduledTick({ budget: { schedulesWindowMs: 4_000 }, clock: () => t })
        expect(result).toMatchObject({ spawned: 0, deferred: 0, stoppedBy: 'time', wakeMs: 0 })
        expect(result.deliveries.stoppedBy).not.toBe('time')
        expect(firedFor(id)).toBe(0)

        await runScheduledTick()
        expect(firedFor(id), 'still due, so the next tick spawns it').toBe(1)
    })

    test("measures the deliveries window from the tick's start, not from the wake's end nor where the deliveries drain begins", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // The wake takes 0.9 seconds and the sweep ends at 4.5: past a 4-second deliveries window counted from the tick's
        // start, inside one counted from the wake's end (4.9).
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 900
        })
        state.onSweep = () => {
            t = 4_500
        }

        const result = await runScheduledTick({ budget: { deliveriesWindowMs: 4_000 }, clock: () => t })
        expect(result.deliveries).toMatchObject({ delivered: 0, failed: 0, dead: 0, stoppedBy: 'time' })
        expect(result.wakeMs).toBe(900)
    })

    test('wakes the database first and counts the windows from its answer: one that resumes in 14 s still spawns a due schedule (#361)', async () => {
        const { runScheduledTick, scheduledTickResponse } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 14_000
        })

        const result = await runScheduledTick({ clock: () => t })

        expect(result).toMatchObject({ spawned: 1, failed: 0, stoppedBy: null, wakeMs: 14_000 })
        expect(firedFor(id)).toBe(1)
        // The sweep's window, too, counts from the wake: 14 + 2 seconds.
        expect(state.sweepBudget).toMatchObject({ deadline: 16_000 })

        // And the route answers it as a tick that did its work.
        await insertSchedule(new Date(Date.now() - 60_000))
        t = 0
        state.db = await slowFirstQuery(() => {
            t = 14_000
        })
        const response = await scheduledTickResponse({ clock: () => t })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ ok: true, spawned: 1, wakeMs: 14_000 })
    })

    test('a database that cannot be reached runs nothing, and the route answers 503 with Retry-After (#361)', async () => {
        const { runScheduledTick, scheduledTickResponse } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        const erasure = await insertErasure(new Date(Date.now() - 60_000), true, 'fixture-wake-unreachable')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const unreachable = () => {
            throw new DatabaseUnavailableError('resuming', 'RDS Data API: the database is not available (resuming)')
        }

        state.db = await slowFirstQuery(unreachable)
        await expect(runScheduledTick()).rejects.toMatchObject({ name: 'DatabaseUnavailableError', reason: 'resuming' })

        state.db = await slowFirstQuery(unreachable)
        const response = await scheduledTickResponse()
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toEqual({ ok: false, error: 'database-unavailable', reason: 'resuming' })
        expect(warn).toHaveBeenCalled()
        // An operator's alarm finds it by `@sssb/kit/core/log-terms`: a rewording that loses a term fails here.
        expect(warn.mock.calls.some(([line]) => logLineMatches('tickDatabaseUnavailable', String(line)))).toBe(true)

        // Any other failure of the wake says the same: the database cannot be used now.
        state.db = await slowFirstQuery(() => {
            throw new Error('connect ECONNREFUSED')
        })
        await expect(runScheduledTick()).rejects.toMatchObject({
            name: 'DatabaseUnavailableError',
            reason: 'unavailable',
        })

        expect(state.sweeps, 'no sweep and no spawn').toEqual([])
        expect(firedFor(id)).toBe(0)
        expect(await erasureState(erasure), 'no personal-data work against a database that is not up').toBe('held')
    })

    test("gives up on a wake that does not answer by the tick's last start, 18 seconds, inside the server's 30 (#361)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        state.db = { ...fakeDb, ready: () => new Promise<void>(() => undefined) }
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

        let settled: unknown
        const tick = runScheduledTick().then(
            () => (settled = 'resolved'),
            (error: unknown) => (settled = error),
        )
        await vi.advanceTimersByTimeAsync(17_999)
        expect(settled, 'still waiting at 17.999 s').toBeUndefined()
        await vi.advanceTimersByTimeAsync(1)
        await tick
        expect(settled).toMatchObject({ name: 'DatabaseUnavailableError', reason: 'timed-out' })
        expect(state.sweeps).toEqual([])
    })

    test.each([
        // Under a longer limit the last start moves later (the limit less 12 seconds), and the wake with it, up to 30 s.
        [40_000, 28_000],
        [42_000, 30_000],
        [60_000, 30_000],
        [180_000, 30_000],
    ])(
        'under a %i ms server limit, gives up on a silent wake after %i ms, never more than 30 s (#1016)',
        async (serverTimeoutMs, givesUpAt) => {
            const { runScheduledTick, WAKE_GIVE_UP_CEILING_MS } = await import('./scheduled-tick')
            const { fakeDb } = await import('../adapters/fake/db')
            expect(WAKE_GIVE_UP_CEILING_MS).toBe(30_000)
            state.db = { ...fakeDb, ready: () => new Promise<void>(() => undefined) }
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

            let settled: unknown
            const tick = runScheduledTick({ serverTimeoutMs }).then(
                () => (settled = 'resolved'),
                (error: unknown) => (settled = error),
            )
            await vi.advanceTimersByTimeAsync(givesUpAt - 1)
            expect(settled, `still waiting at ${givesUpAt - 1} ms`).toBeUndefined()
            await vi.advanceTimersByTimeAsync(1)
            await tick
            expect(settled).toMatchObject({
                name: 'DatabaseUnavailableError',
                reason: 'timed-out',
                message: `SSSB tick: the database did not answer the tick's wake within ${givesUpAt} ms`,
            })
            expect(state.sweeps).toEqual([])
        },
    )

    test('the ceiling gives way to a resume wait the deployment raised, and never to the last start (#1016)', async () => {
        const { wakeGiveUpMs } = await import('./scheduled-tick')
        expect(wakeGiveUpMs(18_000)).toBe(18_000)
        expect(wakeGiveUpMs(168_000)).toBe(30_000)
        // The Data API transport's default wait, or any under 25 s, leaves the ceiling where it is.
        expect(wakeGiveUpMs(168_000, 18_000)).toBe(30_000)
        expect(wakeGiveUpMs(168_000, 60_000)).toBe(65_000)
        expect(wakeGiveUpMs(40_000, 60_000)).toBe(40_000)
        expect(wakeGiveUpMs(Number.POSITIVE_INFINITY, 60_000)).toBe(Number.POSITIVE_INFINITY)
    })

    test("in real mode, on the RDS Data API transport, the deployment's DATABASE_RESUME_BUDGET_MS raises the ceiling (#1016)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        state.simulated = false
        state.db = { ...fakeDb, ready: () => new Promise<void>(() => undefined) }
        vi.stubEnv('DATABASE_TRANSPORT', 'data-api')
        vi.stubEnv('DATABASE_RESUME_BUDGET_MS', '60000')
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
            let settled: unknown
            const tick = runScheduledTick({ serverTimeoutMs: 120_000 }).then(
                () => (settled = 'resolved'),
                (error: unknown) => (settled = error),
            )
            await vi.advanceTimersByTimeAsync(64_999)
            expect(settled, 'still waiting at 64.999 s').toBeUndefined()
            await vi.advanceTimersByTimeAsync(1)
            await tick
            expect(settled).toMatchObject({ name: 'DatabaseUnavailableError', reason: 'timed-out' })
        } finally {
            vi.unstubAllEnvs()
        }
    })

    test('a wake that leaves a drain no time runs what it can, then answers 503 naming the drain (#361)', async () => {
        const { ScheduledTickIncompleteError, runScheduledTick, scheduledTickResponse } =
            await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // 17 seconds: past the deliveries' window (16 from the tick's start), inside the others' (18 at the latest).
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 17_000
        })

        const error = await runScheduledTick({ clock: () => t }).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        const incomplete = error as InstanceType<typeof ScheduledTickIncompleteError>
        expect(incomplete.starved).toEqual(['deliveries'])
        expect(incomplete.sweepFailed).toBe(false)
        // Schedules an earlier test left due are spawned with it, so at least one.
        expect(incomplete.result.spawned).toBeGreaterThanOrEqual(1)
        expect(incomplete.result).toMatchObject({ wakeMs: 17_000, deliveries: { stoppedBy: 'time' } })
        expect(firedFor(id), 'the schedule was spawned all the same').toBe(1)

        t = 0
        state.db = await slowFirstQuery(() => {
            t = 17_000
        })
        const response = await scheduledTickResponse({ clock: () => t })
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toMatchObject({
            ok: false,
            error: 'tick-incomplete',
            starved: ['deliveries'],
            sweepFailed: false,
            wakeMs: 17_000,
        })
    })

    test('a wake that ends past every window runs nothing and names every drain', async () => {
        const { ScheduledTickIncompleteError, runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 18_000
        })

        const error = await runScheduledTick({ clock: () => t }).catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        expect((error as InstanceType<typeof ScheduledTickIncompleteError>).starved).toEqual([
            'sweep',
            'schedules',
            'retries',
            'deliveries',
        ])
        expect(state.sweeps).toEqual([])
        expect(firedFor(id)).toBe(0)
    })

    test('a short wake that leaves a drain no time is the bound working, not a failure: the next tick takes the rows', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // 0.9 seconds of wake (under the second that says the database was asleep), then a sweep that runs to 17.
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 900
        })
        state.onSweep = () => {
            t = 17_000
        }

        const result = await runScheduledTick({ clock: () => t })
        expect(result).toMatchObject({ spawned: 0, stoppedBy: 'time', deliveries: { stoppedBy: 'time' } })
    })

    test("a cold wake that closes the personal-data work's windows leaves it for a later tick, and is not a 503", async () => {
        const { runScheduledTick, scheduledTickResponse } = await import('./scheduled-tick')
        const id = await insertErasure(new Date(Date.now() - 60_000), true, 'fixture-wake-cold')
        // A 5-second wake, past a 4-second erasure window counted from the request's start; every other window is open.
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 5_000
        })
        const budget = { personalDataWindowMs: 4_000 }

        const result = await runScheduledTick({ clock: () => t, budget })
        expect(result.personalData).toMatchObject({ ran: 0, stoppedBy: 'time' })
        expect(await erasureState(id), 'a later tick runs it').toBe('held')

        // The route answers 200: the personal-data work is not among the drains a cold tick reports as starved, since
        // its windows count from the request's start and what closes them is as often the deliveries as the wake.
        t = 0
        state.db = await slowFirstQuery(() => {
            t = 5_000
        })
        const response = await scheduledTickResponse({ clock: () => t, budget })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ ok: true, personalData: { stoppedBy: 'time' } })
    })

    test("a sweep that throws does not stop the drains, and the tick reports it: the route's 503 (#361)", async () => {
        const { ScheduledTickIncompleteError, runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        state.onSweep = () => {
            throw new Error('the runner could not be asked')
        }

        const error = await runScheduledTick().catch((caught: unknown) => caught)

        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        expect(error).toMatchObject({ sweepFailed: true, starved: [] })
        expect((error as InstanceType<typeof ScheduledTickIncompleteError>).result.spawned).toBeGreaterThanOrEqual(1)
        expect(firedFor(id)).toBe(1)
    })

    test('a drain that meets the database unavailable stops the tick, which answers 503, not a 200 counting it failed (#394)', async () => {
        const { scheduledTickResponse } = await import('./scheduled-tick')
        await insertSchedule(new Date(Date.now() - 60_000))
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // The runner's start stands in for any database call of a spawn; before #394 it was counted in `failed`.
        state.startError = new DatabaseUnavailableError('throttled', 'fixture: throttled')

        const response = await scheduledTickResponse()
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('5')
        expect(await response.json()).toEqual({ ok: false, error: 'database-unavailable', reason: 'throttled' })
    })

    test('a sweep that ran out of time before it read any tenant, after a cold wake, is reported starved (#394)', async () => {
        const { ScheduledTickIncompleteError, runScheduledTick } = await import('./scheduled-tick')
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        state.sweepAnswer = { failed: 0, tenantsRead: 0, stoppedBy: 'time' }
        let t = 0
        state.db = await slowFirstQuery(() => {
            t = 1_500
        })
        const error = await runScheduledTick({ clock: () => t }).catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(ScheduledTickIncompleteError)
        expect(error).toMatchObject({ starved: ['sweep'], sweepFailed: false })

        // One that read a tenant judged something; and after a warm wake, running out of time is the bound working.
        state.sweepAnswer = { failed: 0, tenantsRead: 1, stoppedBy: 'time' }
        t = 0
        state.db = await slowFirstQuery(() => {
            t = 1_500
        })
        await expect(runScheduledTick({ clock: () => t })).resolves.toMatchObject({ wakeMs: 1_500 })
        state.sweepAnswer = { failed: 0, tenantsRead: 0, stoppedBy: 'time' }
        state.db = undefined
        await expect(runScheduledTick()).resolves.toBeDefined()
    })

    test('a budget field given as undefined means its default, not a broken tick', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertSchedule(new Date(Date.now() - 60_000))
        const unset: number | undefined = undefined
        const result = await runScheduledTick({ budget: { maxSchedules: unset, deliveriesWindowMs: unset } })
        expect(result.failed).toBe(0)
        expect(firedFor(id)).toBe(1)
    })

    test("notifies a job's end when its last retry could not be started (safeinsights/sssb#135)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        const { recordJobStatus, submitJob } = await import('../db/jobs')
        const tenant = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const org = await fakeDb
            .getDb()
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .where('slug', '=', 'depot')
            .executeTakeFirstOrThrow()
        // Attempts 1 and 2 failed an hour ago, so attempt 3 (the last) is due now.
        const past = new Date(Date.now() - 3_600_000)
        const { id } = await submitJob(
            fakeDb,
            { start: async () => undefined },
            { tenantId: tenant.id, orgId: org.id, kind: 'flaky-dockets', payload: {} },
        )
        const second = await recordJobStatus(fakeDb, tenant.id, id, 'failed', { error: 'one', now: past })
        const third = await recordJobStatus(fakeDb, tenant.id, second.retry!.jobId, 'failed', {
            error: 'two',
            now: past,
        })
        state.startThrows = true

        const result = await runScheduledTick()

        expect(result.retries).toMatchObject({ failed: 1 })
        const notified = await fakeDb
            .getDb()
            .selectFrom('notifications')
            .select('payload')
            .where('kind', '=', 'job.completed')
            .execute()
        expect(notified.map((n) => n.payload)).toContainEqual(
            expect.objectContaining({ jobId: third.retry!.jobId, status: 'failed', attempts: 3 }),
        )
    })

    test("gives the jobs port's sweep a budget of its own: a hundred jobs, and the tick's first two seconds (#252)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        let readings = 0
        await runScheduledTick({ clock: () => (readings++ === 0 ? 1_000 : 1_000) })
        expect(state.sweepBudget).toMatchObject({ maxItems: 100, deadline: 3_000 })
        await runScheduledTick({ budget: { maxSweep: 5, sweepWindowMs: 500 }, clock: () => 0 })
        expect(state.sweepBudget).toMatchObject({ maxItems: 5, deadline: 500 })
    })

    test("refuses a malformed sweep budget, as it does a drain's, rather than unbounding or stopping the sweep (#252)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        state.sweepBudget = undefined
        await expect(runScheduledTick({ budget: { maxSweep: Number.NaN } })).rejects.toThrow(RangeError)
        await expect(runScheduledTick({ budget: { maxSweep: 0 } })).rejects.toThrow(RangeError)
        await expect(runScheduledTick({ budget: { sweepWindowMs: Number.NaN } })).rejects.toThrow(RangeError)
        expect(state.sweepBudget, 'no sweep ran').toBeUndefined()
    })

    test('runs a due personal-data erasure in a window of its own (safeinsights/sssb#101)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertErasure(new Date(Date.now() - 60_000))

        // The tick starts at 0 and its wake answers at once (no cold wake); every later reading is 5 seconds.
        let readings = 0
        const clock = () => (readings++ < 2 ? 0 : 5_000)
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const late = await runScheduledTick({ budget: { personalDataWindowMs: 4_000 }, clock })
        expect(late.personalData).toEqual({
            ran: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: 'time',
            overdue: 0,
            closedBeforeListing: true,
        })
        expect(await erasureState(id)).toBe('held')
        // Its window had closed before it started, so it listed and counted nothing: said, every tick it happens (#485).
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("the erasures' window had closed before this tick"))
        warn.mockClear()

        const result = await runScheduledTick()
        expect(result.personalData).toEqual({
            ran: 1,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
            overdue: 0,
            closedBeforeListing: false,
        })
        expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('window had closed'))
        expect(await erasureState(id), 'the first pass ran; the settle pass is 15 minutes away').toBe('settling')
    })

    test('says what was overdue, how far its windows moved and how many exports it left for time, and warns of the overdue (#485)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // A hold that ended two days ago, which no tick ran.
        const id = await insertErasure(new Date(Date.now() - 2 * DAY_MS), true, 'fixture-overdue')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

        const result = await runScheduledTick()
        expect(result.personalData).toMatchObject({ ran: 1, overdue: 1 })
        expect(result).toMatchObject({ personalDataShiftMs: 0, exportsLeftForTime: 0 })
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 request(s) have been due for a day or more'))
        // An operator's alarm finds it by `@sssb/kit/core/log-terms`: a rewording that loses a term fails here.
        expect(warn.mock.calls.some(([line]) => logLineMatches('personalDataOverdue', String(line)))).toBe(true)
        expect(await erasureState(id), 'run all the same').toBe('settling')
    })

    test('replays the erasure log after the erasures, in a window of its own (safeinsights/sssb#101)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        // Past a 4-second replay window, the replay starts nothing; within its default window it lists every tenant's
        // log (none here) and replays nothing.
        // The tick starts at 0 and its wake answers at once (no cold wake); every later reading is 5 seconds.
        let readings = 0
        const clock = () => (readings++ < 2 ? 0 : 5_000)
        const late = await runScheduledTick({ budget: { erasureReplayWindowMs: 4_000 }, clock })
        expect(late.erasureReplay).toEqual({
            reopened: 0,
            resumed: 0,
            reconciled: 0,
            skipped: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: 'time',
        })
        expect((await runScheduledTick()).erasureReplay).toEqual({
            reopened: 0,
            resumed: 0,
            reconciled: 0,
            skipped: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
        })
    })

    test('runs due exports last, after the replay, in a window of their own (safeinsights/sssb#388)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertExport('fixture-export-only')

        // Past a 4-second export window, the export half starts nothing; the erasure half keeps its own window.
        // The tick starts at 0 and its wake answers at once (no cold wake); every later reading is 5 seconds.
        let readings = 0
        const clock = () => (readings++ < 2 ? 0 : 5_000)
        const late = await runScheduledTick({ budget: { personalDataExportsWindowMs: 4_000 }, clock })
        expect(late.personalDataExports).toEqual({
            ran: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: 'time',
            overdue: 0,
            closedBeforeListing: true,
        })
        expect(late.personalData, 'the erasure half does not run an export').toEqual({
            ran: 0,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
            overdue: 0,
            closedBeforeListing: false,
        })
        expect(await erasureState(id)).toBe('requested')

        const result = await runScheduledTick()
        expect(result.personalDataExports).toEqual({
            ran: 1,
            failed: 0,
            deferred: 0,
            stoppedBy: null,
            overdue: 0,
            closedBeforeListing: false,
        })
        expect(await erasureState(id), 'the provider does not know the person').toBe('cancelled')
    })

    test("starts no export build with under a second left before the tick's export deadline (27 s on the wall clock), and leaves it due (safeinsights/sssb#388)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertExport('fixture-export-late')
        // The tick reads the wall clock once as it starts; every later reading is 26.5 seconds on. The windows are read
        // against their own clock, which stays at the tick's start, so every drain may start work.
        const start = Date.now()
        let readings = 0
        const wall = vi.spyOn(Date, 'now').mockImplementation(() => (readings++ === 0 ? start : start + 26_500))
        try {
            const late = await runScheduledTick({ clock: () => 0 })
            expect(late.personalDataExports).toMatchObject({ failed: 0 })
        } finally {
            wall.mockRestore()
        }
        expect(await erasureState(id), 'no time to build: not claimed').toBe('requested')

        await runScheduledTick()
        expect(await erasureState(id), 'the provider does not know the person').toBe('cancelled')
    })

    test('a schedule whose in-process job runs past the personal-data windows leaves a due erasure and a due export their start on that tick (safeinsights/sssb#471)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const schedule = await insertSchedule(new Date(Date.now() - 60_000))
        const erasure = await insertErasure(new Date(Date.now() - 60_000), true, 'fixture-overrun-erased')
        const exported = await insertExport('fixture-overrun-export')
        // The wake answers at once. The schedule's spawn runs its job inline, as the in-process runner does, until 19.5
        // seconds: past the erasures' window from the tick's start (18), the retries' and the deliveries' (10 and 16).
        // The wall clock moves with it, so the export's run starts 19.5 seconds into the tick, with 7.5 left before the
        // copy's deadline: enough to claim it (the floor is 6).
        let t = 0
        const realNow = Date.now.bind(Date)
        vi.spyOn(Date, 'now').mockImplementation(() => realNow() + t)
        state.onStart = () => {
            t = 19_500
        }

        const result = await runScheduledTick({ clock: () => t })

        expect(firedFor(schedule)).toBe(1)
        expect(result.deliveries.stoppedBy, "the deliveries' window does not move").toBe('time')
        // The personal-data windows moved 3.5 seconds later, the overrun: erasures until 21.5, exports until 24.5.
        expect(result.personalData).toMatchObject({ failed: 0, stoppedBy: null })
        expect(result.personalData.ran).toBeGreaterThanOrEqual(1)
        expect(result.personalDataExports).toMatchObject({ failed: 0, stoppedBy: null })
        expect(result.personalDataExports.ran).toBeGreaterThanOrEqual(1)
        expect(await erasureState(erasure), 'the first pass ran; the settle pass is 15 minutes away').toBe('settling')
        expect(await erasureState(exported), 'claimed, then cancelled: the provider does not know the person').toBe(
            'cancelled',
        )
        expect(await attemptsOf(exported), 'claimed on that tick').toBe(1)
    })

    test('a job that runs past the most the personal-data windows move leaves them for a later tick (safeinsights/sssb#471)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        await insertSchedule(new Date(Date.now() - 60_000))
        const erasure = await insertErasure(new Date(Date.now() - 60_000), true, 'fixture-overrun-long')
        // Until 25 seconds: the windows move 4 seconds at most, so erasures close at 22, the replay at 24, exports at 25.
        let t = 0
        state.onStart = () => {
            t = 25_000
        }

        const result = await runScheduledTick({ clock: () => t })
        expect(result.personalData).toMatchObject({ ran: 0, stoppedBy: 'time' })
        expect(result.erasureReplay).toMatchObject({ stoppedBy: 'time' })
        expect(result.personalDataExports).toMatchObject({ ran: 0, stoppedBy: 'time' })
        expect(await erasureState(erasure)).toBe('held')

        state.onStart = undefined
        await runScheduledTick()
        expect(await erasureState(erasure), 'the next tick runs it').toBe('settling')
    })

    test('starts no export build with under 6 seconds left in a tick, and leaves it due, unclaimed and counted deferred (safeinsights/sssb#471)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const id = await insertExport('fixture-export-short')
        const other = await insertExport('fixture-export-short-too')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // Every reading of the wall clock after the tick's first is 22 seconds on: 5 left before the copy's deadline, which
        // a run of its own (a second at least) would start a copy with, and an unmoved tick never starts one with. The
        // tick's own clock says the drains before the personal-data work ran to 20 seconds, so its windows moved 4.
        const start = Date.now()
        let readings = 0
        const wall = vi.spyOn(Date, 'now').mockImplementation(() => (readings++ === 0 ? start : start + 22_000))
        let ticks = 0
        try {
            const late = await runScheduledTick({ clock: () => (ticks++ < 2 ? 0 : 20_000) })
            expect(late.personalDataExports).toMatchObject({ ran: 0, failed: 0, deferred: 2 })
            // Said apart in the answer too, with how far the windows moved (#485).
            expect(late).toMatchObject({ exportsLeftForTime: 2, personalDataShiftMs: 4_000 })
        } finally {
            wall.mockRestore()
        }
        expect(await erasureState(id), 'no time to build: not claimed').toBe('requested')
        expect(await attemptsOf(id), 'no attempt spent').toBe(0)
        expect(await attemptsOf(other), 'no attempt spent').toBe(0)
        const told = warn.mock.calls.filter(([message]) => String(message).includes('export.deadline'))
        expect(told, 'one warning for the tick, however many it left').toHaveLength(1)
        expect(String(told[0]?.[0])).toContain('2 export(s) left due')

        warn.mockClear()
        await runScheduledTick()
        expect(await erasureState(id), 'the provider does not know the person').toBe('cancelled')
        expect(
            warn.mock.calls.filter(([message]) => String(message).includes('export.deadline')),
            'a tick that leaves none says nothing',
        ).toHaveLength(0)
    })

    test('announces a held erasure whose hold was never announced, and holds it again, rather than erasing (safeinsights/sssb#101)', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const { fakeDb } = await import('../adapters/fake/db')
        const id = await insertErasure(new Date(Date.now() - 60_000), false, 'fixture-unannounced')

        const result = await runScheduledTick()
        expect(result.personalData).toMatchObject({ ran: 1, failed: 0 })
        expect(await erasureState(id), 'held again, nothing erased').toBe('held')
        const events = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select('action')
            .where('subject_id', '=', id)
            .execute()
        // Its start never recorded either event: the run records both, `-requested` as whoever started it.
        expect(events.map((event) => event.action).sort()).toEqual([
            'personal-data.erasure-held',
            'personal-data.erasure-requested',
        ])
        const row = await fakeDb
            .getDb()
            .selectFrom('personal_data_requests')
            .select('hold_until')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        expect(new Date(row.hold_until!).getTime()).toBeGreaterThan(Date.now())
    })

    test('reports the outbound-delivery drain beside the schedules', async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result.deliveries).toEqual({
            delivered: expect.any(Number),
            failed: expect.any(Number),
            dead: expect.any(Number),
            deferred: expect.any(Number),
            stoppedBy: null,
        })
    })
})

/**
 * The audit purge (safeinsights/sssb#982) runs last, only where the deployment sets a period, and never costs the tick
 * its answer. What it deletes and records is ./audit-retention.test.ts's.
 */
describe("the scheduled tick's audit purge", () => {
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    /** An audit row in the fixture's harbor/depot org, `ageDays` before the world's now. */
    async function oldRow(ageDays: number): Promise<string> {
        const { fakeDb } = await import('../adapters/fake/db')
        const { worldNow } = await import('../adapters/fake/clock')
        await fakeDb.ready()
        const raw = fakeDb.getDb()
        const tenant = await raw
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const org = await raw
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .where('slug', '=', 'depot')
            .executeTakeFirstOrThrow()
        const row = await raw
            .insertInto('audit_events')
            .values({
                tenant_id: tenant.id,
                org_id: org.id,
                actor_user_id: 'fixture-retention',
                action: 'membership.invited',
                subject_type: 'Membership',
                at: new Date(worldNow().getTime() - ageDays * DAY_MS).toISOString(),
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        return row.id
    }
    async function stillThere(id: string): Promise<boolean> {
        const { fakeDb } = await import('../adapters/fake/db')
        return (
            (await fakeDb.getDb().selectFrom('audit_events').select('id').where('id', '=', id).executeTakeFirst()) !==
            undefined
        )
    }

    test("steps every tenant's personal-token restore guard, after the personal-data work (safeinsights/sssb#991)", async () => {
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result.tokenRestoreGuard).toMatchObject({ restored: 0, failed: 0, deferred: 0 })
        expect(result.tokenRestoreGuard?.tenants).toBeGreaterThanOrEqual(2)
    })

    test('is not run, and not mentioned, where the deployment keeps its trail forever', async () => {
        const id = await oldRow(4000)
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result).not.toHaveProperty('auditRetention')
        expect(await stillThere(id)).toBe(true)
    })

    test('deletes what is older than the period, on the world clock, and says what it did', async () => {
        vi.stubEnv('AUDIT_RETENTION_DAYS', '30')
        const old = await oldRow(31)
        const recent = await oldRow(29)
        vi.spyOn(console, 'info').mockImplementation(() => {})
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result.auditRetention).toMatchObject({ retentionDays: 30, more: false, tenantsFailed: 0 })
        expect(result.auditRetention?.deleted).toBeGreaterThanOrEqual(1)
        expect(await stillThere(old)).toBe(false)
        expect(await stillThere(recent)).toBe(true)
    })

    test('in a simulated world, ages rows out by the period the server-only seam declares as the world clock advances; with none declared, purges nothing', async () => {
        const { advanceClockMs, resetClock } = await import('../adapters/fake/clock')
        const { runScheduledTick } = await import('./scheduled-tick')
        vi.spyOn(console, 'info').mockImplementation(() => {})
        resetClock()
        try {
            const id = await oldRow(10)
            // No period declared: nothing ages out, whatever the clock says.
            seam.days = undefined
            advanceClockMs(60 * DAY_MS)
            expect(await runScheduledTick()).not.toHaveProperty('auditRetention')
            expect(await stillThere(id)).toBe(true)
            // A period declared: the row, now 70 days old on the world clock, is past 30 days and goes; one made after is kept.
            seam.days = 30
            const recent = await oldRow(1)
            const result = await runScheduledTick()
            expect(result.auditRetention).toMatchObject({ retentionDays: 30, tenantsFailed: 0 })
            expect(await stillThere(id)).toBe(false)
            expect(await stillThere(recent)).toBe(true)
        } finally {
            seam.days = undefined
            resetClock()
        }
    })

    test('a seam period that is not a whole number of days from 30 to 36500 purges nothing, and says so as an error', async () => {
        seam.days = 7
        try {
            const id = await oldRow(400)
            const error = vi.spyOn(console, 'error').mockImplementation(() => {})
            const { runScheduledTick } = await import('./scheduled-tick')
            expect(await runScheduledTick()).not.toHaveProperty('auditRetention')
            expect(error.mock.calls.flat().join('\n')).toContain(
                "no audit purge: the server-only seam's auditRetentionDays must be",
            )
            expect(await stillThere(id)).toBe(true)
        } finally {
            seam.days = undefined
        }
    })

    test('in real mode the seam is never read: only AUDIT_RETENTION_DAYS decides', async () => {
        state.simulated = false
        seam.days = 30
        try {
            const id = await oldRow(400)
            const { runScheduledTick } = await import('./scheduled-tick')
            expect(await runScheduledTick()).not.toHaveProperty('auditRetention')
            expect(await stillThere(id)).toBe(true)
        } finally {
            state.simulated = true
            seam.days = undefined
        }
    })

    test('a period that does not parse purges nothing, says so as an error, and the tick answers as it would have', async () => {
        vi.stubEnv('AUDIT_RETENTION_DAYS', '7')
        const id = await oldRow(400)
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result).not.toHaveProperty('auditRetention')
        expect(error.mock.calls.flat().join('\n')).toContain('no audit purge: AUDIT_RETENTION_DAYS must be')
        expect(await stillThere(id)).toBe(true)
    })

    test("starts no batch once the tick is 25 seconds old, the purge's window", async () => {
        vi.stubEnv('AUDIT_RETENTION_DAYS', '30')
        const id = await oldRow(400)
        let now = 1_000_000
        state.onSweep = () => (now += 25_000)
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick({ clock: () => now })
        expect(result.auditRetention).toMatchObject({ deleted: 0, tenantsRead: 0, stoppedBy: 'time' })
        expect(await stillThere(id)).toBe(true)
    })
})

describe("the scheduled tick's login sweep", () => {
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    /** A command-line login code in the fixture's harbor/depot org that expired `minutes` minutes ago (real time). */
    async function codeExpired(minutes: number): Promise<string> {
        const { createHash, randomUUID } = await import('node:crypto')
        const { fakeDb } = await import('../adapters/fake/db')
        await fakeDb.ready()
        const raw = fakeDb.getDb()
        const tenant = await raw
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const org = await raw
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .where('slug', '=', 'depot')
            .executeTakeFirstOrThrow()
        const row = await raw
            .insertInto('cli_login_codes')
            .values({
                tenant_id: tenant.id,
                org_id: org.id,
                user_id: 'fixture-steward',
                code_hash: createHash('sha256').update(randomUUID()).digest('hex'),
                code_challenge: 'S'.repeat(43),
                redirect_uri: 'http://127.0.0.1:53682/callback',
                label: 'cli',
                created_at: new Date(Date.now() - (minutes + 5) * 60_000),
                expires_at: new Date(Date.now() - minutes * 60_000),
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        return row.id
    }
    async function stillThere(id: string): Promise<boolean> {
        const { fakeDb } = await import('../adapters/fake/db')
        return (
            (await fakeDb
                .getDb()
                .selectFrom('cli_login_codes')
                .select('id')
                .where('id', '=', id)
                .executeTakeFirst()) !== undefined
        )
    }

    test('deletes a code past its grace, keeps one within it, and says what it did', async () => {
        const dead = await codeExpired(30)
        const recent = await codeExpired(5)
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result.loginSweep).toMatchObject({ tenantsFailed: 0, more: false, stoppedBy: null })
        expect(result.loginSweep?.deleted.cliLoginCodes).toBeGreaterThanOrEqual(1)
        expect(await stillThere(dead)).toBe(false)
        expect(await stillThere(recent)).toBe(true)
    })

    test("starts no batch once the tick is 24 seconds old, the sweep's window", async () => {
        const dead = await codeExpired(30)
        let now = 1_000_000
        state.onSweep = () => (now += 24_000)
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick({ clock: () => now })
        expect(result.loginSweep).toMatchObject({ tenantsRead: 0, stoppedBy: 'time', more: true })
        expect(await stillThere(dead)).toBe(true)
    })

    test('where the audit purge runs after it, spends at most two seconds from where it starts, and never past its window', async () => {
        vi.stubEnv('AUDIT_RETENTION_DAYS', '30')
        const sweep = await import('./login-sweep')
        const deadlines: number[] = []
        vi.spyOn(sweep, 'runLoginSweep').mockImplementation(async (_db, options) => {
            deadlines.push(options?.budget?.deadline ?? Number.NaN)
            return {
                deleted: { cliLoginCodes: 0, deviceLogins: 0, deviceLoginRates: 0 },
                tenantsRead: 0,
                tenantsFailed: 0,
                more: false,
                stoppedBy: null,
            }
        })
        const { runScheduledTick } = await import('./scheduled-tick')
        // Reached at once: its slice ends two seconds later, well inside its window.
        await runScheduledTick({ clock: () => 1_000_000 })
        // Reached 23 seconds in: its window, 24 seconds, ends first.
        let now = 2_000_000
        state.onSweep = () => (now += 23_000)
        await runScheduledTick({ clock: () => now })
        expect(deadlines).toEqual([1_002_000, 2_024_000])
        // Where no purge runs after it (no period, or one that does not parse), it keeps its whole window.
        vi.stubEnv('AUDIT_RETENTION_DAYS', '')
        await runScheduledTick({ clock: () => 3_000_000 })
        vi.stubEnv('AUDIT_RETENTION_DAYS', '7')
        vi.spyOn(console, 'error').mockImplementation(() => {})
        await runScheduledTick({ clock: () => 4_000_000 })
        expect(deadlines.slice(2)).toEqual([3_024_000, 4_024_000])
    })

    test('a sweep that cannot list the tenants is a warning, and the tick answers as it would have', async () => {
        const sweep = await import('./login-sweep')
        vi.spyOn(sweep, 'runLoginSweep').mockRejectedValue(new Error('the listing failed'))
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const { runScheduledTick } = await import('./scheduled-tick')
        const result = await runScheduledTick()
        expect(result).not.toHaveProperty('loginSweep')
        expect(warn.mock.calls.flat().join('\n')).toContain('SSSB tick: the login sweep stopped: the listing failed')
    })
})
