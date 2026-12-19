import { createHash, randomUUID } from 'node:crypto'
import { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import type { DB } from '../db/schema'
import { DatabaseUnavailableError } from '../ports/errors'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { runLoginSweep } from './login-sweep'

/**
 * The tick's login sweep (safeinsights/sssb#1003) over a database migrated to the framework's latest (migration 0045),
 * with two tenants of its own. What the function itself keeps to (the grace, the tenant, the limit, who may call it),
 * on every engine and pass, is ../db/login-sweep-proofs.ts's, and that it never waits on an erasure is proved on real
 * Postgres (../adapters/real/db.contract.test.ts); this is the run around it: every tenant, the bound per tick, and
 * what it does when a tenant's batch fails.
 */
const tmp = makeTestTmpDir('app-login-sweep-')
let database: Kysely<DB>
let db: DbPort
const tenants: Record<'harbor' | 'lakeside', { tenantId: string; orgId: string }> = {
    harbor: { tenantId: '', orgId: '' },
    lakeside: { tenantId: '', orgId: '' },
}
const MINUTE_MS = 60_000
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex')

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    database = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(database, migrations)
    db = {
        isolation: family.isolation,
        getDb: () => database,
        withTenant: (tenantId, fn) => family.runWithTenant(database, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
    for (const [slug, org] of [
        ['harbor', 'depot'],
        ['lakeside', 'wharf'],
    ] as const) {
        const tenant = await database
            .insertInto('tenants')
            .values({ slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        const row = await database
            .insertInto('organizations')
            .values({ tenant_id: tenant.id, slug: org, name: org })
            .returning('id')
            .executeTakeFirstOrThrow()
        tenants[slug] = { tenantId: tenant.id, orgId: row.id }
    }
}, 120_000)
afterAll(async () => {
    delete process.env['APP_DATA_DIR']
    await database.destroy()
})
afterEach(async () => {
    await database.deleteFrom('cli_login_codes').execute()
    await database.deleteFrom('device_logins').execute()
    await database.deleteFrom('device_login_rates').execute()
    vi.restoreAllMocks()
})

/** In the tenant: a code per age, each expired that many minutes ago (negative: still live). */
async function codes(slug: keyof typeof tenants, expiredMinutesAgo: readonly number[]): Promise<void> {
    const { tenantId, orgId } = tenants[slug]
    const now = Date.now()
    await database
        .insertInto('cli_login_codes')
        .values(
            expiredMinutesAgo.map((age) => ({
                tenant_id: tenantId,
                org_id: orgId,
                user_id: 'fixture-steward',
                code_hash: hashOf(randomUUID()),
                code_challenge: 'S'.repeat(43),
                redirect_uri: 'http://127.0.0.1:53682/callback',
                label: 'cli',
                created_at: new Date(now - (age + 5) * MINUTE_MS),
                expires_at: new Date(now - age * MINUTE_MS),
            })),
        )
        .execute()
}

/** In the tenant: an undecided device request that expired `age` minutes ago, and a rate window that began then. */
async function deviceRows(slug: keyof typeof tenants, age: number): Promise<void> {
    const { tenantId } = tenants[slug]
    const now = Date.now()
    await database
        .insertInto('device_logins')
        .values({
            tenant_id: tenantId,
            device_code_hash: hashOf(randomUUID()),
            user_code_hash: hashOf(randomUUID()),
            label: 'agent',
            network_key: null,
            interval_seconds: 5,
            created_at: new Date(now - (age + 10) * MINUTE_MS),
            expires_at: new Date(now - age * MINUTE_MS),
        })
        .execute()
    await database
        .insertInto('device_login_rates')
        .values({
            tenant_id: tenantId,
            bucket: `start:${hashOf(randomUUID())}`,
            window_start: new Date(Math.floor((now - age * MINUTE_MS) / MINUTE_MS) * MINUTE_MS),
            hits: 1,
        })
        .execute()
}

async function codesLeft(slug: keyof typeof tenants): Promise<number> {
    return (
        await database
            .selectFrom('cli_login_codes')
            .select('id')
            .where('tenant_id', '=', tenants[slug].tenantId)
            .execute()
    ).length
}

describe('the login sweep', () => {
    it("deletes every tenant's dead codes, device requests and rate windows, and keeps what is in its grace or live", async () => {
        await codes('harbor', [60, 20, 5, -3])
        await codes('lakeside', [90])
        await deviceRows('harbor', 30)
        await deviceRows('lakeside', 2)
        const result = await runLoginSweep(db)
        expect(result).toEqual({
            deleted: { cliLoginCodes: 3, deviceLogins: 1, deviceLoginRates: 1 },
            tenantsRead: 2,
            tenantsFailed: 0,
            more: false,
            stoppedBy: null,
        })
        expect(await codesLeft('harbor')).toBe(2)
        expect(await codesLeft('lakeside')).toBe(0)
        expect((await database.selectFrom('device_logins').select('id').execute()).length).toBe(1)
        expect((await database.selectFrom('device_login_rates').select('bucket').execute()).length).toBe(1)
    })

    // A burst can leave a tenant more dead rows than one batch: rate windows from a holder rotating addresses, say. A
    // tenant whose batch came back full goes again, after every tenant has had its first, while the run's bound allows.
    it('gives a tenant whose batch came back full further batches, after every other tenant had its first', async () => {
        await codes('harbor', [60, 50, 40, 30, 20])
        await codes('lakeside', [60])
        const order: string[] = []
        const sweep = family.sweepLogins.bind(family)
        vi.spyOn(family, 'sweepLogins').mockImplementation(async (raw, tenantId, limit) => {
            order.push(tenantId === tenants.harbor.tenantId ? 'harbor' : 'lakeside')
            return sweep(raw, tenantId, limit)
        })
        const result = await runLoginSweep(db, { batch: 2 })
        expect(result).toMatchObject({ deleted: { cliLoginCodes: 6 }, tenantsRead: 2, more: false, stoppedBy: null })
        expect(order.slice(0, 2).sort()).toStrictEqual(['harbor', 'lakeside'])
        expect(order.slice(2)).toStrictEqual(['harbor', 'harbor'])
        expect(await codesLeft('harbor')).toBe(0)
    })

    it('counts every batch against its bound, says more remain when it stops, and the next run goes on', async () => {
        await codes('harbor', [60, 50, 40])
        await codes('lakeside', [60])
        const first = await runLoginSweep(db, { batch: 2, budget: { maxItems: 2, deadline: Number.POSITIVE_INFINITY } })
        expect(first).toMatchObject({ deleted: { cliLoginCodes: 3 }, stoppedBy: 'items', more: true })
        expect(await codesLeft('harbor')).toBe(1)
        const second = await runLoginSweep(db, { batch: 2 })
        expect(second).toMatchObject({ deleted: { cliLoginCodes: 1 }, more: false })
    })

    it('refuses a batch outside 1 to 10,000 before touching the database', async () => {
        await codes('harbor', [60])
        for (const batch of [0, 10_001, 1.5, Number.NaN]) {
            await expect(runLoginSweep(db, { batch })).rejects.toThrow(RangeError)
        }
        expect(await codesLeft('harbor')).toBe(1)
    })

    it('starts no more batches than its bound, nor after its deadline', async () => {
        await codes('harbor', [60])
        await codes('lakeside', [60])
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const one = await runLoginSweep(db, { budget: { maxItems: 1, deadline: Number.POSITIVE_INFINITY } })
        expect(one).toMatchObject({ deleted: { cliLoginCodes: 1 }, tenantsRead: 1, stoppedBy: 'items', more: true })
        const late = await runLoginSweep(db, { budget: { maxItems: 10, deadline: 5, clock: () => 5 } })
        expect(late).toMatchObject({ deleted: { cliLoginCodes: 0 }, tenantsRead: 0, stoppedBy: 'time', more: true })
        expect(warn.mock.calls.flat().join('\n')).toContain('no time was left in this tick to sweep any tenant')
    })

    it('skips a tenant whose batch fails, with a warning, and goes on with the others', async () => {
        await codes('harbor', [60])
        await codes('lakeside', [60])
        const sweep = family.sweepLogins.bind(family)
        vi.spyOn(family, 'sweepLogins').mockImplementation(async (raw, tenantId, limit) => {
            if (tenantId === tenants.harbor.tenantId) throw new Error('the statement timed out')
            return sweep(raw, tenantId, limit)
        })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const result = await runLoginSweep(db)
        expect(result).toMatchObject({ deleted: { cliLoginCodes: 1 }, tenantsRead: 2, tenantsFailed: 1, more: true })
        expect(warn.mock.calls.flat().join('\n')).toContain("a tenant's sweep failed and waits for a later tick")
        expect(await codesLeft('harbor')).toBe(1)
    })

    it.each([
        ['the database is unavailable', new DatabaseUnavailableError('unavailable', 'gone'), 'gone'],
        [
            "the server's role may not run the function",
            new Error('permission denied for function sssb_sweep_logins'),
            "the server's database role may not run sssb_sweep_logins",
        ],
    ])('stops at once when %s, since every tenant would fail the same way', async (_case, failure, said) => {
        await codes('harbor', [60])
        await codes('lakeside', [60])
        const sweep = vi.spyOn(family, 'sweepLogins').mockRejectedValue(failure)
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const result = await runLoginSweep(db)
        expect(result).toMatchObject({ tenantsRead: 1, tenantsFailed: 1, more: true })
        expect(sweep).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls.flat().join('\n')).toContain(said)
    })
})
