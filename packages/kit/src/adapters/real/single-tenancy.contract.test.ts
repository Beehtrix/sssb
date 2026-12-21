import { randomUUID } from 'node:crypto'
import { type Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { appRoles } from '../../db/app-roles'
import { family } from '../../db/family'
import { orgIdForSlug } from '../../db/org-lookup'
import { dropPassRole, grantAppRoles, type Login } from '../../db/owner-pass'
import type { DB } from '../../db/schema'
import { provisionSingleTenancy } from '../../db/single-tenancy'
import { tenantIdForSlug } from '../../db/tenant-lookup'
import { runWithTenant } from '../../db/with-tenant'
import type { DbPort } from '../../ports/db'
import type { AuthSettings } from '../auth-tenancy'
import { EMULATED_ARNS } from './contract-data-api'
import { startContractServer, type ContractServer } from './contract-postgres'
import { createRealDataApiDb } from './db-data-api'
import { dbPortFor } from './db-port'
import { RdsDataEmulator } from './rds-data-emulator'

/**
 * The Migrator's single-tenancy step on real Postgres (safeinsights/sssb#1134): what the deployed handler runs
 * (./migrate-handler.ts), the migrations and then `provisionSingleTenancy`, on a database made empty first, through
 * both transports (`pg`, and the RDS Data API through its emulator) and as both kinds of login (a superuser, and a
 * non-superuser owner as Aurora's master user is, ../../db/owner-pass.ts). Each makes a fresh database, runs the step
 * twice, and reads back what a sign-in reads: the tenant by its slug, the home org by its slug in it.
 */

const SETTINGS: Pick<AuthSettings, 'tenancy' | 'orgSource'> = {
    tenancy: { kind: 'single', tenantSlug: 'harbor' },
    orgSource: { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' },
}

let server: ContractServer

beforeAll(async () => {
    server = await startContractServer('sssb-single-tenancy')
}, 120_000)

afterAll(async () => {
    await server?.stop()
})

/** A connection through one transport, with the migrations run the way that transport's Migrator runs them. */
interface Opened {
    port: DbPort
    close(): Promise<void>
}

const TRANSPORTS: Record<'pg' | 'data-api', (login: Login) => Opened> = {
    pg: (login) => {
        const db = server.connect(login)
        return { port: dbPortFor(db), close: () => db.destroy() }
    },
    'data-api': (login) => {
        const emulator = new RdsDataEmulator(server.urlFor(login.database, login))
        const port = createRealDataApiDb({ ...EMULATED_ARNS, database: login.database, client: emulator })
        return {
            port,
            close: async () => {
                await port.getDb().destroy()
                await emulator.close()
            },
        }
    },
}

/**
 * A fresh, empty database, and the login that migrates it: the superuser, or a non-superuser owner made for it as the
 * owner pass makes one (LOGIN CREATEROLE CREATEDB, the creator's ADMIN on `app_user` and the app's named roles where
 * they exist), who creates the database and so owns what its migrations make. `teardown` drops both; a setup that fails
 * part way runs it too, so a reused server keeps no role that may log in.
 */
async function freshDatabase(as: 'superuser' | 'owner'): Promise<{ login: Login; teardown(): Promise<void> }> {
    const stamp = `${Date.now()}_${randomUUID().slice(0, 8)}`
    const database = `sssb_single_tenancy_${as}_${stamp}`
    const owner = `sssb_tenancy_owner_${stamp}`
    const admin = server.connectAsSuperuser(server.maintenanceDatabase)
    const teardown = async () => {
        try {
            await sql`DROP DATABASE IF EXISTS ${sql.id(database)} WITH (FORCE)`.execute(admin)
            if (as === 'owner') await dropPassRole(admin, owner)
        } finally {
            await admin.destroy()
        }
    }
    try {
        if (as === 'superuser') {
            await server.recreateDatabase(database)
            return { login: { ...server.superuser, database }, teardown }
        }
        const login = { user: owner, password: randomUUID(), database }
        await sql`CREATE ROLE ${sql.id(owner)} LOGIN CREATEROLE CREATEDB NOSUPERUSER PASSWORD ${sql.lit(login.password)}`.execute(
            admin,
        )
        await grantAppRoles(admin, owner, await appRoles())
        const appUser = await sql<{
            n: number
        }>`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'app_user'`.execute(admin)
        if (appUser.rows[0]!.n > 0) {
            await sql`GRANT app_user TO ${sql.id(owner)} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`.execute(admin)
        }
        const bootstrap = server.connect({ ...login, database: server.maintenanceDatabase })
        try {
            await sql`CREATE DATABASE ${sql.id(database)}`.execute(bootstrap)
        } finally {
            await bootstrap.destroy()
        }
        return { login, teardown }
    } catch (error) {
        await teardown().catch(() => undefined)
        throw error
    }
}

/** Every tenant and org row, as a sign-in and the header would read them. */
async function rows(db: Kysely<DB>) {
    const tenants = await db.selectFrom('tenants').select(['id', 'slug', 'name']).orderBy('slug').execute()
    const orgs = await db
        .selectFrom('organizations')
        .select(['id', 'tenant_id', 'slug', 'name', 'provider_org_id'])
        .orderBy('slug')
        .execute()
    return { tenants, orgs }
}

/** The Migrator's run, as the handler makes it: the migrations, then the step. */
async function migratorRun(port: DbPort, settings = SETTINGS) {
    await port.migrateToLatest()
    return provisionSingleTenancy(port.getDb(), settings)
}

describe.each(['pg', 'data-api'] as const)('the single-tenancy step through the %s transport', (transport) => {
    test.each(['superuser', 'owner'] as const)(
        'as the %s: a fresh database is ready to sign in to, and a second run changes nothing',
        async (as) => {
            const fresh = await freshDatabase(as)
            const { port, close } = TRANSPORTS[transport](fresh.login)
            try {
                // The connection really is the login the case names: a non-superuser owner, or a superuser.
                const self = await sql<{ rolsuper: boolean; user: string }>`
                    SELECT rolsuper, current_user AS user FROM pg_roles WHERE rolname = current_user`.execute(
                    port.getDb(),
                )
                expect(self.rows[0]).toEqual({ rolsuper: as === 'superuser', user: fresh.login.user })

                expect(await migratorRun(port)).toEqual({
                    tenant: { slug: 'harbor', row: 'created' },
                    homeOrg: { slug: 'depot', row: 'created' },
                })
                const first = await rows(port.getDb())
                expect(first.tenants).toEqual([{ id: expect.any(String), slug: 'harbor', name: 'harbor' }])
                expect(first.orgs).toEqual([
                    {
                        id: expect.any(String),
                        tenant_id: first.tenants[0]!.id,
                        slug: 'depot',
                        name: 'depot',
                        provider_org_id: null,
                    },
                ])
                // What a sign-in under this tenancy resolves: the tenant by its slug, the home org by its slug in it.
                const tenantId = await tenantIdForSlug(port, 'harbor')
                expect(tenantId).toBe(first.tenants[0]!.id)
                expect(await orgIdForSlug(port, tenantId!, 'depot')).toBe(first.orgs[0]!.id)
                // The rows belong to the tenancy: a request in that tenant reads its home org as app_user.
                const seen = await runWithTenant(port.getDb(), tenantId!, (trx) =>
                    trx.selectFrom('organizations').select('slug').where('tenant_id', '=', tenantId!).execute(),
                )
                expect(seen).toEqual([{ slug: 'depot' }])

                // A second run (the next deploy) keeps both rows as they are.
                expect(await migratorRun(port)).toEqual({
                    tenant: { slug: 'harbor', row: 'kept' },
                    homeOrg: { slug: 'depot', row: 'kept' },
                })
                expect(await rows(port.getDb())).toEqual(first)

                // A row an operator renamed since keeps its name: the step never changes a row that exists.
                await port.getDb().updateTable('tenants').set({ name: 'Harbor Site' }).execute()
                await port.getDb().updateTable('organizations').set({ name: 'The Depot' }).execute()
                expect(await migratorRun(port)).toEqual({
                    tenant: { slug: 'harbor', row: 'kept' },
                    homeOrg: { slug: 'depot', row: 'kept' },
                })
                const renamed = await rows(port.getDb())
                expect(renamed.tenants.map(({ id, name }) => ({ id, name }))).toEqual([
                    { id: first.tenants[0]!.id, name: 'Harbor Site' },
                ])
                expect(renamed.orgs.map(({ id, name }) => ({ id, name }))).toEqual([
                    { id: first.orgs[0]!.id, name: 'The Depot' },
                ])
            } finally {
                await close()
                await fresh.teardown()
            }
        },
    )

    test('refuses a slug that names no row where others exist, and makes nothing', async () => {
        const fresh = await freshDatabase('owner')
        const { port, close } = TRANSPORTS[transport](fresh.login)
        try {
            await migratorRun(port)
            const before = await rows(port.getDb())
            // A changed or mistyped home org slug: the tenant holds an org, so a new, empty one would take everyone in.
            const movedOrg = { ...SETTINGS, orgSource: { ...SETTINGS.orgSource, homeOrgSlug: 'annex' } }
            await expect(migratorRun(port, movedOrg)).rejects.toThrow(
                /AUTH_HOME_ORG_SLUG is "annex", but tenant "harbor" holds the orgs "depot"/,
            )
            // A changed tenant slug: the database holds a tenant, so a new, empty one would take everyone in.
            const movedTenant = { ...SETTINGS, tenancy: { kind: 'single' as const, tenantSlug: 'lakeside' } }
            await expect(migratorRun(port, movedTenant)).rejects.toThrow(
                /AUTH_TENANT_SLUG is "lakeside", but the database's tenants are "harbor"/,
            )
            expect(await rows(port.getDb())).toEqual(before)
            // A tenant an operator inserted by hand, with no org yet, gets its home org.
            await port.getDb().insertInto('tenants').values({ slug: 'lakeside', name: 'Lakeside' }).execute()
            expect(await migratorRun(port, movedTenant)).toEqual({
                tenant: { slug: 'lakeside', row: 'kept' },
                homeOrg: { slug: 'depot', row: 'created' },
            })
        } finally {
            await close()
            await fresh.teardown()
        }
    })

    test('makes nothing under any other auth settings', async () => {
        const fresh = await freshDatabase('superuser')
        const { port, close } = TRANSPORTS[transport](fresh.login)
        try {
            const others: Pick<AuthSettings, 'tenancy' | 'orgSource'>[] = [
                { tenancy: { kind: 'multi' }, orgSource: { kind: 'provider' } },
                { tenancy: { kind: 'single', tenantSlug: 'harbor' }, orgSource: { kind: 'provider' } },
            ]
            for (const settings of others) expect(await migratorRun(port, settings)).toBeNull()
            expect(await rows(port.getDb())).toEqual({ tenants: [], orgs: [] })
        } finally {
            await close()
            await fresh.teardown()
        }
    })
})

test("is the migrating owner's to run: app_user, inside a tenant's transaction, may not make a tenant", async () => {
    const fresh = await freshDatabase('owner')
    const { port, close } = TRANSPORTS.pg(fresh.login)
    try {
        await migratorRun(port)
        const tenantId = (await tenantIdForSlug(port, 'harbor'))!
        await expect(
            runWithTenant(port.getDb(), tenantId, (trx) =>
                trx.insertInto('tenants').values({ slug: 'lakeside', name: 'lakeside' }).execute(),
            ),
        ).rejects.toThrow(/permission denied for table tenants/)
    } finally {
        await close()
        await fresh.teardown()
    }
})

describe('the single-tenancy step on pg, under failure and contention', () => {
    test('makes neither row when the second insert fails', async () => {
        const fresh = await freshDatabase('superuser')
        const { port, close } = TRANSPORTS.pg(fresh.login)
        try {
            await port.migrateToLatest()
            await sql`
                CREATE FUNCTION refuse_org() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'no org today'; END $$`.execute(port.getDb())
            await sql`CREATE TRIGGER refuse_org BEFORE INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION refuse_org()`.execute(
                port.getDb(),
            )
            await expect(provisionSingleTenancy(port.getDb(), SETTINGS)).rejects.toThrow(/no org today/)
            expect(await rows(port.getDb())).toEqual({ tenants: [], orgs: [] })
        } finally {
            await close()
            await fresh.teardown()
        }
    })

    test('two runs at once make each row once', async () => {
        const fresh = await freshDatabase('owner')
        const { port, close } = TRANSPORTS.pg(fresh.login)
        try {
            await port.migrateToLatest()
            const results = await Promise.all([
                provisionSingleTenancy(port.getDb(), SETTINGS),
                provisionSingleTenancy(port.getDb(), SETTINGS),
            ])
            expect(results.map((result) => result?.tenant.row).sort()).toEqual(['created', 'kept'])
            expect(results.map((result) => result?.homeOrg.row).sort()).toEqual(['created', 'kept'])
            const after = await rows(port.getDb())
            expect(after.tenants.map((t) => t.slug)).toEqual(['harbor'])
            expect(after.orgs.map((o) => o.slug)).toEqual(['depot'])
        } finally {
            await close()
            await fresh.teardown()
        }
    })

    test('a run waits for one already deciding, and decides from what it committed', async () => {
        const fresh = await freshDatabase('owner')
        const { port, close } = TRANSPORTS.pg(fresh.login)
        try {
            await port.migrateToLatest()
            // A run with another tenant slug, halfway through: it holds the step's lock and has made its tenant.
            let release!: () => void
            const released = new Promise<void>((resolve) => (release = resolve))
            let holding!: () => void
            const held = new Promise<void>((resolve) => (holding = resolve))
            const first = port
                .getDb()
                .transaction()
                .execute(async (trx) => {
                    await family.lockKey(trx, 'sssb:single-tenancy-provisioning')
                    await trx.insertInto('tenants').values({ slug: 'lakeside', name: 'lakeside' }).execute()
                    holding()
                    await released
                })
            await held
            const second = provisionSingleTenancy(port.getDb(), SETTINGS)
            // Left running while the first holds the lock: without it, it would read an empty database and make
            // "harbor" beside "lakeside".
            await new Promise((resolve) => setTimeout(resolve, 300))
            release()
            await first
            await expect(second).rejects.toThrow(
                /AUTH_TENANT_SLUG is "harbor", but the database's tenants are "lakeside"/,
            )
            expect((await rows(port.getDb())).tenants.map((t) => t.slug)).toEqual(['lakeside'])
        } finally {
            await close()
            await fresh.teardown()
        }
    })
})
