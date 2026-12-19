import { describe, expect, it } from 'vitest'
import {
    cloudWatchFilterPattern,
    LOG_TERMS,
    type LogTermName,
    logLineMatches,
    RECORD_LINE_TERMS,
    recordLine,
} from './log-terms'

const NAMES: readonly LogTermName[] = [
    'erasureStuck',
    'personalDataOverdue',
    'tickDatabaseUnavailable',
    'inboundOutcomeLost',
]

describe('the log terms an operator alarms on', () => {
    it('names exactly the warning lines its type names, each with terms a filter pattern can quote', () => {
        expect(Object.keys(LOG_TERMS).sort()).toEqual([...NAMES].sort())
        for (const name of NAMES) {
            expect(LOG_TERMS[name].length, name).toBeGreaterThan(0)
            for (const term of LOG_TERMS[name]) {
                expect(term.trim(), name).toBe(term)
                expect(term, name).not.toBe('')
                // A double quote would end CloudWatch's quoted term early.
                expect(term, name).not.toContain('"')
            }
        }
    })

    it('matches a line only when it holds every term', () => {
        expect(logLineMatches('tickDatabaseUnavailable', 'SSSB tick: database unavailable (paused): waking')).toBe(true)
        expect(logLineMatches('erasureStuck', 'SSSB personal data: erasure 1 keeps failing (x, 6 attempt(s))')).toBe(
            true,
        )
        expect(logLineMatches('erasureStuck', 'SSSB personal data: erasure 1 failed once')).toBe(false)
        expect(logLineMatches('personalDataOverdue', 'SSSB tick: database unavailable')).toBe(false)
    })

    it('quotes each term, all of them required, for a CloudWatch Logs filter pattern', () => {
        expect(cloudWatchFilterPattern('erasureStuck')).toBe('"SSSB personal data: erasure" "keeps failing"')
        expect(cloudWatchFilterPattern('tickDatabaseUnavailable')).toBe('"SSSB tick: database unavailable"')
    })
})

describe('the record lines, which no alarm is built from', () => {
    it('are kept apart from the warning lines, so SssbApp, which reads the JSON, alarms on none of them', () => {
        expect(Object.keys(RECORD_LINE_TERMS)).toEqual(['auditPurged'])
        for (const name of Object.keys(RECORD_LINE_TERMS)) expect(Object.keys(LOG_TERMS)).not.toContain(name)
    })

    it('write their fields as key=value after their terms, and match their own terms', () => {
        const line = recordLine('auditPurged', { deleted: 12, tenants: 2, retentionDays: 365, more: false })
        expect(line).toBe('SSSB audit retention: purged deleted=12 tenants=2 retentionDays=365 more=false')
        expect(logLineMatches('auditPurged', line)).toBe(true)
        expect(logLineMatches('auditPurged', 'SSSB audit retention: a tenant failed')).toBe(false)
        expect(cloudWatchFilterPattern('auditPurged')).toBe('"SSSB audit retention: purged"')
    })

    it('refuse a field name that would make the line ambiguous, and a number that is not one', () => {
        expect(() => recordLine('auditPurged', { 'a b': 1 })).toThrow(/letters only/)
        expect(() => recordLine('auditPurged', { deleted: Number.NaN })).toThrow(/finite/)
    })
})
