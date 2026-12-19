import type { PGlite } from '@electric-sql/pglite'
import { Kysely } from 'kysely'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { findAndTouchLivePersonalToken, insertPersonalToken, revokePersonalToken } from '../db/personal-tokens'
import type { DB } from '../db/schema'
import type { DbPort } from '../ports/db'
import type { StoragePort } from '../ports/storage'
import {
    guardTenantPersonalTokens,
    restoreGuardObjectKey,
    runPersonalTokenRestoreGuard,
} from './personal-token-restore-guard'

// The restore guard (safeinsights/sssb#991) over a real restore: a world is dumped (the backup), a token is revoked in
// it and the guard counts that, then the dump is loaded (the restore), where the token is live again, and the guard
// must revoke it. The store is in memory, as storage is outside any database restore.

const KEY = 'k'.repeat(48)

interface World {
    client: PGlite
    db: Kysely<DB>
    port: DbPort
}

function worldOf(client: PGlite): World {
    const db = new Kysely<DB>({ dialect: new PGliteDialect(client) })
    return {
        client,
        db,
        port: {
            isolation: family.isolation,
            getDb: () => db,
            withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
            ready: () => Promise.resolve(),
            migrateToLatest: () => Promise.resolve(),
        },
    }
}

const opened: World[] = []
afterEach(async () => {
    for (const world of opened.splice(0)) {
        await world.db.destroy()
        await world.client.close()
    }
})

async function load(dump: File | Blob): Promise<World> {
    const client = openPglite(undefined, { loadDataDir: dump })
    await client.waitReady
    const world = worldOf(client)
    opened.push(world)
    return world
}

function memoryStore() {
    const objects = new Map<string, string>()
    const storage = {
        async put(key: string, body: Uint8Array | string) {
            objects.set(key, typeof body === 'string' ? body : new TextDecoder().decode(body))
        },
        async get(key: string) {
            const body = objects.get(key)
            return body === undefined ? null : { body: new TextEncoder().encode(body), contentType: 'application/json' }
        },
    } as unknown as StoragePort
    return { objects, log: { storage, key: async () => KEY } }
}

let base: Blob
let harbor: string
let depot: string
let lakeside: string

beforeAll(async () => {
    const world = worldOf(openPglite())
    await migrateRegistryToLatest(world.db, migrations)
    harbor = (
        await world.db
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    depot = (
        await world.db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug: 'depot', name: 'depot' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    lakeside = (
        await world.db
            .insertInto('tenants')
            .values({ slug: 'lakeside', name: 'Lakeside' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    base = await world.client.dumpDataDir('none')
    await world.db.destroy()
    await world.client.close()
}, 120_000)

let n = 0
/** A token row in harbor's depot, by a hash of its own. */
async function mint(world: World, userId = 'fixture-hand'): Promise<{ id: string; hash: string }> {
    const hash = (++n).toString(16).padStart(64, '0')
    const row = await insertPersonalToken(world.port, {
        tenantId: harbor,
        orgId: depot,
        userId,
        label: `token ${n}`,
        hash,
        expiresAt: null,
        secondFactor: true,
        audit: { actorUserId: userId },
    })
    if (typeof row === 'string') throw new Error(`not minted: ${row}`)
    return { id: row.id, hash }
}

const live = async (world: World, hash: string) =>
    (await findAndTouchLivePersonalToken(world.port, harbor, hash)) !== null

describe('the restore guard', () => {
    test('a token revoked after the backup, live again after the restore, is revoked with every other live one', async () => {
        const original = await load(base)
        const store = memoryStore()
        const leaked = await mint(original)
        const kept = await mint(original, 'fixture-other')
        expect((await guardTenantPersonalTokens(original.port, store.log, harbor)).kind).toBe('clean')
        const backup = await original.client.dumpDataDir('none')

        // After the backup: the leaked token is revoked, and the next tick counts it, in the database then in storage.
        expect(
            await revokePersonalToken(original.port, {
                tenantId: harbor,
                userId: 'fixture-hand',
                id: leaked.id,
                reason: 'owner',
                by: { actorUserId: 'fixture-hand' },
            }),
        ).toBe(true)
        expect(await guardTenantPersonalTokens(original.port, store.log, harbor)).toMatchObject({
            kind: 'noted',
            beat: 1,
        })
        expect(JSON.parse(store.objects.get(restoreGuardObjectKey(harbor))!)).toMatchObject({
            beat: 1,
            tenantId: harbor,
        })

        // The restore: the leaked token verifies again, until the guard's first tick.
        const restored = await load(backup)
        expect(await live(restored, leaked.hash)).toBe(true)
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const step = await guardTenantPersonalTokens(restored.port, store.log, harbor)
        warn.mockRestore()
        expect(step).toEqual({ kind: 'restored', beat: 2, revoked: 2 })
        expect(await live(restored, leaked.hash)).toBe(false)
        expect(await live(restored, kept.hash)).toBe(false)
        const rows = await restored.db
            .selectFrom('personal_tokens')
            .select(['id', 'revoked_reason', 'revocation_noted'])
            .orderBy('id')
            .execute()
        expect(rows.every((row) => row.revoked_reason === 'restore' && row.revocation_noted)).toBe(true)
        const audit = await restored.db
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'personal-token.revoked')
            .where('subject_id', '=', leaked.id)
            .execute()
        expect(audit).toEqual([
            { actor_user_id: 'system:personal-tokens', detail: { owner: 'fixture-hand', reason: 'restore' } },
        ])
        expect(JSON.parse(store.objects.get(restoreGuardObjectKey(harbor))!)).toMatchObject({ beat: 2 })

        // Settled: a later tick finds nothing, and a token minted since lives.
        const fresh = await mint(restored)
        expect(await guardTenantPersonalTokens(restored.port, store.log, harbor)).toEqual({ kind: 'clean', beat: 2 })
        expect(await live(restored, fresh.hash)).toBe(true)
    })

    test('a restore to a backup taken after the last counted revocation revokes nothing', async () => {
        const original = await load(base)
        const store = memoryStore()
        const token = await mint(original)
        const other = await mint(original)
        await revokePersonalToken(original.port, {
            tenantId: harbor,
            userId: 'fixture-hand',
            id: other.id,
            reason: 'owner',
            by: { actorUserId: 'fixture-hand' },
        })
        expect(await guardTenantPersonalTokens(original.port, store.log, harbor)).toMatchObject({
            kind: 'noted',
            beat: 1,
        })
        const backup = await original.client.dumpDataDir('none')
        const restored = await load(backup)
        expect(await guardTenantPersonalTokens(restored.port, store.log, harbor)).toEqual({ kind: 'clean', beat: 1 })
        expect(await live(restored, token.hash)).toBe(true)
    })

    test('storage behind the database (a lost write, a stale read) revokes nothing, and is written up', async () => {
        const world = await load(base)
        const store = memoryStore()
        const token = await mint(world)
        const other = await mint(world)
        await revokePersonalToken(world.port, {
            tenantId: harbor,
            userId: 'fixture-hand',
            id: other.id,
            reason: 'owner',
            by: { actorUserId: 'fixture-hand' },
        })
        await guardTenantPersonalTokens(world.port, store.log, harbor)
        // The write of beat 1 was lost: storage holds what an earlier tick wrote.
        store.objects.clear()
        await guardTenantPersonalTokens(world.port, { ...store.log }, harbor)
        expect(JSON.parse(store.objects.get(restoreGuardObjectKey(harbor))!)).toMatchObject({ beat: 1 })
        expect(await live(world, token.hash)).toBe(true)
    })

    test('an object it did not write (another key, a forged count) is taken for none and written over', async () => {
        const world = await load(base)
        const store = memoryStore()
        const token = await mint(world)
        store.objects.set(
            restoreGuardObjectKey(harbor),
            JSON.stringify({ version: 1, tenantId: harbor, beat: 99, mac: '0'.repeat(64) }),
        )
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        expect(await guardTenantPersonalTokens(world.port, store.log, harbor)).toEqual({ kind: 'clean', beat: 0 })
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not written with this key/))
        warn.mockRestore()
        expect(await live(world, token.hash)).toBe(true)
        expect(JSON.parse(store.objects.get(restoreGuardObjectKey(harbor))!)).toMatchObject({ beat: 0 })
    })

    test('rows lost beside a kept bucket (0044 run again, a rebuilt database) read as a restore: every token is revoked', async () => {
        const world = await load(base)
        const store = memoryStore()
        const token = await mint(world)
        const other = await mint(world)
        await revokePersonalToken(world.port, {
            tenantId: harbor,
            userId: 'fixture-hand',
            id: other.id,
            reason: 'owner',
            by: { actorUserId: 'fixture-hand' },
        })
        expect(await guardTenantPersonalTokens(world.port, store.log, harbor)).toMatchObject({ kind: 'noted', beat: 1 })
        // The table dropped and made again: its rows are gone, storage still holds 1. Fail safe, never open.
        await world.db.deleteFrom('personal_token_restore_guard').execute()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        expect(await guardTenantPersonalTokens(world.port, store.log, harbor)).toEqual({
            kind: 'restored',
            beat: 2,
            revoked: 1,
        })
        warn.mockRestore()
        expect(await live(world, token.hash)).toBe(false)
    })

    test('a write never puts storage behind a later counter an overlapping tick wrote', async () => {
        const revokeOne = async (world: World) => {
            const token = await mint(world)
            await revokePersonalToken(world.port, {
                tenantId: harbor,
                userId: 'fixture-hand',
                id: token.id,
                reason: 'owner',
                by: { actorUserId: 'fixture-hand' },
            })
        }
        // A later counter, as the overlapping tick wrote it: two noted steps in a copy of the world.
        const world = await load(base)
        const copy = await load(await world.client.dumpDataDir('none'))
        const later = memoryStore()
        await revokeOne(copy)
        await guardTenantPersonalTokens(copy.port, later.log, harbor)
        await revokeOne(copy)
        await guardTenantPersonalTokens(copy.port, later.log, harbor)
        const written = later.objects.get(restoreGuardObjectKey(harbor))!
        expect(JSON.parse(written)).toMatchObject({ beat: 2 })

        // This tick reads none, notes beat 1, and finds beat 2 there when it reads again before its write.
        const store = memoryStore()
        await revokeOne(world)
        let reads = 0
        const racing = {
            key: store.log.key,
            storage: {
                get: async (key: string) => {
                    if (++reads === 2) store.objects.set(key, written)
                    return store.log.storage.get(key)
                },
                put: (key: string, body: string, type: string) => store.log.storage.put(key, body, type),
            } as unknown as StoragePort,
        }
        expect(await guardTenantPersonalTokens(world.port, racing, harbor)).toMatchObject({ kind: 'noted', beat: 1 })
        expect(JSON.parse(store.objects.get(restoreGuardObjectKey(harbor))!)).toMatchObject({ beat: 2 })
    })

    test('the tick steps every tenant, and one tenant failing stops none of the others', async () => {
        const world = await load(base)
        const store = memoryStore()
        await mint(world)
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const failing = { storage: store.log.storage, key: () => Promise.reject(new Error('no key')) }
        expect(await runPersonalTokenRestoreGuard(world.port, failing)).toEqual({
            tenants: 0,
            restored: 0,
            failed: 2,
            deferred: 0,
        })
        warn.mockRestore()
        expect(await runPersonalTokenRestoreGuard(world.port, store.log)).toEqual({
            tenants: 2,
            restored: 0,
            failed: 0,
            deferred: 0,
        })
        expect([...store.objects.keys()].sort()).toEqual(
            [restoreGuardObjectKey(harbor), restoreGuardObjectKey(lakeside)].sort(),
        )
        // It takes at most two seconds of its window, and never more than half of what is left; the first round of
        // eight starts whatever the clock says. Each step here costs a second of the fake clock; with twelve tenants,
        // the first round alone runs past the slice, and the other four wait, in a new order each tick.
        for (let i = 0; i < 10; i++) {
            await world.db
                .insertInto('tenants')
                .values({ slug: `extra-${i}-${n++}`, name: 'Extra' })
                .execute()
        }
        let now = 0
        const clock = () => now
        const stepping = { ...store.log, key: async () => ((now += 1_000), KEY) }
        expect(
            await runPersonalTokenRestoreGuard(world.port, stepping, { maxItems: 1, deadline: 100_000, clock }),
        ).toMatchObject({ tenants: 8, deferred: 4 })
        now = 0
        expect(
            // Steps that cost nothing all fit in the slice.
            await runPersonalTokenRestoreGuard(world.port, store.log, { maxItems: 1, deadline: 100_000, clock }),
        ).toMatchObject({ tenants: 12, deferred: 0 })
        const firsts = new Set<string>()
        for (const draw of [0, 0.99]) {
            now = 0
            const order: string[] = []
            const watching = {
                ...stepping,
                storage: {
                    ...store.log.storage,
                    get: (key: string) => {
                        order.push(key)
                        return store.log.storage.get(key)
                    },
                    put: store.log.storage.put.bind(store.log.storage),
                } as unknown as StoragePort,
            }
            await runPersonalTokenRestoreGuard(world.port, watching, {
                maxItems: 1,
                deadline: 100_000,
                clock,
                random: () => draw,
            })
            firsts.add(order[0]!)
        }
        expect(firsts.size).toBe(2)
        // Past its deadline, only the first round starts.
        expect(await runPersonalTokenRestoreGuard(world.port, store.log, { maxItems: 1, deadline: 0 })).toEqual({
            tenants: 8,
            restored: 0,
            failed: 0,
            deferred: 4,
        })
    })
})
