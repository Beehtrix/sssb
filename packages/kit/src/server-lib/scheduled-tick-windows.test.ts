import type { KyselyPlugin } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { DrainBudget } from '../db/drain-budget'
import type { DbPort } from '../ports/db'
import type { JobsPort } from '../ports/jobs'

// What each part of the tick is handed, whatever the wake took (safeinsights/sssb#361). The drains are stand-ins that
// record their budget and start nothing; the database is the fake one, whose first query (the wake) moves the clock.
const seen = vi.hoisted(() => ({
    deadlines: {} as Record<string, number>,
    /** The tick's own report of how far the personal-data windows moved (`personalDataShiftMs`, #485). */
    shiftMs: undefined as number | undefined,
    t: 0,
    wakeMs: 0,
    /** Where the schedules drain leaves the clock, when a test has it run long (an in-process job run inline). */
    schedulesEndAt: undefined as number | undefined,
    /** Where the deliveries drain leaves the clock, when a test has it run long (a slow endpoint's POST). */
    deliveriesEndAt: undefined as number | undefined,
    /** The least time an export's run is told to keep for its copy. */
    exportMinBudgetMs: undefined as number | undefined,
    /** The erasures' deadline less the exports' copy deadline, both on the wall clock, as the tick hands them over. */
    eraseLessExportDeadline: undefined as number | undefined,
    db: undefined as unknown,
}))

vi.mock('../adapters/index', async () => {
    const jobs: JobsPort = {
        async start() {},
        async sweep(_now, budget) {
            if (budget) seen.deadlines['sweep'] = budget.deadline
            return 0
        },
    }
    return {
        get db() {
            return seen.db
        },
        jobs,
        // A provider without the one-time second-factor sweep (safeinsights/sssb#956): these tests time the drains.
        auth: {},
        isSimulated: false,
    }
})
vi.mock('../db/schedules', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/schedules')>()),
    runDueSchedules: async (_db: unknown, _jobs: unknown, _now: unknown, budget: DrainBudget) => {
        seen.deadlines['schedules'] = budget.deadline
        if (seen.schedulesEndAt !== undefined) seen.t = seen.schedulesEndAt
        return { spawned: 0, failed: 0, deferred: 0, stoppedBy: null }
    },
}))
vi.mock('../db/jobs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/jobs')>()),
    runDueRetries: async (_db: unknown, _jobs: unknown, _now: unknown, budget: DrainBudget) => {
        seen.deadlines['retries'] = budget.deadline
        return { started: 0, failed: 0, deferred: 0, stoppedBy: null }
    },
}))
vi.mock('../db/webhooks', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../db/webhooks')>()),
    runDueDeliveries: async (_db: unknown, _now: unknown, _dispatch: unknown, budget: DrainBudget) => {
        seen.deadlines['deliveries'] = budget.deadline
        if (seen.deliveriesEndAt !== undefined) seen.t = seen.deliveriesEndAt
        return { delivered: 0, failed: 0, dead: 0, deferred: 0, stoppedBy: null }
    },
}))
// The personal-data work, after the deliveries: each of its three parts records the deadline it is handed.
vi.mock('./personal-data-tick', () => ({
    runPersonalDataTick: async (
        _db: unknown,
        _now: unknown,
        deps: { eraseDeadline?: number; exportDeadline?: number; exportMinBudgetMs?: number },
        budgets: { erasures: DrainBudget; replay: DrainBudget; exports: DrainBudget },
    ) => {
        seen.eraseLessExportDeadline = deps.eraseDeadline! - deps.exportDeadline!
        seen.exportMinBudgetMs = deps.exportMinBudgetMs
        seen.deadlines['erasures'] = budgets.erasures.deadline
        seen.deadlines['replay'] = budgets.replay.deadline
        seen.deadlines['exports'] = budgets.exports.deadline
        const none = { ran: 0, failed: 0, deferred: 0, stoppedBy: null, overdue: 0, closedBeforeListing: false }
        return { erasures: none, erasureReplay: null, exports: none, exportsLeftForTime: 0 }
    },
}))

const tmp = makeTestTmpDir('app-scheduled-tick-windows-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

/** A fresh clock at 0, and a fresh database whose first query moves it to `seen.wakeMs`. */
async function freshTick(): Promise<void> {
    const { fakeDb } = await import('../adapters/fake/db')
    seen.deadlines = {}
    seen.t = 0
    seen.eraseLessExportDeadline = undefined
    let first = true
    const plugin: KyselyPlugin = {
        transformQuery: (args) => args.node,
        async transformResult(args) {
            if (first) {
                first = false
                seen.t = seen.wakeMs
            }
            return args.result
        },
    }
    seen.db = { ...fakeDb, getDb: () => fakeDb.getDb().withPlugin(plugin) } satisfies DbPort
}

/** The server's limit (`SssbApp`'s server function), and what may follow a start of each kind inside it. */
const SERVER_LIMIT_MS = 30_000
const DELIVERY_TAIL_MS = 14_000 // the POST's 10 seconds, and its claim, record and audit transactions
const START_TAIL_MS = 12_000 // a spawn's or a retry's transactions, the runner's start call, a failed retry's notification
/**
 * The personal-data work's windows (safeinsights/sssb#101, #388), counted from the request's start: what follows their
 * starts is bounded from the start too (an erasure's run starts no step after 19 seconds, an export's copy ends by 27),
 * so it fits in the server's limit after any wake. When what ran before them (the wake, the drains) ran past the
 * deliveries' window, they and the erasures' deadline move later by as much, 4 seconds at most (safeinsights/sssb#471).
 */
const PERSONAL = { erasures: 18_000, replay: 20_000, exports: 21_000 }
const ERASE_DEADLINE_MS = 19_000
const EXPORT_DEADLINE_MS = 27_000
const MAX_SHIFT_MS = 4_000
/** What the personal-data work's windows are when what ran before it ended at `endedAt` (deliveries' window at 16). */
const personalAfter = (endedAt: number) => {
    const shift = Math.min(MAX_SHIFT_MS, Math.max(0, endedAt - 16_000))
    return { erasures: 18_000 + shift, replay: 20_000 + shift, exports: 21_000 + shift }
}

async function tickAfterWake(
    wakeMs: number,
    budget?: Record<string, number>,
    schedulesEndAt?: number,
    deliveriesEndAt?: number,
): Promise<Record<string, number>> {
    const { runScheduledTick, ScheduledTickIncompleteError } = await import('./scheduled-tick')
    seen.wakeMs = wakeMs
    seen.schedulesEndAt = schedulesEndAt
    seen.deliveriesEndAt = deliveriesEndAt
    await freshTick()
    seen.shiftMs = undefined
    const result = await runScheduledTick({ clock: () => seen.t, ...(budget && { budget }) }).catch(
        (error: unknown) => {
            // A wake past every window starts nothing, and says so; the deadlines it handed out are still the ones to check.
            if (!(error instanceof ScheduledTickIncompleteError)) throw error
            return error.result
        },
    )
    seen.shiftMs = result.personalDataShiftMs
    return seen.deadlines
}

describe("the tick's windows after its wake (#361)", () => {
    test('on a database that answers at once they are the windows they always were: 2, 6, 10 and 16 seconds', async () => {
        expect(await tickAfterWake(0)).toEqual({
            sweep: 2_000,
            schedules: 6_000,
            retries: 10_000,
            deliveries: 16_000,
            ...PERSONAL,
        })
    })

    test('they count from the wake, keeping their lengths, until the last start', async () => {
        expect(await tickAfterWake(5_000)).toEqual({
            sweep: 7_000,
            schedules: 11_000,
            retries: 15_000,
            deliveries: 16_000,
            ...PERSONAL,
        })
        expect(await tickAfterWake(14_000)).toEqual({
            sweep: 16_000,
            schedules: 18_000,
            retries: 18_000,
            deliveries: 16_000,
            ...PERSONAL,
        })
    })

    test.each([
        0, 500, 999, 1_000, 5_000, 10_000, 12_000, 14_000, 15_000, 16_000, 18_000, 20_000, 21_999, 22_000, 29_000,
    ])("after a %i ms wake, nothing starts so late that what follows it outruns the server's limit", async (wakeMs) => {
        const deadlines = await tickAfterWake(wakeMs)
        expect(deadlines['deliveries']).toBe(16_000)
        expect(deadlines['deliveries']! + DELIVERY_TAIL_MS).toBeLessThanOrEqual(SERVER_LIMIT_MS)
        for (const drain of ['schedules', 'retries'] as const) {
            expect(deadlines[drain]! + START_TAIL_MS, drain).toBeLessThanOrEqual(SERVER_LIMIT_MS)
            // Never shorter than on a database that answers at once.
            expect(deadlines[drain]!, drain).toBeGreaterThanOrEqual({ schedules: 6_000, retries: 10_000 }[drain])
        }
        // The personal-data work keeps its windows from the request's start, in its order, moved later by as much as the
        // wake ran past the deliveries' window, 4 seconds at most.
        expect({
            erasures: deadlines['erasures'],
            replay: deadlines['replay'],
            exports: deadlines['exports'],
        }).toEqual(personalAfter(wakeMs))
        // The sweep runs only while its window is open, and is handed it.
        if (deadlines['sweep'] !== undefined) {
            expect(deadlines['sweep'] + START_TAIL_MS).toBeLessThanOrEqual(SERVER_LIMIT_MS)
            expect(deadlines['sweep']).toBeGreaterThan(wakeMs)
        }
    })

    test("a server with a longer limit moves the last start with its deliveries' window", async () => {
        const budget = { deliveriesWindowMs: 40_000 }
        expect(await tickAfterWake(0, budget)).toEqual({
            sweep: 2_000,
            schedules: 6_000,
            retries: 10_000,
            deliveries: 40_000,
            ...PERSONAL,
        })
        expect(await tickAfterWake(38_000, budget)).toEqual({
            sweep: 40_000,
            schedules: 42_000,
            retries: 42_000,
            deliveries: 40_000,
            ...PERSONAL,
        })
    })

    test('a deliveries window of Infinity unbounds the tick, as it unbounds the drain: the wake is not given up on', async () => {
        const budget = { deliveriesWindowMs: Number.POSITIVE_INFINITY }
        expect(await tickAfterWake(0, budget)).toEqual({
            sweep: 2_000,
            schedules: 6_000,
            retries: 10_000,
            deliveries: Number.POSITIVE_INFINITY,
            ...PERSONAL,
        })
    })
})

describe("the personal-data work's windows after drains that ran long (#471)", () => {
    test.each([0, 10_000, 16_000, 17_000, 19_500, 20_000, 21_000, 25_000, 29_000])(
        'after a schedules drain that ran to %i ms, they move later by as much past 16 seconds, 4 seconds at most, and still fit',
        async (endedAt) => {
            const deadlines = await tickAfterWake(0, undefined, endedAt)
            const windows = {
                erasures: deadlines['erasures'],
                replay: deadlines['replay'],
                exports: deadlines['exports'],
            }
            expect(windows).toEqual(personalAfter(endedAt))
            const shift = windows.erasures! - PERSONAL.erasures
            // The tick's answer says how far they moved (#485).
            expect(seen.shiftMs).toBe(shift)
            // The erasures' deadline moves with them; the export's copy deadline, the server's limit less the copy's
            // tail, never does.
            expect(seen.eraseLessExportDeadline).toBe(ERASE_DEADLINE_MS + shift - EXPORT_DEADLINE_MS)
            // So an erasure step starts by 23 seconds, and an export's run by 25, two before its copy must end (a run that
            // would make a copy is held to 21 by its floor, below).
            expect(ERASE_DEADLINE_MS + shift).toBeLessThanOrEqual(23_000)
            expect(windows.exports! + 2_000).toBeLessThanOrEqual(EXPORT_DEADLINE_MS)
            // The other drains' windows do not move.
            expect(deadlines['deliveries']).toBe(16_000)
            expect(deadlines['retries']).toBe(10_000)
        },
    )

    test('a slow delivery moves them as an overrunning job does', async () => {
        // A POST started at 15.9 seconds that answers at 20.
        expect(await tickAfterWake(0, undefined, undefined, 20_000)).toMatchObject(personalAfter(20_000))
        expect(await tickAfterWake(0, undefined, undefined, 12_000)).toMatchObject(PERSONAL)
    })

    test('a deliveries window that closes early does not move them for nothing: they count from 16 seconds', async () => {
        // A delivery ending at 12 seconds, past an 8-second deliveries window, before 16.
        expect(await tickAfterWake(0, { deliveriesWindowMs: 8_000 }, undefined, 12_000)).toMatchObject(PERSONAL)
        expect(await tickAfterWake(0, { deliveriesWindowMs: 8_000 }, undefined, 17_000)).toMatchObject(
            personalAfter(17_000),
        )
    })

    test('an export run is told to claim a copy only with 6 seconds left where the windows moved, and nothing new where they did not', async () => {
        for (const endedAt of [16_001, 19_500, 25_000]) {
            await tickAfterWake(0, undefined, endedAt)
            expect(seen.exportMinBudgetMs, String(endedAt)).toBe(6_000)
        }
        for (const endedAt of [0, 16_000]) {
            await tickAfterWake(0, undefined, endedAt)
            expect(seen.exportMinBudgetMs, String(endedAt)).toBeUndefined()
        }
    })

    test('a job that ends by 20 seconds leaves the work the windows it has after deliveries that stopped on time', async () => {
        for (const endedAt of [16_000, 18_000, 20_000]) {
            const deadlines = await tickAfterWake(0, undefined, endedAt)
            expect(deadlines['erasures']! - endedAt, String(endedAt)).toBe(2_000)
            expect(deadlines['replay']! - endedAt, String(endedAt)).toBe(4_000)
            expect(deadlines['exports']! - endedAt, String(endedAt)).toBe(5_000)
        }
    })
})
