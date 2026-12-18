import { randomUUID } from 'node:crypto'
import { personalData } from '@sssb/app-config/personal-data'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { CONTRACT_SSL, startContractServer, type ContractServer } from '../adapters/real/contract-postgres'
import { createRealDb } from '../adapters/real/db'
import { DEFAULT_ERASURE_REPLAY_MAX_ITEMS } from '../db/drain-budget'
import { ERASURE_REPLAY_WINDOW_MS, PERSONAL_DATA_ERASE_DEADLINE_MS } from '../db/drain-budget'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'
import { type ErasureLogDeps, writeErasureLogEntry } from './erasure-log'
import { runErasureReplay } from './personal-data-replay'

vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

/*
 * THE REPLAY AFTER A RESTORE, TIMED AT SIZE (safeinsights/sssb#401), on real Postgres through the `pg` driver. A tenant
 * holds `ROWS` rows across the inventory's and the framework's person columns, and its erasure log `ENTRIES` entries
 * whose requests the restore took away (each person still in the tenant's rows). Each simulated tick gives the replay
 * the window it has in the scheduled tick (from when an erasure started at the end of its window is released, 19 s, to
 * the replay's close, 20 s: one second) and the tick's item bound, on the wall clock, and the test counts the ticks
 * until every entry is reopened. It proves that the replay finishes, every tick going on from where the last stopped
 * and none reading the tenant's values again, and it logs how long that took.
 *
 * CI runs it at a small size (`SSSB_REPLAY_SCALE_ROWS`, `SSSB_REPLAY_SCALE_ENTRIES` raise it, and
 * `SSSB_REPLAY_SCALE_TICKS` the most ticks it allows; the measurement at a million rows and a thousand entries is
 * recorded in docs/build-notes.md, 2026-12-17). It measures the database and the replay's own work only: the store here
 * is memory, where S3 answers each read in tens of milliseconds (the replay reads eight entries at a time), and the
 * `pg` driver's round trip is local, where the RDS Data API's is tens of milliseconds.
 */

const ROWS = Number(process.env['SSSB_REPLAY_SCALE_ROWS'] ?? 20_000)
const ENTRIES = Number(process.env['SSSB_REPLAY_SCALE_ENTRIES'] ?? 50)
const DATABASE = 'sssb_replay_scale'
const KEY = 's'.repeat(48)
const T0 = new Date('2026-12-01T12:00:00.000Z')
/** The replay's window in a tick where an erasure ran to its deadline: from the erasures' release to its own close. */
const WINDOW_MS = ERASURE_REPLAY_WINDOW_MS - PERSONAL_DATA_ERASE_DEADLINE_MS
/** The most ticks the replay may take (at the default five-minute period, an hour is twelve). */
const MAX_TICKS = Number(process.env['SSSB_REPLAY_SCALE_TICKS'] ?? 30)

let server: ContractServer
let port: DbPort
let harbor = ''
const objects = new Map<string, { body: Uint8Array; contentType: string }>()
const store = {
    async put(key: string, body: Uint8Array | string, contentType: string) {
        objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
    },
    async get(key: string) {
        return objects.get(key) ?? null
    },
    async list(prefix: string) {
        return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
    },
    async delete(keys: readonly string[]) {
        for (const key of keys) objects.delete(key)
    },
} as unknown as StoragePort
const log: ErasureLogDeps = { storage: store, key: async () => KEY }
const auth = { findAccount: async () => null }

beforeAll(async () => {
    server = await startContractServer('sssb-replay-scale')
    await server.recreateDatabase(DATABASE)
    port = createRealDb(server.urlFor(DATABASE), CONTRACT_SSL)
    await port.migrateToLatest()
    const db = server.connectAsSuperuser(DATABASE)
    const started = Date.now()
    try {
        harbor = (
            await db
                .insertInto('tenants')
                .values({ slug: 'harbor', name: 'Harbor' })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
        const depot = (
            await db
                .insertInto('organizations')
                .values({ tenant_id: harbor, slug: 'depot', name: 'depot' })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
        // The bulk: 70% audit rows (a thousand actors, a subject each), 20% notices, 10% of the inventory's dockets.
        const audit = Math.floor(ROWS * 0.7)
        const notices = Math.floor(ROWS * 0.2)
        const dockets = ROWS - audit - notices
        await sql`
            INSERT INTO audit_events (tenant_id, org_id, actor_user_id, action, subject_type, subject_id)
            SELECT ${harbor}::uuid, ${depot}::uuid, 'fixture-bulk-' || (g % 1000), 'docket.filed', 'Docket',
                   gen_random_uuid()::text
            FROM generate_series(1, ${audit}::int) g
        `.execute(db)
        await sql`
            INSERT INTO notifications (tenant_id, org_id, recipient_user_id, kind, payload)
            SELECT ${harbor}::uuid, ${depot}::uuid, 'fixture-bulk-' || (g % 1000), 'org.invited', '{}'::jsonb
            FROM generate_series(1, ${notices}::int) g
        `.execute(db)
        await sql`
            INSERT INTO dockets (tenant_id, org_id, label, body, created_by_user_id)
            SELECT ${harbor}::uuid, ${depot}::uuid, 'l', 'b', 'fixture-bulk-' || (g % 1000)
            FROM generate_series(1, ${dockets}::int) g
        `.execute(db)
        // The people the restore brought back: each named by an audit row, a notice and a mail from their address.
        await sql`
            INSERT INTO audit_events (tenant_id, org_id, actor_user_id, action, subject_type, subject_id)
            SELECT ${harbor}::uuid, ${depot}::uuid, 'fixture-erased-' || g, 'docket.filed', 'Docket', NULL
            FROM generate_series(1, ${ENTRIES}::int) g
        `.execute(db)
        await sql`
            INSERT INTO inbound_emails (tenant_id, org_id, from_email, to_email)
            SELECT ${harbor}::uuid, ${depot}::uuid, 'erased-' || g || '@example.test', 'desk@example.test'
            FROM generate_series(1, ${ENTRIES}::int) g
        `.execute(db)
        await sql`ANALYZE`.execute(db)
    } finally {
        await db.destroy()
    }
    // Their erasures, logged after the backup: requests the restored database does not hold.
    for (let i = 1; i <= ENTRIES; i++) {
        await writeErasureLogEntry(log, {
            tenantId: harbor,
            requestId: randomUUID(),
            userId: `fixture-erased-${i}`,
            emails: [`erased-${i}@example.test`],
            pseudonym: `erased:${randomUUID()}`,
            now: T0,
        })
    }
    console.log(`replay at size: seeded ${ROWS} rows and ${ENTRIES} entries in ${Date.now() - started} ms`)
}, 3_600_000)

afterAll(async () => {
    await port?.getDb().destroy()
    await server?.stop()
})

describe('the replay after a restore, at size (contract, real Postgres)', () => {
    test(`reopens every erased person, each tick going on from the last (${ROWS} rows, ${ENTRIES} entries)`, async () => {
        const now = new Date(T0.getTime() + 86_400_000)
        const ticks: { ms: number; reopened: number; deferred: number }[] = []
        const positions: string[] = []
        let reopened = 0
        while (reopened < ENTRIES && ticks.length < MAX_TICKS) {
            const started = Date.now()
            const result = await runErasureReplay(
                port,
                now,
                { erasureLog: log, inventory: personalData, auth },
                { maxItems: DEFAULT_ERASURE_REPLAY_MAX_ITEMS, deadline: started + WINDOW_MS },
            )
            expect(result.failed).toBe(0)
            reopened += result.reopened
            ticks.push({ ms: Date.now() - started, reopened: result.reopened, deferred: result.deferred })
            const scan = await port.withTenant(harbor, (trx) =>
                trx
                    .selectFrom('personal_data_replay_scans')
                    .select(['read_index', 'after_sealed', 'done'])
                    .executeTakeFirst(),
            )
            // Each tick moves the scan on, or replays entries: never a tick that starts the scan again.
            if (result.reopened === 0 && scan?.done !== true) {
                const at = JSON.stringify(scan ?? null)
                expect(positions).not.toContain(at)
                positions.push(at)
            }
        }
        console.log(
            `replay at size: ${ROWS} rows, ${ENTRIES} entries, ${WINDOW_MS} ms windows: ${ticks.length} ticks ` +
                `(${ticks.map((tick) => `${tick.ms} ms/${tick.reopened}`).join(', ')})`,
        )
        expect(reopened).toBe(ENTRIES)
        // Every person found by their id and their address alike.
        const rows = await port.withTenant(harbor, (trx) =>
            trx
                .selectFrom('personal_data_requests')
                .select(['subject_user_id', 'subject_emails'])
                .where('tenant_id', '=', harbor)
                .execute(),
        )
        expect(rows).toHaveLength(ENTRIES)
        for (const row of rows) {
            const n = row.subject_user_id!.slice('fixture-erased-'.length)
            expect(row.subject_emails).toEqual([`erased-${n}@example.test`])
        }
        // Nothing of the replay's progress is left.
        const left = await port.withTenant(harbor, (trx) =>
            trx.selectFrom('personal_data_replay_scans').select('id').execute(),
        )
        expect(left).toHaveLength(0)
    }, 3_600_000)
})
