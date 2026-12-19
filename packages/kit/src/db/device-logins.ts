import type { Transaction } from 'kysely'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import { family } from './family'
import type { DB } from './schema'

/**
 * The device login's requests and rate windows (`device_logins`, `device_login_rates`, migration 0043,
 * safeinsights/sssb#108 phase 3), each statement inside `withTenant` and filtering `tenant_id` explicitly as well as
 * through the policy. Internal: the device-login service (../server-lib/device-login.ts) is the only caller, and it alone
 * sees a code's text; here there are only hashes.
 */

/** How many requests may wait at once from one network in a tenant. */
const LIVE_PER_NETWORK = 5
/**
 * How many requests may wait at once in a tenant, whatever their network: the backstop for requests from an address
 * the server cannot know, which have no network bucket. High, since filling it denies the tenant's device logins to
 * everyone for ten minutes: with five per network, that takes 2,000 networks (IPv4 addresses or IPv6 /48s) at once.
 */
const LIVE_PER_TENANT = 10_000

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
    const now = Date.now()
    return db.withTenant(tenantId, async (trx) => {
        const live = (network: string | null) =>
            trx
                .selectFrom('device_logins')
                .select((count) => count.fn.countAll().as('n'))
                .where('tenant_id', '=', tenantId)
                .where('expires_at', '>', family.currentTime())
                .$if(network !== null, (query) => query.where('network_key', '=', network!))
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
            .where((eb) => eb(live(null), '<', LIVE_PER_TENANT))
            .$if(login.networkKey !== null, (query) =>
                query.where((eb) => eb(live(login.networkKey), '<', LIVE_PER_NETWORK)),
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
        const full = await live(null).executeTakeFirstOrThrow()
        if (Number(full.n) >= LIVE_PER_TENANT) return 'too-many'
        if (login.networkKey !== null) {
            const ours = await live(login.networkKey).executeTakeFirstOrThrow()
            if (Number(ours.n) >= LIVE_PER_NETWORK) return 'too-many'
        }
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
    | { approve: true; orgId: string; userId: string; tokenLabel: string; expiresInDays: number | null }
    | { approve: false; userId: string; orgId: string }

/**
 * Decides the waiting request whose user code's hash is `userHash` in the tenant, once, with its audit row
 * (`device-login.approved` or `device-login.denied`, by the person, through their session) in the same transaction.
 * False when there is none waiting (unknown, expired, already decided): one answer.
 */
export async function decideDeviceLogin(
    db: DbPort,
    tenantId: string,
    userHash: string,
    decision: DeviceLoginDecision,
): Promise<boolean> {
    return db.withTenant(tenantId, async (trx) => {
        const set = decision.approve
            ? {
                  approved_at: family.currentTime(),
                  org_id: decision.orgId,
                  user_id: decision.userId,
                  token_label: decision.tokenLabel,
                  expires_in_days: decision.expiresInDays,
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
            .returning('id')
            .executeTakeFirst()
        if (!row) return false
        await recordAuditEventIn(db, trx, {
            orgId: decision.orgId,
            actorUserId: decision.userId,
            credential: { kind: 'session', id: null },
            action: decision.approve ? 'device-login.approved' : 'device-login.denied',
            subjectType: 'PersonalToken',
            detail: { owner: decision.userId },
        })
        return true
    })
}

/**
 * Counts one hit in `bucket`'s fixed window of `windowMs` (on the server's clock) and answers whether it is within
 * `max`. One statement: the count and its check are the upsert's.
 */
async function hit(
    trx: Transaction<DB>,
    tenantId: string,
    bucket: string,
    windowMs: number,
    max: number,
): Promise<boolean> {
    const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs).toISOString()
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

/** What a poll found. */
export type DevicePoll =
    | { state: 'pending' | 'slow-down' | 'expired' | 'denied' | 'unknown' }
    | {
          state: 'approved'
          orgId: string
          userId: string
          tokenLabel: string
          expiresInDays: number | null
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
 * - `approved`: the decision, and the row is deleted, so a second poll finds nothing;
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
            await gone().execute()
            return {
                state: 'approved',
                orgId: row.org_id,
                userId: row.user_id,
                tokenLabel: row.token_label,
                expiresInDays: row.expires_in_days,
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
