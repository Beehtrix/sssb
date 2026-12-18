import { describe, expect, it } from 'vitest'
import { cloudWatchFilterPattern, LOG_TERMS, type LogTermName, logLineMatches } from './log-terms'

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
