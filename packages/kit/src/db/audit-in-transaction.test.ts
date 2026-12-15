import { setTimeout } from 'node:timers/promises'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient } from '../core/inbound-email'
import type { Alongside, DbPort } from '../ports/db'
import { orgIdForSlug } from './org-lookup'
import { tenantIdForSlug } from './tenant-lookup'

/**
 * The audit row commits with the change it describes, or neither does (safeinsights/sssb#613): the writer itself, the
 * fake database's refusal of a transaction inside a transaction, and each of SSSB's own writes that record alongside.
 */
const tmp = makeTestTmpDir('app-audit-in-trx-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

async function world(): Promise<{ db: DbPort; tenantId: string; orgId: string; lakeside: string }> {
    const { fakeDb: db } = await import('../adapters/fake/db')
    await db.ready()
    const tenantId = await tenantIdForSlug(db, 'harbor')
    const lakeside = await tenantIdForSlug(db, 'lakeside')
    if (!tenantId || !lakeside) throw new Error('the seed has no such tenant')
    const orgId = await orgIdForSlug(db, tenantId, 'depot')
    if (!orgId) throw new Error('the seed has no such org')
    return { db, tenantId, orgId, lakeside }
}

async function events(db: DbPort, action: string): Promise<{ subject_id: string | null; tenant_id: string }[]> {
    return db
        .getDb()
        .selectFrom('audit_events')
        .select(['subject_id', 'tenant_id'])
        .where('action', '=', action)
        .orderBy('at')
        .execute()
}

/** Runs `work` while the database refuses any new audit row of `action`, as a full disk or a broken rule would. */
async function refusingAudit<T>(db: DbPort, action: string, work: () => Promise<T>): Promise<T> {
    const raw = db.getDb()
    await sql`ALTER TABLE audit_events ADD CONSTRAINT refuse_for_test CHECK (action <> ${sql.lit(action)}) NOT VALID`.execute(
        raw,
    )
    try {
        return await work()
    } finally {
        await sql`ALTER TABLE audit_events DROP CONSTRAINT refuse_for_test`.execute(raw)
    }
}

const EVENT = { actorUserId: 'user-ada', action: 'membership.invited', subjectType: 'Membership' } as const

describe('recordAuditEventIn', () => {
    test("writes the row in the transaction's own tenant, with the mutation", async () => {
        const { db, orgId, tenantId } = await world()
        const { recordAuditEventIn } = await import('./audit')
        await db.withTenant(tenantId, async (trx) => {
            await trx.updateTable('organizations').set({ name: 'Both' }).where('id', '=', orgId).execute()
            await recordAuditEventIn(db, trx, { ...EVENT, orgId, subjectId: 'in-both' })
        })
        expect(await events(db, EVENT.action)).toContainEqual({ subject_id: 'in-both', tenant_id: tenantId })
    })

    test('a mutation that fails after it leaves neither', async () => {
        const { db, orgId, tenantId } = await world()
        const { recordAuditEventIn } = await import('./audit')
        const before = await db.getDb().selectFrom('organizations').select('name').where('id', '=', orgId).execute()
        await expect(
            db.withTenant(tenantId, async (trx) => {
                await trx.updateTable('organizations').set({ name: 'Neither' }).where('id', '=', orgId).execute()
                await recordAuditEventIn(db, trx, { ...EVENT, orgId, subjectId: 'in-neither' })
                throw new Error('the next write failed')
            }),
        ).rejects.toThrow('the next write failed')
        expect((await events(db, EVENT.action)).map((row) => row.subject_id)).not.toContain('in-neither')
        expect(await db.getDb().selectFrom('organizations').select('name').where('id', '=', orgId).execute()).toEqual(
            before,
        )
    })

    test('a refused detail takes the mutation with it', async () => {
        const { db, orgId, tenantId } = await world()
        const { recordAuditEventIn } = await import('./audit')
        await expect(
            db.withTenant(tenantId, async (trx) => {
                await trx.updateTable('organizations').set({ name: 'Refused' }).where('id', '=', orgId).execute()
                await recordAuditEventIn(db, trx, { ...EVENT, orgId, detail: { token: 'sekret' } })
            }),
        ).rejects.toThrow('names a secret')
        const org = await db.getDb().selectFrom('organizations').select('name').where('id', '=', orgId).execute()
        expect(org).not.toEqual([{ name: 'Refused' }])
    })

    test('takes no tenant: not in the types, and not past them, even the right one', async () => {
        const { db, orgId, tenantId, lakeside } = await world()
        const { recordAuditEventIn } = await import('./audit')
        for (const named of [lakeside, tenantId]) {
            await expect(
                db.withTenant(tenantId, (trx) =>
                    // @ts-expect-error the tenant is the transaction's: there is none to pass
                    recordAuditEventIn(db, trx, { ...EVENT, orgId, tenantId: named, subjectId: 'named' }),
                ),
            ).rejects.toThrow('takes no tenantId')
        }
        expect((await events(db, EVENT.action)).map((row) => row.subject_id)).not.toContain('named')
    })

    test('outside withTenant there is no tenant, so the database refuses the row', async () => {
        const { db, orgId } = await world()
        const { recordAuditEventIn } = await import('./audit')
        await expect(
            db
                .getDb()
                .transaction()
                .execute((trx) => recordAuditEventIn(db, trx, { ...EVENT, orgId, subjectId: 'no-tenant' })),
        ).rejects.toThrow(/tenant_id/)
    })

    test('two events of one transaction keep the order they were written in', async () => {
        const { db, orgId, tenantId } = await world()
        const { recordAuditEventIn } = await import('./audit')
        // As on a real database: no world clock, so the database's own.
        const real: DbPort = { ...db }
        delete real.now
        const subjects = ['order-1', 'order-2', 'order-3', 'order-4']
        await db.withTenant(tenantId, async (trx) => {
            for (const subjectId of subjects) {
                await recordAuditEventIn(real, trx, { ...EVENT, orgId, subjectId })
                // pglite's clock moves by the millisecond, a server's by the microsecond.
                await setTimeout(3)
            }
        })
        const rows = await sql<{ subject_id: string; at: string }>`
            SELECT subject_id, at::text AS at FROM audit_events WHERE subject_id LIKE 'order-%' ORDER BY at
        `.execute(db.getDb())
        expect(rows.rows.map((row) => row.subject_id)).toEqual(subjects)
        expect(new Set(rows.rows.map((row) => row.at)).size).toBe(subjects.length)
    })
})

describe('the fake database refuses a transaction inside a transaction', () => {
    const REFUSED = /asked for a connection of its own.*recordAuditEventIn/s

    test('recordAuditEvent, another withTenant and a getDb() read inside withTenant throw, where they would hang', async () => {
        const { db, orgId, tenantId } = await world()
        const { recordAuditEvent } = await import('./audit')
        await expect(
            db.withTenant(tenantId, () => recordAuditEvent(db, { ...EVENT, tenantId, orgId })),
        ).rejects.toThrow(REFUSED)
        await expect(db.withTenant(tenantId, () => db.withTenant(tenantId, async () => 1))).rejects.toThrow(REFUSED)
        await expect(
            db.withTenant(tenantId, () => db.getDb().selectFrom('tenants').select('id').execute()),
        ).rejects.toThrow(REFUSED)
        // The refusal leaves the connection free.
        expect(await db.withTenant(tenantId, async () => 'next')).toBe('next')
    })

    test('work started inside and run after the transaction settled waits its turn as before', async () => {
        const { db, tenantId } = await world()
        let settle = (): void => {}
        const settled = new Promise<void>((resolve) => (settle = resolve))
        let later: Promise<string> | undefined
        await db.withTenant(tenantId, async () => {
            later = settled.then(() => db.withTenant(tenantId, async () => 'later'))
        })
        settle()
        expect(await later).toBe('later')
    })

    test('concurrent transactions still queue', async () => {
        const { db, tenantId } = await world()
        const ran = await Promise.all([1, 2, 3].map((n) => db.withTenant(tenantId, async () => n)))
        expect(ran).toEqual([1, 2, 3])
    })

    // Asked for while another, unrelated, transaction is open (safeinsights/sssb#684): the test above starts all three
    // before any is open, so a driver that refused every concurrent request, not only a nested one, would pass it.
    test('a transaction asked for while an unrelated one is open waits for it, and is not refused', async () => {
        const { db, tenantId } = await world()
        let release = (): void => {}
        const held = new Promise<void>((resolve) => (release = resolve))
        let entered = (): void => {}
        const open = new Promise<void>((resolve) => (entered = resolve))
        const order: string[] = []
        let firstDone = false
        let firstDoneWhenSecondRan: boolean | undefined
        const first = db.withTenant(tenantId, async () => {
            entered()
            await held
            order.push('first')
            firstDone = true
            return 'first'
        })
        await open
        // From the test's own code, not the first's callback: unrelated to it, asked for while it is open.
        const second = db.withTenant(tenantId, async () => {
            firstDoneWhenSecondRan = firstDone
            order.push('second')
            return 'second'
        })
        await setTimeout(20)
        expect(order).toEqual([])
        release()
        expect(await Promise.all([first, second])).toEqual(['first', 'second'])
        expect(order).toEqual(['first', 'second'])
        // Proved by state: the second's callback ran only once the first's had finished.
        expect(firstDoneWhenSecondRan).toBe(true)
    })
})

describe("SSSB's own writes record their event in the same transaction", () => {
    test('a renamed team keeps its name when the event cannot be written', async () => {
        const { db, orgId, tenantId } = await world()
        const { setOrgName } = await import('./org-name')
        const rename = (name: string) => setOrgName(db, { tenantId, orgId, name, actorUserId: 'user-ada' })
        const name = async () =>
            (await db.getDb().selectFrom('organizations').select('name').where('id', '=', orgId).executeTakeFirst())
                ?.name
        await rename('Kept')
        await refusingAudit(db, 'org.renamed', () => expect(rename('Lost')).rejects.toThrow('refuse_for_test'))
        expect(await name()).toBe('Kept')
        expect(await rename('Renamed')).toBe(true)
        expect(await name()).toBe('Renamed')
        expect(await events(db, 'org.renamed')).toHaveLength(2)
    })

    test('so does its display time zone', async () => {
        const { db, orgId, tenantId } = await world()
        const { orgTimeZone, setOrgTimeZone } = await import('./org-time-zone')
        const set = (timeZone: string) => setOrgTimeZone(db, { tenantId, orgId, timeZone, actorUserId: 'user-ada' })
        await refusingAudit(db, 'org.time-zone-set', () => expect(set('Asia/Tokyo')).rejects.toThrow('refuse_for_test'))
        expect(await orgTimeZone(db, tenantId, orgId)).toBe(null)
        await set('Asia/Tokyo')
        expect(await events(db, 'org.time-zone-set')).toHaveLength(1)
    })

    test('a schedule whose event cannot be written spawns no job and stays to be tried again', async () => {
        const { db, orgId, tenantId } = await world()
        const { runDueSchedules } = await import('./schedules')
        const schedule = async (spec: object) =>
            (
                await db
                    .getDb()
                    .insertInto('job_schedules')
                    .values({
                        tenant_id: tenantId,
                        org_id: orgId,
                        kind: 'digest-email',
                        spec: spec as never,
                        next_run_at: new Date('2020-01-01T00:00:00.000Z'),
                        enabled: true,
                        created_by: 'test',
                    })
                    .returning('id')
                    .executeTakeFirstOrThrow()
            ).id
        const started: string[] = []
        const jobs = { start: async (job: { id: string }) => void started.push(job.id) }
        const now = new Date('2020-01-02T00:00:00.000Z')
        const jobsOf = async (id: string) =>
            (await db.getDb().selectFrom('jobs').select('payload').execute()).filter(
                (row) => (row.payload as { scheduleId?: string } | null)?.scheduleId === id,
            )

        const fired = await schedule({ type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 })
        await refusingAudit(db, 'schedule.fired', async () => {
            expect(await runDueSchedules(db, jobs, now)).toMatchObject({ spawned: 0, failed: 1 })
        })
        expect(await jobsOf(fired)).toEqual([])
        expect(started).toEqual([])
        const later = new Date(now.getTime() + 3_600_000)
        expect(await runDueSchedules(db, jobs, later)).toMatchObject({ spawned: 1, failed: 0 })
        expect(await jobsOf(fired)).toHaveLength(1)
        expect(started).toHaveLength(1)

        const broken = await schedule({ type: 'bogus' })
        const enabled = async () =>
            (
                await db
                    .getDb()
                    .selectFrom('job_schedules')
                    .select('enabled')
                    .where('id', '=', broken)
                    .executeTakeFirstOrThrow()
            ).enabled
        await refusingAudit(db, 'schedule.disabled', () => runDueSchedules(db, jobs, now))
        expect(await enabled()).toBe(true)
        await runDueSchedules(db, jobs, now)
        expect(await enabled()).toBe(false)
        expect((await events(db, 'schedule.disabled')).map((row) => row.subject_id)).toEqual([broken])
    })

    test('a delivery is delivered, or dead, only beside its event, and is otherwise tried again', async () => {
        const { db, orgId, tenantId } = await world()
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries, setEndpointEnabled } = await import('./webhooks')
        const { MAX_DELIVERY_ATTEMPTS } = await import('../core/webhook-events')
        const { id: endpointId } = await createEndpoint(db, {
            tenantId,
            orgId,
            url: 'https://hooks.example.test/in-trx',
            eventKinds: ['job.status_changed'],
            secret: 'whsec_test',
            createdBy: 'test',
        })
        let now = new Date('2020-01-01T00:00:00.000Z')
        const queue = () =>
            enqueueWebhookEvent(
                db,
                {
                    tenantId,
                    orgId,
                    kind: 'job.status_changed',
                    payload: { jobId: 'j', jobKind: 'export-dockets', status: 'completed', orgId },
                },
                now,
            )
        const statuses = async () =>
            (
                await db
                    .getDb()
                    .selectFrom('webhook_deliveries')
                    .select('status')
                    .where('endpoint_id', '=', endpointId)
                    .orderBy('created_at')
                    .execute()
            ).map((row) => row.status)
        const drain = (delivered: boolean) =>
            runDueDeliveries(db, now, async () => ({ delivered, ...(delivered ? {} : { error: 'down' }) }))
        const day = () => (now = new Date(now.getTime() + 86_400_000))

        await queue()
        await refusingAudit(db, 'webhook.delivered', () => drain(true))
        expect(await statuses()).toEqual(['failed'])
        day()
        await drain(true)
        expect(await statuses()).toEqual(['delivered'])
        expect(await events(db, 'webhook.delivered')).toHaveLength(1)

        await queue()
        for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++, day()) await drain(false)
        await refusingAudit(db, 'webhook.dead', () => drain(false))
        expect((await statuses())[1]).toBe('failed')
        day()
        await drain(false)
        expect((await statuses())[1]).toBe('dead')
        expect(await events(db, 'webhook.dead')).toHaveLength(1)

        await queue()
        await setEndpointEnabled(db, tenantId, endpointId, false)
        await refusingAudit(db, 'webhook.dead', () => drain(true))
        expect((await statuses())[2]).toBe('pending')
        await drain(true)
        expect((await statuses())[2]).toBe('dead')
        expect(await events(db, 'webhook.dead')).toHaveLength(2)
    })

    test('a delivery whose outcome can never be recorded is posted no more than its attempts, then given up', async () => {
        const { db, orgId, tenantId } = await world()
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries } = await import('./webhooks')
        const { MAX_DELIVERY_ATTEMPTS } = await import('../core/webhook-events')
        const { id: endpointId } = await createEndpoint(db, {
            tenantId,
            orgId,
            url: 'https://hooks.example.test/unrecordable',
            eventKinds: ['job.status_changed'],
            secret: 'whsec_test',
            createdBy: 'test',
        })
        let now = new Date('2019-01-01T00:00:00.000Z')
        const payload = { jobId: 'j', jobKind: 'export-dockets', status: 'completed' as const, orgId }
        await enqueueWebhookEvent(db, { tenantId, orgId, kind: 'job.status_changed', payload }, now)
        let posts = 0
        await refusingAudit(db, 'webhook.delivered', async () => {
            for (let i = 0; i < MAX_DELIVERY_ATTEMPTS + 3; i++) {
                await runDueDeliveries(db, now, async (sent) => {
                    if (sent.endpointId === endpointId) posts += 1
                    return { delivered: true }
                })
                now = new Date(now.getTime() + 86_400_000)
            }
        })
        expect(posts).toBe(MAX_DELIVERY_ATTEMPTS)
        const delivery = await db
            .getDb()
            .selectFrom('webhook_deliveries')
            .select(['id', 'status', 'attempt_count'])
            .where('endpoint_id', '=', endpointId)
            .executeTakeFirstOrThrow()
        expect(delivery).toMatchObject({ status: 'dead', attempt_count: MAX_DELIVERY_ATTEMPTS })
        const trail = db.getDb().selectFrom('audit_events').select('detail').where('subject_id', '=', delivery.id)
        expect(await trail.execute()).toEqual([
            {
                detail: {
                    eventKind: 'job.status_changed',
                    endpointId,
                    attempts: MAX_DELIVERY_ATTEMPTS,
                    reason: 'retries-exhausted',
                },
            },
        ])
    })

    test("an inbound email's final status is written only beside its event", async () => {
        const { db, orgId, tenantId } = await world()
        const { intakeInboundEmail } = await import('../inbound-email/intake')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const send = () =>
            intakeInboundEmail(db, fakeAuth, {
                to: formatInboundRecipient({
                    tenantSlug: 'harbor',
                    orgSlug: 'depot',
                    handler: 'nobody-home',
                    domain: DEMO_INBOUND_DOMAIN,
                }),
                from: 'ada.keeper@example.test',
                senderVerdict: null,
                subject: 'hi',
                bodyText: 'body',
            })
        const statuses = async () =>
            (
                await db
                    .getDb()
                    .selectFrom('inbound_emails')
                    .select('status')
                    .where('org_id', '=', orgId)
                    .where('tenant_id', '=', tenantId)
                    .orderBy('created_at')
                    .execute()
            ).map((row) => row.status)
        const before = (await statuses()).length
        await refusingAudit(db, 'inbound-email.received', () => expect(send()).rejects.toThrow('refuse_for_test'))
        expect((await statuses()).slice(before)).toEqual(['received'])
        await send()
        expect((await statuses()).slice(before)).toEqual(['received', 'unmatched'])
    })
})

describe('`alongside`: what a caller writes with a function of SSSB', () => {
    const fails: Alongside<{ id: string }> = async () => {
        throw new Error('alongside failed')
    }

    test('submitJob: no job, and nothing started, when it fails; the job is written, not started, when it runs', async () => {
        const { db, orgId, tenantId } = await world()
        const { submitJob } = await import('./jobs')
        const steps: string[] = []
        const jobs = { start: async (job: { id: string }) => void steps.push(`started ${job.id}`) }
        const input = { tenantId, orgId, kind: 'export-dockets', payload: { for: 'alongside' } }
        const count = async () => (await db.getDb().selectFrom('jobs').select('id').execute()).length
        const before = await count()
        await expect(submitJob(db, jobs, input, fails)).rejects.toThrow('alongside failed')
        expect([await count(), steps]).toEqual([before, []])
        const { id } = await submitJob(db, jobs, input, async (trx, job) => {
            const row = await trx.selectFrom('jobs').select('id').where('id', '=', job.id).executeTakeFirst()
            steps.push(`wrote ${row?.id}`)
        })
        expect(steps).toEqual([`wrote ${id}`, `started ${id}`])
    })

    test('webhook endpoints: created, switched and deleted with it, and it runs only for a row that changed', async () => {
        const { db, orgId, tenantId } = await world()
        const { createEndpoint, deleteEndpoint, setEndpointEnabled } = await import('./webhooks')
        const input = {
            tenantId,
            orgId,
            url: 'https://hooks.example.test/alongside',
            eventKinds: ['job.status_changed' as const],
            secret: 'whsec_test',
            createdBy: 'test',
        }
        const rows = () =>
            db.getDb().selectFrom('webhook_endpoints').select(['id', 'enabled']).where('url', '=', input.url).execute()
        const seen: string[] = []
        const note: Alongside<{ id: string }> = async (_trx, { id }) => void seen.push(id)

        await expect(createEndpoint(db, input, fails)).rejects.toThrow('alongside failed')
        expect(await rows()).toEqual([])
        const { id } = await createEndpoint(db, input, note)
        await expect(setEndpointEnabled(db, tenantId, id, false, fails)).rejects.toThrow('alongside failed')
        await expect(deleteEndpoint(db, tenantId, id, fails)).rejects.toThrow('alongside failed')
        expect(await rows()).toEqual([{ id, enabled: true }])
        await setEndpointEnabled(db, tenantId, id, false, note)
        await deleteEndpoint(db, tenantId, id, note)
        expect(seen).toEqual([id, id, id])
        // Gone: nothing changes, so nothing is recorded.
        await setEndpointEnabled(db, tenantId, id, true, note)
        await deleteEndpoint(db, tenantId, id, note)
        expect(seen).toHaveLength(3)
    })

    test('recordAcceptance: no acceptance when it fails', async () => {
        const { db, tenantId } = await world()
        const { recordAcceptance } = await import('./agreements')
        const { id: agreementId } = await db
            .getDb()
            .insertInto('agreements')
            .values({ tenant_id: tenantId, kind: 'tos', title: 'Terms', body_md: 'x', gating: 'blocking' } as never)
            .returning('id')
            .executeTakeFirstOrThrow()
        const input = { tenantId, agreementId, agreementVersion: 1, userId: 'user-ada', metadata: {} }
        const rows = async () => (await db.getDb().selectFrom('agreement_acceptances').select('id').execute()).length
        await expect(recordAcceptance(db, input, fails)).rejects.toThrow('alongside failed')
        expect(await rows()).toBe(0)
        const ids: string[] = []
        const { id } = await recordAcceptance(db, input, async (_trx, row) => void ids.push(row.id))
        expect(ids).toEqual([id])
        expect(await rows()).toBe(1)
    })
})
