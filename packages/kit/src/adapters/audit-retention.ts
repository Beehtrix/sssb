type Env = Record<string, string | undefined>

/**
 * The fewest days a deployment may keep its audit trail (safeinsights/sssb#982): a month, so a period typed in the
 * wrong unit (`7` meant as weeks, say) cannot empty a trail anyone still reads, and an incident noticed late still has
 * its evidence.
 */
export const AUDIT_RETENTION_MIN_DAYS = 30
/** The most: a hundred years, past which "keep forever" is meant, which is the setting left out. */
export const AUDIT_RETENTION_MAX_DAYS = 36_500

/**
 * How many days the deployment keeps its audit trail, `AUDIT_RETENTION_DAYS` (safeinsights/sssb#982), which `SssbApp`
 * sets from the app's `params.audit.retentionDays`: a whole number of days from `AUDIT_RETENTION_MIN_DAYS` to
 * `AUDIT_RETENTION_MAX_DAYS`, after which (from the start of that UTC day) the scheduled tick deletes a row
 * (../server-lib/audit-retention.ts). Unset (or
 * empty): null, the trail is kept forever, as before. Anything else throws, naming the variable, so a mistyped period
 * stops the purge, loudly, rather than deleting on a guess.
 */
export function auditRetentionDays(env: Env = process.env): number | null {
    const raw = env['AUDIT_RETENTION_DAYS']
    if (raw === undefined || raw === '') return null
    const days = /^[0-9]{1,6}$/.test(raw) ? Number(raw) : Number.NaN
    if (!Number.isInteger(days) || days < AUDIT_RETENTION_MIN_DAYS || days > AUDIT_RETENTION_MAX_DAYS) {
        throw new Error(
            `AUDIT_RETENTION_DAYS must be a whole number of days from ${AUDIT_RETENTION_MIN_DAYS} to ` +
                `${AUDIT_RETENTION_MAX_DAYS}, or unset to keep the audit trail forever (got ${JSON.stringify(raw)})`,
        )
    }
    return days
}

/**
 * The period the app declares to the SIMULATED world: the server-only seam's `auditRetentionDays`
 * (`src/app-config/server.ts`, `export const auditRetentionDays = params.audit.retentionDays`), which the simulated
 * world reads where a deployment reads `AUDIT_RETENTION_DAYS`, since nothing sets that variable under `pnpm dev`. The
 * same range as the variable's; a value that is not `undefined` or a whole number in it throws, naming the export. Real
 * mode never calls this.
 */
export function auditRetentionDaysDeclared(value: unknown): number | null {
    if (value === undefined || value === null) return null
    if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < AUDIT_RETENTION_MIN_DAYS ||
        value > AUDIT_RETENTION_MAX_DAYS
    ) {
        throw new Error(
            `the server-only seam's auditRetentionDays must be a whole number of days from ${AUDIT_RETENTION_MIN_DAYS} ` +
                `to ${AUDIT_RETENTION_MAX_DAYS}, or undefined to keep the audit trail forever (got ${JSON.stringify(value)})`,
        )
    }
    return value
}
