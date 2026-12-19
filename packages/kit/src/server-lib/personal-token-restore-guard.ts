import { createHmac, timingSafeEqual } from 'node:crypto'
import { beforeDeadline, type DrainBudget, resolveDrainBudget, shuffled } from '../db/drain-budget'
import { type RestoreGuardStep, stepRestoreGuard } from '../db/personal-token-restore-guard'
import { allTenantIds } from '../db/tenant-lookup'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'
import { checkErasureLogKey, ERASURE_LOG_PREFIX, type ErasureLogDeps } from './erasure-log'

/**
 * THE RESTORE GUARD for personal API tokens (safeinsights/sssb#991; `docs/decisions/2026-12-19-personal-token-hardening.md`
 * in SSSB's repository). A database restore brings back every token revoked since the backup was taken, live again.
 * Nothing in the restored database can say so, so the guard keeps a counter in two places: a row per tenant
 * (`personal_token_restore_guard.beat`, migration 0044) and an object in storage, beside the erasure log, which a
 * database restore does not touch.
 *
 * On each tick, per tenant (../db/personal-token-restore-guard.ts `stepRestoreGuard`): every revocation not yet noted
 * is noted, and when there was one the counter in the database moves on by one; only once that has committed is the
 * counter written to storage. So storage never holds a value the database had not committed, and the database's
 * counter only grows: storage AHEAD of the database means the database was restored to before a revocation the guard
 * had counted. Then every live token of the tenant is revoked (reason `restore`, recorded as `personal-token.revoked` by
 * `system:personal-tokens`), and every person mints again; the tokens minted after the backup were lost with their rows
 * anyway. A warning says so in the server's log.
 *
 * What it misses: a revocation no tick noted before the restore (a backup, a revocation and a restore before the guard
 * next stepped the tenant: one tick, or more on a deployment with more tenants than one tick steps). A storage read
 * that is out of date only makes storage look behind, which never revokes anything; a write that fails leaves the
 * database ahead, and the next tick writes it. Two ticks that overlap can still leave storage one counter behind until
 * the next tick (safeinsights/sssb#1032). With storage `none` there is no guard, as there is no erasure log: a restore
 * then brings revoked tokens back. It fails safe the other way: anything that loses the counter rows while storage
 * keeps its objects reads as a restore, and revokes every live token (../db/personal-token-restore-guard.ts).
 *
 * THE OBJECT. `personal-data-log/personal-tokens/<tenant id>.json`: `{ version: 1, tenantId, beat, mac }`, the MAC an
 * HMAC-SHA256 under `ERASURE_LOG_KEY` of the tenant and the counter, so an object someone else put in the bucket is
 * never acted on. One that is not shaped as one, or whose MAC does not verify (a changed key), is taken for none, with a
 * warning, and written over. It is under the erasure log's prefix, which no lifecycle rule may expire, and outside any
 * tenant's directory of entries (`personal-data-log/<tenant id>/`), so the erasure log's listing never meets it.
 */

/** Where a tenant's counter lives in storage. */
export function restoreGuardObjectKey(tenantId: string): string {
    return `${ERASURE_LOG_PREFIX}personal-tokens/${tenantId}.json`
}

interface StoredBeat {
    version: 1
    tenantId: string
    beat: number
    mac: string
}

function beatMac(key: string, tenantId: string, beat: number): string {
    return createHmac('sha256', key).update(`personal-token-beat:v1|${tenantId}|${beat}`, 'utf8').digest('hex')
}

/** The counter storage holds for the tenant, or null for none (no object, or one this deployment did not write). */
async function readBeat(storage: StoragePort, key: string, tenantId: string): Promise<number | null> {
    const object = await storage.get(restoreGuardObjectKey(tenantId))
    if (!object) return null
    let value: Partial<StoredBeat> | null
    try {
        value = JSON.parse(new TextDecoder().decode(object.body)) as Partial<StoredBeat>
    } catch {
        value = null
    }
    const beat = value?.beat
    if (
        value?.version !== 1 ||
        value.tenantId !== tenantId ||
        typeof beat !== 'number' ||
        !Number.isSafeInteger(beat) ||
        beat < 0 ||
        typeof value.mac !== 'string'
    ) {
        console.warn(
            `SSSB personal tokens: the restore guard's object for tenant ${tenantId} is not one it wrote; writing over it`,
        )
        return null
    }
    const expected = Buffer.from(beatMac(key, tenantId, beat), 'hex')
    const given = Buffer.from(value.mac, 'hex')
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        console.warn(
            `SSSB personal tokens: the restore guard's object for tenant ${tenantId} was not written with this key; writing over it`,
        )
        return null
    }
    return beat
}

async function writeBeat(storage: StoragePort, key: string, tenantId: string, beat: number): Promise<void> {
    const stored: StoredBeat = { version: 1, tenantId, beat, mac: beatMac(key, tenantId, beat) }
    await storage.put(restoreGuardObjectKey(tenantId), JSON.stringify(stored), 'application/json')
}

/**
 * One tenant's step: reads storage's counter, steps the database (`stepRestoreGuard`), and writes the database's counter
 * to storage when it moved, or when storage holds none or one behind it. Throws what the store, the key or the database
 * throws; a step that threw after the database committed is finished by the next tick.
 */
export async function guardTenantPersonalTokens(
    db: DbPort,
    log: ErasureLogDeps,
    tenantId: string,
): Promise<RestoreGuardStep> {
    const key = checkErasureLogKey(await log.key())
    const stored = await readBeat(log.storage, key, tenantId)
    const step = await stepRestoreGuard(db, tenantId, stored)
    if (step.kind === 'restored') {
        console.warn(
            `SSSB personal tokens: tenant ${tenantId}'s database was restored to before a revocation the restore guard had counted; ` +
                `every live personal API token there was revoked (${step.revoked}), and each person mints again`,
        )
    }
    if (step.kind !== 'clean' || stored === null || stored < step.beat) {
        // Read again just before the write: an overlapping tick may have written a later counter since, and writing
        // this one over it would put storage behind the database for a while, where a restore would go unseen.
        const now = await readBeat(log.storage, key, tenantId)
        if (now === null || now < step.beat) await writeBeat(log.storage, key, tenantId, step.beat)
    }
    return step
}

/** What one tick's guard did. */
export interface RestoreGuardResult {
    /** Tenants stepped. */
    tenants: number
    /** Tenants where a restore was detected, and every live token revoked. */
    restored: number
    /** Tenants whose step failed (the store, the key or the database): stepped again next tick. */
    failed: number
    /** Tenants left for a later tick by the deadline. */
    deferred: number
}

/**
 * The most of a tick the guard takes, and never more than half of what is left of the window it is given (none, once
 * the window has passed: then only its first round runs): the rest goes to the audit purge behind it. Once it detects
 * a restore it takes the whole window, since a restore is the whole database's and every tenant has tokens to revoke.
 */
const RESTORE_GUARD_SLICE_MS = 2_000

/** How many tenants' steps run at once: each is mostly a storage read and a short transaction, waited on. */
const RESTORE_GUARD_CONCURRENCY = 8

/**
 * The guard over every tenant: the last step of the personal-data tick (./personal-data-tick.ts), where storage keeps
 * the erasure log, in the budget the scheduled tick gives it, the audit purge's window (./scheduled-tick.ts). Each
 * tenant's step is one storage read, one short transaction and, when something moved, a second read and a write. It
 * runs {@link RESTORE_GUARD_CONCURRENCY} tenants' steps at once, starts the first round of them whatever the clock says,
 * and starts no further step past its slice ({@link RESTORE_GUARD_SLICE_MS}); the tenants it did not start are
 * `deferred`. It takes the tenants in a new random order each tick (`shuffled`), so a deployment with more tenants than
 * one tick steps reaches each of them over several. A tenant's failure is a warning, and the others go on.
 */
export async function runPersonalTokenRestoreGuard(
    db: DbPort,
    log: ErasureLogDeps,
    budget?: DrainBudget,
): Promise<RestoreGuardResult> {
    const given = resolveDrainBudget(budget)
    const start = (given.clock ?? Date.now)()
    const share = Math.max(0, Math.min(RESTORE_GUARD_SLICE_MS, (given.deadline - start) / 2))
    let bound: DrainBudget = { ...given, deadline: Math.min(given.deadline, start + share) }
    const result: RestoreGuardResult = { tenants: 0, restored: 0, failed: 0, deferred: 0 }
    const tenants = shuffled(await allTenantIds(db), bound, (tenant) => tenant.id)
    let next = 0
    const running = new Set<Promise<void>>()
    const worker = async (): Promise<void> => {
        while (next < tenants.length) {
            // The first round always starts, so work that ran long before the guard (an export's copy) cannot leave it
            // nothing: at most RESTORE_GUARD_CONCURRENCY steps, run at once, past its deadline.
            if (next >= RESTORE_GUARD_CONCURRENCY && !beforeDeadline(bound)) return
            const { id } = tenants[next++]!
            try {
                const step = await guardTenantPersonalTokens(db, log, id)
                result.tenants++
                if (step.kind === 'restored') {
                    result.restored++
                    if (bound !== given) {
                        bound = given
                        // Workers that stopped at the slice's end start again, under the whole window.
                        while (running.size < RESTORE_GUARD_CONCURRENCY && next < tenants.length) launch()
                    }
                }
            } catch (error) {
                result.failed++
                console.warn(
                    `SSSB personal tokens: the restore guard's step failed in tenant ${id}: ${error instanceof Error ? error.message : String(error)}`,
                )
            }
        }
    }
    const launch = (): void => {
        const run: Promise<void> = worker().finally(() => running.delete(run))
        running.add(run)
    }
    for (let i = 0; i < Math.min(RESTORE_GUARD_CONCURRENCY, tenants.length); i++) launch()
    while (running.size > 0) await Promise.all([...running])
    result.deferred = tenants.length - next
    return result
}
