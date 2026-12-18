import { createHash } from 'node:crypto'
import { family } from '../db/family'
import type { DbPort } from '../ports/db'

/**
 * The replay store the inbound webhook verifiers share (safeinsights/sssb#205): Mailgun's
 * (`verifyAndClaimMailgunWebhook`, ./mailgun.ts) and Standard Webhooks' (`withStandardWebhookSignature`,
 * ./standard-webhooks.ts). Each refuses a signed request it has seen before, inside the window its signature stays
 * fresh: that is what a replay is. The timestamp window is the stateless guard, and global; this store is the
 * in-window one on top.
 *
 * WHERE THE MEMORY LIVES. In a deployment, in the database (`databaseReplayStore`, the `webhook_replay_claims` table,
 * migration 0035): `SssbApp` runs the server on Lambda, where every concurrent execution environment has memory of its
 * own, so a guard kept in the process let a captured request sent several times at once run its handler once in each
 * environment that received a copy. In simulated mode, and in a verifier's own unit tests, in the process
 * (`inProcessReplayStore`), as before: one dev server is one process. A route may pass a store of its own
 * (`replayStore`) in either mode, `databaseReplayStore(db)` included.
 *
 * WHAT A CLAIM IS. `claim(key, expiresAtMs)` records `key` until `expiresAtMs` and answers whether it was free: false
 * while another claim of the key holds, true for a key never claimed or whose claim has lapsed. Two claims of one key,
 * made at once from anywhere, are answered true once. `release(key)` forgets it, for a verified request whose handler
 * failed, so the sender's resend of it is processed. A store judges a lapse by its own clock: the verifiers pass an
 * expiry a minute past the moment the signature stops verifying (`REPLAY_CLAIM_MARGIN_MS`), for a store's latency and
 * its clock's skew from the server's. A database clock more than that minute ahead of a server's lets a claim lapse
 * while the signature still verifies there.
 *
 * THE DATABASE STORE. One statement per claim, atomic on its own, outside any transaction (and a prune now and then,
 * below):
 * `INSERT … ON CONFLICT (key) DO UPDATE SET expires_at = excluded.expires_at WHERE expires_at < now() RETURNING key`.
 * A held key updates nothing and returns no row; a lapsed one is taken again in the same statement. It runs on the raw
 * handle, the database owner the server connects as, because a webhook is verified before anything says which tenant it
 * is for: `app_user` is granted nothing on the table (migration 0035), so no request transaction can read or write it.
 * The key stored is the SHA-256 of the verifier's key, so the row is one size whatever a sender put in its id. Lapsed
 * claims are pruned by the store itself, on its first claim and every `PRUNE_EVERY` claims after, so the table stays
 * small with no tick to run it. The prune is awaited, on the request that makes that claim (a promise left running may
 * be frozen with a Lambda environment), so the first claim in each environment pays for one `DELETE`; a prune that
 * fails is logged and does not fail the claim.
 *
 * What it does not do: share the claim's transaction with the handler's effect. A claim commits before the handler
 * runs, so a server that dies between the two leaves the message claimed until its window closes, and a resend of the
 * same signed request inside the window is refused. So does a claim whose statement committed while its call failed
 * (the Data API transport does not retry a call, ../adapters/real/db-data-api.ts): the request answers 5xx and the
 * claim stays. Releasing on such an error is not safe, since the claim may be another request's. A Standard Webhooks sender re-signs every retry with a new
 * timestamp, a new key, so its retry passes; the handlers stay idempotent on the message (the guide), which is what
 * makes processing it twice harmless. And a database that cannot answer refuses the request: the claim throws, the
 * verifier lets it propagate, and the sender retries later.
 */
export interface WebhookReplayStore {
    claim(key: string, expiresAtMs: number): boolean | Promise<boolean>
    release(key: string): void | Promise<void>
}

/** How long past the end of its signature's window a claim is kept, for a store's latency and clock skew. */
export const REPLAY_CLAIM_MARGIN_MS = 60_000

/** An in-process store, with what its verifiers and their tests need beside the store's two functions. */
export interface InProcessReplayStore extends WebhookReplayStore {
    /**
     * The claim at the instant `nowMs`. A verifier passes the instant its freshness check used, so a message is never
     * both fresh and forgotten: a claim is pruned only strictly after its expiry, and at its expiry the signature still
     * verifies.
     */
    claimAt(key: string, expiresAtMs: number, nowMs: number): boolean
    /** Forget every claim. */
    clear(): void
}

/** A store in this process's memory: a map of key to expiry, pruned on every claim. */
export function inProcessReplayStore(): InProcessReplayStore {
    const held = new Map<string, number>()
    const claimAt = (key: string, expiresAtMs: number, nowMs: number): boolean => {
        // Prune first, so the map cannot grow without bound across a long-lived process.
        for (const [heldKey, expiry] of held) {
            if (expiry < nowMs) held.delete(heldKey)
        }
        if (held.has(key)) return false
        held.set(key, expiresAtMs)
        return true
    }
    return {
        claimAt,
        claim: (key, expiresAtMs) => claimAt(key, expiresAtMs, Date.now()),
        release: (key) => {
            held.delete(key)
        },
        clear: () => held.clear(),
    }
}

/** How often, in claims, a database store deletes the lapsed ones: its first claim, then every this many. */
const PRUNE_EVERY = 64

/** The digest stored for a verifier's key: lowercase hex SHA-256, the shape migration 0035's CHECK holds. */
function digestOf(key: string): string {
    return createHash('sha256').update(key, 'utf8').digest('hex')
}

/**
 * The store over `webhook_replay_claims` (migration 0035), through `db`'s raw handle. Every server instance that builds
 * one over the same database shares its claims. A route passes `databaseReplayStore(db)` as `replayStore` to use it
 * where the verifiers would not by default (in simulated mode); in real mode they already do.
 */
export function databaseReplayStore(db: DbPort): WebhookReplayStore {
    let claims = 0
    return {
        async claim(key, expiresAtMs) {
            // An expiry that is not a time would be stored as one that never lapses, or refused by the driver.
            if (!Number.isFinite(expiresAtMs)) {
                throw new TypeError(`a replay claim's expiry must be a finite epoch time, got ${expiresAtMs}`)
            }
            await db.ready()
            const claimed = await db
                .getDb()
                .insertInto('webhook_replay_claims')
                .values({ key: digestOf(key), expires_at: new Date(expiresAtMs) })
                .onConflict((conflict) =>
                    conflict
                        .column('key')
                        .doUpdateSet({ expires_at: (eb) => eb.ref('excluded.expires_at') })
                        .where('webhook_replay_claims.expires_at', '<', family.currentTime()),
                )
                .returning('key')
                .executeTakeFirst()
            if (claims++ % PRUNE_EVERY === 0) await pruneLapsedClaims(db)
            return claimed !== undefined
        },
        async release(key) {
            await db.ready()
            await db.getDb().deleteFrom('webhook_replay_claims').where('key', '=', digestOf(key)).execute()
        },
    }
}

/**
 * Deletes every lapsed claim, on the database's clock. A claim of a lapsed key would take it again anyway, so this
 * changes no answer; it keeps the table to the claims still held. A failure is logged, never thrown: the claim it
 * follows has already been answered.
 */
async function pruneLapsedClaims(db: DbPort): Promise<void> {
    try {
        await db.getDb().deleteFrom('webhook_replay_claims').where('expires_at', '<', family.currentTime()).execute()
    } catch (error) {
        console.warn(
            `SSSB webhook replay store: pruning lapsed claims failed: ${error instanceof Error ? error.message : String(error)}`,
        )
    }
}
