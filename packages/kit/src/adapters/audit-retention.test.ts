import { describe, expect, it } from 'vitest'
import { AUDIT_RETENTION_MAX_DAYS, AUDIT_RETENTION_MIN_DAYS, auditRetentionDays } from './audit-retention'

describe('the deployment’s audit retention period (AUDIT_RETENTION_DAYS)', () => {
    it('is null, keep forever, when unset or empty', () => {
        expect(auditRetentionDays({})).toBe(null)
        expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '' })).toBe(null)
    })

    it('is a whole number of days within its bounds', () => {
        expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '365' })).toBe(365)
        expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: String(AUDIT_RETENTION_MIN_DAYS) })).toBe(30)
        expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: String(AUDIT_RETENTION_MAX_DAYS) })).toBe(36_500)
    })

    it('throws, naming the variable, on anything else, so a mistyped period deletes nothing', () => {
        for (const value of ['29', '0', '36501', '-365', '365.5', '1e3', ' 365', '365d', 'forever', '0x16d']) {
            expect(() => auditRetentionDays({ AUDIT_RETENTION_DAYS: value }), value).toThrow(/AUDIT_RETENTION_DAYS/)
        }
    })
})
