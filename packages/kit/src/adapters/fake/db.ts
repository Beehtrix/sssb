import type { PGlite } from '@electric-sql/pglite'
import { Kysely, type Transaction } from 'kysely'
import { migrateToLatest } from '../../db/migrate'
import type { DB } from '../../db/schema'
import { seedDb } from '../../db/seed'
import { family, setWorldClock } from '../../db/family'
import type { DbPort } from '../../ports/db'
import { worldNow } from './clock'
import { dataDir } from './data-dir'
import { fakeEmail } from './email'
import { openPglite, PGliteDialect, pgliteReady } from './pglite-dialect'
import { fakeStorage } from './storage'
import { demoWorldBudgetPlugin, exemptFromDemoWorldBound } from './world-budget'

// Survive Next dev hot-reload: keep the single pglite instance on globalThis. The raw client is
// cached alongside db/ready (not just derivable from `db`) so closeFakeDb() below can actually
// close it — Kysely's own PGliteDriver.destroy() is a no-op (see pglite-dialect.ts).
const globalStore = globalThis as unknown as {
    __appFakeDb?: { db: Kysely<DB>; ready: Promise<void>; client: PGlite; dialect: PGliteDialect }
}

/**
 * The Simulator's world clock: see `fakeDb.now` below.
 */
function worldInstant(): Date {
    try {
        const world = worldNow()
        const year = world.getUTCFullYear() // NaN for an Invalid Date, which fails both comparisons
        if (year >= 0 && year <= 9999) return world
    } catch {
        // an unreadable clock file: real time
    }
    return new Date()
}

/**
 * Makes the world clock the one the kit judges every expiry on (`family.currentTime()`). Called where the simulated
 * database is chosen (`adapters/index.ts`, in a simulated world only) and again whenever it is used, never when this
 * module loads, which the registry also does in a deployment.
 */
export function installWorldClock(): void {
    setWorldClock(worldInstant)
}

function instance() {
    installWorldClock()
    if (!globalStore.__appFakeDb) {
        // Persisted under .data so dev data survives restarts; delete .data/pglite to reset. A directory another
        // PostgreSQL major wrote fails here with what to do (`pgliteReady`).
        const directory = dataDir('pglite')
        const client = openPglite(directory)
        const dialect = new PGliteDialect(client)
        // A hosted demo's world has a size bound (./world-budget.ts): a full one runs no INSERT, UPDATE or MERGE.
        const db = new Kysely<DB>({ dialect, plugins: [demoWorldBudgetPlugin] })
        // Seeding is a FAKE-mode concern (real deployments migrate but never seed), so the fake
        // adapters are the natural place to hand the seeder the storage and email it needs to furnish
        // a world: an app's seeded attachments need bytes, and its opening state may include mail.
        const ready = pgliteReady(client, directory)
            // A fresh world must always open: a hosted demo's size bound (./world-budget.ts) never refuses these.
            .then(() => exemptFromDemoWorldBound(() => migrateToLatest(db)))
            // The fakes whatever the app declares (./declared.ts): a seed is the simulated world's own fixture, which a
            // deployment never runs, and a world that failed to boot over it would serve nothing at all. What it
            // stores under storage `none` is out of the app's reach, since the registry hands out the absent port.
            .then(() => exemptFromDemoWorldBound(() => seedDb(db, { storage: fakeStorage, email: fakeEmail })))
        globalStore.__appFakeDb = { db, ready, client, dialect }
    }
    return globalStore.__appFakeDb
}

/**
 * Closes the cached pglite client and drops the global cache (simulated-mode-only, used by Simulator's
 * Snapshots reset/save/restore — packages/kit/src/adapters/fake/simulator-admin.ts — before touching `.data/pglite`
 * on disk). No-op if nothing has been created yet. Awaits `ready` first so a migration/seed in
 * flight always finishes before the client closes underneath it — its rejection is swallowed
 * (an already-failed migration shouldn't block the close) but never skipped. `client.close()`'s
 * rejection is swallowed too: this is the ONE step that must not leave the global cache stuck
 * pointing at a client that failed to close cleanly — a caller (Snapshots reset/restore) that can't
 * drop its old pglite handle can never get a working fresh one either, since `instance()` only
 * re-creates when the cache slot is empty. Because `instance()` is lazy, the very next call
 * re-creates, re-migrates, and re-seeds a fresh pglite instance — no server restart needed.
 */
export async function closeFakeDb(): Promise<void> {
    const store = globalStore.__appFakeDb
    if (!store) return
    await store.ready.catch(() => {})
    await store.client.close().catch(() => {})
    delete globalStore.__appFakeDb
}

export const fakeDb: DbPort = {
    // pglite is a Postgres transport: the family's isolation and the family's tenant scope.
    isolation: family.isolation,
    getDb() {
        return instance().db
    },
    async ready() {
        await instance().ready
    },
    async withTenant<T>(tenantId: string, fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
        const { db, ready, dialect } = instance()
        await ready
        // Marked, so that a nested `withTenant` or `getDb()` read throws instead of waiting on itself forever.
        return family.runWithTenant(db, tenantId, (trx) => dialect.insideTransaction(() => fn(trx)))
    },
    async migrateToLatest() {
        await instance().ready
    },
    /**
     * The Simulator's world clock (real time plus the offset a demo advanced), so audit rows follow it. Total on
     * purpose: a hand-edited or corrupt `.data/simulator/clock.json`, or an offset past the Date range, must cost
     * the demo its clock and not the app its audit writes (a route that has already committed would answer 500
     * with no audit row), so anything but an instant Postgres can store falls back to real time. A valid JS Date
     * is not enough: past year 9999 (or before year 0) `toISOString()` prints an extended-year string, which
     * a timestamptz column rejects.
     */
    now: worldInstant,
}
