// @ts-check

/** The fewest days a deployment may keep its audit trail, as @sssb/kit's `AUDIT_RETENTION_MIN_DAYS`. */
export const AUDIT_RETENTION_MIN_DAYS = 30
/** The most, as @sssb/kit's `AUDIT_RETENTION_MAX_DAYS`. This package's test checks the two agree. */
export const AUDIT_RETENTION_MAX_DAYS = 36_500

/**
 * The server's settings for an app's `params.audit`, or a thrown error naming what is wrong (safeinsights/sssb#982).
 * `retentionDays`, how long the audit trail is kept, a whole number of days from `AUDIT_RETENTION_MIN_DAYS` to
 * `AUDIT_RETENTION_MAX_DAYS`, sets `AUDIT_RETENTION_DAYS`, after which the scheduled tick deletes a row; left out (or
 * undefined), nothing is set and the trail is kept forever. A key the construct does not know is refused, so a typo
 * (`retentionDay`) is not silently a trail kept forever.
 * @param {unknown} audit
 * @returns {Record<string, string>}
 */
export function auditEnvironment(audit) {
    if (audit === undefined) return {}
    if (typeof audit !== 'object' || audit === null || Array.isArray(audit)) {
        throw new Error(`SssbApp: params.audit must be an object (got ${JSON.stringify(audit)})`)
    }
    const unknown = Object.keys(audit).filter((key) => key !== 'retentionDays')
    if (unknown.length > 0) {
        throw new Error(`SssbApp: params.audit has no ${unknown.join(', ')} (it takes retentionDays)`)
    }
    const days = /** @type {{ retentionDays?: unknown }} */ (audit).retentionDays
    if (days === undefined) return {}
    if (
        typeof days !== 'number' ||
        !Number.isInteger(days) ||
        days < AUDIT_RETENTION_MIN_DAYS ||
        days > AUDIT_RETENTION_MAX_DAYS
    ) {
        throw new Error(
            `SssbApp: params.audit.retentionDays must be a whole number of days from ${AUDIT_RETENTION_MIN_DAYS} to ` +
                `${AUDIT_RETENTION_MAX_DAYS}, or left undefined to keep the audit trail forever (got ${JSON.stringify(days)})`,
        )
    }
    return { AUDIT_RETENTION_DAYS: String(days) }
}
