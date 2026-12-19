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
    /** The erasures' and the exports' wall-clock deadlines, as the tick hands them over (#951). */
    eraseDeadline: undefined as number | undefined,
    exportDeadline: undefined as number | undefined,
    /** How much longer than their backoff the personal-data runs and the deliveries hold their claims (#951). */
    personalLeaseExtraMs: undefined as number | undefined,
    deliveryLeaseExtraMs: undefined as number | undefined,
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
    runDueDeliveries: async (
        _db: unknown,
        _now: unknown,
        _dispatch: unknown,
        budget: DrainBudget,
        options?: { leaseExtraMs?: number },
    ) => {
        seen.deadlines['deliveries'] = budget.deadline
        seen.deliveryLeaseExtraMs = options?.leaseExtraMs
        if (seen.deliveriesEndAt !== undefined) seen.t = seen.deliveriesEndAt
        return { delivered: 0, failed: 0, dead: 0, deferred: 0, stoppedBy: null }
    },
}))
// The personal-data work, after the deliveries: each of its three parts records the deadline it is handed.
vi.mock('./personal-data-tick', () => ({
    runPersonalDataTick: async (
        _db: unknown,
        _now: unknown,
        deps: { eraseDeadline?: number; exportDeadline?: number; exportMinBudgetMs?: number; leaseExtraMs?: number },
        budgets: { erasures: DrainBudget; replay: DrainBudget; exports: DrainBudget },
    ) => {
        seen.eraseLessExportDeadline = deps.eraseDeadline! - deps.exportDeadline!
        seen.eraseDeadline = deps.eraseDeadline
        seen.exportDeadline = deps.exportDeadline
        seen.personalLeaseExtraMs = deps.leaseExtraMs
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
    serverTimeoutMs?: number,
): Promise<Record<string, number>> {
    const { runScheduledTick, ScheduledTickIncompleteError } = await import('./scheduled-tick')
    seen.wakeMs = wakeMs
    seen.schedulesEndAt = schedulesEndAt
    seen.deliveriesEndAt = deliveriesEndAt
    await freshTick()
    seen.shiftMs = undefined
    const result = await runScheduledTick({
        clock: () => seen.t,
        ...(budget && { budget }),
        ...(serverTimeoutMs !== undefined && { serverTimeoutMs }),
    }).catch((error: unknown) => {
        // A wake past every window starts nothing, and says so; the deadlines it handed out are still the ones to check.
        if (!(error instanceof ScheduledTickIncompleteError)) throw error
        return error.result
    })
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

describe("the tick's windows under a deployment's server limit (#951)", () => {
    /** Where each window closes under a server limit of `limitMs`: every one but the sweep's as far before the end. */
    const windowsFor = (limitMs: number) => {
        const later = limitMs - SERVER_LIMIT_MS
        return {
            sweep: 2_000,
            schedules: 6_000 + later,
            retries: 10_000 + later,
            deliveries: 16_000 + later,
            erasures: PERSONAL.erasures + later,
            replay: PERSONAL.replay + later,
            exports: PERSONAL.exports + later,
        }
    }

    test('30 seconds, said or not, is the tick it always was', async () => {
        const unsaid = await tickAfterWake(0)
        expect(await tickAfterWake(0, undefined, undefined, undefined, 30_000)).toEqual(unsaid)
        expect(unsaid).toEqual(windowsFor(30_000))
    })

    test('a 120-second server keeps every window but the sweep as far from its end as a 30-second one does', async () => {
        const before = Date.now()
        const deadlines = await tickAfterWake(0, undefined, undefined, undefined, 120_000)
        const after = Date.now()
        expect(deadlines).toEqual({
            sweep: 2_000,
            schedules: 96_000,
            retries: 100_000,
            deliveries: 106_000,
            erasures: 108_000,
            replay: 110_000,
            exports: 111_000,
        })
        // The deadlines handed to the personal-data runs, on the wall clock from the tick's start: an erasure starts no
        // step after 109 seconds, and an export's copy ends by 117, three before the server's end.
        expect(seen.exportDeadline).toBeGreaterThanOrEqual(before + 117_000)
        expect(seen.exportDeadline).toBeLessThanOrEqual(after + 117_000)
        expect(seen.eraseLessExportDeadline).toBe(ERASE_DEADLINE_MS - EXPORT_DEADLINE_MS)
    })

    test('the deployment says it through SERVER_TIMEOUT_SECONDS', async () => {
        process.env['SERVER_TIMEOUT_SECONDS'] = '120'
        try {
            expect(await tickAfterWake(0)).toEqual(windowsFor(120_000))
            // A test's own limit wins over the deployment's.
            expect(await tickAfterWake(0, undefined, undefined, undefined, 60_000)).toEqual(windowsFor(60_000))
        } finally {
            delete process.env['SERVER_TIMEOUT_SECONDS']
        }
    })

    test.each([29_000, 181_000, 45_500, Number.NaN, Number.POSITIVE_INFINITY])(
        'a limit of %s ms throws before the database is touched',
        async (limitMs) => {
            const { runScheduledTick } = await import('./scheduled-tick')
            await freshTick()
            const touched = vi.fn()
            seen.db = { ...(seen.db as DbPort), ready: touched } satisfies DbPort
            await expect(runScheduledTick({ clock: () => seen.t, serverTimeoutMs: limitMs })).rejects.toThrow(
                RangeError,
            )
            expect(touched).not.toHaveBeenCalled()
        },
    )

    test.each(['abc', '120.5', '29', '181', ' 60', '1e2'])(
        'a SERVER_TIMEOUT_SECONDS of %j throws, naming the variable',
        async (raw) => {
            const { runScheduledTick } = await import('./scheduled-tick')
            await freshTick()
            process.env['SERVER_TIMEOUT_SECONDS'] = raw
            try {
                await expect(runScheduledTick({ clock: () => seen.t })).rejects.toThrow(/SERVER_TIMEOUT_SECONDS/)
            } finally {
                delete process.env['SERVER_TIMEOUT_SECONDS']
            }
        },
    )

    test.each([30_000, 45_000, 60_000, 90_000, 120_000, 180_000])(
        "under a %i ms limit, nothing starts so late that what follows it outruns the server's end, after any wake",
        async (limitMs) => {
            for (const wakeMs of [0, 5_000, limitMs - 16_000, limitMs - 12_000, limitMs - 1_000]) {
                const deadlines = await tickAfterWake(wakeMs, undefined, undefined, undefined, limitMs)
                const at = `${limitMs}/${wakeMs}`
                expect(deadlines['deliveries']! + DELIVERY_TAIL_MS, at).toBe(limitMs)
                for (const drain of ['schedules', 'retries'] as const) {
                    if (deadlines[drain] === undefined) continue
                    expect(deadlines[drain]! + START_TAIL_MS, `${at} ${drain}`).toBeLessThanOrEqual(limitMs)
                }
                // The personal-data work: its windows from the request's start, moved by at most 4 seconds, with the
                // tails of a 30-second tick's after them.
                expect(deadlines['exports']! + 2_000 + 3_000, at).toBeLessThanOrEqual(limitMs)
                expect(seen.exportDeadline! - seen.eraseDeadline!, at).toBeGreaterThanOrEqual(4_000)
            }
        },
    )

    test("a job a schedule runs inline for 50 seconds of a 120-second tick leaves the retries' and the deliveries' windows open", async () => {
        // Spawned at a second, ended at 51: the retries may start until 100, the deliveries until 106, and the
        // personal-data work keeps its windows unmoved.
        const deadlines = await tickAfterWake(0, undefined, 51_000, undefined, 120_000)
        expect(deadlines['retries']).toBeGreaterThan(51_000)
        expect(deadlines['deliveries']).toBeGreaterThan(51_000)
        expect(seen.shiftMs).toBe(0)
        expect(deadlines).toMatchObject({ erasures: 108_000, replay: 110_000, exports: 111_000 })
    })

    test('the claims of the personal-data runs and the deliveries outlast a longer tick, and are unchanged at 30 seconds', async () => {
        await tickAfterWake(0)
        expect(seen.personalLeaseExtraMs).toBeUndefined()
        expect(seen.deliveryLeaseExtraMs).toBe(0)
        await tickAfterWake(0, undefined, undefined, undefined, 180_000)
        expect(seen.personalLeaseExtraMs).toBe(150_000)
        expect(seen.deliveryLeaseExtraMs).toBe(150_000)
    })

    test('a budget field still wins over the derived default', async () => {
        const deadlines = await tickAfterWake(0, { retriesWindowMs: 20_000 }, undefined, undefined, 120_000)
        expect(deadlines['retries']).toBe(20_000)
        expect(deadlines['deliveries']).toBe(106_000)
    })
})
