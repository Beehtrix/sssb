import type { Transaction } from 'kysely'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import { currentInstant, family } from './family'
import { personalTokenLockKey } from './personal-token-lock'
import type { DB } from './schema'

/**
 * The device login's requests and rate windows (`device_logins`, `device_login_rates`, migration 0043,
 * safeinsights/sssb#108 phase 3), each statement inside `withTenant` and filtering `tenant_id` explicitly as well as
 * through the policy. Internal: the device-login service (../server-lib/device-login.ts) is the only caller, and it alone
 * sees a code's text; here there are only hashes.
 */

/**
 * How many requests may wait at once from one network (an IPv4 address, an IPv6 /64) in a tenant: a backstop at the
 * most its start rate lets in over a request's life, so a fleet of agents behind one gateway is held by the rate, and
 * locking a network out takes sustained traffic rather than a handful of requests.
 */
const LIVE_PER_NETWORK = 300
/**
 * How many requests from addresses the server cannot know may wait at once in a tenant: they have no network, so this
 * one ceiling holds them all (off `SssbApp`'s distribution only). Requests from known networks do not count against it.
 */
const LIVE_UNKNOWN_PER_TENANT = 1_000

/** A new request. */
export interface NewDeviceLogin {
    tenantId: string
    deviceHash: string
    userHash: string
    label: string
    /** SHA-256 of the network asked from, or null when the address is unknown. */
    networkKey: string | null
    intervalSeconds: number
    lifetimeMs: number
}

/**
 * Stores a request, unless too many already wait from its network (or in the tenant): `'stored'`, `'too-many'`, or
 * `'taken'` when a code's hash is already in the table (the caller makes new codes and asks again). One statement:
 * the caps and the insert are judged together.
 */
export async function insertDeviceLogin(db: DbPort, login: NewDeviceLogin): Promise<'stored' | 'too-many' | 'taken'> {
    const { tenantId } = login
    // The clock the expiry is later judged on (`family.currentTime()`): the Simulator's, in a simulated world.
    const now = currentInstant().getTime()
    return db.withTenant(tenantId, async (trx) => {
        // A known network is held by its own cap; the tenant's ceiling holds only requests from unknown addresses, so no
        // set of known networks can fill a pool everyone shares.
        const live = (network: string | null) =>
            trx
                .selectFrom('device_logins')
                .select((count) => count.fn.countAll().as('n'))
                .where('tenant_id', '=', tenantId)
                .where('expires_at', '>', family.currentTime())
                .where((eb) => (network === null ? eb('network_key', 'is', null) : eb('network_key', '=', network)))
        const source = trx
            .selectNoFrom((eb) => [
                eb.cast<string>(eb.val(tenantId), 'uuid').as('tenant_id'),
                eb.cast<string>(eb.val(login.deviceHash), 'text').as('device_code_hash'),
                eb.cast<string>(eb.val(login.userHash), 'text').as('user_code_hash'),
                eb.cast<string>(eb.val(login.label), 'text').as('label'),
                eb.cast<string | null>(eb.val(login.networkKey), 'text').as('network_key'),
                eb.cast<number>(eb.val(login.intervalSeconds), 'integer').as('interval_seconds'),
                eb.cast<string>(eb.val(new Date(now).toISOString()), 'timestamptz').as('created_at'),
                eb.cast<string>(eb.val(new Date(now + login.lifetimeMs).toISOString()), 'timestamptz').as('expires_at'),
            ])
            .where((eb) =>
                eb(live(login.networkKey), '<', login.networkKey === null ? LIVE_UNKNOWN_PER_TENANT : LIVE_PER_NETWORK),
            )
        const row = await trx
            .insertInto('device_logins')
            .columns([
                'tenant_id',
                'device_code_hash',
                'user_code_hash',
                'label',
                'network_key',
                'interval_seconds',
                'created_at',
                'expires_at',
            ])
            .expression(source)
            .onConflict((oc) => oc.doNothing())
            .returning('id')
            .executeTakeFirst()
        if (row) return 'stored'
        const waiting = await live(login.networkKey).executeTakeFirstOrThrow()
        const cap = login.networkKey === null ? LIVE_UNKNOWN_PER_TENANT : LIVE_PER_NETWORK
        if (Number(waiting.n) >= cap) return 'too-many'
        return 'taken'
    })
}

/** A request waiting for the person, as the approval page shows it. */
export interface WaitingDeviceLogin {
    label: string
    createdAt: string
}

/** The request whose user code's hash is `userHash` in the tenant, while it waits (live and undecided), or null. */
export async function findWaitingDeviceLogin(
    db: DbPort,
    tenantId: string,
    userHash: string,
): Promise<WaitingDeviceLogin | null> {
    return db.withTenant(tenantId, async (trx) => {
        const row = await trx
            .selectFrom('device_logins')
            .select(['label', 'created_at'])
            .where('tenant_id', '=', tenantId)
            .where('user_code_hash', '=', userHash)
            .where('approved_at', 'is', null)
            .where('denied_at', 'is', null)
            .where('expires_at', '>', family.currentTime())
            .executeTakeFirst()
        if (!row) return null
        const at = row.created_at
        return { label: row.label, createdAt: (at instanceof Date ? at : new Date(at)).toISOString() }
    })
}

/** The person's decision. */
export type DeviceLoginDecision =
    | {
          approve: true
          orgId: string
          userId: string
          tokenLabel: string
          expiresInDays: number | null
          /** Whether the approving session had passed a second factor: the token the poll issues carries it. */
          secondFactor: boolean
      }
    | { approve: false; userId: string; orgId: string }

/**
 * Decides the waiting request whose user code's hash is `userHash` in the tenant, once, with its audit row
 * (`device-login.approved` or `device-login.denied`, by the person, through their session) in the same transaction.
 * False when there is none waiting (unknown, expired, already decided): one answer.
 *
 * An approval first takes the person's lock (`personalTokenLockKey`, as their mints do), which orders it with
 * `revokePersonalTokensIn`: an approval committed before it is cancelled by it, and one that waited for it is made
 * after the app's change.
 */
export async function decideDeviceLogin(
    db: DbPort,
    tenantId: string,
    userHash: string,
    decision: DeviceLoginDecision,
): Promise<boolean> {
    return db.withTenant(tenantId, async (trx) => {
        if (decision.approve) await family.lockKey(trx, personalTokenLockKey(tenantId, decision.userId))
        const set = decision.approve
            ? {
                  approved_at: family.currentTime(),
                  org_id: decision.orgId,
                  user_id: decision.userId,
                  token_label: decision.tokenLabel,
                  expires_in_days: decision.expiresInDays,
                  second_factor: decision.secondFactor,
              }
            : { denied_at: family.currentTime() }
        const row = await trx
            .updateTable('device_logins')
            .set(set)
            .where('tenant_id', '=', tenantId)
            .where('user_code_hash', '=', userHash)
            .where('approved_at', 'is', null)
            .where('denied_at', 'is', null)
            .where('expires_at', '>', family.currentTime())
            // Not while an erasure of the person runs: an approval written after its step would name them again.
            .where(({ not, exists, selectFrom }) =>
                not(
                    exists(
                        selectFrom('personal_data_requests')
                            .select('id')
                            .where('tenant_id', '=', tenantId)
                            .where('kind', '=', 'erase')
                            .where('state', 'in', ['running', 'settling'])
                            .where('subject_user_id', '=', decision.userId),
                    ),
                ),
            )
            .returning('id')
            .executeTakeFirst()
        if (!row) return false
        await recordAuditEventIn(db, trx, {
            orgId: decision.orgId,
            actorUserId: decision.userId,
            credential: { kind: 'session', id: null },
            action: decision.approve ? 'device-login.approved' : 'device-login.denied',
            subjectType: 'PersonalToken',
            // The request decided, so a token collected from it can be traced back to this decision.
            detail: { owner: decision.userId, request: row.id },
        })
        return true
    })
}

/**
 * The longest rate window there may be: ten minutes (the service's are a minute). The scheduled tick's login sweep
 * deletes a window fifteen minutes after it began (`sssb_sweep_logins`, migration 0045, safeinsights/sssb#1003), so a
 * window this long has been closed five minutes by then, and a longer one could lose its count while it was still
 * counting: it is refused rather than swept early.
 */
export const RATE_WINDOW_MAX_MS = 600_000

/** The start of the fixed window of `windowMs` now is in (on the server's clock); a RangeError for a window too long. */
function windowStartOf(windowMs: number): string {
    if (!Number.isInteger(windowMs) || windowMs < 1 || windowMs > RATE_WINDOW_MAX_MS) {
        throw new RangeError(`a device login rate window must be 1 to ${RATE_WINDOW_MAX_MS} ms (got ${windowMs})`)
    }
    return new Date(Math.floor(Date.now() / windowMs) * windowMs).toISOString()
}

/** The hits `bucket`'s current window holds, writing nothing. */
async function hitsIn(trx: Transaction<DB>, tenantId: string, bucket: string, windowMs: number): Promise<number> {
    const row = await trx
        .selectFrom('device_login_rates')
        .select('hits')
        .where('tenant_id', '=', tenantId)
        .where('bucket', '=', bucket)
        .where('window_start', '=', windowStartOf(windowMs))
        .executeTakeFirst()
    return row?.hits ?? 0
}

/**
 * Counts one hit in `bucket`'s fixed window of `windowMs` (on the server's clock) and answers whether it is within
 * `max`. One statement: the count and its check are the upsert's. A window longer than {@link RATE_WINDOW_MAX_MS}
 * throws a RangeError before anything is counted.
 */
async function hit(
    trx: Transaction<DB>,
    tenantId: string,
    bucket: string,
    windowMs: number,
    max: number,
): Promise<boolean> {
    const windowStart = windowStartOf(windowMs)
    const row = await trx
        .insertInto('device_login_rates')
        .values({ tenant_id: tenantId, bucket, window_start: windowStart, hits: 1 })
        .onConflict((oc) =>
            oc
                .columns(['tenant_id', 'bucket', 'window_start'])
                .doUpdateSet((eb) => ({ hits: eb('device_login_rates.hits', '+', 1) })),
        )
        .returning('hits')
        .executeTakeFirstOrThrow()
    return row.hits <= max
}

/** Counts one hit in a rate bucket of the tenant (its own transaction) and answers whether it is within `max`. */
export async function hitDeviceLoginRate(
    db: DbPort,
    tenantId: string,
    bucket: string,
    windowMs: number,
    max: number,
): Promise<boolean> {
    return db.withTenant(tenantId, (trx) => hit(trx, tenantId, bucket, windowMs, max))
}

/**
 * Counts one hit in `bucket` (`max` a window) inside a wider `outer` bucket (`outer.max` a window), in one transaction,
 * and answers whether both are within their caps. The wider one is READ first, and a hit refused there writes nothing; a
 * hit the narrow bucket refuses is not counted in the wider one. So the wider window counts only hits the narrow one let
 * through (one narrow bucket can use at most its own `max` of it), and once it is full no new narrow bucket gets a row:
 * the narrow rows in a wide window are about `outer.max` at most (hits at the same instant can pass it by a few). A null
 * bucket is not counted.
 */
export async function hitDeviceLoginRateWithin(
    db: DbPort,
    tenantId: string,
    bucket: string | null,
    max: number,
    outer: { bucket: string; max: number } | null,
    windowMs: number,
): Promise<boolean> {
    return db.withTenant(tenantId, async (trx) => {
        if (outer && (await hitsIn(trx, tenantId, outer.bucket, windowMs)) >= outer.max) return false
        if (bucket !== null && !(await hit(trx, tenantId, bucket, windowMs, max))) return false
        return outer === null || hit(trx, tenantId, outer.bucket, windowMs, outer.max)
    })
}

/** What a poll found. */
export type DevicePoll =
    | { state: 'pending' | 'slow-down' | 'expired' | 'denied' | 'unknown' }
    | {
          state: 'approved'
          /** The request's id, for `claimDeviceLogin`. */
          id: string
          orgId: string
          userId: string
          tokenLabel: string
          expiresInDays: number | null
          secondFactor: boolean
      }

/** The most a poll's interval grows to on `slow_down`, in seconds. */
const MAX_INTERVAL_SECONDS = 60
/** How much `slow_down` adds to a request's interval, in seconds (RFC 8628 3.5). */
const SLOW_DOWN_SECONDS = 5

/**
 * One poll of the request whose device code's hash is `deviceHash`, in one transaction, judged by the database's clock:
 * - `unknown`: no such request in the tenant;
 * - `expired`, `denied`: it ends, and the row is deleted;
 * - `slow-down`: polled again within its interval, which grows by five seconds (to at most sixty);
 * - `approved`: the decision, left in place for `claimDeviceLogin`;
 * - `pending`: the person has not decided; its last poll is now.
 *
 * The row is read with a lock, so two polls of one code at once are judged one after the other.
 */
export async function pollDeviceLoginRow(db: DbPort, tenantId: string, deviceHash: string): Promise<DevicePoll> {
    return db.withTenant(tenantId, async (trx) => {
        const row = await trx
            .selectFrom('device_logins')
            .select((eb) => [
                'id',
                'interval_seconds',
                'last_polled_at',
                'org_id',
                'user_id',
                'token_label',
                'expires_in_days',
                'second_factor',
                'approved_at',
                'denied_at',
                eb('expires_at', '<=', family.currentTime()).as('expired'),
                family.currentTime().as('now'),
            ])
            .where('tenant_id', '=', tenantId)
            .where('device_code_hash', '=', deviceHash)
            .$call((query) => family.lockRow(query))
            .executeTakeFirst()
        if (!row) return { state: 'unknown' }
        const gone = () => trx.deleteFrom('device_logins').where('tenant_id', '=', tenantId).where('id', '=', row.id)
        if (row.expired === true) {
            await gone().execute()
            return { state: 'expired' }
        }
        if (row.denied_at !== null) {
            await gone().execute()
            return { state: 'denied' }
        }
        if (row.approved_at !== null && row.user_id !== null && row.org_id !== null && row.token_label !== null) {
            // Answered, not yet taken: the caller checks the person's standing, then claims it (`claimDeviceLogin`), so a
            // failure in between (the identity provider down) leaves the approval for the next poll.
            return {
                state: 'approved',
                id: row.id,
                orgId: row.org_id,
                userId: row.user_id,
                tokenLabel: row.token_label,
                expiresInDays: row.expires_in_days,
                secondFactor: row.second_factor === true,
            }
        }
        const now = new Date(row.now).getTime()
        const last = row.last_polled_at === null ? null : new Date(row.last_polled_at).getTime()
        if (last !== null && now < last + row.interval_seconds * 1_000) {
            await trx
                .updateTable('device_logins')
                .set({
                    last_polled_at: family.currentTime(),
                    interval_seconds: Math.min(MAX_INTERVAL_SECONDS, row.interval_seconds + SLOW_DOWN_SECONDS),
                })
                .where('tenant_id', '=', tenantId)
                .where('id', '=', row.id)
                .execute()
            return { state: 'slow-down' }
        }
        await trx
            .updateTable('device_logins')
            .set({ last_polled_at: family.currentTime() })
            .where('tenant_id', '=', tenantId)
            .where('id', '=', row.id)
            .execute()
        return { state: 'pending' }
    })
}

/**
 * Takes an approved request, ONCE: deletes it and answers true, or false when another poll took it first. The device
 * code collects once: of two polls that both saw the approval, one claims it. A poll whose person is no longer in the
 * team claims it here; a poll that issues a token claims it in the token's own transaction ({@link claimDeviceLoginIn}).
 */
export async function claimDeviceLogin(db: DbPort, tenantId: string, id: string): Promise<boolean> {
    return db.withTenant(tenantId, (trx) => claimDeviceLoginIn(trx, tenantId, id))
}

/**
 * Takes an approved request, ONCE, on `trx` (the transaction that makes its token): deletes it and answers true, or
 * false when it is gone: another poll took it first, or `revokePersonalTokensIn` cancelled it.
 */
export async function claimDeviceLoginIn(trx: Transaction<DB>, tenantId: string, id: string): Promise<boolean> {
    const row = await trx
        .deleteFrom('device_logins')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', id)
        .where('approved_at', 'is not', null)
        .returning('id')
        .executeTakeFirst()
    return row !== undefined
}

/**
 * Deletes every request `userId` approved in the tenant `trx` is scoped to (one team's, with `orgId`) whose token has
 * not been collected yet: `revokePersonalTokensIn`'s, under the person's lock, so no login approved before it mints
 * after it. A decision is final (0043's trigger), so the request goes rather than turning denied: the CLI's next poll
 * names no request, and gets `invalid_grant`.
 */
export async function deleteApprovedDeviceLoginsOfIn(
    trx: Transaction<DB>,
    userId: string,
    orgId?: string,
): Promise<void> {
    await trx
        .deleteFrom('device_logins')
        .where('tenant_id', '=', family.scopedTenant())
        .where('user_id', '=', userId)
        .$if(orgId !== undefined, (query) => query.where('org_id', '=', orgId!))
        .where('approved_at', 'is not', null)
        .execute()
}
