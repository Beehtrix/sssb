import { describe, expect, test } from 'vitest'
import {
    AUDIT_RETENTION_WINDOW_MS,
    DELIVERIES_WINDOW_MS,
    ERASURE_REPLAY_WINDOW_MS,
    LOGIN_SWEEP_WINDOW_MS,
    PERSONAL_DATA_ERASE_DEADLINE_MS,
    PERSONAL_DATA_EXPORT_DEADLINE_MS,
    PERSONAL_DATA_EXPORTS_WINDOW_MS,
    PERSONAL_DATA_WINDOW_MS,
    RETRIES_WINDOW_MS,
    SCHEDULES_WINDOW_MS,
    SWEEP_WINDOW_MS,
    tickWindowsFor,
} from './drain-budget'
import { deploymentServerTimeoutMs } from '../adapters/server-timeout'

// The tick's windows derived from the server's limit (safeinsights/sssb#951).
describe('tickWindowsFor', () => {
    test("at 30 seconds it is exactly the constants SSSB's tick has always had", () => {
        expect(tickWindowsFor(30_000)).toEqual({
            sweepWindowMs: SWEEP_WINDOW_MS,
            schedulesWindowMs: SCHEDULES_WINDOW_MS,
            retriesWindowMs: RETRIES_WINDOW_MS,
            deliveriesWindowMs: DELIVERIES_WINDOW_MS,
            personalDataWindowMs: PERSONAL_DATA_WINDOW_MS,
            personalDataEraseDeadlineMs: PERSONAL_DATA_ERASE_DEADLINE_MS,
            erasureReplayWindowMs: ERASURE_REPLAY_WINDOW_MS,
            personalDataExportsWindowMs: PERSONAL_DATA_EXPORTS_WINDOW_MS,
            personalDataExportDeadlineMs: PERSONAL_DATA_EXPORT_DEADLINE_MS,
            loginSweepWindowMs: LOGIN_SWEEP_WINDOW_MS,
            auditRetentionWindowMs: AUDIT_RETENTION_WINDOW_MS,
        })
        // And those are the numbers the guide's jobs topic quotes.
        expect(tickWindowsFor(30_000)).toMatchObject({
            deliveriesWindowMs: 16_000,
            personalDataWindowMs: 18_000,
            personalDataExportsWindowMs: 21_000,
            personalDataExportDeadlineMs: 27_000,
        })
    })

    test.each([30, 31, 45, 60, 90, 120, 179, 180])(
        'at %i seconds each window keeps its distance from the end, and the sweep its 2 seconds',
        (seconds) => {
            const limit = seconds * 1000
            const w = tickWindowsFor(limit)
            expect(w.sweepWindowMs).toBe(2_000)
            // What follows the last start of each kind, as at 30 seconds.
            expect(limit - w.deliveriesWindowMs).toBe(14_000) // a delivery's POST (10) and its transactions
            expect(limit - w.personalDataExportDeadlineMs).toBe(3_000) // a copy's put, its move and the response
            expect(limit - w.personalDataEraseDeadlineMs).toBe(11_000)
            expect(limit - w.loginSweepWindowMs).toBe(6_000) // a sweep batch's three DELETEs, then the purge's window
            expect(limit - w.auditRetentionWindowMs).toBe(5_000) // a purge batch's DELETE and INSERT, and the response
            // The sweep starts after the exports' window and stops a second before the purge's.
            expect(w.loginSweepWindowMs).toBeGreaterThan(w.personalDataExportsWindowMs)
            expect(w.auditRetentionWindowMs - w.loginSweepWindowMs).toBe(1_000)
            // The order holds: sweep, schedules, retries, deliveries, erasures, the erase deadline, replay, exports.
            const order = [
                w.sweepWindowMs,
                w.schedulesWindowMs,
                w.retriesWindowMs,
                w.deliveriesWindowMs,
                w.personalDataWindowMs,
                w.personalDataEraseDeadlineMs,
                w.erasureReplayWindowMs,
                w.personalDataExportsWindowMs,
                w.personalDataExportDeadlineMs,
            ]
            expect([...order].sort((a, b) => a - b)).toEqual(order)
            // The lengths between them are a 30-second tick's.
            expect(w.retriesWindowMs - w.schedulesWindowMs).toBe(4_000)
            expect(w.deliveriesWindowMs - w.retriesWindowMs).toBe(6_000)
            expect(w.personalDataExportDeadlineMs - w.personalDataExportsWindowMs).toBe(6_000)
        },
    )

    test.each([0, 29_000, 29_999, 30_500, 180_001, 181_000, 300_000, Number.NaN, Number.POSITIVE_INFINITY, -30_000])(
        'refuses a limit of %s ms',
        (ms) => {
            expect(() => tickWindowsFor(ms)).toThrow(RangeError)
        },
    )
})

describe('deploymentServerTimeoutMs', () => {
    test('unset or empty is 30 seconds', () => {
        expect(deploymentServerTimeoutMs({})).toBe(30_000)
        expect(deploymentServerTimeoutMs({ SERVER_TIMEOUT_SECONDS: '' })).toBe(30_000)
    })

    test('reads whole seconds from 30 to 180', () => {
        expect(deploymentServerTimeoutMs({ SERVER_TIMEOUT_SECONDS: '30' })).toBe(30_000)
        expect(deploymentServerTimeoutMs({ SERVER_TIMEOUT_SECONDS: '120' })).toBe(120_000)
        expect(deploymentServerTimeoutMs({ SERVER_TIMEOUT_SECONDS: '180' })).toBe(180_000)
    })

    test.each(['29', '181', '120.0', '1e2', ' 60', '60 ', '-60', 'sixty', '0x3c'])(
        'refuses %j, naming the variable',
        (raw) => {
            expect(() => deploymentServerTimeoutMs({ SERVER_TIMEOUT_SECONDS: raw })).toThrow(/SERVER_TIMEOUT_SECONDS/)
        },
    )
})
