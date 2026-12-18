import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { ScheduleSpec } from '../core/schedules'
import type { JobsPort, SubmittedJob } from '../ports/jobs'

// The fixture's jobs seam, plus a `teamSchedules` export naming one of its app kinds (and two entries the tick must
// leave out: a framework kind, and a spec that does not parse). Mocked before anything imports the seam, so the
// seeder's reconcile reads it too.
const DAILY: ScheduleSpec = { type: 'daily', atUtcHour: 2, atUtcMinute: 0 }
vi.mock('@sssb/app-config/jobs', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    teamSchedules: {
        'sweep-dockets': DAILY,
        'digest-email': { type: 'interval', everyMinutes: 60 },
        'quiet-dockets': { type: 'daily', atUtcHour: 99, atUtcMinute: 0 },
    },
}))

// Point all fake-adapter state at a throwaway dir BEFORE importing anything that touches pglite.
const tmp = makeTestTmpDir('app-team-schedules-db-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

function stubJobs(): { port: JobsPort; calls: SubmittedJob[] } {
    const calls: SubmittedJob[] = []
    return {
        port: {
            async start(job) {
                calls.push(job)
            },
        },
        calls,
    }
}

async function tenantId(slug: string): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const row = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', slug)
        .executeTakeFirstOrThrow()
    return row.id
}

/** Every schedule of `kind` in the world, by team slug. */
async function schedulesOf(kind: string) {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    return fakeDb
        .getDb()
        .selectFrom('job_schedules')
        .innerJoin('organizations', 'organizations.id', 'job_schedules.org_id')
        .select([
            'organizations.slug as org',
            'job_schedules.id as id',
            'job_schedules.spec as spec',
            'job_schedules.next_run_at as nextRunAt',
            'job_schedules.created_by as createdBy',
            'job_schedules.enabled as enabled',
        ])
        .where('job_schedules.kind', '=', kind)
        .orderBy('organizations.slug')
        .execute()
}

async function addTeam(tenantSlug: string, slug: string): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    const row = await fakeDb
        .getDb()
        .insertInto('organizations')
        .values({ tenant_id: await tenantId(tenantSlug), slug, name: slug })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

describe("the jobs seam's teamSchedules", () => {
    test('teamScheduleEntries keeps app kinds with a spec that parses, and leaves out the rest', async () => {
        const { teamScheduleEntries } = await import('../core/jobs')
        expect(teamScheduleEntries()).toEqual([{ kind: 'sweep-dockets', spec: DAILY }])
    })

    test("the seeder gives every seeded team one, first due at the kind's next slot, from the scheduler", async () => {
        const rows = await schedulesOf('sweep-dockets')
        expect(rows.map((row) => row.org)).toEqual(['annex', 'depot', 'steward', 'wharf'])
        for (const row of rows) {
            expect(row.spec).toEqual(DAILY)
            expect(row.createdBy).toBe('system:scheduler')
            expect(row.enabled).toBe(true)
            const next = new Date(row.nextRunAt)
            expect([next.getUTCHours(), next.getUTCMinutes()]).toEqual([2, 0])
        }
        // Nothing for the kinds it left out.
        expect(await schedulesOf('quiet-dockets')).toEqual([])
    })

    test('the tick gives a team created later its schedule, which fires at its slot, once', async () => {
        const { runDueSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const orgId = await addTeam('harbor', 'fixture-later-team')
        const now = new Date('2031-03-04T10:00:00.000Z')

        const first = stubJobs()
        await runDueSchedules(fakeDb, first.port, now)
        const created = (await schedulesOf('sweep-dockets')).filter((row) => row.org === 'fixture-later-team')
        expect(created).toHaveLength(1)
        expect(new Date(created[0]!.nextRunAt).toISOString()).toBe('2031-03-05T02:00:00.000Z')
        expect(first.calls.filter((call) => call.orgId === orgId)).toEqual([])

        const later = stubJobs()
        await runDueSchedules(fakeDb, later.port, new Date('2031-03-05T02:01:00.000Z'))
        await runDueSchedules(fakeDb, later.port, new Date('2031-03-05T02:02:00.000Z'))
        const fired = later.calls.filter((call) => call.orgId === orgId)
        expect(fired.map((call) => call.kind)).toEqual(['sweep-dockets'])
        // And the reconcile made no second schedule for any team.
        const perTeam = (await schedulesOf('sweep-dockets')).map((row) => row.org)
        expect(new Set(perTeam).size).toBe(perTeam.length)
    })

    test('reconcileTeamSchedules adds none beside a schedule of the kind that a team already has', async () => {
        const { reconcileTeamSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        const orgId = await addTeam('harbor', 'fixture-own-schedule')
        // The team's own schedule of the kind, made another way (an app's route, the seed): its id is not the derived one.
        await fakeDb
            .getDb()
            .insertInto('job_schedules')
            .values({
                tenant_id: harbor,
                org_id: orgId,
                kind: 'sweep-dockets',
                spec: { type: 'weekly', utcDay: 1, atUtcHour: 9, atUtcMinute: 0 },
                next_run_at: new Date('2031-01-06T09:00:00.000Z'),
                enabled: false,
                created_by: 'fixture-admin',
            })
            .execute()

        const created = await fakeDb.withTenant(harbor, (trx) =>
            reconcileTeamSchedules(trx, harbor, new Date('2031-01-01T00:00:00.000Z')),
        )
        expect(created).toBe(0)
        const own = (await schedulesOf('sweep-dockets')).filter((row) => row.org === 'fixture-own-schedule')
        expect(own).toHaveLength(1)
        expect(own[0]!.enabled).toBe(false)
    })

    test('reconcileTeamSchedules writes only the tenant it is given, and a second run writes nothing', async () => {
        const { reconcileTeamSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const lakeside = await tenantId('lakeside')
        await addTeam('harbor', 'fixture-harbor-unscheduled')
        await addTeam('lakeside', 'fixture-lakeside-unscheduled')
        const now = new Date('2031-01-01T00:00:00.000Z')

        const first = await fakeDb.withTenant(lakeside, (trx) => reconcileTeamSchedules(trx, lakeside, now))
        const again = await fakeDb.withTenant(lakeside, (trx) => reconcileTeamSchedules(trx, lakeside, now))
        expect([first, again]).toEqual([1, 0])
        const orgs = (await schedulesOf('sweep-dockets')).map((row) => row.org)
        expect(orgs).toContain('fixture-lakeside-unscheduled')
        expect(orgs).not.toContain('fixture-harbor-unscheduled')
    })
})

describe('ensureTeamSchedule', () => {
    test('gives one team a schedule of a kind once, under the id the reconcile would use', async () => {
        const { ensureTeamSchedule, reconcileTeamSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        const orgId = await addTeam('harbor', 'fixture-opted-in')
        const input = {
            tenantId: harbor,
            orgId,
            kind: 'export-dockets',
            spec: { type: 'weekly', utcDay: 5, atUtcHour: 16, atUtcMinute: 30 } satisfies ScheduleSpec,
            createdBy: 'fixture-admin',
            now: new Date('2031-01-01T00:00:00.000Z'),
        }
        const made = await fakeDb.withTenant(harbor, async (trx) => [
            await ensureTeamSchedule(trx, input),
            await ensureTeamSchedule(trx, input),
        ])
        expect(made).toEqual([true, false])
        const rows = (await schedulesOf('export-dockets')).filter((row) => row.org === 'fixture-opted-in')
        expect(rows).toHaveLength(1)
        expect(rows[0]!.createdBy).toBe('fixture-admin')
        expect(new Date(rows[0]!.nextRunAt).toISOString()).toBe('2031-01-03T16:30:00.000Z')

        // The reconcile, for the kind it declares, takes the same id: an insert racing it conflicts and does nothing.
        await fakeDb.withTenant(harbor, async (trx) => {
            await ensureTeamSchedule(trx, { ...input, kind: 'sweep-dockets', spec: DAILY, createdBy: 'fixture-admin' })
            await reconcileTeamSchedules(trx, harbor, input.now)
        })
        const sweep = (await schedulesOf('sweep-dockets')).filter((row) => row.org === 'fixture-opted-in')
        expect(sweep.map((row) => row.createdBy)).toEqual(['fixture-admin'])
    })

    test('refuses a spec that would never run, before writing anything', async () => {
        const { ensureTeamSchedule } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        const orgId = await addTeam('harbor', 'fixture-bad-spec')
        await expect(
            fakeDb.withTenant(harbor, (trx) =>
                ensureTeamSchedule(trx, {
                    tenantId: harbor,
                    orgId,
                    kind: 'export-dockets',
                    spec: { type: 'interval', everyMinutes: 0 } as ScheduleSpec,
                    createdBy: 'fixture-admin',
                    now: new Date(),
                }),
            ),
        ).rejects.toThrow()
        expect((await schedulesOf('export-dockets')).filter((row) => row.org === 'fixture-bad-spec')).toEqual([])
    })
})

describe('the reconcile is bounded and cannot fail the tick', () => {
    test('ensureTeamSchedule refuses a team of another tenant, and writes nothing', async () => {
        const { ensureTeamSchedule } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        const elsewhere = await addTeam('lakeside', 'fixture-other-tenant-team')
        await expect(
            fakeDb.withTenant(harbor, (trx) =>
                ensureTeamSchedule(trx, {
                    tenantId: harbor,
                    orgId: elsewhere,
                    kind: 'export-dockets',
                    spec: DAILY,
                    createdBy: 'fixture-admin',
                    now: new Date(),
                }),
            ),
        ).rejects.toThrow(/no team/)
        expect((await schedulesOf('export-dockets')).filter((row) => row.org === 'fixture-other-tenant-team')).toEqual(
            [],
        )
    })

    test('a reconcile told to stop creates nothing, and the next one catches up', async () => {
        const { reconcileTeamSchedules } = await import('./schedules')
        const { teamScheduleEntries } = await import('../core/jobs')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        await addTeam('harbor', 'fixture-out-of-time')
        const now = new Date('2031-01-01T00:00:00.000Z')
        const stopped = await fakeDb.withTenant(harbor, (trx) =>
            reconcileTeamSchedules(trx, harbor, now, teamScheduleEntries(), () => false),
        )
        expect(stopped).toBe(0)
        expect((await schedulesOf('sweep-dockets')).map((row) => row.org)).not.toContain('fixture-out-of-time')
        await fakeDb.withTenant(harbor, (trx) => reconcileTeamSchedules(trx, harbor, now))
        expect((await schedulesOf('sweep-dockets')).map((row) => row.org)).toContain('fixture-out-of-time')
    })

    test('the database being unavailable during a reconcile still stops the tick, and is thrown', async () => {
        const { runDueSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const { DatabaseUnavailableError } = await import('../ports/errors')
        await addTeam('harbor', 'fixture-reconcile-unavailable')
        const real = fakeDb.withTenant.bind(fakeDb)
        const withTenant: typeof fakeDb.withTenant = (id, fn) =>
            (new Error().stack ?? '').includes('reconcileForTick')
                ? Promise.reject(new DatabaseUnavailableError('throttled'))
                : real(id, fn)
        await expect(
            runDueSchedules({ ...fakeDb, withTenant }, stubJobs().port, new Date('2032-01-01T00:00:00.000Z')),
        ).rejects.toBeInstanceOf(DatabaseUnavailableError)
    })

    test('a reconcile inserts in chunks of a hundred, asking before each, and the next one finishes', async () => {
        const { reconcileTeamSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        for (let i = 0; i < 45; i++) await addTeam('harbor', `fixture-chunk-${i}`)
        const kinds = ['export-dockets', 'flaky-dockets', 'quiet-dockets'].map((kind) => ({ kind, spec: DAILY }))
        const now = new Date('2031-01-01T00:00:00.000Z')
        let asked = 0
        const first = await fakeDb.withTenant(harbor, (trx) =>
            reconcileTeamSchedules(trx, harbor, now, kinds, () => asked++ === 0),
        )
        expect(first).toBe(100)
        const rest = await fakeDb.withTenant(harbor, (trx) => reconcileTeamSchedules(trx, harbor, now, kinds))
        expect(first + rest).toBeGreaterThanOrEqual(45 * 3)
        const chunked = (await schedulesOf('flaky-dockets')).filter((row) => row.org.startsWith('fixture-chunk-'))
        expect(chunked).toHaveLength(45)
    })

    test('a pair whose derived id another row took (its kind changed) still gets a schedule, under a fresh id', async () => {
        const { ensureTeamSchedule, reconcileTeamSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        const harbor = await tenantId('harbor')
        const orgId = await addTeam('harbor', 'fixture-moved-schedule')
        const now = new Date('2031-01-01T00:00:00.000Z')
        await fakeDb.withTenant(harbor, async (trx) => {
            await ensureTeamSchedule(trx, {
                tenantId: harbor,
                orgId,
                kind: 'export-dockets',
                spec: DAILY,
                createdBy: 'fixture-admin',
                now,
            })
            await trx.updateTable('job_schedules').set({ kind: 'noop-moved' }).where('org_id', '=', orgId).execute()
        })
        const made = await fakeDb.withTenant(harbor, (trx) =>
            reconcileTeamSchedules(trx, harbor, now, [{ kind: 'export-dockets', spec: DAILY }]),
        )
        expect(made).toBeGreaterThanOrEqual(1)
        expect(
            (await schedulesOf('export-dockets')).filter((row) => row.org === 'fixture-moved-schedule'),
        ).toHaveLength(1)
    })

    test("a reconcile that fails is logged, and the tick still lists and fires the tenant's due schedules", async () => {
        const { runDueSchedules } = await import('./schedules')
        const { fakeDb } = await import('../adapters/fake/db')
        await addTeam('harbor', 'fixture-reconcile-fails')
        // The tick's first transaction for a tenant is its reconcile: fail every reconcile, pass everything else.
        let reconciles = 0
        const real = fakeDb.withTenant.bind(fakeDb)
        const withTenant: typeof fakeDb.withTenant = (id, fn) => {
            if ((new Error().stack ?? '').includes('reconcileForTick')) {
                reconciles += 1
                return Promise.reject(new Error('deadlock detected'))
            }
            return real(id, fn)
        }
        const failing = { ...fakeDb, withTenant }
        const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const jobs = stubJobs()
        const result = await runDueSchedules(failing, jobs.port, new Date('2032-06-01T12:00:00.000Z'))
        expect(reconciles).toBeGreaterThan(0)
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/SSSB scheduler: teamSchedules.*deadlock detected/))
        // The seeded teams' schedules were due long before: they fired, though every reconcile failed.
        expect(result.spawned).toBeGreaterThan(0)
        expect((await schedulesOf('sweep-dockets')).map((row) => row.org)).not.toContain('fixture-reconcile-fails')
        warn.mockRestore()
    })
})
