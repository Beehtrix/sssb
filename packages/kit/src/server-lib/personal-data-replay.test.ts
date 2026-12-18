import type { PGlite } from '@electric-sql/pglite'
import { personalData } from '@sssb/app-config/personal-data'
import { Kysely, sql } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { getPersonalDataRequest } from '../db/personal-data'
import type { DB } from '../db/schema'
import type { Account, AccountDeletion, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { EmailMessage } from '../ports/email'
import { NotFoundError, PreconditionFailedError } from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import { expectPersonErased } from '../testing/person-erased'
import { makeTestTmpDir } from '../testing/tmp-dir'
import {
    ERASURE_LOG_PREFIX,
    type ErasureLogDeps,
    erasureLogObjectKey,
    hashErasedAddress,
    hashErasedId,
    entrySignedWith,
    readErasureLogEntry,
} from './erasure-log'
import {
    cancelRequest,
    downloadExport,
    ERASURE_STUCK_AFTER_MS,
    findErasedPseudonyms,
    PERSONAL_DATA_SETTLE_MS,
    type PersonalDataDeps,
    requestErasure,
    requestErasureWithoutAccount,
    requestExport,
    runPersonalDataRequest,
} from './personal-data'
import { ERASURE_REPLAY_ACTOR, runErasureReplay, staleEntries } from './personal-data-replay'
import { runPersonalDataTick } from './personal-data-tick'

// The notification fan-out's email channel runs inline, so a test that hands a run notify deps (the export after a
// restore) sees any email it sends; every other test passes `notify: null`, and nobody is notified.
vi.mock('./defer', () => ({ deferAfterResponse: async (_label: string, fn: () => Promise<void>) => fn() }))
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))
// The adapter registry the Simulator's clock reads its ports from (`tickPersonalDataDeps`, `simulatorApi`'s drains),
// pointed by the Simulator's test at a restored world; no other test here reaches it.
const registry = vi.hoisted(() => ({
    db: null as unknown,
    auth: null as unknown,
    storage: null as unknown,
    erasureLog: null as unknown,
    email: null as unknown,
}))
vi.mock('../adapters/index', () => ({
    isSimulated: true,
    isDemoMode: false,
    get db() {
        return registry.db
    },
    get auth() {
        return registry.auth
    },
    get storageInUse() {
        return registry.storage
    },
    get erasureLog() {
        return registry.erasureLog
    },
    get email() {
        return registry.email
    },
    // Asked for nothing: the world holds no schedule and no retry for the clock's other drains to start.
    jobs: {},
    personalDataExportMaxBytes: 1_000_000,
}))

/*
 * THE REPLAY AFTER A BACKUP RESTORE, on pglite (safeinsights/sssb#101, ADR-0016 decision 7; the plan's first level of
 * proof). A world is built and dumped (the backup); a person is erased in it, which writes the erasure log to a store
 * the dump does not hold; the dump is loaded into a second database (the restore), where the person is back; a tick's
 * replay and the normal run then erase them again, under the logged pseudonym, and the scan of every text column of
 * the tenant finds nothing of them.
 */

const KEY = 'k'.repeat(48)
const T0 = new Date('2026-12-01T12:00:00.000Z')
const DAY_MS = 86_400_000
const at = (ms: number) => new Date(T0.getTime() + ms)
const OPERATOR = { userId: 'fixture-steward', credential: { kind: 'session' as const, id: null } }

/** A store in memory: the erasure log's, which no database restore touches. `failPuts` refuses that many writes. */
function memoryStore() {
    const objects = new Map<string, { body: Uint8Array; contentType: string }>()
    const faults = { failPuts: 0 }
    const storage: StoragePort = {
        async put(key, body, contentType) {
            if (faults.failPuts > 0) {
                faults.failPuts -= 1
                throw new Error('store unavailable')
            }
            objects.set(key, { body: typeof body === 'string' ? new TextEncoder().encode(body) : body, contentType })
        },
        async get(key) {
            return objects.get(key) ?? null
        },
        async list(prefix) {
            return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort()
        },
        async delete(keys) {
            for (const key of keys) objects.delete(key)
        },
        // Signs whatever it is asked to: whether a copy may be downloaded is `downloadExport`'s to say.
        getSignedDownloadUrl: async (key: string) => `https://store.example.test/${key}`,
        createUploadTarget: () => Promise.reject(new Error('not used')),
        copy: () => Promise.reject(new Error('not used')),
        head: () => Promise.reject(new Error('not used')),
    } as StoragePort
    return { objects, faults, storage }
}

/** One database: a client, its Kysely handle and the port the service takes. */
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

/** A provider asked by nobody: the replay asks it only where the restored database holds addresses alone. */
const nobody = { findAccount: async () => null }

const opened: World[] = []
// The client is closed too: the dialect's destroy is a no-op (../adapters/fake/pglite-dialect.ts), so a restored world
// left open keeps its whole database in memory until the file ends, and dozens of them took CI's runner past its memory.
afterEach(async () => {
    for (const world of opened.splice(0)) {
        await world.db.destroy()
        await world.client.close()
    }
})

/** A loaded copy of `dump`: the restore. */
async function restore(dump: File | Blob): Promise<World> {
    const client = openPglite(undefined, { loadDataDir: dump })
    // Loaded before anything dumps it again: a dump of a client still loading never resolves.
    await client.waitReady
    const world = worldOf(client)
    opened.push(world)
    return world
}

let base: Blob
let harbor: string
let lakeside: string
let terms: string
const orgs: Record<string, string> = {}

// One migrated world with two tenants, dumped once; every test starts from a copy of it.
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
    for (const slug of ['depot', 'steward']) {
        orgs[slug] = (
            await world.db
                .insertInto('organizations')
                .values({ tenant_id: harbor, slug, name: slug })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
    }
    terms = (
        await world.db
            .insertInto('agreements')
            .values({ tenant_id: harbor, kind: 'tos', title: 'Terms', body_md: 'terms', gating: 'advisory' })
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
    orgs['wharf'] = (
        await world.db
            .insertInto('organizations')
            .values({ tenant_id: lakeside, slug: 'wharf', name: 'wharf' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    base = await world.client.dumpDataDir('none')
    await world.db.destroy()
    await world.client.close()
})

/** The provider: accounts by id and address, which a test may delete (the provider's own erasure). */
function provider() {
    const accounts = new Map<string, Account>()
    return {
        accounts,
        auth: {
            async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
                if (tenantSlug !== 'harbor') return null
                if ('id' in lookup) return accounts.get(lookup.id) ?? null
                const email = lookup.email.toLowerCase()
                return [...accounts.values()].find((account) => account.emails.includes(email)) ?? null
            },
            memberOrgs: async () => [] as string[],
            revokeInvites: async () => 0,
            removeFromOrgs: async () => 0,
            deleteAccount: async (): Promise<AccountDeletion> => 'absent',
            listMembers: async () => [],
        },
    }
}

/** `world`'s database through a Kysely handle that hands every query's SQL to `onQuery` once it has run. */
function watched(world: World, onQuery: (sql: string) => void): DbPort {
    const db = new Kysely<DB>({
        dialect: new PGliteDialect(world.client),
        log: (event) => {
            if (event.level === 'query') onQuery(event.query.sql)
        },
    })
    return { ...world.port, getDb: () => db, withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn) }
}

/**
 * `world`'s database through a Kysely handle whose first `count` writes of a `-replayed` event throw, as a connection
 * lost on that write would: inside its transaction, so whatever else that transaction wrote is rolled back with it.
 */
function failingReplayedEvents(world: World, count: number, verb = 'personal-data.erasure-replayed'): DbPort {
    let left = count
    const db = new Kysely<DB>({ dialect: new PGliteDialect(world.client) }).withPlugin({
        transformQuery(args) {
            const write = args.node.kind === 'InsertQueryNode' ? JSON.stringify(args.node) : ''
            if (left > 0 && write.includes(verb)) {
                left -= 1
                throw new Error('connection reset')
            }
            return args.node
        },
        transformResult: async (args) => args.result,
    })
    return { ...world.port, getDb: () => db, withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn) }
}

/** The person's rows in harbor: an app row, a notice, an acceptance (evidence), an audit row and an inbound mail. */
async function givePersonRows(world: World, id: string, email: string): Promise<void> {
    const depot = orgs['depot']!
    await world.db
        .insertInto('dockets')
        .values({ tenant_id: harbor, org_id: depot, label: 'l', body: 'b', created_by_user_id: id })
        .execute()
    await world.db
        .insertInto('notifications')
        .values({ tenant_id: harbor, org_id: depot, recipient_user_id: id, kind: 'org.invited', payload: {} })
        .execute()
    await world.db
        .insertInto('agreement_acceptances')
        .values({ tenant_id: harbor, agreement_id: terms, agreement_version: 1, user_id: id })
        .execute()
    await world.db
        .insertInto('audit_events')
        .values({
            tenant_id: harbor,
            org_id: depot,
            actor_user_id: id,
            action: 'org.created',
            subject_type: 'Org',
            subject_id: depot,
        } as never)
        .execute()
    await world.db
        .insertInto('inbound_emails')
        .values({
            tenant_id: harbor,
            org_id: depot,
            from_email: email.toUpperCase(),
            to_email: 'desk@example.test',
            subject: 'hello',
            body_text: 'from me',
            status: 'received',
        } as never)
        .execute()
}

function depsOf(world: World, auth: PersonalDataDeps['auth'], log: ErasureLogDeps | null): PersonalDataDeps {
    return {
        db: world.port,
        auth,
        storage: log?.storage ?? null,
        inventory: personalData,
        notify: null,
        erasureLog: log,
    }
}

/** An operator's erasure of `id`, held and then run to `done`; returns the request's id and pseudonym. */
async function eraseFully(deps: PersonalDataDeps, id: string, holdDays: number) {
    const { request } = await requestErasure(
        { ...deps, inventory: { ...personalData, policy: { ...personalData.policy, holdDays } } },
        { tenantId: harbor, orgId: orgs['steward']!, actor: OPERATOR, by: 'operator', subjectUserId: id, now: T0 },
    )
    const end = at(holdDays * DAY_MS)
    expect((await runPersonalDataRequest(deps.db, harbor, request.id, deps, end)).outcome).toBe('settling')
    const settled = await runPersonalDataRequest(
        deps.db,
        harbor,
        request.id,
        deps,
        new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
    )
    return { request, settled }
}

/** One tick's replay, then the runs it made due: the first pass, then the settle pass. */
async function replayAndRun(world: World, deps: PersonalDataDeps, log: ErasureLogDeps, now: Date) {
    const replay = await runErasureReplay(world.port, now, {
        erasureLog: log,
        inventory: personalData,
        auth: deps.auth,
    })
    const due = await world.db
        .selectFrom('personal_data_requests')
        .select('id')
        .where('state', '=', 'running')
        .execute()
    const outcomes: string[] = []
    for (const { id } of due) {
        outcomes.push((await runPersonalDataRequest(world.port, harbor, id, deps, now)).outcome)
        outcomes.push(
            (
                await runPersonalDataRequest(
                    world.port,
                    harbor,
                    id,
                    deps,
                    new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS),
                )
            ).outcome,
        )
    }
    return { replay, outcomes }
}

describe('the erasure log', () => {
    it("is written once the person's rows are erased, never while the erasure may still be cancelled, and holds keyed hashes only", async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-1', { id: 'fixture-gone-1', name: 'Gone', emails: ['gone@example.test'] })
        await givePersonRows(world, 'fixture-gone-1', 'gone@example.test')
        const deps = depsOf(world, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-gone-1',
            now: T0,
        })
        // Not while it is held (it may still be cancelled): an entry for an erasure that never ran would have the replay
        // erase someone who was never erased.
        expect(await store.storage.list(ERASURE_LOG_PREFIX)).toEqual([])
        const end = at(personalData.policy.holdDays * DAY_MS)
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, end)).outcome).toBe('settling')
        // Once the first pass has erased the rows: a restore before the settle pass must find it.
        const written = new Map(store.objects)
        expect([...written.keys()]).toEqual([erasureLogObjectKey(harbor, request.id)])
        const done = await runPersonalDataRequest(
            world.port,
            harbor,
            request.id,
            deps,
            at(personalData.policy.holdDays * DAY_MS + PERSONAL_DATA_SETTLE_MS),
        )
        expect(done.outcome).toBe('done')

        const objectKey = erasureLogObjectKey(harbor, request.id)
        expect(await store.storage.list(ERASURE_LOG_PREFIX)).toEqual([objectKey])
        // The settle pass kept the entry the first pass wrote.
        expect(store.objects.get(objectKey)).toBe(written.get(objectKey))
        const entry = await readErasureLogEntry(store.storage, objectKey)
        expect(entry).toEqual({
            version: 1,
            tenantId: harbor,
            requestId: request.id,
            user: hashErasedId(KEY, harbor, 'fixture-gone-1'),
            emails: [hashErasedAddress(KEY, harbor, 'gone@example.test')],
            pseudonym: request.pseudonym,
            erasedOn: end.toISOString().slice(0, 10),
            mac: expect.stringMatching(/^[0-9a-f]{64}$/),
        })
        expect(entrySignedWith(KEY, entry!)).toBe(true)
        expect(entrySignedWith('z'.repeat(48), entry!)).toBe(false)
        // Nothing guessable: neither the id nor the address, in the clear or under an unkeyed digest.
        const text = new TextDecoder().decode(store.objects.get(objectKey)!.body)
        const { createHash } = await import('node:crypto')
        for (const value of [
            'fixture-gone-1',
            'gone@example.test',
            `id:${harbor}:fixture-gone-1`,
            `email:${harbor}:gone@example.test`,
        ]) {
            expect(text).not.toContain(value)
            expect(text).not.toContain(createHash('sha256').update(value).digest('hex'))
        }
        // Under another key, the same person hashes to something else.
        expect(hashErasedId('z'.repeat(48), harbor, 'fixture-gone-1')).not.toBe(entry!.user)
        // Scoped to the tenant: the same id in another tenant hashes differently.
        expect(hashErasedId(KEY, lakeside, 'fixture-gone-1')).not.toBe(entry!.user)
    })

    it('keeps a request where it is while the entry cannot be written, and goes on once it can', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-2', { id: 'fixture-gone-2', name: 'Gone', emails: ['two@example.test'] })
        await givePersonRows(world, 'fixture-gone-2', 'two@example.test')
        const deps = depsOf(world, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-gone-2',
            now: T0,
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        // The account goes on the first try; the retries find it gone. The -erased event says what the first found.
        const answers: AccountDeletion[] = ['deleted']
        auth.deleteAccount = async () => answers.shift() ?? 'absent'
        store.faults.failPuts = 1
        expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, end)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'log',
        })
        expect(await getPersonalDataRequest(world.port, harbor, request.id)).toMatchObject({
            state: 'running',
            lastError: 'log',
            subjectUserId: 'fixture-gone-2',
        })
        // A key that cannot be read stops it alike.
        const keyless = depsOf(world, auth, { storage: store.storage, key: () => Promise.reject(new Error('no key')) })
        expect((await runPersonalDataRequest(world.port, harbor, request.id, keyless, at(DAY_MS * 30))).outcome).toBe(
            'failed',
        )
        expect(await store.storage.list(ERASURE_LOG_PREFIX)).toEqual([])
        const retry = at(DAY_MS * 31)
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, retry)).outcome).toBe('settling')
        expect(await store.storage.list(ERASURE_LOG_PREFIX)).toEqual([erasureLogObjectKey(harbor, request.id)])
        // The settle pass fails alike on an entry stored under another key, and is never marked done over it.
        const other = { storage: store.storage, key: async () => 'o'.repeat(48) }
        const settle = new Date(retry.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect(
            await runPersonalDataRequest(world.port, harbor, request.id, depsOf(world, auth, other), settle),
        ).toEqual({
            outcome: 'failed',
            state: 'settling',
            code: 'log',
        })
        const erased = await world.db
            .selectFrom('audit_events')
            .select('id')
            .where('action', '=', 'personal-data.erased')
            .execute()
        expect(erased).toEqual([])
        expect(
            (await runPersonalDataRequest(world.port, harbor, request.id, deps, new Date(settle.getTime() + DAY_MS)))
                .outcome,
        ).toBe('done')
        const [done] = await world.db
            .selectFrom('audit_events')
            .select('detail')
            .where('action', '=', 'personal-data.erased')
            .where('subject_id', '=', request.id)
            .execute()
        expect(done?.detail).toEqual({ account: 'deleted' })
    })

    it('records the account deleted when a first pass kept it, failed at the log, and deleted it on the retry', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-2', { id: 'fixture-gone-2', name: 'Gone', emails: ['two@example.test'] })
        await givePersonRows(world, 'fixture-gone-2', 'two@example.test')
        const deps = depsOf(world, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-gone-2',
            now: T0,
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        // Kept on the first try (still in another tenant's team, say); out of it by the retry, and deleted then.
        const answers: AccountDeletion[] = ['kept', 'deleted']
        auth.deleteAccount = async () => answers.shift() ?? 'absent'
        store.faults.failPuts = 1
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, end)).outcome).toBe('failed')
        expect((await getPersonalDataRequest(world.port, harbor, request.id))?.accountOutcome).toBe('kept')
        const retry = at(DAY_MS * 31)
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, retry)).outcome).toBe('settling')
        expect(answers).toEqual([])
        const settle = new Date(retry.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, settle)).outcome).toBe('done')
        const [done] = await world.db
            .selectFrom('audit_events')
            .select('detail')
            .where('action', '=', 'personal-data.erased')
            .where('subject_id', '=', request.id)
            .execute()
        expect(done?.detail).toEqual({ account: 'deleted' })
    })

    it('never states as kept an account a retry may have deleted: kept, then a call whose answer is lost, then absent (R3-C)', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-lost', { id: 'fixture-lost', name: 'Lost', emails: ['lost@example.test'] })
        await givePersonRows(world, 'fixture-lost', 'lost@example.test')
        const deps = depsOf(world, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-lost',
            now: T0,
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        // 1: kept (in another tenant's team, say). 2: out of it by then, deleted, and the answer lost. 3: absent.
        let call = 0
        auth.deleteAccount = async (): Promise<AccountDeletion> => {
            call += 1
            if (call === 1) return 'kept'
            if (call === 2) {
                accounts.delete('fixture-lost')
                throw new Error('socket hang up')
            }
            return accounts.has('fixture-lost') ? 'deleted' : 'absent'
        }
        const outcomeOf = async () => (await getPersonalDataRequest(world.port, harbor, request.id))?.accountOutcome
        store.faults.failPuts = 1
        expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, end)).toMatchObject({ code: 'log' })
        expect(await outcomeOf()).toBe('kept')
        expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, at(DAY_MS * 31))).toMatchObject({
            code: 'step-6.account',
        })
        expect(await outcomeOf()).toBe('unknown')
        const retry = at(DAY_MS * 32)
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, retry)).outcome).toBe('settling')
        expect(await outcomeOf()).toBe('unknown')
        const settle = new Date(retry.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(world.port, harbor, request.id, deps, settle)).outcome).toBe('done')
        const [done] = await world.db
            .selectFrom('audit_events')
            .select('detail')
            .where('action', '=', 'personal-data.erased')
            .where('subject_id', '=', request.id)
            .execute()
        expect(done?.detail).toEqual({ account: 'unknown' })
    })

    it('finds the pseudonym of a disputed acceptance by the address the person gives, in its tenant only', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-3', { id: 'fixture-gone-3', name: 'Gone', emails: ['three@example.test'] })
        await givePersonRows(world, 'fixture-gone-3', 'three@example.test')
        const { request, settled } = await eraseFully(depsOf(world, auth, log), 'fixture-gone-3', 0)
        expect(settled.outcome).toBe('done')
        expect(await findErasedPseudonyms(log, harbor, ' Three@Example.test')).toEqual([request.pseudonym])
        expect(await findErasedPseudonyms(log, harbor, 'someone@example.test')).toEqual([])
        expect(await findErasedPseudonyms(log, lakeside, 'three@example.test')).toEqual([])
        // The acceptance it finds is the person's, kept under that pseudonym.
        const kept = await world.db.selectFrom('agreement_acceptances').select('user_id').execute()
        expect(kept.map((row) => row.user_id)).toEqual([request.pseudonym])
    })
})

describe('the replay after a backup restore', () => {
    it('erases a restored person again, under the logged pseudonym, and the scan finds nothing of them', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-4', { id: 'fixture-gone-4', name: 'Gone', emails: ['four@example.test'] })
        await givePersonRows(original, 'fixture-gone-4', 'four@example.test')
        // The same id in another tenant (a shared provider instance): nothing in harbor's replay may touch it.
        await original.db
            .insertInto('notifications')
            .values({
                tenant_id: lakeside,
                org_id: orgs['wharf']!,
                recipient_user_id: 'fixture-gone-4',
                kind: 'org.invited',
                payload: {},
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')

        const { request, settled } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-4', 0)
        expect(settled.outcome).toBe('done')
        await expectPersonErased(original.db, harbor, { id: 'fixture-gone-4', emails: ['four@example.test'] })
        // The provider deleted the account meanwhile: the replay must not need it.
        accounts.delete('fixture-gone-4')

        const restored = await restore(backup)
        await expect(
            expectPersonErased(restored.db, harbor, { id: 'fixture-gone-4', emails: ['four@example.test'] }),
        ).rejects.toThrow(/holds/)
        expect(await staleEntries(restored.port, log, harbor)).toEqual([request.id])

        const later = at(30 * DAY_MS)
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, later)
        expect(replay).toMatchObject({ reopened: 1, resumed: 0, reconciled: 0, failed: 0 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-gone-4', emails: ['four@example.test'] })
        // Under the same request and the same pseudonym: the operator's lookup still finds the acceptance.
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            state: 'done',
            pseudonym: request.pseudonym,
            requestedBy: ERASURE_REPLAY_ACTOR,
            subjectUserId: null,
        })
        const kept = await restored.db
            .selectFrom('agreement_acceptances')
            .select('user_id')
            .where('tenant_id', '=', harbor)
            .execute()
        expect(kept.map((row) => row.user_id)).toEqual([request.pseudonym])
        // The other tenant's row is untouched.
        const theirs = await restored.db
            .selectFrom('notifications')
            .select('recipient_user_id')
            .where('tenant_id', '=', lakeside)
            .execute()
        expect(theirs.map((row) => row.recipient_user_id)).toEqual(['fixture-gone-4'])
        // Current again: the next tick has nothing to do.
        expect(await staleEntries(restored.port, log, harbor)).toEqual([])
        expect(
            await runErasureReplay(restored.port, later, { erasureLog: log, inventory: personalData, auth: nobody }),
        ).toMatchObject({
            reopened: 0,
            resumed: 0,
            reconciled: 0,
            skipped: 0,
        })
    })

    it('runs a restored request that was still held, and nobody can cancel it any more', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-5', { id: 'fixture-gone-5', name: 'Gone', emails: ['five@example.test'] })
        await givePersonRows(original, 'fixture-gone-5', 'five@example.test')
        const deps = depsOf(original, auth, log)
        const holdDays = personalData.policy.holdDays
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-gone-5',
            now: T0,
        })
        // The backup is taken during the hold.
        const backup = await original.client.dumpDataDir('none')
        const end = at(holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )

        const restored = await restore(backup)
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({ state: 'held' })
        const now = at(holdDays * DAY_MS + DAY_MS)
        const replay = await runErasureReplay(restored.port, now, {
            erasureLog: log,
            inventory: personalData,
            auth: nobody,
        })
        expect(replay).toMatchObject({ resumed: 1, reopened: 0 })
        await expect(
            cancelRequest(depsOf(restored, auth, log), { tenantId: harbor, requestId: request.id, actor: OPERATOR }),
        ).rejects.toBeInstanceOf(PreconditionFailedError)
        const restoredDeps = depsOf(restored, auth, log)
        expect((await runPersonalDataRequest(restored.port, harbor, request.id, restoredDeps, now)).outcome).toBe(
            'settling',
        )
        expect(
            (
                await runPersonalDataRequest(
                    restored.port,
                    harbor,
                    request.id,
                    restoredDeps,
                    new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS),
                )
            ).outcome,
        ).toBe('done')
        await expectPersonErased(restored.db, harbor, { id: 'fixture-gone-5', emails: ['five@example.test'] })
        const replayed = await restored.db
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'personal-data.erasure-replayed')
            .execute()
        expect(replayed).toEqual([{ actor_user_id: 'fixture-steward', detail: { from: 'held', logged: request.id } }])
    })

    // An erasure without an account (safeinsights/sssb#400) restored while held, whose address a member of a team has
    // gone by since: the replay keeps a logged address whoever holds it now, so the run must not take that member for
    // this person and fail at `subject` on every try (nobody can cancel a replayed request).
    it('runs a restored erasure without an account that was still held, though a member goes by its address now', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const members: Record<string, Membership[]> = {}
        const withMembers = { ...auth, listMembers: async (slug: string) => members[slug] ?? [] }
        const address = 'invitee-replay@example.test'
        await original.db
            .insertInto('inbound_emails')
            .values({ tenant_id: harbor, org_id: orgs['depot']!, from_email: address, to_email: 'desk@example.test' })
            .execute()
        await original.db
            .insertInto('notifications')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                recipient_user_id: 'fixture-lead',
                kind: 'org.invited',
                payload: { email: address, role: 'member', orgName: 'depot' },
            })
            .execute()
        const deps = depsOf(original, withMembers, log)
        const holdDays = personalData.policy.holdDays
        const { request } = await requestErasureWithoutAccount(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            emails: [address],
            reason: 'invitee',
            now: T0,
        })
        const standIn = request.subjectUserId!
        expect(standIn).toMatch(/^no-account-/)
        // The backup is taken during the hold.
        const backup = await original.client.dumpDataDir('none')
        const end = at(holdDays * DAY_MS)
        expect((await runPersonalDataRequest(original.port, harbor, request.id, deps, end)).outcome).toBe('settling')
        expect(
            (
                await runPersonalDataRequest(
                    original.port,
                    harbor,
                    request.id,
                    deps,
                    new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
                )
            ).outcome,
        ).toBe('done')

        // The invitee signs up after the erasure, and joins a team by the same address.
        accounts.set('fixture-signed-up', { id: 'fixture-signed-up', name: 'Late', emails: [address] })
        members['depot'] = [{ id: 'fixture-signed-up', name: 'Late', email: address, role: 'member', status: 'active' }]

        const restored = await restore(backup)
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({ state: 'held' })
        const now = at(holdDays * DAY_MS + DAY_MS)
        const replay = await runErasureReplay(restored.port, now, {
            erasureLog: log,
            inventory: personalData,
            auth: withMembers,
        })
        expect(replay).toMatchObject({ resumed: 1, reopened: 0 })
        const restoredDeps = depsOf(restored, withMembers, log)
        expect((await runPersonalDataRequest(restored.port, harbor, request.id, restoredDeps, now)).outcome).toBe(
            'settling',
        )
        expect(
            (
                await runPersonalDataRequest(
                    restored.port,
                    harbor,
                    request.id,
                    restoredDeps,
                    new Date(now.getTime() + PERSONAL_DATA_SETTLE_MS),
                )
            ).outcome,
        ).toBe('done')
        // Every row naming the address in the restored database predates the erasure: it was the erased person's.
        await expectPersonErased(restored.db, harbor, { id: standIn, emails: [address] })
        expect(await restored.db.selectFrom('inbound_emails').select('from_email').execute()).toEqual([
            { from_email: expect.stringMatching(/^erased:/) },
        ])
    })

    // Not a restore: the first pass of an erasure without an account wrote its own entry and then failed. Its retry
    // (`found: 'log'`) still asks whether someone holds the address now, since rows written since are the holder's.
    it('keeps asking on a retry of an erasure without an account that wrote its entry, and erases no new member’s rows', async () => {
        const world = await restore(base)
        const store = memoryStore()
        // The entry is stored, and the write still answers an error: the run fails after its log step.
        let failAfterPut = true
        const storage: StoragePort = {
            ...store.storage,
            async put(key, body, contentType) {
                await store.storage.put(key, body, contentType)
                if (failAfterPut && key.startsWith(ERASURE_LOG_PREFIX)) {
                    failAfterPut = false
                    throw new Error('connection reset after the write')
                }
            },
        }
        const log = { storage, key: async () => KEY }
        const { auth } = provider()
        const members: Record<string, Membership[]> = {}
        const withMembers = { ...auth, listMembers: async (slug: string) => members[slug] ?? [] }
        const address = 'invitee-log@example.test'
        const deps = depsOf(world, withMembers, log)
        const { request } = await requestErasureWithoutAccount(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            emails: [address],
            reason: 'invitee',
            now: T0,
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, end)).toMatchObject({
            outcome: 'failed',
            state: 'running',
        })
        expect([...store.objects.keys()].filter((key) => key.startsWith(ERASURE_LOG_PREFIX))).toHaveLength(1)

        // A member of a team goes by the address now (the provider's lookup does not place them), and mails in.
        members['depot'] = [{ id: 'fixture-joined', name: 'Joined', email: address, role: 'member', status: 'active' }]
        await world.db
            .insertInto('inbound_emails')
            .values({ tenant_id: harbor, org_id: orgs['depot']!, from_email: address, to_email: 'desk@example.test' })
            .execute()
        const retry = new Date((await getPersonalDataRequest(world.port, harbor, request.id))!.nextRunAt!)
        expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, retry)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'subject',
        })
        expect(await world.db.selectFrom('inbound_emails').select('from_email').execute()).toEqual([
            { from_email: address },
        ])
    })

    it('closes an entry whose person the restored database never held, and reads it no more', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        // The backup is from before the person had any rows.
        const backup = await original.client.dumpDataDir('none')
        accounts.set('fixture-gone-6', { id: 'fixture-gone-6', name: 'Gone', emails: ['six@example.test'] })
        await givePersonRows(original, 'fixture-gone-6', 'six@example.test')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-6', 0)

        const restored = await restore(backup)
        const replay = await runErasureReplay(restored.port, at(DAY_MS), {
            erasureLog: log,
            inventory: personalData,
            auth: nobody,
        })
        expect(replay).toMatchObject({ reconciled: 1, reopened: 0 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            state: 'done',
            pseudonym: request.pseudonym,
            subjectUserId: null,
            unlinked: null,
        })
        expect(await staleEntries(restored.port, log, harbor)).toEqual([])
    })

    it('finds a restored person by their directory row alone, and erases it again (safeinsights/sssb#474)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-dir', { id: 'fixture-gone-dir', name: 'Gone', emails: ['dir@example.test'] })
        // The only framework row naming them: what their own session recorded in a team.
        await original.db
            .insertInto('people_directory')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                user_id: 'fixture-gone-dir',
                name: 'Gone',
                email: 'dir@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-dir', 0)
        await expectPersonErased(original.db, harbor, { id: 'fixture-gone-dir', emails: ['dir@example.test'] })

        const restored = await restore(backup)
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(DAY_MS))
        expect(replay).toMatchObject({ reopened: 1, reconciled: 0 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-gone-dir', emails: ['dir@example.test'] })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({ state: 'done' })
    })

    it('finds a restored person by their address in another account’s directory row, and clears it again', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-addr', { id: 'fixture-gone-addr', name: 'Gone', emails: ['addr@example.test'] })
        // The only trace of them: an earlier account's row in a team, holding their address.
        await original.db
            .insertInto('people_directory')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                user_id: 'fixture-earlier-addr',
                name: 'Earlier',
                email: 'ADDR@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        await eraseFully(depsOf(original, auth, log), 'fixture-gone-addr', 0)
        await expectPersonErased(original.db, harbor, { id: 'fixture-gone-addr', emails: ['addr@example.test'] })

        const restored = await restore(backup)
        const { replay } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(DAY_MS))
        expect(replay).toMatchObject({ reopened: 1, reconciled: 0 })
        await expectPersonErased(restored.db, harbor, { id: 'fixture-gone-addr', emails: ['addr@example.test'] })
        const kept = await restored.db
            .selectFrom('people_directory')
            .select(['name', 'email'])
            .where('user_id', '=', 'fixture-earlier-addr')
            .execute()
        expect(kept).toEqual([{ name: 'Earlier', email: null }])
    })

    it('erases by the addresses alone when only they are left and the provider no longer has the account', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-7', { id: 'fixture-gone-7', name: 'Gone', emails: ['seven@example.test'] })
        // The backup holds only a mail from their address.
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'seven@example.test',
                to_email: 'desk@example.test',
                subject: 'hello',
                body_text: 'from me',
                status: 'received',
            } as never)
            .execute()
        const backup = await original.client.dumpDataDir('none')
        await givePersonRows(original, 'fixture-gone-7', 'seven@example.test')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-7', 0)
        accounts.delete('fixture-gone-7')

        const restored = await restore(backup)
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(DAY_MS))
        expect(replay).toMatchObject({ reopened: 1 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-gone-7', emails: ['seven@example.test'] })
        const event = await restored.db
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('action', '=', 'personal-data.erasure-requested')
            .where('subject_id', '=', request.id)
            .execute()
        expect(event).toEqual([
            { actor_user_id: ERASURE_REPLAY_ACTOR, detail: { by: 'replay', matched: true, matchedId: false } },
        ])
    })

    it('acts on nothing an entry does not hash, and on no entry it cannot read', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts } = provider()
        accounts.set('fixture-stays', { id: 'fixture-stays', name: 'Stays', emails: ['stays@example.test'] })
        await givePersonRows(original, 'fixture-stays', 'stays@example.test')
        // An entry under another key, and one that is not an entry at all.
        const other = { storage: store.storage, key: async () => 'o'.repeat(48) }
        const { writeErasureLogEntry } = await import('./erasure-log')
        const forged = '00000000-0000-4000-8000-000000000001'
        await writeErasureLogEntry(other, {
            tenantId: harbor,
            requestId: forged,
            userId: 'fixture-stays',
            emails: ['stays@example.test'],
            pseudonym: 'erased:00000000-0000-4000-8000-000000000002',
            now: T0,
        })
        await store.storage.put(
            erasureLogObjectKey(harbor, '00000000-0000-4000-8000-000000000003'),
            '{"version":1}',
            'application/json',
        )
        const replay = await runErasureReplay(original.port, T0, {
            erasureLog: log,
            inventory: personalData,
            auth: nobody,
        })
        // The entry under another key is never taken for "nothing matched": it fails, and stays stale.
        expect(replay).toMatchObject({ reopened: 0, resumed: 0, reconciled: 0, skipped: 0, failed: 2 })
        expect(await getPersonalDataRequest(original.port, harbor, forged)).toBeNull()
        // The person is untouched: their rows still name them.
        const theirs = await original.db
            .selectFrom('notifications')
            .select('recipient_user_id')
            .where('tenant_id', '=', harbor)
            .execute()
        expect(theirs.map((row) => row.recipient_user_id)).toEqual(['fixture-stays'])
    })

    it('keeps the first entry when a replayed erasure finishes with less of the person, so a second restore still finds them', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const emails = ['eight@example.test', 'eight.second@example.test']
        accounts.set('fixture-gone-8', { id: 'fixture-gone-8', name: 'Gone', emails })
        // The early backup holds only a mail from the first address; the later one holds everything.
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: emails[0]!,
                to_email: 'desk@example.test',
            })
            .execute()
        const early = await original.client.dumpDataDir('none')
        await givePersonRows(original, 'fixture-gone-8', emails[1]!)
        const later = await original.client.dumpDataDir('none')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-8', 0)
        accounts.delete('fixture-gone-8')
        const objectKey = erasureLogObjectKey(harbor, request.id)
        const first = new TextDecoder().decode(store.objects.get(objectKey)!.body)

        const one = await restore(early)
        const { outcomes } = await replayAndRun(one, depsOf(one, auth, log), log, at(DAY_MS))
        expect(outcomes).toEqual(['settling', 'done'])
        expect(new TextDecoder().decode(store.objects.get(objectKey)!.body)).toBe(first)
        expect(await findErasedPseudonyms(log, harbor, emails[1]!)).toEqual([request.pseudonym])

        const two = await restore(later)
        const replayed = await replayAndRun(two, depsOf(two, auth, log), log, at(2 * DAY_MS))
        expect(replayed.outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(two.db, harbor, { id: 'fixture-gone-8', emails })
    })

    it('fails loudly under a key that did not write the entry, and replays it once the key is right', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-9', { id: 'fixture-gone-9', name: 'Gone', emails: ['nine@example.test'] })
        await givePersonRows(original, 'fixture-gone-9', 'nine@example.test')
        const backup = await original.client.dumpDataDir('none')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-9', 0)

        const restored = await restore(backup)
        const wrong = { storage: store.storage, key: async () => 'w'.repeat(48) }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            expect(
                await runErasureReplay(restored.port, at(DAY_MS), {
                    erasureLog: wrong,
                    inventory: personalData,
                    auth: nobody,
                }),
            ).toMatchObject({
                reconciled: 0,
                reopened: 0,
                failed: 1,
            })
            expect(warn.mock.calls.flat().join(' ')).toMatch(/ErasureLogKeyMismatchError/)
        } finally {
            warn.mockRestore()
        }
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toBeNull()
        expect(await staleEntries(restored.port, log, harbor)).toEqual([request.id])
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(2 * DAY_MS))
        expect(replay).toMatchObject({ reopened: 1 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-gone-9', emails: ['nine@example.test'] })
    })

    it('resumes no held request on an entry it did not write, nor on one that names someone else', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-held', { id: 'fixture-held', name: 'Held', emails: ['held@example.test'] })
        await givePersonRows(world, 'fixture-held', 'held@example.test')
        const { request } = await requestErasure(depsOf(world, auth, log), {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-held',
            now: T0,
        })
        const forgedFields = {
            version: 1 as const,
            tenantId: harbor,
            requestId: request.id,
            user: '0'.repeat(64),
            emails: [],
            pseudonym: request.pseudonym!,
            erasedOn: '2026-12-01',
        }
        const put = (entry: object) =>
            store.storage.put(erasureLogObjectKey(harbor, request.id), JSON.stringify(entry), 'application/json')
        const replay = () =>
            runErasureReplay(world.port, T0, { erasureLog: log, inventory: personalData, auth: nobody })
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // Without the key: a MAC that does not verify.
        await put({ ...forgedFields, mac: '1'.repeat(64) })
        expect(await replay()).toMatchObject({ resumed: 0, failed: 1 })
        // With the key, but naming someone else: the request's person hashes to nothing the entry holds.
        const { entryMac } = await import('./erasure-log')
        await put({ ...forgedFields, mac: entryMac(KEY, forgedFields) })
        expect(await replay()).toMatchObject({ resumed: 0, failed: 1 })
        vi.mocked(console.warn).mockRestore()
        expect(await getPersonalDataRequest(world.port, harbor, request.id)).toMatchObject({ state: 'held' })
    })

    it('resumes a restored request with the addresses the entry matched, not only those it held', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-10', { id: 'fixture-gone-10', name: 'Gone', emails: ['ten@example.test'] })
        await givePersonRows(original, 'fixture-gone-10', 'ten@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-gone-10',
            now: T0,
        })
        // A mail from an address the person added during the hold, which the first run found through the provider.
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'ten.new@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        accounts.set('fixture-gone-10', {
            id: 'fixture-gone-10',
            name: 'Gone',
            emails: ['ten@example.test', 'ten.new@example.test'],
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        expect(
            (
                await runPersonalDataRequest(
                    original.port,
                    harbor,
                    request.id,
                    deps,
                    new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
                )
            ).outcome,
        ).toBe('done')
        accounts.delete('fixture-gone-10')

        const restored = await restore(backup)
        const now = at(personalData.policy.holdDays * DAY_MS + DAY_MS)
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, now)
        expect(replay).toMatchObject({ resumed: 1 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, {
            id: 'fixture-gone-10',
            emails: ['ten@example.test', 'ten.new@example.test'],
        })
    })

    it('takes the kept account as the subject where only addresses matched, when it hashes to the logged id', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-kept', { id: 'fixture-kept', name: 'Kept', emails: ['kept@example.test'] })
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'kept@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        await givePersonRows(original, 'fixture-kept', 'kept@example.test')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-kept', 0)
        // The provider keeps the account (`accountErasure: 'keep'`), with its address.

        const restored = await restore(backup)
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(DAY_MS))
        expect(replay).toMatchObject({ reopened: 1 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-kept', emails: ['kept@example.test'] })
        // The kept account's id hashed to the logged one, so the request names it: no `matchedId: false`.
        const event = await restored.db
            .selectFrom('audit_events')
            .select('detail')
            .where('action', '=', 'personal-data.erasure-requested')
            .where('subject_id', '=', request.id)
            .execute()
        expect(event).toEqual([{ detail: { by: 'replay', matched: true } }])
    })

    it('keeps an address the entry matched though someone else holds it now (delete), and erases nothing of theirs', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-left', { id: 'fixture-left', name: 'Left', emails: ['passed@example.test'] })
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'passed@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        await givePersonRows(original, 'fixture-left', 'passed@example.test')
        await eraseFully(depsOf(original, auth, log), 'fixture-left', 0)
        // `accountErasure: 'delete'`: the provider deleted the account, and the address was registered to someone else
        // since.
        accounts.delete('fixture-left')
        accounts.set('fixture-newcomer', { id: 'fixture-newcomer', name: 'New', emails: ['passed@example.test'] })

        const restored = await restore(backup)
        // The newcomer's own row, by their id: no entry hashes it.
        await restored.db
            .insertInto('notifications')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                recipient_user_id: 'fixture-newcomer',
                kind: 'org.invited',
                payload: {},
            })
            .execute()
        const { outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(DAY_MS))
        expect(outcomes).toEqual(['settling', 'done'])
        // Every row naming the address in a restored database predates the erasure: it was the erased person's.
        expect(await restored.db.selectFrom('inbound_emails').select('from_email').execute()).toEqual([
            { from_email: expect.stringMatching(/^erased:/) },
        ])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-left', emails: ['passed@example.test'] })
        const theirs = await restored.db
            .selectFrom('notifications')
            .select('recipient_user_id')
            .where('recipient_user_id', '=', 'fixture-newcomer')
            .execute()
        expect(theirs).toHaveLength(1)
    })

    it('keeps the entry’s addresses on the first pass only: the settle pass drops one someone else holds now (A-2)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-later', { id: 'fixture-later', name: 'Later', emails: ['later@example.test'] })
        await givePersonRows(original, 'fixture-later', 'later@example.test')
        const backup = await original.client.dumpDataDir('none')
        await eraseFully(depsOf(original, auth, log), 'fixture-later', 0)
        accounts.delete('fixture-later')
        accounts.set('fixture-newcomer', { id: 'fixture-newcomer', name: 'New', emails: ['later@example.test'] })

        const restored = await restore(backup)
        const deps = depsOf(restored, auth, log)
        await runErasureReplay(restored.port, at(DAY_MS), { erasureLog: log, inventory: personalData, auth })
        const [reopened] = await restored.db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('state', '=', 'running')
            .execute()
        expect((await runPersonalDataRequest(restored.port, harbor, reopened!.id, deps, at(DAY_MS))).outcome).toBe(
            'settling',
        )
        // The first pass kept the address: every row naming it in the restored database was the erased person's.
        expect(await restored.db.selectFrom('inbound_emails').select('from_email').execute()).toEqual([
            { from_email: expect.stringMatching(/^erased:/) },
        ])
        // Written after the restore, by the address's new holder, before the settle pass.
        await restored.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'later@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const settle = new Date(at(DAY_MS).getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(restored.port, harbor, reopened!.id, deps, settle)).outcome).toBe('done')
        const mail = await restored.db.selectFrom('inbound_emails').select('from_email').execute()
        expect(mail.map((row) => row.from_email).sort()).toEqual([
            expect.stringMatching(/^erased:/),
            'later@example.test',
        ])
    })

    it('keeps the entry’s addresses on the first pass of the open erasure the replay converged on (A-2)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-again', { id: 'fixture-again', name: 'Again', emails: ['again@example.test'] })
        await givePersonRows(original, 'fixture-again', 'again@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-again',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(personalData.policy.holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )
        // The provider kept the account (`keep`); the person moved to another address, and someone else took theirs.
        accounts.set('fixture-again', { id: 'fixture-again', name: 'Again', emails: ['moved@example.test'] })
        accounts.set('fixture-newcomer', { id: 'fixture-newcomer', name: 'New', emails: ['again@example.test'] })

        const restored = await restore(backup)
        const restoredDeps = depsOf(restored, auth, log)
        await cancelRequest(restoredDeps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        const { request: again } = await requestErasure(restoredDeps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-again',
            now: end,
        })
        const now = new Date(end.getTime() + DAY_MS)
        expect(
            await runErasureReplay(restored.port, now, { erasureLog: log, inventory: personalData, auth }),
        ).toMatchObject({
            resumed: 1,
            failed: 0,
        })
        expect((await runPersonalDataRequest(restored.port, harbor, again.id, restoredDeps, now)).outcome).toBe(
            'settling',
        )
        expect((await getPersonalDataRequest(restored.port, harbor, again.id))?.subjectEmails).toEqual([
            'again@example.test',
            'moved@example.test',
        ])
        expect(await restored.db.selectFrom('inbound_emails').select('from_email').execute()).toEqual([
            { from_email: expect.stringMatching(/^erased:/) },
        ])
    })

    it("does not fail the tick when one tenant's log cannot be listed", async () => {
        const world = await restore(base)
        const store = memoryStore()
        const failing: StoragePort = {
            ...store.storage,
            list: async (prefix) => {
                if (prefix.includes(harbor)) throw new Error('store unavailable')
                return store.storage.list(prefix)
            },
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const result = await runErasureReplay(world.port, T0, {
                erasureLog: { storage: failing, key: async () => KEY },
                inventory: personalData,
                auth: nobody,
            })
            expect(result).toMatchObject({ failed: 1, stoppedBy: null })
        } finally {
            warn.mockRestore()
        }
    })

    it('resumes the open erasure of a person whose restored request was cancelled and who asked again since', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-again', { id: 'fixture-again', name: 'Again', emails: ['again@example.test'] })
        await givePersonRows(original, 'fixture-again', 'again@example.test')
        const deps = depsOf(original, auth, log)
        const holdDays = personalData.policy.holdDays
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-again',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )

        // On the restored database, before any tick: the held request is cancelled, and a new one opened.
        const restored = await restore(backup)
        const restoredDeps = depsOf(restored, auth, log)
        await cancelRequest(restoredDeps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        const { request: again } = await requestErasure(restoredDeps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-again',
            now: end,
        })
        const now = new Date(end.getTime() + DAY_MS)
        expect(
            await runErasureReplay(restored.port, now, { erasureLog: log, inventory: personalData, auth }),
        ).toMatchObject({
            resumed: 1,
            failed: 0,
        })
        expect(await getPersonalDataRequest(restored.port, harbor, again.id)).toMatchObject({ state: 'running' })
    })

    it('converges when two ticks reopen the same entry at once', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-twice', { id: 'fixture-twice', name: 'Twice', emails: ['twice@example.test'] })
        await givePersonRows(original, 'fixture-twice', 'twice@example.test')
        const backup = await original.client.dumpDataDir('none')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-twice', 0)

        const restored = await restore(backup)
        const deps = { erasureLog: log, inventory: personalData, auth }
        const [a, b] = await Promise.all([
            runErasureReplay(restored.port, at(DAY_MS), deps),
            runErasureReplay(restored.port, at(DAY_MS), deps),
        ])
        expect(a.failed + b.failed).toBe(0)
        expect(a.reopened + b.reopened).toBe(1)
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({ state: 'running' })
    })

    it("leaves the provider alone on a replayed run: the person's present teams, invitations and account are not the erased one's", async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-back', { id: 'fixture-back', name: 'Back', emails: ['back@example.test'] })
        await givePersonRows(original, 'fixture-back', 'back@example.test')
        const backup = await original.client.dumpDataDir('none')
        await eraseFully(depsOf(original, auth, log), 'fixture-back', 0)

        // Kept by the provider, the person is invited again and rejoins under the same id.
        const calls: string[] = []
        const watched = {
            ...auth,
            removeFromOrgs: async (_t: string, userId: string) => (calls.push(`remove ${userId}`), 0),
            revokeInvites: async (email: string) => (calls.push(`revoke ${email}`), 0),
            deleteAccount: async (_t: string, userId: string) => (calls.push(`delete ${userId}`), 'kept' as const),
        }
        const restored = await restore(backup)
        const { outcomes } = await replayAndRun(restored, depsOf(restored, watched, log), log, at(DAY_MS))
        expect(outcomes).toEqual(['settling', 'done'])
        expect(calls).toEqual([])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-back', emails: ['back@example.test'] })
    })

    it('closes the restored request of a person erased since by another, rather than failing on every tick', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-later', { id: 'fixture-later', name: 'Later', emails: ['later@example.test'] })
        await givePersonRows(original, 'fixture-later', 'later@example.test')
        const deps = depsOf(original, auth, log)
        const holdDays = personalData.policy.holdDays
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-later',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )

        // On the restored database: the held request is cancelled, and the person erased by a new one, without a tick
        // of the replay in between (a log kept elsewhere, say).
        const restored = await restore(backup)
        const restoredDeps = depsOf(restored, auth, null)
        await cancelRequest(restoredDeps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        const { request: again } = await eraseFully(restoredDeps, 'fixture-later', 0)
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            state: 'cancelled',
            subjectUserId: null,
        })
        const now = new Date(end.getTime() + DAY_MS)
        expect(
            await runErasureReplay(restored.port, now, { erasureLog: log, inventory: personalData, auth }),
        ).toMatchObject({
            reconciled: 1,
            failed: 0,
        })
        expect(await staleEntries(restored.port, log, harbor)).toEqual([])
        expect(again.id).not.toBe(request.id)
    })

    it("fails the operator's lookup on an entry its key did not write, rather than answering nobody", async () => {
        const world = await restore(base)
        const store = memoryStore()
        const { accounts, auth } = provider()
        accounts.set('fixture-looked', { id: 'fixture-looked', name: 'Looked', emails: ['looked@example.test'] })
        await givePersonRows(world, 'fixture-looked', 'looked@example.test')
        await eraseFully(depsOf(world, auth, { storage: store.storage, key: async () => KEY }), 'fixture-looked', 0)
        const changed = { storage: store.storage, key: async () => 'n'.repeat(48) }
        await expect(findErasedPseudonyms(changed, harbor, 'looked@example.test')).rejects.toThrow(
            /not written with this key/,
        )
    })

    it('reads the person columns in pages, an array column included, and finds every value', async () => {
        const world = await restore(base)
        for (const n of [1, 2, 3]) await givePersonRows(world, `fixture-paged-${n}`, `Paged${n}@example.test`)
        await world.db
            .insertInto('personal_data_requests')
            .values(
                [1, 2, 3].map((n) => ({
                    tenant_id: harbor,
                    kind: 'export',
                    state: 'requested',
                    subject_user_id: `fixture-paged-${n}`,
                    subject_emails: [`paged${n}@example.test`, `paged${n}.other@example.test`],
                    requested_by: `fixture-paged-${n}`,
                })),
            )
            .execute()
        const { personCandidates, FRAMEWORK_PERSON_COLUMNS } = await import('../db/personal-data-replay')
        const whole = await personCandidates(world.port, harbor, FRAMEWORK_PERSON_COLUMNS)
        const paged = await personCandidates(world.port, harbor, FRAMEWORK_PERSON_COLUMNS, 1)
        expect([...paged.ids].sort()).toEqual([...whole.ids].sort())
        expect([...paged.emails].sort()).toEqual([...whole.emails].sort())
        expect([...paged.emails]).toEqual(expect.arrayContaining(['paged3@example.test', 'paged3.other@example.test']))
        expect([...paged.ids]).toEqual(expect.arrayContaining(['fixture-paged-1', 'fixture-paged-3']))
    })

    it('reads each person column once, for the ids and the addresses it may hold alike (safeinsights/sssb#101, C-H2)', async () => {
        const world = await restore(base)
        await givePersonRows(world, 'fixture-scanned', 'scanned@example.test')
        await world.db
            .insertInto('audit_events')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                actor_user_id: 'fixture-steward',
                action: 'org.invited',
                subject_type: 'Invitation',
                subject_id: 'Scanned.Invitee@example.test',
            } as never)
            .execute()
        const reads: string[] = []
        const port = watched(world, (sql) => reads.push(sql))
        const { personCandidates, FRAMEWORK_PERSON_COLUMNS } = await import('../db/personal-data-replay')
        const found = await personCandidates(port, harbor, FRAMEWORK_PERSON_COLUMNS)
        const audit = reads.filter((sql) => sql.includes('from "audit_events"'))
        expect(audit.filter((sql) => sql.includes('"actor_user_id"'))).toHaveLength(1)
        expect(audit.filter((sql) => sql.includes('"subject_id"'))).toHaveLength(1)
        // Both kinds still found in the one read.
        expect([...found.ids]).toEqual(expect.arrayContaining(['fixture-scanned', 'fixture-steward']))
        expect([...found.emails]).toEqual(expect.arrayContaining(['scanned.invitee@example.test']))
    })

    it('stops its scan of a tenant at the deadline, replays nothing on what it read, and is not clean (C-H2)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-scan-cut', { id: 'fixture-scan-cut', name: 'Cut', emails: ['cut@example.test'] })
        await givePersonRows(original, 'fixture-scan-cut', 'cut@example.test')
        const backup = await original.client.dumpDataDir('none')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-scan-cut', 0)

        const restored = await restore(backup)
        // The wall clock as the replay reads it: the deadline passes once the scan's first read has run.
        let clock = 0
        const port = watched(restored, (sql) => {
            if (sql.includes('from "notifications"')) clock = 10
        })
        const verdicts = new Map<string, { clean: boolean; told: boolean }>()
        const result = await runErasureReplay(
            port,
            at(DAY_MS),
            { erasureLog: log, inventory: personalData, auth },
            { maxItems: Number.POSITIVE_INFINITY, deadline: 5, clock: () => clock },
            verdicts,
        )
        expect(result).toMatchObject({ reopened: 0, resumed: 0, reconciled: 0, failed: 0, stoppedBy: 'time' })
        expect(result.deferred).toBeGreaterThanOrEqual(1)
        // Never "nothing matched" on a part of the tenant's values: the entry stays stale, no request is opened.
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toBeNull()
        expect(await staleEntries(restored.port, log, harbor)).toEqual([request.id])
        expect(verdicts.get(harbor)).toBeUndefined()
        // With time, it replays.
        expect(
            await runErasureReplay(restored.port, at(DAY_MS), { erasureLog: log, inventory: personalData, auth }),
        ).toMatchObject({ reopened: 1 })
    })

    it('goes on to the next address when the provider cannot say whose one is', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const emails = ['a-shared@example.test', 'own@example.test']
        accounts.set('fixture-two', { id: 'fixture-two', name: 'Two', emails })
        for (const email of emails) {
            await original.db
                .insertInto('inbound_emails')
                .values({ tenant_id: harbor, org_id: orgs['depot']!, from_email: email, to_email: 'desk@example.test' })
                .execute()
        }
        const backup = await original.client.dumpDataDir('none')
        await givePersonRows(original, 'fixture-two', emails[1]!)
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-two', 0)
        const ambiguous = {
            ...auth,
            findAccount: async (tenantSlug: string, lookup: { id: string } | { email: string }) => {
                if ('email' in lookup && lookup.email === 'a-shared@example.test')
                    throw new Error('two accounts hold it')
                return auth.findAccount(tenantSlug, lookup)
            },
        }
        const restored = await restore(backup)
        const replay = await runErasureReplay(restored.port, at(DAY_MS), {
            erasureLog: log,
            inventory: personalData,
            auth: ambiguous,
        })
        expect(replay).toMatchObject({ reopened: 1, failed: 0 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            subjectUserId: 'fixture-two',
        })
    })

    it('steps aside, untouched, when the drain reaches a restored request before the replay; once resumed, leaves the provider alone', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-first', { id: 'fixture-first', name: 'First', emails: ['first@example.test'] })
        await givePersonRows(original, 'fixture-first', 'first@example.test')
        const deps = depsOf(original, auth, log)
        const holdDays = personalData.policy.holdDays
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-first',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )

        const calls: string[] = []
        const watched = {
            ...auth,
            removeFromOrgs: async (_t: string, userId: string) => (calls.push(`remove ${userId}`), 0),
            revokeInvites: async (email: string) => (calls.push(`revoke ${email}`), 0),
            deleteAccount: async (_t: string, userId: string) => (calls.push(`delete ${userId}`), 'kept' as const),
        }
        const restored = await restore(backup)
        const restoredDeps = depsOf(restored, watched, log)
        const eventsOf = async () => (await restored.db.selectFrom('audit_events').select('id').execute()).length
        const events = await eventsOf()
        // The drain's run, before any replay: the restored hold is long over. It steps aside, untouched, for the replay,
        // as often as it is reached before the replay is.
        const now = new Date(end.getTime() + DAY_MS)
        for (const when of [now, new Date(now.getTime() + 60_000)]) {
            expect(await runPersonalDataRequest(restored.port, harbor, request.id, restoredDeps, when)).toEqual({
                outcome: 'skipped',
                state: 'held',
                reason: 'erase.replay',
            })
            expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
                state: 'held',
                attempts: 0,
                lastError: 'erase.replay',
                nextRunAt: when.toISOString(),
                // The wait's start, kept by a later run that leaves it to the replay (#379).
                replayWaitingSince: now.toISOString(),
                subjectEmails: ['first@example.test'],
                accountOutcome: null,
            })
        }
        expect(await eventsOf()).toBe(events)
        // Still waiting a day later: the operators are told, once, by the `-stuck` event's mark (#379).
        const stuckEvents = () =>
            restored.db
                .selectFrom('audit_events')
                .select('detail')
                .where('action', '=', 'personal-data.erasure-stuck')
                .where('subject_id', '=', request.id)
                .execute()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        for (const after of [ERASURE_STUCK_AFTER_MS - 1, ERASURE_STUCK_AFTER_MS, ERASURE_STUCK_AFTER_MS + 60_000]) {
            const when = new Date(now.getTime() + after)
            expect((await runPersonalDataRequest(restored.port, harbor, request.id, restoredDeps, when)).outcome).toBe(
                'skipped',
            )
            expect(await stuckEvents(), `after ${after} ms`).toEqual(
                after < ERASURE_STUCK_AFTER_MS
                    ? []
                    : [{ detail: expect.objectContaining({ code: 'erase.replay', attempts: 0 }) }],
            )
        }
        // A warning on each run that finds it stuck, the one that reported it and the one after.
        const stuckWarnings = warn.mock.calls
            .map(([line]) => String(line))
            .filter((line) => line.includes(request.id) && line.includes('It is still retried'))
        expect(stuckWarnings).toHaveLength(2)
        expect(stuckWarnings[1]).toContain('it was reported on an earlier run')
        // A run with no time left to report still warns: a log line needs none.
        const late = { ...restoredDeps, eraseDeadline: Date.now() - 1 }
        await runPersonalDataRequest(
            restored.port,
            harbor,
            request.id,
            late,
            new Date(now.getTime() + ERASURE_STUCK_AFTER_MS + 120_000),
        )
        expect(
            warn.mock.calls.some(
                ([line]) => String(line).includes(request.id) && String(line).includes('no time left in this tick'),
            ),
        ).toBe(true)
        expect(await restored.db.selectFrom('inbound_emails').select('from_email').execute()).toEqual([
            { from_email: 'FIRST@EXAMPLE.TEST' },
        ])
        const { replay, outcomes } = await replayAndRun(
            restored,
            restoredDeps,
            log,
            new Date(now.getTime() + ERASURE_STUCK_AFTER_MS + 2 * 60_000),
        )
        expect(replay).toMatchObject({ resumed: 1, failed: 0 })
        expect(outcomes).toEqual(['settling', 'done'])
        expect(calls).toEqual([])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-first', emails: ['first@example.test'] })
    })

    /** A request the backup holds in its hold, erased since (`delete`), its address registered by someone else. */
    const heldThenRestored = async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-first', { id: 'fixture-first', name: 'First', emails: ['first@example.test'] })
        await givePersonRows(original, 'fixture-first', 'first@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-first',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(personalData.policy.holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )
        accounts.delete('fixture-first')
        accounts.set('fixture-newcomer', { id: 'fixture-newcomer', name: 'New', emails: ['first@example.test'] })
        const restored = await restore(backup)
        return { restored, log, auth, request, now: new Date(end.getTime() + DAY_MS) }
    }
    const mailOf = async (world: World) =>
        (await world.db.selectFrom('inbound_emails').select('from_email').execute()).map((row) => row.from_email)
    const replayedOf = async (world: World, id: string) =>
        (
            await world.db
                .selectFrom('audit_events')
                .select('detail')
                .where('action', '=', 'personal-data.erasure-replayed')
                .where('subject_id', '=', id)
                .execute()
        ).map((row) => row.detail)

    it('waits in the tick’s drain for the replay to resume a restored held request, which then erases an address only its entry holds (R3-A)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-later', { id: 'fixture-later', name: 'Later', emails: ['later@example.test'] })
        await givePersonRows(original, 'fixture-later', 'later@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-later',
            now: T0,
        })
        // Mail from an address the person has verified only since the request opened: the backup holds the mail, and
        // the request holds only the first address.
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'later.new@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        accounts.set('fixture-later', {
            id: 'fixture-later',
            name: 'Later',
            emails: ['later@example.test', 'later.new@example.test'],
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        expect((await runPersonalDataRequest(original.port, harbor, request.id, deps, end)).outcome).toBe('settling')
        const settled = new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(original.port, harbor, request.id, deps, settled)).outcome).toBe('done')
        // `delete`: the provider no longer has the account, nor knows either address.
        accounts.delete('fixture-later')

        const restored = await restore(backup)
        const restoredDeps = depsOf(restored, auth, log)
        const now = new Date(end.getTime() + DAY_MS)
        // The drain reaches the restored hold first: it steps aside, and the replay in the same tick resumes it.
        const first = await runPersonalDataTick(restored.port, now, restoredDeps)
        expect(first.erasures).toMatchObject({ ran: 0, failed: 0, deferred: 1 })
        expect(first.erasureReplay).toMatchObject({ resumed: 1, failed: 0 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            state: 'running',
            subjectEmails: ['later.new@example.test', 'later@example.test'],
        })
        expect(await replayedOf(restored, request.id)).toEqual([{ from: 'held', logged: request.id }])
        const next = new Date(now.getTime() + 60_000)
        expect((await runPersonalDataTick(restored.port, next, restoredDeps)).erasures).toMatchObject({
            ran: 1,
            failed: 0,
            deferred: 0,
        })
        const settle = new Date(next.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataTick(restored.port, settle, restoredDeps)).erasures).toMatchObject({
            ran: 1,
            failed: 0,
        })
        expect((await getPersonalDataRequest(restored.port, harbor, request.id))?.state).toBe('done')
        // The second address's mail is erased with the first's.
        expect(await mailOf(restored)).toEqual([expect.stringMatching(/^erased:/), expect.stringMatching(/^erased:/)])
        await expectPersonErased(restored.db, harbor, {
            id: 'fixture-later',
            emails: ['later@example.test', 'later.new@example.test'],
        })
    })

    it('leaves a restored held request held when its -replayed event cannot be written, and resumes it with the event on a later tick (RA2)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-held', { id: 'fixture-held', name: 'Held', emails: ['held@example.test'] })
        await givePersonRows(original, 'fixture-held', 'held@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-held',
            now: T0,
        })
        // Mail from an address the person verified after the request opened: the backup holds it, the request does not.
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'held.new@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        accounts.set('fixture-held', {
            id: 'fixture-held',
            name: 'Held',
            emails: ['held@example.test', 'held.new@example.test'],
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        expect((await runPersonalDataRequest(original.port, harbor, request.id, deps, end)).outcome).toBe('settling')
        const settled = new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(original.port, harbor, request.id, deps, settled)).outcome).toBe('done')
        // `delete`, and the second address registered since by someone else: only the entry says it was the person's.
        accounts.delete('fixture-held')
        accounts.set('fixture-other', { id: 'fixture-other', name: 'Other', emails: ['held.new@example.test'] })

        const restored = await restore(backup)
        // The replay's first `-replayed` write is lost: the move to `running` goes with it.
        const port = failingReplayedEvents(restored, 1)
        const restoredDeps = { ...depsOf(restored, auth, log), db: port }
        const now = new Date(end.getTime() + DAY_MS)
        const first = await runPersonalDataTick(port, now, restoredDeps)
        expect(first.erasureReplay).toMatchObject({ resumed: 0, failed: 1 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            state: 'held',
            subjectEmails: ['held@example.test'],
        })
        expect(await replayedOf(restored, request.id)).toEqual([])
        // The next tick's replay resumes it, with its event, and the run keeps the entry's address for the rows.
        let when = new Date(now.getTime() + 60_000)
        expect((await runPersonalDataTick(port, when, restoredDeps)).erasureReplay).toMatchObject({
            resumed: 1,
            failed: 0,
        })
        expect(await replayedOf(restored, request.id)).toEqual([{ from: 'held', logged: request.id }])
        when = new Date(when.getTime() + 60_000)
        expect((await runPersonalDataTick(port, when, restoredDeps)).erasures).toMatchObject({ ran: 1, failed: 0 })
        when = new Date(when.getTime() + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataTick(port, when, restoredDeps)).erasures).toMatchObject({ ran: 1, failed: 0 })
        expect((await getPersonalDataRequest(restored.port, harbor, request.id))?.state).toBe('done')
        expect(await mailOf(restored)).toEqual([expect.stringMatching(/^erased:/), expect.stringMatching(/^erased:/)])
        await expectPersonErased(restored.db, harbor, {
            id: 'fixture-held',
            emails: ['held@example.test', 'held.new@example.test'],
        })
    })

    it('keeps treating a restored held request as a replay on the retry of a first run that failed once the replay resumed it', async () => {
        const { restored, log, auth, request, now } = await heldThenRestored()
        // The app's erase hook fails once, before step 5.
        let fail = true
        const deps = {
            ...depsOf(restored, auth, log),
            inventory: {
                ...personalData,
                erase: async () => {
                    if (fail) {
                        fail = false
                        throw new Error('hook unavailable')
                    }
                    return 'done' as const
                },
            },
        }
        expect((await runPersonalDataRequest(restored.port, harbor, request.id, deps, now)).outcome).toBe('skipped')
        await runErasureReplay(restored.port, now, { erasureLog: log, inventory: personalData, auth })
        expect(await runPersonalDataRequest(restored.port, harbor, request.id, deps, now)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-4.hook',
        })
        const retry = new Date(now.getTime() + DAY_MS)
        expect((await runPersonalDataRequest(restored.port, harbor, request.id, deps, retry)).outcome).toBe('settling')
        // The entry's address is kept for the rows though the newcomer holds it now, as on any replay.
        expect((await getPersonalDataRequest(restored.port, harbor, request.id))?.subjectEmails).toEqual([
            'first@example.test',
        ])
        expect(await mailOf(restored)).toEqual([expect.stringMatching(/^erased:/)])
        expect(await replayedOf(restored, request.id)).toEqual([{ from: 'held', logged: request.id }])
    })

    it('asks the provider on every retry of a first pass whose own entry was written: it keeps no address on the entry', async () => {
        const world = await restore(base)
        const store = memoryStore()
        // The entry's write reaches the store and its answer is lost: the run fails at `log`, the entry stored.
        let lose = 1
        const put = store.storage.put.bind(store.storage)
        store.storage.put = async (key, body, contentType) => {
            await put(key, body, contentType)
            if (lose > 0) {
                lose -= 1
                throw new Error('timeout')
            }
        }
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-twice', { id: 'fixture-twice', name: 'Twice', emails: ['twice@example.test'] })
        await givePersonRows(world, 'fixture-twice', 'twice@example.test')
        // `delete`: the account goes at step 6.
        auth.deleteAccount = async () => (accounts.delete('fixture-twice'), 'deleted')
        const deps = depsOf(world, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-twice',
            now: T0,
        })
        const end = at(personalData.policy.holdDays * DAY_MS)
        expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, end)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'log',
        })
        expect(await store.storage.list(ERASURE_LOG_PREFIX)).toEqual([erasureLogObjectKey(harbor, request.id)])
        // Someone else registers the address since, and writes from it.
        accounts.set('fixture-newcomer', { id: 'fixture-newcomer', name: 'New', emails: ['twice@example.test'] })
        await world.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'twice@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        // The first retry finds the entry, marks itself, and fails in the address lookup.
        let fail = true
        const asked: string[] = []
        const flaky = {
            ...auth,
            findAccount: async (tenantSlug: string, lookup: { id: string } | { email: string }) => {
                if ('email' in lookup) {
                    asked.push(lookup.email)
                    if (fail) {
                        fail = false
                        throw new Error('provider 503')
                    }
                }
                return auth.findAccount(tenantSlug, lookup)
            },
        }
        const flakyDeps = depsOf(world, flaky, log)
        expect(await runPersonalDataRequest(world.port, harbor, request.id, flakyDeps, at(DAY_MS * 30))).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'subject',
        })
        // The second retry asks the provider again: the address is the newcomer's, and so is the mail from it.
        expect((await runPersonalDataRequest(world.port, harbor, request.id, flakyDeps, at(DAY_MS * 31))).outcome).toBe(
            'settling',
        )
        expect(asked).toEqual(['twice@example.test', 'twice@example.test'])
        expect((await getPersonalDataRequest(world.port, harbor, request.id))?.subjectEmails).toEqual([])
        expect((await mailOf(world)).sort()).toEqual([expect.stringMatching(/^erased:/), 'twice@example.test'])
        expect(await replayedOf(world, request.id)).toEqual([{ from: 'running', logged: request.id, found: 'log' }])
    })

    it('revokes no invitation of an address the entry kept for the open erasure the replay converged on, when someone else holds it', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-again', { id: 'fixture-again', name: 'Again', emails: ['again@example.test'] })
        await givePersonRows(original, 'fixture-again', 'again@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-again',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(personalData.policy.holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )
        // The provider kept the account (`keep`); the person moved to another address, and someone else took theirs.
        accounts.set('fixture-again', { id: 'fixture-again', name: 'Again', emails: ['moved@example.test'] })
        accounts.set('fixture-newcomer', { id: 'fixture-newcomer', name: 'New', emails: ['again@example.test'] })

        const restored = await restore(backup)
        const calls: string[] = []
        const watchedAuth = {
            ...auth,
            revokeInvites: async (email: string, orgSlugs: readonly string[]) => (
                calls.push(`${email} in ${orgSlugs.join(',')}`),
                0
            ),
        }
        const restoredDeps = depsOf(restored, watchedAuth, log)
        await cancelRequest(restoredDeps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        const { request: again } = await requestErasure(restoredDeps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-again',
            now: end,
        })
        const now = new Date(end.getTime() + DAY_MS)
        await runErasureReplay(restored.port, now, { erasureLog: log, inventory: personalData, auth: watchedAuth })
        expect((await runPersonalDataRequest(restored.port, harbor, again.id, restoredDeps, now)).outcome).toBe(
            'settling',
        )
        // The kept address's rows are erased (the entry's), and the newcomer's invitations to it are theirs.
        expect((await getPersonalDataRequest(restored.port, harbor, again.id))?.subjectEmails).toEqual([
            'again@example.test',
            'moved@example.test',
        ])
        expect(calls.sort()).toEqual(['moved@example.test in depot', 'moved@example.test in steward'])
    })

    it('keeps for the rows alone an address the entry kept whose lookup throws, on the open erasure the replay converged on', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-murky', { id: 'fixture-murky', name: 'Murky', emails: ['murky@example.test'] })
        await givePersonRows(original, 'fixture-murky', 'murky@example.test')
        const deps = depsOf(original, auth, log)
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-murky',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(personalData.policy.holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )
        // The provider kept the account (`keep`) and the person moved to another address; whose the old one is now, the
        // provider cannot say (several accounts hold it, or it is down for that lookup).
        accounts.set('fixture-murky', { id: 'fixture-murky', name: 'Murky', emails: ['moved@example.test'] })
        const restored = await restore(backup)
        const calls: string[] = []
        const murkyAuth = {
            ...auth,
            findAccount: async (tenantSlug: string, lookup: { id: string } | { email: string }) => {
                if ('email' in lookup && lookup.email === 'murky@example.test') throw new Error('several accounts')
                return auth.findAccount(tenantSlug, lookup)
            },
            revokeInvites: async (email: string, orgSlugs: readonly string[]) => (
                calls.push(`${email} in ${orgSlugs.join(',')}`),
                0
            ),
        }
        const restoredDeps = depsOf(restored, murkyAuth, log)
        await cancelRequest(restoredDeps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        const { request: again } = await requestErasure(restoredDeps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-murky',
            now: end,
        })
        const now = new Date(end.getTime() + DAY_MS)
        await runErasureReplay(restored.port, now, { erasureLog: log, inventory: personalData, auth: murkyAuth })
        expect((await runPersonalDataRequest(restored.port, harbor, again.id, restoredDeps, now)).outcome).toBe(
            'settling',
        )
        // The entry's address is erased from the rows, and no invitation to it is revoked.
        expect((await getPersonalDataRequest(restored.port, harbor, again.id))?.subjectEmails).toEqual([
            'moved@example.test',
            'murky@example.test',
        ])
        expect(await mailOf(restored)).toEqual([expect.stringMatching(/^erased:/)])
        expect(calls.sort()).toEqual(['moved@example.test in depot', 'moved@example.test in steward'])
    })

    it('keeps the entry stale when the provider cannot be asked, rather than settling for the stand-in', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-flaky', { id: 'fixture-flaky', name: 'Flaky', emails: ['flaky@example.test'] })
        await original.db
            .insertInto('inbound_emails')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                from_email: 'flaky@example.test',
                to_email: 'desk@example.test',
            })
            .execute()
        const backup = await original.client.dumpDataDir('none')
        await givePersonRows(original, 'fixture-flaky', 'flaky@example.test')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-flaky', 0)

        const restored = await restore(backup)
        const down = { ...auth, findAccount: () => Promise.reject(new Error('provider 503')) }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            expect(
                await runErasureReplay(restored.port, at(DAY_MS), {
                    erasureLog: log,
                    inventory: personalData,
                    auth: down,
                }),
            ).toMatchObject({ reopened: 0, failed: 1 })
        } finally {
            warn.mockRestore()
        }
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toBeNull()
        const { outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, at(2 * DAY_MS))
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-flaky', emails: ['flaky@example.test'] })
    })

    it('revives a cancelled restored request for an address only its entry names, after another erasure', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-moved', { id: 'fixture-moved', name: 'Moved', emails: ['old@example.test'] })
        await givePersonRows(original, 'fixture-moved', 'old@example.test')
        const deps = depsOf(original, auth, log)
        const holdDays = personalData.policy.holdDays
        const { request } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-moved',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        const end = at(holdDays * DAY_MS)
        await runPersonalDataRequest(original.port, harbor, request.id, deps, end)
        await runPersonalDataRequest(
            original.port,
            harbor,
            request.id,
            deps,
            new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
        )

        // On the restored database: the held request is cancelled, the person has changed their address since, and
        // another erasure (which knows only the new one) runs, with no replay in between.
        const restored = await restore(backup)
        accounts.set('fixture-moved', { id: 'fixture-moved', name: 'Moved', emails: ['new@example.test'] })
        const restoredDeps = depsOf(restored, auth, null)
        await cancelRequest(restoredDeps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        await eraseFully(restoredDeps, 'fixture-moved', 0)
        const left = await restored.db.selectFrom('inbound_emails').select('from_email').execute()
        expect(left.map((row) => row.from_email)).toEqual(['OLD@EXAMPLE.TEST'])

        const now = new Date(end.getTime() + DAY_MS)
        // A replay whose `-replayed` write is lost revives nothing: the request stays cancelled, for the next one.
        const lost = await runErasureReplay(failingReplayedEvents(restored, 1), now, {
            erasureLog: log,
            inventory: personalData,
            auth,
        })
        expect(lost).toMatchObject({ resumed: 0, failed: 1 })
        expect((await getPersonalDataRequest(restored.port, harbor, request.id))?.state).toBe('cancelled')
        const { replay, outcomes } = await replayAndRun(restored, depsOf(restored, auth, log), log, now)
        expect(replay).toMatchObject({ resumed: 1, failed: 0 })
        expect(outcomes).toEqual(['settling', 'done'])
        await expectPersonErased(restored.db, harbor, { id: 'fixture-moved', emails: ['old@example.test'] })
        expect(await staleEntries(restored.port, log, harbor)).toEqual([])
    })
})

describe('an export after a backup restore (safeinsights/sssb#388)', () => {
    it.each(['requested', 'running'] as const)(
        'builds no copy for a person erased since the backup, whose export the backup holds %s, in the tick the replay reopens their erasure',
        async (held) => {
            const original = await restore(base)
            const store = memoryStore()
            const log = { storage: store.storage, key: async () => KEY }
            const { accounts, auth } = provider()
            const person = `fixture-exported-${held}`
            const email = `${held}@example.test`
            accounts.set(person, { id: person, name: 'Gone', emails: [email] })
            await givePersonRows(original, person, email)
            const { request: asked } = await requestExport(depsOf(original, auth, log), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            })
            expect(asked.state).toBe('requested')
            if (held === 'running') {
                // A run the server's limit cut off after its move to `running`: due again at its claim's backoff.
                await original.db
                    .updateTable('personal_data_requests')
                    .set({ state: 'running', next_run_at: T0 })
                    .where('id', '=', asked.id)
                    .execute()
            }
            const backup = await original.client.dumpDataDir('none')

            // Erased after the backup: the erasure's step 2 ends the export, and the log keeps their entry.
            const { request: erasure, settled } = await eraseFully(depsOf(original, auth, log), person, 0)
            expect(settled.outcome).toBe('done')
            expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])

            // The restore brings the export back as it was, and no erase request. The provider kept the account
            // (`accountErasure: 'keep'`), so nothing but an open erasure would stop the build.
            const restored = await restore(backup)
            expect(await getPersonalDataRequest(restored.port, harbor, asked.id)).toMatchObject({ state: held })
            expect(
                await restored.db
                    .selectFrom('personal_data_requests')
                    .select('id')
                    .where('kind', '=', 'erase')
                    .execute(),
            ).toEqual([])
            expect(accounts.has(person)).toBe(true)

            // One tick's personal-data work, as `runScheduledTick` runs it, with a notifier that records.
            const sent: EmailMessage[] = []
            const deps: PersonalDataDeps = {
                ...depsOf(restored, auth, log),
                notify: {
                    db: restored.port,
                    email: {
                        send: async (message: EmailMessage) => {
                            sent.push(message)
                        },
                    },
                    sms: async () => undefined,
                },
                publicOrigin: () => 'https://app.example.test',
            }
            const later = at(DAY_MS)
            const tick = await runPersonalDataTick(restored.port, later, deps)
            expect(tick.erasureReplay).toMatchObject({ reopened: 1, failed: 0 })
            expect(tick.exports).toMatchObject({ ran: 1, failed: 0 })

            // No copy stored, nobody told, nothing to download.
            expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
            expect(
                await restored.db
                    .selectFrom('notifications')
                    .select('recipient_user_id')
                    .where('kind', '=', 'personal-data.export-ready')
                    .execute(),
            ).toEqual([])
            expect(sent).toEqual([])
            await expect(
                downloadExport(deps, { tenantId: harbor, requestId: asked.id, actor: { userId: person }, now: later }),
            ).rejects.toBeInstanceOf(NotFoundError)
            // Cancelled by the run's own check for an open erasure, before anything was read.
            expect(await getPersonalDataRequest(restored.port, harbor, asked.id)).toMatchObject({ state: 'cancelled' })
            const cancelled = await restored.db
                .selectFrom('audit_events')
                .select('detail')
                .where('subject_id', '=', asked.id)
                .where('action', '=', 'personal-data.export-cancelled')
                .execute()
            expect(cancelled).toEqual([{ detail: { reason: 'erasure' } }])
            // The replay reopened the erasure under its logged id and pseudonym, for the next tick's erasure half.
            expect(await getPersonalDataRequest(restored.port, harbor, erasure.id)).toMatchObject({
                kind: 'erase',
                state: 'running',
                pseudonym: erasure.pseudonym,
                subjectUserId: person,
            })
        },
    )
})

describe("the Simulator's clock after a backup restore runs the tick's order: no copy for a tenant the replay has not covered (safeinsights/sssb#388)", () => {
    // The Simulator keeps its clock under the data directory: a scratch one, so nothing is written into the repo.
    const dataDir = makeTestTmpDir('app-simulator-restore-export-')
    // The Simulator's host and everything it imports load once, here, not inside the first test's own timeout.
    beforeAll(async () => {
        process.env['APP_DATA_DIR'] = dataDir
        await import('./simulator-api')
    }, 120_000)
    afterEach(() => {
        vi.useRealTimers()
        registry.db = registry.auth = registry.storage = registry.erasureLog = registry.email = null
    })
    afterAll(() => {
        delete process.env['APP_DATA_DIR']
    })

    /** POSTs `path` to the Simulator's host, as its pages do. */
    async function simulator(path: string, json: unknown): Promise<Response> {
        const { simulatorApi } = await import('./simulator-api')
        const request = new Request(`http://localhost:3000/api/simulator/${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(json),
        })
        return simulatorApi(request, { params: Promise.resolve({ path: path.split('/') }) })
    }

    it.each([
        ['the clock moved a day', 'clock', { action: 'advance', deltaMs: DAY_MS }, T0],
        ['run-due a day later', 'schedules/run-due', {}, at(DAY_MS)],
    ] as const)(
        'builds no copy for a person erased since the backup, whose export the backup holds requested: %s',
        async (_name, path, body, realNow) => {
            const original = await restore(base)
            const store = memoryStore()
            const log = { storage: store.storage, key: async () => KEY }
            const { accounts, auth } = provider()
            const person = 'fixture-exported-simulator'
            const email = 'simulator@example.test'
            accounts.set(person, { id: person, name: 'Gone', emails: [email] })
            await givePersonRows(original, person, email)
            const { request: asked } = await requestExport(depsOf(original, auth, log), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            })
            const backup = await original.client.dumpDataDir('none')
            const { request: erasure, settled } = await eraseFully(depsOf(original, auth, log), person, 0)
            expect(settled.outcome).toBe('done')

            // The restore brings the export back `requested`, and no erase request: only the log says the person is
            // erased, and nothing but the replay's reopened erasure stops the build.
            const restored = await restore(backup)
            expect(await getPersonalDataRequest(restored.port, harbor, asked.id)).toMatchObject({
                state: 'requested',
            })
            expect(
                await restored.db
                    .selectFrom('personal_data_requests')
                    .select('id')
                    .where('kind', '=', 'erase')
                    .execute(),
            ).toEqual([])

            // The registry the Simulator's clock reads its ports from: the restored world, the log's store as the
            // app's storage, and a mailbox that records.
            const sent: EmailMessage[] = []
            registry.db = restored.port
            registry.auth = auth
            registry.storage = store.storage
            registry.erasureLog = log
            registry.email = {
                send: async (message: EmailMessage) => {
                    sent.push(message)
                },
            }
            vi.useFakeTimers({ toFake: ['Date'], now: realNow })

            const response = await simulator(path, body)
            expect(response.status).toBe(200)
            expect(await response.json()).toMatchObject({
                ok: true,
                erasureReplay: { reopened: 1, failed: 0 },
                personalDataExports: { ran: 1, failed: 0 },
            })

            // No copy stored, nobody told.
            expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
            expect(
                await restored.db
                    .selectFrom('notifications')
                    .select('recipient_user_id')
                    .where('kind', '=', 'personal-data.export-ready')
                    .execute(),
            ).toEqual([])
            expect(sent).toEqual([])
            await expect(
                downloadExport(depsOf(restored, auth, log), {
                    tenantId: harbor,
                    requestId: asked.id,
                    actor: { userId: person },
                    now: at(DAY_MS),
                }),
            ).rejects.toBeInstanceOf(NotFoundError)
            // Cancelled by the run's check for an open erasure, which the replay reopened before the export half ran.
            expect(await getPersonalDataRequest(restored.port, harbor, asked.id)).toMatchObject({ state: 'cancelled' })
            expect(
                await restored.db
                    .selectFrom('audit_events')
                    .select('detail')
                    .where('subject_id', '=', asked.id)
                    .where('action', '=', 'personal-data.export-cancelled')
                    .execute(),
            ).toEqual([{ detail: { reason: 'erasure' } }])
            expect(await getPersonalDataRequest(restored.port, harbor, erasure.id)).toMatchObject({
                kind: 'erase',
                state: 'running',
                pseudonym: erasure.pseudonym,
                subjectUserId: person,
            })
        },
    )
})

describe("an export's run replays its tenant's erasure log before it makes a copy (safeinsights/sssb#388)", () => {
    /** A provider of `provider()` that also knows one person of lakeside, who has no erasure in the log. */
    function withLakesidePerson(auth: ReturnType<typeof provider>['auth'], id: string): PersonalDataDeps['auth'] {
        const account: Account = { id, name: 'Lakeside', emails: [`${id}@example.test`] }
        return {
            ...auth,
            async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
                if (tenantSlug === 'lakeside') return 'id' in lookup && lookup.id === id ? account : null
                return auth.findAccount(tenantSlug, lookup)
            },
        }
    }

    /**
     * Harbor's people, each with an export `requested` in the backup and erased (to `done`, logged) after it; then the
     * restore, where each export is back and no erasure is; and, in the restored database, an export asked for by a
     * lakeside person whose tenant's log holds nothing.
     */
    async function restoredWithExports(people: string[]) {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth: harborAuth } = provider()
        const auth = withLakesidePerson(harborAuth, 'fixture-lakeside')
        const asked: Record<string, string> = {}
        for (const person of people) {
            const email = `${person}@example.test`
            accounts.set(person, { id: person, name: 'Gone', emails: [email] })
            await givePersonRows(original, person, email)
            const { request } = await requestExport(depsOf(original, auth, log), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            })
            asked[person] = request.id
        }
        const backup = await original.client.dumpDataDir('none')
        for (const person of people) {
            expect((await eraseFully(depsOf(original, auth, log), person, 0)).settled.outcome).toBe('done')
        }
        const restored = await restore(backup)
        const deps = depsOf(restored, auth, log)
        const { request: other } = await requestExport(deps, {
            tenantId: lakeside,
            orgId: orgs['wharf']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-lakeside',
            now: T0,
        })
        return { restored, store, deps, asked, other: other.id }
    }

    /** Harbor's exports are not made: no copy, still `requested`, never claimed (no attempt spent), still due. */
    async function expectNoneBuilt(
        world: World,
        store: ReturnType<typeof memoryStore>,
        deps: PersonalDataDeps,
        asked: Record<string, string>,
    ) {
        expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
        for (const [person, id] of Object.entries(asked)) {
            expect(await getPersonalDataRequest(world.port, harbor, id), person).toMatchObject({
                state: 'requested',
                attempts: 0,
                nextRunAt: T0.toISOString(),
            })
            await expect(
                downloadExport(deps, { tenantId: harbor, requestId: id, actor: { userId: person }, now: at(DAY_MS) }),
            ).rejects.toBeInstanceOf(NotFoundError)
        }
    }

    /**
     * Harbor's exports met the erasure their own run's replay reopened: each cancelled (`erasure`) before anything was
     * read, no copy, nothing to download, and the person's erasure `running`, for the next tick's erasure half.
     */
    async function expectCancelledForErasure(
        world: World,
        store: ReturnType<typeof memoryStore>,
        deps: PersonalDataDeps,
        asked: Record<string, string>,
    ) {
        expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
        for (const [person, id] of Object.entries(asked)) {
            expect(await getPersonalDataRequest(world.port, harbor, id), person).toMatchObject({ state: 'cancelled' })
            const cancelled = await world.db
                .selectFrom('audit_events')
                .select('detail')
                .where('subject_id', '=', id)
                .where('action', '=', 'personal-data.export-cancelled')
                .execute()
            expect(cancelled, person).toEqual([{ detail: { reason: 'erasure' } }])
            const erasure = await world.db
                .selectFrom('personal_data_requests')
                .select('state')
                .where('kind', '=', 'erase')
                .where('subject_user_id', '=', person)
                .execute()
            expect(erasure, person).toEqual([{ state: 'running' }])
            await expect(
                downloadExport(deps, { tenantId: harbor, requestId: id, actor: { userId: person }, now: at(DAY_MS) }),
            ).rejects.toBeInstanceOf(NotFoundError)
        }
    }

    it("makes no copy for a person whose entry the tick's replay left (its item bound, A1): the export's run replays it and cancels; a tenant with no log entries builds", async () => {
        const { restored, store, deps, asked, other } = await restoredWithExports([
            'fixture-bound-1',
            'fixture-bound-2',
        ])
        const tick = await runPersonalDataTick(restored.port, at(DAY_MS), deps, {
            replay: { maxItems: 1, deadline: 20_000, clock: () => 0 },
        })
        expect(tick.erasureReplay).toMatchObject({ reopened: 1, failed: 0, stoppedBy: 'items' })
        // Both, in the same tick: the entry the bound left was replayed by its export's own run.
        await expectCancelledForErasure(restored, store, deps, asked)
        expect(await getPersonalDataRequest(restored.port, lakeside, other)).toMatchObject({ state: 'done' })
        expect(await store.storage.list(`personal-data/${lakeside}/`)).toHaveLength(1)
    })

    it("makes no copy when the tick's replay never started (its window closed, A2): each export's run replays its tenant first", async () => {
        const { restored, store, deps, asked, other } = await restoredWithExports(['fixture-gap'])
        // The erasure half ran until 20.5 s: past the replay's window (20 s), inside the exports' (21 s).
        const clock = () => 20_500
        const tick = await runPersonalDataTick(restored.port, at(DAY_MS), deps, {
            erasures: { maxItems: 100, deadline: 18_000, clock },
            replay: { maxItems: 100, deadline: 20_000, clock },
            exports: { maxItems: 100, deadline: 21_000, clock },
        })
        expect(tick.erasureReplay).toMatchObject({ reopened: 0, stoppedBy: 'time' })
        await expectCancelledForErasure(restored, store, deps, asked)
        // Lakeside's log holds nothing: its export is made in the same tick.
        expect(await getPersonalDataRequest(restored.port, lakeside, other)).toMatchObject({ state: 'done' })
    })

    it("makes nothing in a tenant whose log cannot be listed (A3), says so naming the tenant, and makes the others' in the same tick", async () => {
        const { restored, store, deps, asked, other } = await restoredWithExports(['fixture-blip'])
        const list = store.storage.list.bind(store.storage)
        let failing = true
        store.storage.list = async (prefix: string) => {
            if (failing && prefix.startsWith(`${ERASURE_LOG_PREFIX}${harbor}/`)) throw new Error('store unavailable')
            return list(prefix)
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        let warnings: string[]
        try {
            const tick = await runPersonalDataTick(restored.port, at(DAY_MS), deps)
            expect(tick.erasureReplay).toMatchObject({ reopened: 0, failed: 1 })
            warnings = warn.mock.calls.map((call) => String(call[0]))
        } finally {
            warn.mockRestore()
        }
        await expectNoneBuilt(restored, store, deps, asked)
        expect(await getPersonalDataRequest(restored.port, lakeside, other)).toMatchObject({ state: 'done' })
        const withheld = warnings.filter((line) => line.includes('no export') && line.includes(harbor))
        expect(withheld).toHaveLength(1)
        expect(warnings.filter((line) => line.includes('no export') && line.includes(lakeside))).toEqual([])
        expect(warnings.join('\n')).not.toContain('fixture-blip')

        // Once the store answers, the export's run replays harbor's log, and meets the reopened erasure.
        failing = false
        await runPersonalDataTick(restored.port, at(DAY_MS + 60_000), deps)
        await expectCancelledForErasure(restored, store, deps, asked)
    })

    it('makes no copy of an export asked for again between the listing and its run, while its tenant cannot be replayed', async () => {
        const { restored, store, deps, asked } = await restoredWithExports(['fixture-rearmed'])
        const id = asked['fixture-rearmed']!
        // Blocked (too large, say) and due to be cancelled: the export half lists it in every tenant.
        await restored.db
            .updateTable('personal_data_requests')
            .set({ state: 'blocked', last_error: 'export.too-large', next_run_at: T0 })
            .where('id', '=', id)
            .execute()
        // Harbor's log cannot be listed this tick.
        const list = store.storage.list.bind(store.storage)
        store.storage.list = async (prefix: string) => {
            if (prefix.startsWith(`${ERASURE_LOG_PREFIX}${harbor}/`)) throw new Error('store unavailable')
            return list(prefix)
        }
        // Just after the export half lists it, the person asks for it again: `requested`, due now.
        let armed = true
        const port: DbPort = {
            ...restored.port,
            withTenant: async (tenantId, fn) => {
                const result = await restored.port.withTenant(tenantId, fn)
                if (armed && Array.isArray(result) && result.some((row) => (row as { id?: string })?.id === id)) {
                    armed = false
                    await requestExport(deps, {
                        tenantId: harbor,
                        orgId: orgs['depot']!,
                        actor: { userId: 'fixture-rearmed', credential: { kind: 'session', id: null } },
                        by: 'self',
                        subjectUserId: 'fixture-rearmed',
                        now: at(DAY_MS),
                    })
                }
                return result
            },
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            await runPersonalDataTick(port, at(DAY_MS), deps)
        } finally {
            warn.mockRestore()
        }
        expect(armed, 'the export half listed it').toBe(false)
        expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
        expect(await getPersonalDataRequest(restored.port, harbor, id)).toMatchObject({
            state: 'requested',
            attempts: 0,
        })
    })

    it('makes no copy when a run is called directly after a restore, with no tick since (a route after its response)', async () => {
        const { restored, store, deps, asked } = await restoredWithExports(['fixture-direct'])
        const id = asked['fixture-direct']!
        expect(await runPersonalDataRequest(restored.port, harbor, id, deps, at(DAY_MS))).toEqual({
            outcome: 'cancelled',
            reason: 'erasure',
        })
        await expectCancelledForErasure(restored, store, deps, asked)
    })

    it.each(['items', 'time'] as const)(
        "releases an export, due and no attempt spent, when its run's replay of the tenant is cut short by its %s bound; a later run makes it",
        async (bound) => {
            const world = await restore(base)
            const store = memoryStore()
            const { accounts, auth } = provider()
            let wall = Date.parse('2026-12-01T12:00:00.000Z')
            const log: ErasureLogDeps = {
                storage: {
                    ...store.storage,
                    // Each read of a log entry takes 2 s of the wall clock, under the time bound (`Date.now`, spied
                    // below): the replay reads them eight at a time, checking its deadline before each batch.
                    get: async (key: string) => {
                        if (bound === 'time' && key.startsWith(ERASURE_LOG_PREFIX)) wall += 2_000
                        return store.storage.get(key)
                    },
                } as StoragePort,
                key: async () => KEY,
            }
            const person = 'fixture-bounded'
            accounts.set(person, { id: person, name: 'Kept', emails: ['bounded@example.test'] })
            const deps = depsOf(world, auth, log)
            const { request } = await requestExport(deps, {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            })
            // Stale entries naming nobody the tenant holds (each is reopened and closed): more than one run replays
            // (20), or more than its 3 s let it read (a first batch of eight takes 16 s, so the ninth is never read).
            const { writeErasureLogEntry } = await import('./erasure-log')
            const entries = bound === 'items' ? 21 : 9
            for (let i = 0; i < entries; i++) {
                await writeErasureLogEntry(log, {
                    tenantId: harbor,
                    requestId: crypto.randomUUID(),
                    userId: `fixture-gone-${i}`,
                    emails: [],
                    pseudonym: `erased:${crypto.randomUUID()}`,
                    now: T0,
                })
            }
            const now = vi.spyOn(Date, 'now').mockImplementation(() => wall)
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            let warnings: string[]
            try {
                expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, at(DAY_MS))).toEqual({
                    outcome: 'skipped',
                    state: 'requested',
                    reason: 'export.replay',
                })
                warnings = warn.mock.calls.map((call) => String(call[0]))
            } finally {
                warn.mockRestore()
                now.mockRestore()
            }
            expect(await getPersonalDataRequest(world.port, harbor, request.id)).toMatchObject({
                state: 'requested',
                attempts: 0,
                nextRunAt: T0.toISOString(),
                lastError: 'export.replay',
            })
            expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
            expect(warnings.filter((line) => line.includes('no export') && line.includes(harbor))).toHaveLength(1)
            expect(warnings.join('\n')).not.toContain(person)
            // The item bound left one entry; the time bound, all of them, the eight it read kept for the next run.
            expect(await staleEntries(world.port, log, harbor)).toHaveLength(bound === 'items' ? 1 : entries)
            if (bound === 'time') {
                expect(
                    await world.db.selectFrom('personal_data_replay_targets').select('request_id').execute(),
                ).toHaveLength(8)
            }

            // The next run replays what was left, and makes the copy.
            expect(await runPersonalDataRequest(world.port, harbor, request.id, deps, at(DAY_MS))).toEqual({
                outcome: 'done',
            })
            expect(await store.storage.list(`personal-data/${harbor}/`)).toHaveLength(1)
        },
    )
})

describe('a done export whose person a later timeline erased (safeinsights/sssb#388, case B)', () => {
    it('is refused for download and its copy deleted in the tick whose replay reopens the erasure', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const person = 'fixture-twice'
        accounts.set(person, { id: person, name: 'Gone', emails: ['twice@example.test'] })
        await givePersonRows(original, person, 'twice@example.test')
        const before = await original.client.dumpDataDir('none')
        const { request: asked } = await requestExport(depsOf(original, auth, log), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: person,
            now: T0,
        })
        await runPersonalDataTick(original.port, T0, depsOf(original, auth, log))
        expect(await getPersonalDataRequest(original.port, harbor, asked.id)).toMatchObject({ state: 'done' })
        const after = await original.client.dumpDataDir('none')
        const [copy] = await store.storage.list(`personal-data/${harbor}/`)
        expect(copy).toBeDefined()

        // Restored too far back (the export's row is lost), and the person erased there: the erasure never saw the
        // export, so its copy stays in the bucket.
        const first = await restore(before)
        expect((await eraseFully(depsOf(first, auth, log), person, 0)).settled.outcome).toBe('done')
        expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([copy])

        // Restored again, to the newer backup: the done export is back, its copy still stored.
        const second = await restore(after)
        const deps = depsOf(second, auth, log)
        const later = at(DAY_MS)
        const tick = await runPersonalDataTick(second.port, later, deps)
        expect(tick.erasureReplay).toMatchObject({ reopened: 1, failed: 0 })

        // In that tick: refused, expired, and the copy deleted.
        await expect(
            downloadExport(deps, { tenantId: harbor, requestId: asked.id, actor: { userId: person }, now: later }),
        ).rejects.toBeInstanceOf(NotFoundError)
        expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
        expect(await getPersonalDataRequest(second.port, harbor, asked.id)).toMatchObject({ state: 'expired' })
        const ended = await second.db
            .selectFrom('audit_events')
            .select('action')
            .where('subject_id', '=', asked.id)
            .where('action', '=', 'personal-data.export-expired')
            .execute()
        expect(ended).toHaveLength(1)
    })
})

describe("an export's run leaves its build the time its replay took, and a tick replays a tenant's log once (safeinsights/sssb#388)", () => {
    const HOUR = 3_600_000

    /** An object in harbor's log that is not an entry: stale for good, so harbor is never clean while it is there. */
    const strayKey = (i: number) =>
        `${ERASURE_LOG_PREFIX}${harbor}/11111111-1111-4111-8111-${String(i).padStart(12, '0')}.json`

    /** A store whose log listings are counted by tenant. */
    function countedStore() {
        const store = memoryStore()
        const lists = new Map<string, number>()
        const list = store.storage.list.bind(store.storage)
        store.storage.list = async (prefix: string) => {
            if (prefix.startsWith(ERASURE_LOG_PREFIX)) {
                const tenantId = prefix.slice(ERASURE_LOG_PREFIX.length).split('/')[0]!
                lists.set(tenantId, (lists.get(tenantId) ?? 0) + 1)
            }
            return list(prefix)
        }
        return { store, lists }
    }

    /** `count` people of harbor, each with an export asked for at T0 (nothing of anyone in the log). */
    async function exportsOf(world: World, count: number, log: ErasureLogDeps) {
        const { accounts, auth } = provider()
        const deps = depsOf(world, auth, log)
        const ids: string[] = []
        for (let i = 0; i < count; i++) {
            const person = `fixture-many-${i}`
            accounts.set(person, { id: person, name: 'Here', emails: [`many${i}@example.test`] })
            const { request } = await requestExport(deps, {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            })
            ids.push(request.id)
        }
        return { deps, ids }
    }

    /** Released by its run (or passed over in a tick): due as it was, no attempt spent, the reason on the row. */
    async function expectWaiting(world: World, id: string) {
        expect(await getPersonalDataRequest(world.port, harbor, id)).toMatchObject({
            state: 'requested',
            attempts: 0,
            lastError: 'export.replay',
            nextRunAt: T0.toISOString(),
        })
    }

    const released = { outcome: 'skipped', state: 'requested', reason: 'export.replay' }
    const noExport = (warn: { mock: { calls: unknown[][] } }) =>
        warn.mock.calls
            .map((call) => String(call[0]))
            .filter((line) => line.includes('no export') && line.includes(harbor))

    it.each([
        {
            name: 'a run with no deadline (a route after its response), listing in 10.5 s',
            listMs: 10_500,
            toDeadline: null,
        },
        { name: "a tick's run 6 s before its deadline, listing in 5.5 s", listMs: 5_500, toDeadline: 6_000 },
    ])(
        "releases a healthy tenant's export, no attempt spent, while its log lists past the replay's time ($name); it builds once the listing is fast",
        async ({ listMs, toDeadline }) => {
            const world = await restore(base)
            const store = memoryStore()
            const timing = { listMs, skew: 0 }
            const list = store.storage.list.bind(store.storage)
            store.storage.list = async (prefix: string) => {
                if (prefix.startsWith(ERASURE_LOG_PREFIX)) timing.skew += timing.listMs
                return list(prefix)
            }
            const log = { storage: store.storage, key: async () => KEY }
            const { deps, ids } = await exportsOf(world, 1, log)
            const id = ids[0]!
            const real = Date.now.bind(Date)
            const now = vi.spyOn(Date, 'now').mockImplementation(() => real() + timing.skew)
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            const runAt = (ms: number) =>
                runPersonalDataRequest(
                    world.port,
                    harbor,
                    id,
                    { ...deps, ...(toDeadline !== null && { exportDeadline: Date.now() + toDeadline }) },
                    at(ms),
                )
            try {
                // More runs than an export has attempts: none is spent, so it is never blocked for the listing.
                for (let i = 1; i <= 7; i++) expect(await runAt(i * HOUR)).toEqual(released)
                await expectWaiting(world, id)
                expect(await store.storage.list(`personal-data/${harbor}/`)).toEqual([])
                timing.listMs = 0
                expect(await runAt(8 * HOUR)).toEqual({ outcome: 'done' })
            } finally {
                now.mockRestore()
                warn.mockRestore()
            }
            expect(await getPersonalDataRequest(world.port, harbor, id)).toMatchObject({
                state: 'done',
                attempts: 1,
                lastError: null,
            })
        },
    )

    /**
     * A bystander's export asked for before the backup; after it, someone else of harbor erased (and logged); then the
     * restore. The replay's reopening of the erased person's request (after the entry's scan of the tenant, which the
     * deadline may stop: safeinsights/sssb#101 C-H2) takes `timing.reopenMs` of the wall clock (`Date.now`, spied by the
     * caller).
     */
    async function bystander() {
        const original = await restore(base)
        const store = memoryStore()
        const timing = { reopenMs: 0, skew: 0 }
        const log: ErasureLogDeps = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        for (const person of ['fixture-erased', 'fixture-bystander']) {
            accounts.set(person, { id: person, name: 'P', emails: [`${person}@example.test`] })
            await givePersonRows(original, person, `${person}@example.test`)
        }
        const { request } = await requestExport(depsOf(original, auth, log), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-bystander',
            now: T0,
        })
        const backup = await original.client.dumpDataDir('none')
        expect((await eraseFully(depsOf(original, auth, log), 'fixture-erased', 0)).settled.outcome).toBe('done')
        const loaded = await restore(backup)
        const port = watched(loaded, (sql) => {
            if (sql.startsWith('insert into "personal_data_requests"')) timing.skew += timing.reopenMs
        })
        const restored = { ...loaded, port }
        const real = Date.now.bind(Date)
        const now = vi.spyOn(Date, 'now').mockImplementation(() => real() + timing.skew)
        return { restored, store, timing, deps: depsOf(restored, auth, log), id: request.id, now }
    }

    it("releases a bystander's export whose clean replay of someone else left it under a second of the tick: never export.timeout; the next run makes it", async () => {
        const { restored, store, timing, deps, id, now } = await bystander()
        try {
            // The scan done well within the replay's 3 s; the reopening then leaves the build under a second.
            timing.reopenMs = 4_500
            expect(
                await runPersonalDataRequest(
                    restored.port,
                    harbor,
                    id,
                    { ...deps, exportDeadline: Date.now() + 5_000 },
                    at(DAY_MS),
                ),
            ).toEqual(released)
            await expectWaiting(restored, id)
            // The replay itself was done: the erased person's erasure is open again.
            const erasure = await restored.db
                .selectFrom('personal_data_requests')
                .select('state')
                .where('kind', '=', 'erase')
                .where('subject_user_id', '=', 'fixture-erased')
                .execute()
            expect(erasure).toEqual([{ state: 'running' }])
            timing.reopenMs = 0
            expect(
                await runPersonalDataRequest(
                    restored.port,
                    harbor,
                    id,
                    { ...deps, exportDeadline: Date.now() + 5_000 },
                    at(DAY_MS + HOUR),
                ),
            ).toEqual({ outcome: 'done' })
        } finally {
            now.mockRestore()
        }
        expect(await store.storage.list(`personal-data/${harbor}/${id}/`)).toHaveLength(1)
        expect(await getPersonalDataRequest(restored.port, harbor, id)).toMatchObject({ attempts: 1, lastError: null })
    })

    it("keeps the run's own replay its 3 s and the build its second's floor, whatever `exportMinBudgetMs` (the tick's floor to start) says (safeinsights/sssb#471)", async () => {
        const { restored, store, timing, deps, id, now } = await bystander()
        // Listing the log takes half a second, and replaying the one entry 2 s: a run started 6.6 s before its deadline,
        // told to start a copy only with 6.4 left, replays the entry inside its 3 s and leaves the build about 4, more
        // than the second it needs.
        const list = store.storage.list.bind(store.storage)
        store.storage.list = async (prefix: string) => {
            if (prefix.startsWith(ERASURE_LOG_PREFIX)) timing.skew += 500
            return list(prefix)
        }
        timing.reopenMs = 2_000
        try {
            expect(
                await runPersonalDataRequest(
                    restored.port,
                    harbor,
                    id,
                    { ...deps, exportDeadline: Date.now() + 6_600, exportMinBudgetMs: 6_400 },
                    at(DAY_MS),
                ),
            ).toEqual({ outcome: 'done' })
        } finally {
            now.mockRestore()
        }
        const erasure = await restored.db
            .selectFrom('personal_data_requests')
            .select('state')
            .where('kind', '=', 'erase')
            .where('subject_user_id', '=', 'fixture-erased')
            .execute()
        expect(erasure, 'the replay ran').toEqual([{ state: 'running' }])
    })

    it('gives the build its whole budget after a clean replay that ran long, in a run with no deadline', async () => {
        const { restored, timing, deps, id, now } = await bystander()
        try {
            // The one entry's replay takes 11 s (its reopening, after the scan): more than the build's 10 s budget.
            timing.reopenMs = 11_000
            expect(await runPersonalDataRequest(restored.port, harbor, id, deps, at(DAY_MS))).toEqual({
                outcome: 'done',
            })
        } finally {
            now.mockRestore()
        }
    })

    it.each([0, 25])(
        "lists harbor's log once in a tick with six due exports, %i objects in it that are not entries",
        async (strays) => {
            const world = await restore(base)
            const { store, lists } = countedStore()
            const log = { storage: store.storage, key: async () => KEY }
            const { deps, ids } = await exportsOf(world, 6, log)
            for (let i = 0; i < strays; i++) await store.storage.put(strayKey(i), '{}', 'application/json')
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            try {
                const tick = await runPersonalDataTick(world.port, at(DAY_MS), deps)
                expect(lists.get(harbor)).toBe(1)
                if (strays === 0) {
                    expect(tick.exports).toMatchObject({ ran: 6, failed: 0, deferred: 0 })
                    for (const id of ids) {
                        expect(await getPersonalDataRequest(world.port, harbor, id)).toMatchObject({ state: 'done' })
                    }
                    return
                }
                expect(tick.exports).toMatchObject({ ran: 0, failed: 0, deferred: 6 })
                for (const id of ids) await expectWaiting(world, id)
                expect(noExport(warn)).toHaveLength(1)
                // Once per tick, every tick.
                const next = await runPersonalDataTick(world.port, at(DAY_MS + HOUR), deps)
                expect(next.exports).toMatchObject({ ran: 0, failed: 0, deferred: 6 })
                expect(lists.get(harbor)).toBe(2)
                expect(noExport(warn)).toHaveLength(2)
            } finally {
                warn.mockRestore()
            }
        },
    )

    it("keeps the verdict of the first export run that replays a tenant for the tick's other runs there, when the tick's own replay never started", async () => {
        const world = await restore(base)
        const { store, lists } = countedStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { deps, ids } = await exportsOf(world, 3, log)
        for (let i = 0; i < 2; i++) await store.storage.put(strayKey(i), '{}', 'application/json')
        // The erasure half ran until 20.5 s: past the replay's window (20 s), inside the exports' (21 s).
        const clock = () => 20_500
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const tick = await runPersonalDataTick(world.port, at(DAY_MS), deps, {
                erasures: { maxItems: 100, deadline: 18_000, clock },
                replay: { maxItems: 100, deadline: 20_000, clock },
                exports: { maxItems: 100, deadline: 21_000, clock },
            })
            expect(tick.erasureReplay).toMatchObject({ stoppedBy: 'time' })
            expect(tick.exports).toMatchObject({ ran: 0, failed: 0, deferred: 3 })
            expect(lists.get(harbor)).toBe(1)
            expect(noExport(warn)).toHaveLength(1)
        } finally {
            warn.mockRestore()
        }
        for (const id of ids) await expectWaiting(world, id)
    })

    it('says on the row why an export waits behind an object that is not an entry, tick after tick, and builds it once the object is gone', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { deps, ids } = await exportsOf(world, 1, log)
        const id = ids[0]!
        await store.storage.put(strayKey(1), '{}', 'application/json')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            for (let i = 1; i <= 3; i++) {
                const tick = await runPersonalDataTick(world.port, at(i * DAY_MS), deps)
                expect(tick.exports).toMatchObject({ ran: 0, failed: 0, deferred: 1 })
                await expectWaiting(world, id)
            }
            await store.storage.delete([strayKey(1)])
            // While it builds, the row no longer says it waits.
            let building: string | null | undefined
            const inventory = {
                ...personalData,
                export: async () => {
                    building = (await getPersonalDataRequest(world.port, harbor, id))?.lastError
                    return {}
                },
            }
            const tick = await runPersonalDataTick(world.port, at(4 * DAY_MS), { ...deps, inventory })
            expect(tick.exports).toMatchObject({ ran: 1, failed: 0, deferred: 0 })
            expect(building).toBeNull()
        } finally {
            warn.mockRestore()
        }
        expect(await getPersonalDataRequest(world.port, harbor, id)).toMatchObject({
            state: 'done',
            attempts: 1,
            lastError: null,
        })
    })

    it('puts back the attempts of the row it claimed when it releases it, not those it first read', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { deps, ids } = await exportsOf(world, 1, log)
        const id = ids[0]!
        await store.storage.put(strayKey(1), '{}', 'application/json')
        // Between the run's read of the export and its claim, another writer leaves it due with 3 attempts spent.
        let reads = 0
        const port: DbPort = {
            ...world.port,
            withTenant: async (tenantId, fn) => {
                const result = await world.port.withTenant(tenantId, fn)
                reads += 1
                if (reads === 1) {
                    await world.db
                        .updateTable('personal_data_requests')
                        .set({ attempts: 3 })
                        .where('id', '=', id)
                        .execute()
                }
                return result
            },
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            expect(await runPersonalDataRequest(port, harbor, id, deps, at(DAY_MS))).toEqual(released)
        } finally {
            warn.mockRestore()
        }
        expect(await getPersonalDataRequest(world.port, harbor, id)).toMatchObject({
            state: 'requested',
            attempts: 3,
            nextRunAt: T0.toISOString(),
        })
    })
})

describe('a slow erasure leaves the rest of the tick its windows (safeinsights/sssb#101, C-H1)', () => {
    it('releases an erasure whose provider is slower than its deadline in step 3, and the replay and the exports run in the same tick', async () => {
        const world = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-slow', {
            id: 'fixture-slow',
            name: 'Slow',
            emails: ['slow1@example.test', 'slow2@example.test', 'slow3@example.test'],
        })
        accounts.set('fixture-copy', { id: 'fixture-copy', name: 'Copy', emails: ['copy@example.test'] })
        const zero = { ...personalData, policy: { ...personalData.policy, holdDays: 0 } }
        const deps = { ...depsOf(world, auth, log), inventory: zero }
        const { request: erasure } = await requestErasure(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-slow',
            now: T0,
        })
        const { request: copy } = await requestExport(deps, {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-copy',
            now: T0,
        })
        // Every call of step 3 takes 400 ms: one org listing, one removal, then a revocation per address before this
        // fix, which ran the erasure past the replay's window and the exports'.
        const slow =
            <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
            async (...args: A): Promise<R> => {
                await new Promise((resolve) => setTimeout(resolve, 400))
                return fn(...args)
            }
        const slowAuth = {
            ...auth,
            memberOrgs: slow(auth.memberOrgs),
            removeFromOrgs: slow(auth.removeFromOrgs),
            revokeInvites: slow(auth.revokeInvites),
        }
        const start = Date.now()
        const window = (ms: number) => ({ maxItems: 10, deadline: start + ms })
        const result = await runPersonalDataTick(
            world.port,
            at(1_000),
            { ...deps, auth: slowAuth, eraseDeadline: start + 200 },
            { erasures: window(100), replay: window(1_200), exports: window(1_300) },
        )
        // The erasure was released at its deadline, no attempt spent, due again.
        expect(result.erasures).toMatchObject({ ran: 0, failed: 0, deferred: 1 })
        expect(await getPersonalDataRequest(world.port, harbor, erasure.id)).toMatchObject({
            state: 'running',
            attempts: 0,
            lastError: 'erase.deadline',
        })
        // The replay and the exports ran in what was left of their windows.
        expect(result.erasureReplay).toMatchObject({ failed: 0, stoppedBy: null })
        expect(result.exports).toMatchObject({ ran: 1, failed: 0 })
        expect(await getPersonalDataRequest(world.port, harbor, copy.id)).toMatchObject({ state: 'done' })
    })
})

// The replay reopens a request with its `-requested` event in one transaction (safeinsights/sssb#683): one whose event
// fails leaves no request, and a later tick reopens it with the event, as the replay's. Before, the run took the reopened
// request without it for one an operator had started.
describe("the replay's reopening commits with its event", () => {
    const requestedOf = (world: World, requestId: string) =>
        world.db
            .selectFrom('audit_events')
            .select(['actor_user_id', 'detail'])
            .where('subject_id', '=', requestId)
            .where('action', '=', 'personal-data.erasure-requested')
            .execute()

    it('a reopening to run again', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        accounts.set('fixture-gone-683', { id: 'fixture-gone-683', name: 'Gone', emails: ['r683@example.test'] })
        await givePersonRows(original, 'fixture-gone-683', 'r683@example.test')
        const backup = await original.client.dumpDataDir('none')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-683', 0)

        const restored = await restore(backup)
        // Two writes fail: the batch's (safeinsights/sssb#842), rolled back whole, then the entry's own, one by one.
        const port = failingReplayedEvents(restored, 2, 'personal-data.erasure-requested')
        const deps = { erasureLog: log, inventory: personalData, auth: nobody }
        expect(await runErasureReplay(port, at(DAY_MS), deps)).toMatchObject({ reopened: 0, failed: 1 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toBeNull()
        expect(await requestedOf(restored, request.id)).toEqual([])

        expect(await runErasureReplay(port, at(DAY_MS + 60_000), deps)).toMatchObject({ reopened: 1, failed: 0 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toMatchObject({
            state: 'running',
            requestedBy: ERASURE_REPLAY_ACTOR,
        })
        expect(await requestedOf(restored, request.id)).toMatchObject([
            { actor_user_id: ERASURE_REPLAY_ACTOR, detail: { by: 'replay', matched: true } },
        ])
    })

    it("a batch's reopening whose event fails is rolled back whole, and each entry is reopened on its own in the same tick (safeinsights/sssb#842)", async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const people = ['fixture-batch-a', 'fixture-batch-b']
        for (const id of people) {
            accounts.set(id, { id, name: id, emails: [`${id}@example.test`] })
            await givePersonRows(original, id, `${id}@example.test`)
        }
        const backup = await original.client.dumpDataDir('none')
        const ids: string[] = []
        for (const id of people) ids.push((await eraseFully(depsOf(original, auth, log), id, 0)).request.id)

        const restored = await restore(backup)
        // The batch's one statement of events fails; each entry's own write after it does not.
        const port = failingReplayedEvents(restored, 1, 'personal-data.erasure-requested')
        const deps = { erasureLog: log, inventory: personalData, auth: nobody }
        expect(await runErasureReplay(port, at(DAY_MS), deps)).toMatchObject({ reopened: 2, failed: 0 })
        for (const [n, id] of ids.entries()) {
            expect(await getPersonalDataRequest(restored.port, harbor, id)).toMatchObject({
                state: 'running',
                subjectUserId: people[n],
            })
            expect(await requestedOf(restored, id)).toMatchObject([
                { actor_user_id: ERASURE_REPLAY_ACTOR, detail: { by: 'replay', matched: true } },
            ])
        }
    })

    it('reopens a batch in one statement for its requests and one for their events (safeinsights/sssb#842)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const people = ['fixture-one-a', 'fixture-one-b', 'fixture-one-c']
        for (const id of people) {
            accounts.set(id, { id, name: id, emails: [`${id}@example.test`] })
            await givePersonRows(original, id, `${id}@example.test`)
        }
        const backup = await original.client.dumpDataDir('none')
        for (const id of people) await eraseFully(depsOf(original, auth, log), id, 0)

        const restored = await restore(backup)
        const writes: string[] = []
        const port = watched(restored, (sql) => {
            if (/^insert into "(personal_data_requests|audit_events)"/.test(sql)) writes.push(sql)
        })
        const deps = { erasureLog: log, inventory: personalData, auth: nobody }
        expect(await runErasureReplay(port, at(DAY_MS), deps)).toMatchObject({ reopened: 3, failed: 0 })
        expect(writes.filter((sql) => sql.startsWith('insert into "personal_data_requests"'))).toHaveLength(1)
        expect(writes.filter((sql) => sql.startsWith('insert into "audit_events"'))).toHaveLength(1)
        // Each request and event as one reopened alone would be: under the operator org, by the replay, due now.
        const events = await restored.db
            .selectFrom('audit_events')
            .select(['org_id', 'actor_user_id', 'detail'])
            .where('action', '=', 'personal-data.erasure-requested')
            .where('actor_user_id', '=', ERASURE_REPLAY_ACTOR)
            .execute()
        expect(events).toHaveLength(3)
        expect(events.every((event) => event.org_id === orgs['steward'])).toBe(true)
        expect(events.every((event) => JSON.stringify(event.detail) === '{"by":"replay","matched":true}')).toBe(true)
        const rows = await restored.db
            .selectFrom('personal_data_requests')
            .select(['state', 'requested_by', 'next_run_at', 'pseudonym', 'unlinked'])
            .where('requested_by', '=', ERASURE_REPLAY_ACTOR)
            .execute()
        expect(rows).toHaveLength(3)
        for (const row of rows) {
            expect(row.state).toBe('running')
            expect(new Date(row.next_run_at!).toISOString()).toBe(at(DAY_MS).toISOString())
            expect(row.pseudonym).toMatch(/^erased:/)
            expect(row.unlinked).toMatch(/^erased:/)
            expect(row.unlinked).not.toBe(row.pseudonym)
        }
    })

    it("takes on its own, as before, an entry of a batch whose person has another open erasure, and reopens the batch's others (safeinsights/sssb#842)", async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const people = ['fixture-open-a', 'fixture-open-b']
        for (const id of people) {
            accounts.set(id, { id, name: id, emails: [`${id}@example.test`] })
            await givePersonRows(original, id, `${id}@example.test`)
        }
        const backup = await original.client.dumpDataDir('none')
        const ids: string[] = []
        for (const id of people) ids.push((await eraseFully(depsOf(original, auth, log), id, 0)).request.id)

        // On the restored database, before any tick: the first person asks to be erased again.
        const restored = await restore(backup)
        const { request: again } = await requestErasure(depsOf(restored, auth, log), {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            by: 'operator',
            subjectUserId: 'fixture-open-a',
            now: at(DAY_MS),
        })
        const deps = { erasureLog: log, inventory: personalData, auth }
        expect(await runErasureReplay(restored.port, at(2 * DAY_MS), deps)).toMatchObject({
            reopened: 1,
            resumed: 1,
            failed: 0,
        })
        // The first converged on the open erasure, which runs now; nothing was opened under its entry's id.
        expect(await getPersonalDataRequest(restored.port, harbor, ids[0]!)).toBeNull()
        expect(await getPersonalDataRequest(restored.port, harbor, again.id)).toMatchObject({ state: 'running' })
        expect(await getPersonalDataRequest(restored.port, harbor, ids[1]!)).toMatchObject({
            state: 'running',
            subjectUserId: 'fixture-open-b',
        })
    })

    it('starts no entry of a batch replayed on its own past the deadline, and defers the rest (safeinsights/sssb#842)', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const people = ['fixture-late-a', 'fixture-late-b', 'fixture-late-c']
        const deps = depsOf(original, auth, log)
        const ids: string[] = []
        for (const id of people) {
            accounts.set(id, { id, name: id, emails: [`${id}@example.test`] })
            await givePersonRows(original, id, `${id}@example.test`)
            const { request } = await requestErasure(deps, {
                tenantId: harbor,
                orgId: orgs['steward']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: id,
                now: T0,
            })
            ids.push(request.id)
        }
        // The backup is taken during the holds: each entry's request is restored `held`, which no batch reopens.
        const backup = await original.client.dumpDataDir('none')
        const end = at(personalData.policy.holdDays * DAY_MS)
        for (const id of ids) {
            await runPersonalDataRequest(original.port, harbor, id, deps, end)
            await runPersonalDataRequest(
                original.port,
                harbor,
                id,
                deps,
                new Date(end.getTime() + PERSONAL_DATA_SETTLE_MS),
            )
        }

        const restored = await restore(backup)
        // The wall clock passes the deadline once the first restored request has been moved on.
        let clock = 0
        const port = watched(restored, (sql) => {
            if (sql.startsWith('update "personal_data_requests"')) clock = 10
        })
        const verdicts = new Map<string, { clean: boolean; told: boolean }>()
        const result = await runErasureReplay(
            port,
            at(DAY_MS),
            { erasureLog: log, inventory: personalData, auth },
            { maxItems: Number.POSITIVE_INFINITY, deadline: 5, clock: () => clock },
            verdicts,
        )
        expect(result).toMatchObject({ resumed: 1, failed: 0, deferred: 2, stoppedBy: 'time' })
        // Not clean, and the two left keep their targets (what the scan matched), for a later tick.
        expect(verdicts.get(harbor)).toBeUndefined()
        expect(
            await restored.db.selectFrom('personal_data_replay_targets').select('request_id').execute(),
        ).toHaveLength(2)
        const states = await Promise.all(
            ids.map(async (id) => (await getPersonalDataRequest(restored.port, harbor, id))?.state),
        )
        expect(states.filter((state) => state === 'running')).toHaveLength(1)
        expect(states.filter((state) => state === 'held')).toHaveLength(2)
    })

    it('a reopening closed at once, its person never held', async () => {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        const backup = await original.client.dumpDataDir('none')
        accounts.set('fixture-gone-684', { id: 'fixture-gone-684', name: 'Gone', emails: ['r684@example.test'] })
        await givePersonRows(original, 'fixture-gone-684', 'r684@example.test')
        const { request } = await eraseFully(depsOf(original, auth, log), 'fixture-gone-684', 0)

        const restored = await restore(backup)
        const port = failingReplayedEvents(restored, 1, 'personal-data.erasure-requested')
        const deps = { erasureLog: log, inventory: personalData, auth: nobody }
        expect(await runErasureReplay(port, at(DAY_MS), deps)).toMatchObject({ reconciled: 0, failed: 1 })
        expect(await getPersonalDataRequest(restored.port, harbor, request.id)).toBeNull()
        expect(await requestedOf(restored, request.id)).toEqual([])

        expect(await runErasureReplay(port, at(DAY_MS + 60_000), deps)).toMatchObject({ reconciled: 1, failed: 0 })
        expect((await getPersonalDataRequest(restored.port, harbor, request.id))?.state).toBe('done')
        expect(await requestedOf(restored, request.id)).toMatchObject([
            { actor_user_id: ERASURE_REPLAY_ACTOR, detail: { by: 'replay', matched: false } },
        ])
    })
})

describe("the replay's progress across ticks (safeinsights/sssb#401)", () => {
    /** A restored world whose replay of `ids` (each erased after the backup) must scan before it can run them. */
    async function restoredWithErasures(ids: readonly string[]) {
        const original = await restore(base)
        const store = memoryStore()
        const log = { storage: store.storage, key: async () => KEY }
        const { accounts, auth } = provider()
        for (const id of ids) {
            accounts.set(id, { id, name: id, emails: [`${id}@example.test`] })
            await givePersonRows(original, id, `${id}@example.test`)
        }
        const backup = await original.client.dumpDataDir('none')
        const requests: string[] = []
        for (const id of ids) requests.push((await eraseFully(depsOf(original, auth, log), id, 0)).request.id)
        return { restored: await restore(backup), log, auth, requests, store }
    }

    /** Every row of the two progress tables in `tenantId`, as the privileged user reads them. */
    async function progressRows(world: World) {
        return [
            ...(await world.db.selectFrom('personal_data_replay_scans').selectAll().execute()),
            ...(await world.db.selectFrom('personal_data_replay_targets').selectAll().execute()),
        ]
    }

    it('goes on from where its scan stopped on each tick, finishes, and leaves no progress behind', async () => {
        const { restored, log, auth, requests } = await restoredWithErasures(['fixture-cursor-a', 'fixture-cursor-b'])
        // The wall clock as the replay reads it: one step for each page of the scan, so a tick of three steps reads three
        // pages, and the scan (one page per person column here) takes several ticks.
        let clock = 0
        const pages: string[] = []
        const progressReads: string[] = []
        let lastQuery = ''
        const unlockedTargetReads: string[] = []
        const port = watched(restored, (sql) => {
            if (sql.includes('as "k"')) {
                clock += 1
                pages.push(sql)
            }
            if (sql.includes('from "personal_data_replay_scans"') && sql.includes('"plan"')) progressReads.push(sql)
            if (sql.includes('from "personal_data_replay_targets"') && sql.includes('"found_sealed"')) {
                // The targets are read only with the scan's row locked: right after its locked read.
                if (!(lastQuery.includes('from "personal_data_replay_scans"') && lastQuery.includes('for update'))) {
                    unlockedTargetReads.push(sql)
                }
            }
            lastQuery = sql
        })
        const deps = { erasureLog: log, inventory: personalData, auth }
        const positions: number[] = []
        let ticks = 0
        for (; ticks < 40; ticks += 1) {
            const before = pages.length
            const result = await runErasureReplay(port, at(DAY_MS), deps, {
                maxItems: Number.POSITIVE_INFINITY,
                deadline: clock + 3,
                clock: () => clock,
            })
            // Each tick reads at most three pages, and never starts again from the first read.
            expect(pages.length - before).toBeLessThanOrEqual(3)
            if (result.reopened > 0) {
                expect(result.reopened).toBe(2)
                break
            }
            expect(result).toMatchObject({ reopened: 0, failed: 0, stoppedBy: 'time' })
            const scan = await restored.db.selectFrom('personal_data_replay_scans').selectAll().executeTakeFirst()
            positions.push(scan!.read_index)
        }
        expect(ticks).toBeGreaterThan(2)
        expect(ticks).toBeLessThan(40)
        // Its position only moves forward.
        expect([...positions].sort((a, b) => a - b)).toEqual(positions)
        // Every page was read once: no tick read again what an earlier one had.
        expect(new Set(pages).size).toBe(pages.length)
        for (const id of requests) {
            expect((await getPersonalDataRequest(restored.port, harbor, id))?.state).toBe('running')
        }
        const reopened = await getPersonalDataRequest(restored.port, harbor, requests[0]!)
        expect(reopened?.subjectUserId).toBe('fixture-cursor-a')
        expect(reopened?.subjectEmails).toEqual(['fixture-cursor-a@example.test'])
        // Every entry replayed: the progress is gone with its last target.
        expect(await progressRows(restored)).toEqual([])
        // The scan's row is read locked, so its state and its targets are read as one (a target another replay adds
        // is never read beside a scan still marked done).
        expect(progressReads.length).toBeGreaterThan(0)
        expect(progressReads.every((sql) => sql.includes('for update'))).toBe(true)
        expect(unlockedTargetReads).toEqual([])
    })

    it('holds nothing of the person in the clear between ticks', async () => {
        const { restored, log, auth } = await restoredWithErasures(['fixture-cursor-clear'])
        let clock = 0
        const port = watched(restored, (sql) => {
            if (sql.includes('as "k"')) clock += 1
        })
        const deps = { erasureLog: log, inventory: personalData, auth }
        // Ticks until everything the scan matched is stored, and the scan has not finished.
        for (let tick = 0; tick < 40; tick += 1) {
            await runErasureReplay(port, at(DAY_MS), deps, {
                maxItems: Number.POSITIVE_INFINITY,
                deadline: clock + 2,
                clock: () => clock,
            })
            const target = await restored.db.selectFrom('personal_data_replay_targets').selectAll().executeTakeFirst()
            if (target?.found_sealed) break
        }
        const rows = JSON.stringify(await progressRows(restored)).toLowerCase()
        expect(rows).toContain('v1.')
        expect(rows).not.toContain('fixture-cursor-clear')
    })

    it('starts its progress again when what it stored does not open under the key', async () => {
        const { restored, log, auth, requests } = await restoredWithErasures(['fixture-cursor-key'])
        let clock = 0
        const port = watched(restored, (sql) => {
            if (sql.includes('as "k"')) clock += 1
        })
        const deps = { erasureLog: log, inventory: personalData, auth }
        await runErasureReplay(port, at(DAY_MS), deps, {
            maxItems: Number.POSITIVE_INFINITY,
            deadline: clock + 2,
            clock: () => clock,
        })
        // As a key changed and changed back, or a row someone else wrote, would leave it.
        await restored.db
            .updateTable('personal_data_replay_scans')
            .set({ read_index: 1, after_sealed: 'v1.AAAA' })
            .execute()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            await runErasureReplay(port, at(DAY_MS), deps)
            expect(warn.mock.calls.some(([line]) => String(line).includes('does not open'))).toBe(true)
        } finally {
            warn.mockRestore()
        }
        // With time, it replays from the start.
        expect(await runErasureReplay(port, at(DAY_MS), deps)).toMatchObject({ reopened: 1 })
        expect((await getPersonalDataRequest(restored.port, harbor, requests[0]!))?.subjectUserId).toBe(
            'fixture-cursor-key',
        )
    })

    it('scans again for an entry that turns stale once its scan has started, and finds it', async () => {
        const { restored, log, auth, requests, store } = await restoredWithErasures([
            'fixture-cursor-early',
            'fixture-cursor-late',
        ])
        // The second entry hidden from the store, as if its erasure were logged only once the scan had begun.
        const lateKey = erasureLogObjectKey(harbor, requests[1]!)
        const late = store.objects.get(lateKey)!
        store.objects.delete(lateKey)
        let clock = 0
        const port = watched(restored, (sql) => {
            if (sql.includes('as "k"')) clock += 1
        })
        const deps = { erasureLog: log, inventory: personalData, auth }
        await runErasureReplay(port, at(DAY_MS), deps, {
            maxItems: Number.POSITIVE_INFINITY,
            deadline: clock + 4,
            clock: () => clock,
        })
        const midway = await restored.db.selectFrom('personal_data_replay_scans').selectAll().executeTakeFirstOrThrow()
        expect(midway.read_index).toBeGreaterThan(0)
        store.objects.set(lateKey, late)
        // The new target starts the scan again, which then finds both.
        expect(await runErasureReplay(port, at(DAY_MS), deps)).toMatchObject({ reopened: 2, failed: 0 })
        expect((await getPersonalDataRequest(restored.port, harbor, requests[1]!))?.subjectUserId).toBe(
            'fixture-cursor-late',
        )
        expect(await progressRows(restored)).toEqual([])
    })

    it.each([0, 0.999])(
        "never lets one tenant's unfinished scan keep another's entries from running (draws %s)",
        async (draw) => {
            const { restored, log, auth } = await restoredWithErasures(['fixture-cursor-busy'])
            // An entry of lakeside's naming nobody it holds: reconciled once its (small) scan is done.
            const { writeErasureLogEntry } = await import('./erasure-log')
            await writeErasureLogEntry(log, {
                tenantId: lakeside,
                requestId: crypto.randomUUID(),
                userId: 'fixture-cursor-elsewhere',
                emails: [],
                pseudonym: `erased:${crypto.randomUUID()}`,
                now: T0,
            })
            // The wall clock moves only with harbor's pages: its scan takes many ticks, lakeside's none.
            let clock = 0
            const db = new Kysely<DB>({
                dialect: new PGliteDialect(restored.client),
                log: (event) => {
                    if (
                        event.level === 'query' &&
                        event.query.sql.includes('as "k"') &&
                        event.query.parameters.includes(harbor)
                    )
                        clock += 1
                },
            })
            const port: DbPort = {
                ...restored.port,
                getDb: () => db,
                withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
            }
            const result = await runErasureReplay(
                port,
                at(DAY_MS),
                { erasureLog: log, inventory: personalData, auth },
                // Both orders of the two tenants: harbor listed first, and second.
                { maxItems: Number.POSITIVE_INFINITY, deadline: clock + 6, clock: () => clock, random: () => draw },
            )
            expect(result).toMatchObject({ reconciled: 1, reopened: 0, failed: 0 })
            // Harbor's scan went on, and is not done.
            const scan = await restored.db
                .selectFrom('personal_data_replay_scans')
                .selectAll()
                .where('tenant_id', '=', harbor)
                .executeTakeFirstOrThrow()
            expect(scan.done).toBe(false)
        },
    )

    it('deletes progress an earlier run left once nothing in the tenant is stale', async () => {
        const { restored, log, auth } = await restoredWithErasures(['fixture-cursor-left'])
        const deps = { erasureLog: log, inventory: personalData, auth }
        expect(await runErasureReplay(restored.port, at(DAY_MS), deps)).toMatchObject({ reopened: 1 })
        // As a run cut off between the entry's replay and its target's drop leaves it.
        await restored.db
            .insertInto('personal_data_replay_scans')
            .values({ tenant_id: harbor, plan: 'left', done: true })
            .execute()
        await restored.db
            .insertInto('personal_data_replay_targets')
            .values({
                tenant_id: harbor,
                request_id: crypto.randomUUID(),
                entry: JSON.stringify({}),
                found_sealed: 'v1.x',
            })
            .execute()
        expect(await runErasureReplay(restored.port, at(DAY_MS), deps)).toMatchObject({ reopened: 0, failed: 0 })
        expect(await progressRows(restored)).toEqual([])
    })

    it('pages by `id` only a table whose `id` is its primary key, alone', async () => {
        const world = await restore(base)
        await sql`CREATE TABLE fixture_keyed (id uuid PRIMARY KEY, tenant_id uuid)`.execute(world.db)
        await sql`CREATE TABLE fixture_repeated (id uuid NOT NULL, version int, tenant_id uuid)`.execute(world.db)
        await sql`CREATE UNIQUE INDEX fixture_repeated_idx ON fixture_repeated (id, version)`.execute(world.db)
        await sql`CREATE TABLE fixture_nullable (id uuid UNIQUE, tenant_id uuid)`.execute(world.db)
        await sql`CREATE TABLE fixture_unique (id uuid NOT NULL UNIQUE, tenant_id uuid)`.execute(world.db)
        await sql`CREATE TABLE fixture_composite (id uuid, version int, tenant_id uuid, PRIMARY KEY (id, version))`.execute(
            world.db,
        )
        await sql`CREATE TABLE fixture_partial (id uuid NOT NULL, tenant_id uuid)`.execute(world.db)
        await sql`CREATE UNIQUE INDEX fixture_partial_idx ON fixture_partial (id) WHERE tenant_id IS NOT NULL`.execute(
            world.db,
        )
        const keyed = await world.port.withTenant(harbor, (trx) =>
            family.idKeyedTables(trx, [
                'fixture_keyed',
                'fixture_repeated',
                'fixture_nullable',
                'fixture_unique',
                'fixture_composite',
                'fixture_partial',
                'audit_events',
                'dockets',
            ]),
        )
        expect([...keyed].sort()).toEqual(['audit_events', 'dockets', 'fixture_keyed'])
    })
})
