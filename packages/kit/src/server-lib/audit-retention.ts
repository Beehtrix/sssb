import { recordLine } from '../core/log-terms'
import { AUDIT_RETENTION_MIN_DAYS } from '../adapters/audit-retention'
import { recordAuditEventsIn } from '../db/audit'
import {
    AUDIT_RETENTION_BATCH,
    beforeDeadline,
    type DrainBudget,
    type DrainStop,
    resolveDrainBudget,
    shuffled,
} from '../db/drain-budget'
import { family } from '../db/family'
import { DatabaseUnavailableError } from '../ports/errors'
import type { DbPort } from '../ports/db'

/**
 * AUDIT RETENTION (safeinsights/sssb#982): the scheduled tick deletes the audit rows older than the deployment's period
 * (`AUDIT_RETENTION_DAYS`, ../adapters/audit-retention.ts), last of its work, on what the rest leaves
 * (`AUDIT_RETENTION_WINDOW_MS`, ../db/drain-budget.ts). With no period set it does nothing at all.
 *
 * The cut-off is the start of the UTC day the period reaches back to, so a day's rows reach it together and the first
 * tick after midnight takes them: a row is kept for up to a day longer than the period.
 *
 * Each tenant's turn is one transaction over the raw handle, the database owner the server connects as. The family's
 * `purgeAuditEvents` names the tenant and calls `sssb_purge_audit_events` (migration 0038), which deletes at most
 * `AUDIT_RETENTION_BATCH` of the tenant's oldest rows before the cut-off, sparing those of a personal-data request still
 * open or due. In the same transaction, one statement records an `audit.purged` row, by `system:audit-retention`,
 * saying how many rows went and the period, in each org where something other than earlier `audit.purged` rows went.
 * `app_user` cannot call the function, so no request transaction can purge anything: this is the only caller.
 *
 * The tenants go in a fresh random order each tick, one batch each, until the window closes or `maxItems` tenants had
 * their turn, so a tenant with years of rows costs the others one batch per tick. A tenant whose batch fails is skipped
 * with a warning, and the rest go on. Two failures stop the run instead, since every tenant would meet them: a database
 * that is unavailable, and the function refused to the server's role. Neither fails the tick, whose other work is done
 * by then. What a tick leaves stays old enough, and a later tick takes it; a tick that left the purge no time to reach
 * any tenant says so in a warning.
 *
 * A run that deleted anything says so in one line of the server's log, whose terms `@sssb/kit/core/log-terms` exports
 * (`auditPurged`), so a deployment can count what its purges delete without depending on the wording.
 */

/** Who the purge's audit rows name as the actor. */
export const AUDIT_RETENTION_ACTOR = 'system:audit-retention'

/** What one tick's purge did. */
export interface AuditRetentionResult {
    /** The deployment's period, in days. */
    retentionDays: number
    /** Audit rows deleted in this tick, every tenant's together. */
    deleted: number
    /** Tenants that had their batch (whether or not it deleted anything). */
    tenantsRead: number
    /** Tenants whose batch deleted at least one row. */
    tenantsPurged: number
    /** Tenants whose batch failed (a warning each); their rows wait for a later tick. */
    tenantsFailed: number
    /**
     * Whether rows past the period may remain: a tenant's batch was full, a batch failed, or the run stopped before every
     * tenant had its turn. A later tick goes on.
     */
    more: boolean
    /** What stopped the run before every tenant had its turn, or null when each did. */
    stoppedBy: DrainStop | null
}

export interface AuditRetentionOptions {
    /** The period in days (`auditRetentionDays()`), or null to keep the trail forever: then nothing runs. */
    retentionDays: number | null
    /** "Now", on the clock the audit rows were written by: the world clock in a simulated world, else the real one. */
    now: Date
    /** The run's bound: `maxItems` tenants, and the instant after which no batch starts. */
    budget?: DrainBudget
    /** The most rows a batch deletes, 1 to 10,000; `AUDIT_RETENTION_BATCH` unless a test passes its own. */
    batch?: number
    /**
     * The shortest period accepted: `AUDIT_RETENTION_MIN_DAYS`, as where the setting is read, so a caller other than the
     * tick cannot pass a shorter one. A test of the bound's own behaviour passes a smaller one.
     */
    minDays?: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Whether `error` is Postgres refusing the purge function to the caller (SQLSTATE 42501 naming it). */
function refusedTheFunction(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error)
    return /permission denied for function sssb_purge_audit_events/i.test(message)
}

/** Runs the purge, or returns null when the deployment keeps its trail forever. */
export async function runAuditRetention(
    db: DbPort,
    {
        retentionDays,
        now,
        budget: given,
        batch = AUDIT_RETENTION_BATCH,
        minDays = AUDIT_RETENTION_MIN_DAYS,
    }: AuditRetentionOptions,
): Promise<AuditRetentionResult | null> {
    if (retentionDays === null) return null
    if (!Number.isInteger(retentionDays) || retentionDays < Math.max(1, minDays)) {
        throw new RangeError(
            `the audit retention period must be a whole number of days, at least ${Math.max(1, minDays)} (got ${retentionDays})`,
        )
    }
    const budget = resolveDrainBudget(given)
    // The start of the UTC day the period reaches back to, so a whole day's rows reach it at once: the first tick after
    // midnight takes them, and a team gets one `audit.purged` row a day, never one per tick as a day's rows age out one
    // by one. A row is kept for up to a day longer than the period.
    const reach = now.getTime() - retentionDays * DAY_MS
    const cutoff = new Date(reach - (((reach % DAY_MS) + DAY_MS) % DAY_MS))
    const result: AuditRetentionResult = {
        retentionDays,
        deleted: 0,
        tenantsRead: 0,
        tenantsPurged: 0,
        tenantsFailed: 0,
        more: false,
        stoppedBy: null,
    }
    if (!beforeDeadline(budget)) {
        result.stoppedBy = 'time'
        result.more = true
        console.warn('SSSB audit retention: no time was left in this tick to purge any tenant; a later tick will')
        return result
    }
    const raw = db.getDb()
    const tenants = await raw.selectFrom('tenants').select('id').execute()
    for (const tenant of shuffled(tenants, budget, (row) => row.id)) {
        if (result.tenantsRead >= budget.maxItems) {
            result.stoppedBy = 'items'
            break
        }
        if (!beforeDeadline(budget)) {
            result.stoppedBy = 'time'
            break
        }
        result.tenantsRead += 1
        try {
            const deletedByOrg = await family.purgeAuditEvents(
                raw,
                tenant.id,
                { cutoff, limit: batch },
                // One statement for every org, so a batch over many teams writes its rows in one round trip. Only where
                // something besides the purge's own earlier rows went: otherwise each purge row, aging out, would write
                // the next, and the team's trail would keep one per period forever.
                (trx, byOrg) =>
                    recordAuditEventsIn(
                        db,
                        trx,
                        [...byOrg]
                            .filter(([, { others }]) => others > 0)
                            .map(([orgId, { deleted }]) => ({
                                orgId,
                                actorUserId: AUDIT_RETENTION_ACTOR,
                                action: 'audit.purged' as const,
                                subjectType: 'AuditEvent' as const,
                                subjectId: null,
                                detail: { deleted, retentionDays },
                            })),
                    ),
            )
            let deleted = 0
            for (const count of deletedByOrg.values()) deleted += count.deleted
            result.deleted += deleted
            if (deleted > 0) result.tenantsPurged += 1
            if (deleted >= batch) result.more = true
        } catch (error) {
            result.tenantsFailed += 1
            result.more = true
            console.warn(
                `SSSB audit retention: a tenant's purge failed and waits for a later tick: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            )
            // The database is one for every tenant: the rest would fail the same way. The tick's other work is done, so
            // this stops the purge alone, and the tick still answers for what it did. So does a refusal of the function
            // itself: the server's role is not its owner, which no tenant's turn would change.
            if (error instanceof DatabaseUnavailableError) break
            if (refusedTheFunction(error)) {
                console.warn(
                    "SSSB audit retention: the server's database role may not run sssb_purge_audit_events (its owner, " +
                        'the role that ran the migrations, may): no tenant is purged until it does',
                )
                break
            }
        }
    }
    if (result.stoppedBy !== null) result.more = true
    // A tick whose earlier work left the purge no time purged nobody: said, so a deployment where that recurs, and whose
    // trail therefore outlives its period, sees it in the log rather than only in the tick's answer.
    if (result.stoppedBy === 'time' && result.tenantsRead === 0) {
        console.warn('SSSB audit retention: no time was left in this tick to purge any tenant; a later tick will')
    }
    if (result.deleted > 0) {
        console.info(
            recordLine('auditPurged', {
                deleted: result.deleted,
                tenants: result.tenantsPurged,
                retentionDays,
                more: result.more,
            }),
        )
    }
    return result
}
