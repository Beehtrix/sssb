import type { AuthPort } from '../ports/auth'
import type { DbPort } from '../ports/db'

/**
 * THE ONE-TIME SECOND-FACTOR SWEEP (safeinsights/sssb#956), which the scheduled tick runs on the time its other work
 * leaves. A step-up refuses a session that began before a second factor now on the account was first seen
 * (safeinsights/sssb#806). The real auth adapter used to see an account's factors first from a request of the person's
 * own, inside a session that was then refused however fresh: a person who had had an authenticator app for weeks and
 * signed in after the upgrade could not pass their first step-up. The sweep records every account that has factors and
 * no record, outside any session, so a session begun after it reached the account passes; what it does to one account,
 * and why that keeps #806's guarantee, is `recordUnseenSecondFactors` (../adapters/real/second-factors-seen).
 *
 * It reads the provider's users a page at a time, oldest first (`AuthPort.sweepSecondFactorsSeen`), and keeps how many it
 * has read in `second_factor_sweep` (migration 0036), through the raw handle, so the next tick goes on from there. Once a
 * page reads the last user it marks the row done, and no tick sweeps again. A provider without the method (the simulated
 * one) is never swept and the table never written.
 */

/** How many users one page reads: Clerk's largest page is 500, and a page's accounts are written one at a time. */
export const SECOND_FACTOR_SWEEP_PAGE = 100

/** What a tick's sweep did, or null when there was nothing to do (no such provider, or the sweep already done). */
export interface SecondFactorSweepResult {
    /** Users read in this tick. */
    read: number
    /** Accounts recorded in this tick. */
    recorded: number
    /** True once the sweep has read the provider's last user. */
    done: boolean
}

/**
 * Runs the sweep until `deadline` (the clock's milliseconds): pages until one is the last or the time is up, saving how
 * far it got after each. A failed page (a call Clerk failed for a while) throws, with the pages before it saved, so the
 * tick says so and a later tick starts that page again.
 */
export async function runSecondFactorSweep(
    db: DbPort,
    auth: Pick<AuthPort, 'sweepSecondFactorsSeen'>,
    { deadline, clock = Date.now }: { deadline: number; clock?: () => number },
): Promise<SecondFactorSweepResult | null> {
    const sweep = auth.sweepSecondFactorsSeen?.bind(auth)
    if (!sweep) return null
    const raw = db.getDb()
    const row = await raw.selectFrom('second_factor_sweep').select(['next_offset', 'done_at']).executeTakeFirst()
    if (row?.done_at) return null
    const keepGoing = () => clock() < deadline
    let offset = row?.next_offset ?? 0
    let read = 0
    let recorded = 0
    let done = false
    // Saved after every page, so a call that hangs into the server's limit loses one page at most. Never backwards, and
    // never undone once done: a stale tick that overlaps this one (a timed-out tick and its retry) only ever moves it on.
    const save = async () => {
        const now = new Date()
        await raw
            .insertInto('second_factor_sweep')
            .values({ next_offset: offset, done_at: done ? now : null, updated_at: now })
            .onConflict((oc) =>
                oc
                    .column('id')
                    .doUpdateSet({ next_offset: offset, done_at: done ? now : null, updated_at: now })
                    .where('second_factor_sweep.done_at', 'is', null)
                    .where('second_factor_sweep.next_offset', '<=', offset),
            )
            .execute()
    }
    if (!row) await save()
    while (!done && keepGoing()) {
        // A page that throws leaves the pages before it saved, and a later tick starts it again.
        const page = await sweep({ offset, limit: SECOND_FACTOR_SWEEP_PAGE, keepGoing })
        offset += page.read
        read += page.read
        recorded += page.recorded
        done = page.last
        if (page.read > 0 || done) await save()
        // A page cut short by the time leaves the rest of it to the next tick.
        if (!done && page.read < SECOND_FACTOR_SWEEP_PAGE) break
    }
    return { read, recorded, done }
}
