import { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { logLineMatches } from '../core/log-terms'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import type { DB } from '../db/schema'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { AUDIT_RETENTION_ACTOR, runAuditRetention } from './audit-retention'

/**
 * The tick's audit purge (safeinsights/sssb#982) over a database migrated to the framework's latest (migration 0038),
 * with two tenants of its own. What the function itself keeps to, on every engine and pass, is
 * ../db/audit-retention-proofs.ts's; this is the run around it: the period, the bound per tick, the audit rows it
 * records and the line it logs.
 */
const tmp = makeTestTmpDir('app-audit-retention-')
let database: Kysely<DB>
let db: DbPort
const tenants: Record<'harbor' | 'lakeside', { tenantId: string; orgId: string }> = {
    harbor: { tenantId: '', orgId: '' },
    lakeside: { tenantId: '', orgId: '' },
}
const DAY_MS = 86_400_000
const NOW = new Date('2026-06-01T00:00:00.000Z')
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY_MS)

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
    await database.deleteFrom('audit_events').execute()
    vi.restoreAllMocks()
})

/** `count` audit rows in the tenant's org, written `ages` days before NOW (one per age). */
async function seed(slug: keyof typeof tenants, ages: readonly number[]): Promise<void> {
    const { tenantId, orgId } = tenants[slug]
    await database
        .insertInto('audit_events')
        .values(
            ages.map((age, n) => ({
                tenant_id: tenantId,
                org_id: orgId,
                actor_user_id: 'fixture-person',
                action: 'membership.invited',
                subject_type: 'Membership',
                subject_id: `${slug}-${n}`,
                at: daysAgo(age).toISOString(),
            })),
        )
        .execute()
}

/** The tenant's rows by subject id, the purge's own audit rows apart. */
async function rowsOf(slug: keyof typeof tenants) {
    return database
        .selectFrom('audit_events')
        .select(['subject_id', 'actor_user_id', 'action', 'detail', 'org_id', 'subject_type'])
        .where('tenant_id', '=', tenants[slug].tenantId)
        .orderBy('at')
        .execute()
}

describe('the audit purge', () => {
    it('refuses a period below the floor whoever calls it, before touching the database', async () => {
        await seed('harbor', [4000])
        await expect(runAuditRetention(db, { retentionDays: 29, now: NOW })).rejects.toThrow(/at least 30/)
        expect((await rowsOf('harbor')).length).toBe(1)
    })

    it('does nothing where the deployment keeps its trail forever', async () => {
        await seed('harbor', [4000])
        expect(await runAuditRetention(db, { retentionDays: null, now: NOW })).toBe(null)
        expect((await rowsOf('harbor')).length).toBe(1)
    })

    it("deletes every tenant's rows older than the period, keeps the rest, and records and logs what it did", async () => {
        await seed('harbor', [400, 366, 365, 10])
        await seed('lakeside', [500, 1])
        const info = vi.spyOn(console, 'info').mockImplementation(() => {})
        const result = await runAuditRetention(db, { retentionDays: 365, now: NOW })
        expect(result).toEqual({
            retentionDays: 365,
            deleted: 3,
            tenantsRead: 2,
            tenantsPurged: 2,
            tenantsFailed: 0,
            more: false,
            stoppedBy: null,
        })
        // Exactly 365 days old is kept: only rows written before the cut-off go.
        const harbor = await rowsOf('harbor')
        expect(
            harbor.filter((row) => row.actor_user_id !== AUDIT_RETENTION_ACTOR).map((row) => row.subject_id),
        ).toEqual(['harbor-2', 'harbor-3'])
        const record = harbor.find((row) => row.actor_user_id === AUDIT_RETENTION_ACTOR)
        expect(record).toMatchObject({
            action: 'audit.purged',
            subject_type: 'AuditEvent',
            org_id: tenants.harbor.orgId,
            detail: { deleted: 2, retentionDays: 365 },
        })
        expect((await rowsOf('lakeside')).find((row) => row.actor_user_id === AUDIT_RETENTION_ACTOR)?.detail).toEqual({
            deleted: 1,
            retentionDays: 365,
        })
        const lines = info.mock.calls.map((call) => String(call[0]))
        expect(lines).toEqual(['SSSB audit retention: purged deleted=3 tenants=2 retentionDays=365 more=false'])
        expect(logLineMatches('auditPurged', lines[0]!)).toBe(true)
    })

    it('deletes at most a batch per tenant per run, says more remain, and the next run goes on', async () => {
        await seed('harbor', [900, 800, 700])
        vi.spyOn(console, 'info').mockImplementation(() => {})
        const first = await runAuditRetention(db, { retentionDays: 30, now: NOW, batch: 2 })
        expect(first).toMatchObject({ deleted: 2, more: true })
        expect(
            (await rowsOf('harbor')).filter((row) => row.action === 'membership.invited').map((row) => row.subject_id),
        ).toEqual(['harbor-2'])
        const second = await runAuditRetention(db, { retentionDays: 30, now: NOW, batch: 2 })
        expect(second).toMatchObject({ deleted: 1, more: false })
        // Its own audit rows are new, so a later run leaves them.
        const third = await runAuditRetention(db, { retentionDays: 30, now: NOW, batch: 2 })
        expect(third).toMatchObject({ deleted: 0, tenantsPurged: 0, more: false })
    })

    it('records nothing for a batch that held only its own earlier rows, so they do not keep it recording', async () => {
        const { tenantId, orgId } = tenants.harbor
        await database
            .insertInto('audit_events')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                actor_user_id: AUDIT_RETENTION_ACTOR,
                action: 'audit.purged',
                subject_type: 'AuditEvent',
                at: daysAgo(31).toISOString(),
            })
            .execute()
        vi.spyOn(console, 'info').mockImplementation(() => {})
        expect(await runAuditRetention(db, { retentionDays: 30, now: NOW })).toMatchObject({
            deleted: 1,
            tenantsPurged: 1,
        })
        expect(await rowsOf('harbor')).toEqual([])
    })

    it('cuts at the start of a UTC day, so a day of rows goes at once and a team gets one purge row a day', async () => {
        const { tenantId, orgId } = tenants.harbor
        // Now is noon; 30 days back is noon on 2 May, and the cut is that day's midnight.
        const noon = new Date('2026-06-01T12:00:00.000Z')
        await database
            .insertInto('audit_events')
            .values(
                ['2026-05-01T23:00:00.000Z', '2026-05-02T06:00:00.000Z'].map((at, n) => ({
                    tenant_id: tenantId,
                    org_id: orgId,
                    actor_user_id: 'fixture-person',
                    action: 'membership.invited',
                    subject_type: 'Membership',
                    subject_id: `day-${n}`,
                    at,
                })),
            )
            .execute()
        vi.spyOn(console, 'info').mockImplementation(() => {})
        expect(await runAuditRetention(db, { retentionDays: 30, now: noon })).toMatchObject({ deleted: 1 })
        const left = (await rowsOf('harbor')).filter((row) => row.action === 'membership.invited')
        expect(left.map((row) => row.subject_id)).toEqual(['day-1'])
    })

    it("stops at once when the server's role may not run the function, with one warning", async () => {
        await seed('harbor', [400])
        await seed('lakeside', [400])
        const purge = vi
            .spyOn(family, 'purgeAuditEvents')
            .mockRejectedValue(new Error('permission denied for function sssb_purge_audit_events'))
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const result = await runAuditRetention(db, { retentionDays: 30, now: NOW })
        expect(result).toMatchObject({ deleted: 0, tenantsRead: 1, tenantsFailed: 1, more: true })
        expect(purge).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls.flat().join('\n')).toContain(
            "the server's database role may not run sssb_purge_audit_events",
        )
    })

    it('logs nothing when nothing was old enough', async () => {
        await seed('harbor', [3])
        const info = vi.spyOn(console, 'info').mockImplementation(() => {})
        expect(await runAuditRetention(db, { retentionDays: 30, now: NOW })).toMatchObject({
            deleted: 0,
            tenantsRead: 2,
        })
        expect(info).not.toHaveBeenCalled()
    })

    it('gives a batch to no more tenants than its bound, nor after its deadline', async () => {
        await seed('harbor', [400])
        await seed('lakeside', [400])
        vi.spyOn(console, 'info').mockImplementation(() => {})
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const one = await runAuditRetention(db, {
            retentionDays: 30,
            now: NOW,
            budget: { maxItems: 1, deadline: Number.POSITIVE_INFINITY },
        })
        expect(one).toMatchObject({ deleted: 1, tenantsRead: 1, stoppedBy: 'items', more: true })
        const late = await runAuditRetention(db, {
            retentionDays: 30,
            now: NOW,
            budget: { maxItems: 10, deadline: 5, clock: () => 5 },
        })
        expect(late).toMatchObject({ deleted: 0, tenantsRead: 0, stoppedBy: 'time', more: true })
        expect(warn.mock.calls.flat().join('\n')).toContain('no time was left in this tick to purge any tenant')
    })

    it('skips a tenant whose batch fails, with a warning, and goes on with the others', async () => {
        await seed('harbor', [400])
        await seed('lakeside', [400])
        const purge = family.purgeAuditEvents.bind(family)
        vi.spyOn(family, 'purgeAuditEvents').mockImplementation(async (raw, tenantId, batch, then) => {
            if (tenantId === tenants.harbor.tenantId) throw new Error('the statement timed out')
            return purge(raw, tenantId, batch, then)
        })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.spyOn(console, 'info').mockImplementation(() => {})
        const result = await runAuditRetention(db, { retentionDays: 30, now: NOW })
        expect(result).toMatchObject({ deleted: 1, tenantsRead: 2, tenantsFailed: 1, more: true })
        expect(warn.mock.calls.flat().join('\n')).toContain("a tenant's purge failed and waits for a later tick")
        expect((await rowsOf('harbor')).length).toBe(1)
    })
})
