import {
    LOGIN_SWEEP_BATCH,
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
 * THE LOGIN SWEEP (safeinsights/sssb#1003): the scheduled tick deletes the command-line logins' dead rows, after the
 * personal-data work and before the audit purge, in its own window (`LOGIN_SWEEP_WINDOW_MS`, ../db/drain-budget.ts, and
 * where the purge runs, at most `LOGIN_SWEEP_SLICE_MS` of it):
 * phase 2's untraded codes (`cli_login_codes`), phase 3's device requests nobody collected (`device_logins`) and its
 * closed rate windows (`device_login_rates`). A code or a request goes fifteen minutes after it expired, decided or
 * not, and a rate window fifteen minutes after it began: migration 0045 says why those are safe, and why a decided
 * request stays no longer than an undecided one. A code names its person, and an approved request does until it is
 * collected, so without the sweep a person's id stayed in a table for as long as the deployment ran.
 *
 * Each tenant's turn is one transaction over the raw handle, the database owner the server connects as. The family's
 * `sweepLogins` names the tenant and calls `sssb_sweep_logins` (migration 0045), which deletes at most
 * `LOGIN_SWEEP_BATCH` rows of each table and skips any row another transaction holds, so the sweep never waits on an
 * erasure deleting its person's rows (a later tick takes what it skipped). `app_user` cannot call the function, so no
 * request transaction can sweep anything: this is the only caller. It records no audit row: a login that was never
 * used is not something a team did, and the approval that made it already has its row.
 *
 * The tenants go in a fresh random order each tick, one batch each, and then a tenant whose batch came back full (a
 * burst of rate windows from one holder rotating addresses, say) goes again, at the back of the line, until none is
 * full, the window closes, or `maxItems` batches have started: a tick drains as much as its time allows, never one
 * batch per tenant whatever the backlog. A tenant whose batch fails is skipped with a warning, and the rest go on; a database that is unavailable,
 * and the function refused to the server's role, stop the run instead, since every tenant would meet them. Neither fails
 * the tick, whose other work is done by then. A tick that left the sweep no time to reach any tenant says so in a
 * warning.
 */

/** What one tick's sweep did. */
export interface LoginSweepResult {
    /** Rows deleted in this tick, every tenant's together, by table. */
    deleted: { cliLoginCodes: number; deviceLogins: number; deviceLoginRates: number }
    /** Tenants that had a batch (whether or not it deleted anything), each counted once. */
    tenantsRead: number
    /** Tenants whose batch failed (a warning each); their rows wait for a later tick. */
    tenantsFailed: number
    /**
     * Whether dead rows may remain: a batch failed, or the run stopped before every tenant had its turn or before a
     * tenant whose batch was full had its next. A later tick goes on.
     */
    more: boolean
    /** What stopped the run before every tenant had its turn, or null when each did. */
    stoppedBy: DrainStop | null
}

export interface LoginSweepOptions {
    /** The run's bound: `maxItems` batches, and the instant after which no batch starts. */
    budget?: DrainBudget
    /** The most rows of each table a batch deletes, 1 to 10,000; `LOGIN_SWEEP_BATCH` unless a test passes its own. */
    batch?: number
}

/** Whether `error` is Postgres refusing the sweep function to the caller (SQLSTATE 42501 naming it). */
function refusedTheFunction(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error)
    return /permission denied for function sssb_sweep_logins/i.test(message)
}

const NO_TIME = 'SSSB login sweep: no time was left in this tick to sweep any tenant; a later tick will'

/** Runs the sweep over every tenant, within `budget`. Throws only when the tenants cannot be listed. */
export async function runLoginSweep(
    db: DbPort,
    { budget: given, batch = LOGIN_SWEEP_BATCH }: LoginSweepOptions = {},
): Promise<LoginSweepResult> {
    if (!Number.isInteger(batch) || batch < 1 || batch > 10_000) {
        throw new RangeError(`the login sweep's batch must be a whole number from 1 to 10000 (got ${batch})`)
    }
    const budget = resolveDrainBudget(given)
    const result: LoginSweepResult = {
        deleted: { cliLoginCodes: 0, deviceLogins: 0, deviceLoginRates: 0 },
        tenantsRead: 0,
        tenantsFailed: 0,
        more: false,
        stoppedBy: null,
    }
    if (!beforeDeadline(budget)) {
        result.stoppedBy = 'time'
        result.more = true
        console.warn(NO_TIME)
        return result
    }
    const raw = db.getDb()
    const tenants = await raw.selectFrom('tenants').select('id').execute()
    // Every tenant's first batch, in a random order, then again each tenant whose batch came back full, at the end.
    const queue = shuffled(tenants, budget, (row) => row.id).map((row) => ({ id: row.id, first: true }))
    let batches = 0
    for (let next = 0; next < queue.length; next++) {
        const tenant = queue[next]!
        if (batches >= budget.maxItems) {
            result.stoppedBy = 'items'
            break
        }
        if (!beforeDeadline(budget)) {
            result.stoppedBy = 'time'
            break
        }
        batches += 1
        if (tenant.first) result.tenantsRead += 1
        try {
            const swept = await family.sweepLogins(raw, tenant.id, batch)
            result.deleted.cliLoginCodes += swept.cliLoginCodes
            result.deleted.deviceLogins += swept.deviceLogins
            result.deleted.deviceLoginRates += swept.deviceLoginRates
            if (Math.max(swept.cliLoginCodes, swept.deviceLogins, swept.deviceLoginRates) >= batch) {
                queue.push({ id: tenant.id, first: false })
            }
        } catch (error) {
            result.tenantsFailed += 1
            result.more = true
            console.warn(
                `SSSB login sweep: a tenant's sweep failed and waits for a later tick: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            )
            // The database is one for every tenant, and so is the server's role: the rest would fail the same way.
            if (error instanceof DatabaseUnavailableError) break
            if (refusedTheFunction(error)) {
                console.warn(
                    "SSSB login sweep: the server's database role may not run sssb_sweep_logins (its owner, the role " +
                        'that ran the migrations, may): no tenant is swept until it does',
                )
                break
            }
        }
    }
    if (result.stoppedBy !== null) result.more = true
    if (result.stoppedBy === 'time' && result.tenantsRead === 0) console.warn(NO_TIME)
    return result
}
