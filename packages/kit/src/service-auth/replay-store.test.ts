import { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { mailgunSignature } from '../core/webhook-signing'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import type { DB } from '../db/schema'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { databaseReplayStore, inProcessReplayStore } from './replay-store'

// The inbound verifiers' shared replay store (safeinsights/sssb#205). `../adapters/index` is what the verifiers read
// the run mode and the deployment's database from (the real import trips server-only in a test env); here the database
// is a pglite of the test's own, which every verifier instance below shares, as server instances share one database.
const state = vi.hoisted(() => ({ fake: false, db: undefined as DbPort | undefined }))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return state.fake
    },
    get db() {
        if (!state.db) throw new Error('the database was reached where it should not have been')
        return state.db
    },
}))

const tmp = makeTestTmpDir('app-replay-store-')
let database: Kysely<DB>
let port: DbPort

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    database = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(database, migrations)
    port = {
        isolation: family.isolation,
        getDb: () => database,
        withTenant: (tenantId, fn) => family.runWithTenant(database, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
    state.db = port
}, 120_000)
afterAll(async () => {
    delete process.env['APP_DATA_DIR']
    await database.destroy()
})
afterEach(async () => {
    state.fake = false
    state.db = port
    delete process.env['MAILGUN_WEBHOOK_SIGNING_KEY']
    delete process.env['PARTNER_WEBHOOK_SECRET']
    await database.deleteFrom('webhook_replay_claims').execute()
})

/**
 * One server instance's verifiers: a module graph of its own, so nothing in memory is shared with another instance's
 * (its in-process claims, its database store), only the database.
 */
async function serverInstance() {
    vi.resetModules()
    const mailgun = await import('./mailgun')
    const standard = await import('./standard-webhooks')
    return { mailgun, standard }
}

/** The opaque refusal, matched by name: each instance's module graph has its own AuthRequiredError class. */
const REFUSED = { name: 'AuthRequiredError' }

const MAILGUN_KEY = 'real-mg-key-0123456789'
const STANDARD_SECRET = 'whsec_' + Buffer.from('a partner key of 24 bytes').toString('base64')

function mailgunFields(token: string) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    return { timestamp, token, signature: mailgunSignature(MAILGUN_KEY, timestamp, token) }
}

async function standardRequest(id: string, timestamp: number) {
    const { signStandardWebhook } = await import('./standard-webhooks')
    const body = '{"type":"docket.filed"}'
    return new Request('http://localhost/api/webhooks/partner', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'webhook-id': id,
            'webhook-timestamp': String(timestamp),
            'webhook-signature': signStandardWebhook(STANDARD_SECRET, id, timestamp, body),
        },
        body,
    })
}

describe('two server instances over one database (real mode)', () => {
    test('Mailgun: a token one instance claimed is refused by the other, until it is released', async () => {
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = MAILGUN_KEY
        const one = await serverInstance()
        const two = await serverInstance()
        const fields = mailgunFields('token-shared-1')

        const claimed = await one.mailgun.verifyAndClaimMailgunWebhook(fields)
        await expect(two.mailgun.verifyAndClaimMailgunWebhook(fields)).rejects.toMatchObject(REFUSED)
        await expect(one.mailgun.verifyAndClaimMailgunWebhook(fields)).rejects.toMatchObject(REFUSED)

        // The handler failed: released, so Mailgun's retry of the same token is processed, by either instance.
        await claimed.release()
        await expect(two.mailgun.verifyAndClaimMailgunWebhook(fields)).resolves.toBeDefined()
        await expect(one.mailgun.verifyAndClaimMailgunWebhook(fields)).rejects.toMatchObject(REFUSED)
    })

    test('Mailgun: the same token sent to both at once is processed once', async () => {
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = MAILGUN_KEY
        const one = await serverInstance()
        const two = await serverInstance()
        const fields = mailgunFields('token-race-1')
        const outcomes = await Promise.allSettled([
            one.mailgun.verifyAndClaimMailgunWebhook(fields),
            two.mailgun.verifyAndClaimMailgunWebhook(fields),
        ])
        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled').length).toBe(1)
    })

    test('Standard Webhooks: a message one instance processed is refused by the other', async () => {
        process.env['PARTNER_WEBHOOK_SECRET'] = STANDARD_SECRET
        const one = await serverInstance()
        const two = await serverInstance()
        const handled: string[] = []
        const route = (instance: Awaited<ReturnType<typeof serverInstance>>, name: string) =>
            instance.standard.withStandardWebhookSignature(
                async () => {
                    handled.push(name)
                    return Response.json({ ok: true })
                },
                { secretEnv: 'PARTNER_WEBHOOK_SECRET' },
            )
        const timestamp = Math.floor(Date.now() / 1000)
        expect((await route(one, 'one')(await standardRequest('msg_shared', timestamp))).status).toBe(200)
        expect((await route(two, 'two')(await standardRequest('msg_shared', timestamp))).status).toBe(401)
        expect(handled).toEqual(['one'])
        // The sender's retry is re-signed with a new timestamp: another message to the store, which passes.
        expect((await route(two, 'two')(await standardRequest('msg_shared', timestamp + 1))).status).toBe(200)
    })

    test('a Mailgun token and a Standard Webhooks message never share a key', async () => {
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = MAILGUN_KEY
        process.env['PARTNER_WEBHOOK_SECRET'] = STANDARD_SECRET
        const one = await serverInstance()
        await one.mailgun.verifyAndClaimMailgunWebhook(mailgunFields('msg_same'))
        const guarded = one.standard.withStandardWebhookSignature(async () => Response.json({ ok: true }), {
            secretEnv: 'PARTNER_WEBHOOK_SECRET',
        })
        expect((await guarded(await standardRequest('msg_same', Math.floor(Date.now() / 1000)))).status).toBe(200)
        expect((await database.selectFrom('webhook_replay_claims').select('key').execute()).length).toBe(2)
    })

    test('a database that cannot answer refuses the request with its own error, not a 401 or a pass', async () => {
        process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] = MAILGUN_KEY
        state.db = {
            ...port,
            ready: () => Promise.reject(new Error('database unavailable')),
        }
        const one = await serverInstance()
        await expect(one.mailgun.verifyAndClaimMailgunWebhook(mailgunFields('token-down'))).rejects.toThrow(
            'database unavailable',
        )
    })
})

describe('simulated mode', () => {
    test('the verifiers keep their claims in the process and never reach the database', async () => {
        state.fake = true
        state.db = undefined
        const one = await serverInstance()
        const { devWebhookSecret } = await import('../adapters/fake/service-auth')
        const timestamp = String(Math.floor(Date.now() / 1000))
        const fields = {
            timestamp,
            token: 'token-sim',
            signature: mailgunSignature(devWebhookSecret(), timestamp, 'token-sim'),
        }
        const claimed = await one.mailgun.verifyAndClaimMailgunWebhook(fields)
        await expect(one.mailgun.verifyAndClaimMailgunWebhook(fields)).rejects.toMatchObject(REFUSED)
        await claimed.release()
        await expect(one.mailgun.verifyAndClaimMailgunWebhook(fields)).resolves.toBeDefined()
    })

    test('a route may pass the database store in simulated mode too', async () => {
        state.fake = true
        const one = await serverInstance()
        const two = await serverInstance()
        const { devWebhookSecret } = await import('../adapters/fake/service-auth')
        const timestamp = String(Math.floor(Date.now() / 1000))
        const fields = {
            timestamp,
            token: 'token-sim-db',
            signature: mailgunSignature(devWebhookSecret(), timestamp, 'token-sim-db'),
        }
        await one.mailgun.verifyAndClaimMailgunWebhook(fields, { replayStore: databaseReplayStore(port) })
        await expect(
            two.mailgun.verifyAndClaimMailgunWebhook(fields, { replayStore: databaseReplayStore(port) }),
        ).rejects.toMatchObject(REFUSED)
    })
})

describe('databaseReplayStore', () => {
    test('an expiry that is not a finite time throws before anything is written', async () => {
        const store = databaseReplayStore(port)
        for (const expiry of [Number.NaN, Number.POSITIVE_INFINITY]) {
            await expect(Promise.resolve().then(() => store.claim('k', expiry))).rejects.toThrow(TypeError)
        }
        expect((await database.selectFrom('webhook_replay_claims').select('key').execute()).length).toBe(0)
    })

    test('a prune that fails is logged, and the claim still answers', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const deleteFrom = vi.spyOn(database, 'deleteFrom').mockImplementation(() => {
                throw new Error('prune refused')
            })
            const store = databaseReplayStore(port)
            expect(await store.claim('first-claim-prunes', Date.now() + 60_000)).toBe(true)
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('prune refused'))
            deleteFrom.mockRestore()
        } finally {
            vi.restoreAllMocks()
        }
    })
})

describe('inProcessReplayStore', () => {
    test('holds a key until strictly after its expiry, and forgets it on release or clear', () => {
        const store = inProcessReplayStore()
        expect(store.claimAt('a', 1_000, 0)).toBe(true)
        expect(store.claimAt('a', 2_000, 1_000)).toBe(false)
        expect(store.claimAt('a', 2_000, 1_001)).toBe(true)
        store.release('a')
        expect(store.claimAt('a', 3_000, 1_002)).toBe(true)
        store.clear()
        expect(store.claimAt('a', 3_000, 1_003)).toBe(true)
    })
})
