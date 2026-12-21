import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { orgIdForSlug } from './org-lookup'
import { tenantIdForSlug } from './tenant-lookup'
import { backoffDelayMs } from '../core/webhook-events'
import { DatabaseUnavailableError } from '../ports/errors'
import { verifyWebhookSignature, WEBHOOK_REPLAY_TOLERANCE_MS, WEBHOOK_SIGNATURE_HEADER } from '../core/webhook-signing'

// Point all fake-adapter state at a throwaway dir BEFORE importing anything that touches pglite / the
// webhook catch-store. Simulated mode is the default (APP_MODE !== 'real'), so the drain uses the fake
// dispatch (catch-store + failure toggle) under this dir.
const tmp = makeTestTmpDir('app-webhooks-db-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

async function ids(slug: string, orgSlug: string): Promise<{ tenantId: string; orgId: string }> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenantId = await tenantIdForSlug(fakeDb, slug)
    if (!tenantId) throw new Error(`no tenant: ${slug}`)
    const orgId = await orgIdForSlug(fakeDb, tenantId, orgSlug)
    if (!orgId) throw new Error(`no org: ${orgSlug}`)
    return { tenantId, orgId }
}

const T0 = new Date('2027-01-01T00:00:00.000Z')

/** The audit rows recorded for one delivery: what the trail says happened to it (safeinsights/sssb#455). */
async function auditOf(deliveryId: string): Promise<{ action: string; detail: unknown }[]> {
    const { fakeDb } = await import('../adapters/fake/db')
    return fakeDb
        .getDb()
        .selectFrom('audit_events')
        .select(['action', 'detail'])
        .where('subject_id', '=', deliveryId)
        .orderBy('at')
        .execute()
}

describe('webhook emission + drain', () => {
    test('delivers a job.status_changed event and signs it verifiably', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries, listDeliveriesForWorld } =
            await import('./webhooks')
        const { readCaughtWebhook, fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        const { tenantId, orgId } = await ids('harbor', 'depot')

        const secret = 'whsec_happy'
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://happy.example.test/hook',
            eventKinds: ['job.status_changed'],
            secret,
            createdBy: 'test',
        })

        const enqueued = await enqueueWebhookEvent(
            fakeDb,
            {
                tenantId,
                orgId,
                kind: 'job.status_changed',
                payload: { jobId: 'j1', jobKind: 'export-dockets', status: 'completed', orgId },
            },
            T0,
        )
        expect(enqueued).toBe(1)

        const result = await runDueDeliveries(fakeDb, T0, fakeDispatchWebhook)
        expect(result.delivered).toBe(1)

        const deliveries = (await listDeliveriesForWorld(fakeDb)).filter((d) => d.endpointId === endpointId)
        expect(deliveries).toHaveLength(1)
        expect(deliveries[0]!.status).toBe('delivered')
        expect(deliveries[0]!.attemptCount).toBe(1)

        // The caught egress carries a signature that VERIFIES against the endpoint secret and body.
        const caught = readCaughtWebhook(deliveries[0]!.id)
        expect(caught).not.toBeNull()
        const verified = verifyWebhookSignature(caught!.body, caught!.headers[WEBHOOK_SIGNATURE_HEADER], secret, {
            toleranceMs: WEBHOOK_REPLAY_TOLERANCE_MS,
            now: T0,
        })
        expect(verified).toEqual({ ok: true })
        // The signed body is the envelope carrying the delivery id (for consumer dedupe) + the payload.
        expect(JSON.parse(caught!.body)).toMatchObject({ id: deliveries[0]!.id, kind: 'job.status_changed' })
        // The trail says which event went to which endpoint, never the URL.
        expect(await auditOf(deliveries[0]!.id)).toEqual([
            { action: 'webhook.delivered', detail: { eventKind: 'job.status_changed', endpointId, attempts: 1 } },
        ])
    })

    test('retries a failing endpoint on the backoff schedule, then recovers', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries, listDeliveriesForWorld } =
            await import('./webhooks')
        const { setEndpointFailing, fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        const { tenantId, orgId } = await ids('harbor', 'depot')

        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://flaky.example.test/hook',
            // An APP-registered kind (the fixture seam's), where the happy-path test above used the
            // framework's own — so the composed registry is exercised from both sides.
            eventKinds: ['docket.filed'],
            secret: 'whsec_flaky',
            createdBy: 'test',
        })
        setEndpointFailing(endpointId, true)

        await enqueueWebhookEvent(
            fakeDb,
            {
                tenantId,
                orgId,
                kind: 'docket.filed',
                payload: { docketId: 'd1', label: 'l', orgId },
            },
            T0,
        )

        const only = async () => (await listDeliveriesForWorld(fakeDb)).filter((d) => d.endpointId === endpointId)[0]!

        // First attempt fails; armed for retry.
        const r1 = await runDueDeliveries(fakeDb, T0, fakeDispatchWebhook)
        expect(r1.failed).toBe(1)
        const afterFail = await only()
        expect(afterFail.status).toBe('failed')
        expect(afterFail.attemptCount).toBe(1)
        // next_attempt_at is armed ~backoff(1) into the future — not due at T0.
        expect(new Date(afterFail.nextAttemptAt).getTime()).toBe(T0.getTime() + backoffDelayMs(1))

        // A second drain at the SAME instant is a no-op (not due).
        const r1b = await runDueDeliveries(fakeDb, T0, fakeDispatchWebhook)
        expect(r1b.delivered + r1b.failed + r1b.dead).toBe(0)

        // After the backoff elapses, it retries (attempt 2, still failing).
        const t2 = new Date(T0.getTime() + backoffDelayMs(1) + 1_000)
        const r2 = await runDueDeliveries(fakeDb, t2, fakeDispatchWebhook)
        expect(r2.failed).toBe(1)
        expect((await only()).attemptCount).toBe(2)

        // Recover: toggle failure off, advance past the next backoff → delivered.
        setEndpointFailing(endpointId, false)
        const t3 = new Date(t2.getTime() + backoffDelayMs(2) + 1_000)
        const r3 = await runDueDeliveries(fakeDb, t3, fakeDispatchWebhook)
        expect(r3.delivered).toBe(1)
        const recovered = await only()
        expect(recovered.status).toBe('delivered')
        expect(recovered.attemptCount).toBe(3)
        expect(await auditOf(recovered.id)).toEqual([
            { action: 'webhook.delivered', detail: { eventKind: 'docket.filed', endpointId, attempts: 3 } },
        ])
    })

    test('a delivery claimed in a longer tick is next due later by as much, so an overlapping tick does not send it again (#951)', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries, listDeliveriesForWorld } =
            await import('./webhooks')
        const { setEndpointFailing, fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        const { tenantId, orgId } = await ids('harbor', 'depot')
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://slow-tick.example.test/hook',
            eventKinds: ['docket.filed'],
            secret: 'whsec_slow_tick',
            createdBy: 'test',
        })
        setEndpointFailing(endpointId, true)
        await enqueueWebhookEvent(
            fakeDb,
            { tenantId, orgId, kind: 'docket.filed', payload: { docketId: 'd2', label: 'l', orgId } },
            T0,
        )
        const only = async () => (await listDeliveriesForWorld(fakeDb)).filter((d) => d.endpointId === endpointId)[0]!
        expect(
            (await runDueDeliveries(fakeDb, T0, fakeDispatchWebhook, undefined, { leaseExtraMs: 90_000 })).failed,
        ).toBe(1)
        expect(new Date((await only()).nextAttemptAt).getTime()).toBe(T0.getTime() + backoffDelayMs(1) + 90_000)
        // Past the backoff alone, not yet due.
        const early = await runDueDeliveries(
            fakeDb,
            new Date(T0.getTime() + backoffDelayMs(1) + 1_000),
            fakeDispatchWebhook,
        )
        expect(early.delivered + early.failed + early.dead).toBe(0)
    })

    test('a delivery that runs out of attempts is recorded dead, with its event, endpoint and attempts', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries, listDeliveriesForWorld } =
            await import('./webhooks')
        const { setEndpointFailing, fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        const { MAX_DELIVERY_ATTEMPTS } = await import('../core/webhook-events')
        const { tenantId, orgId } = await ids('harbor', 'annex')
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://gone.example.test/hook?token=never-recorded',
            eventKinds: ['docket.filed'],
            secret: 'whsec_gone',
            createdBy: 'test',
        })
        setEndpointFailing(endpointId, true)
        await enqueueWebhookEvent(
            fakeDb,
            { tenantId, orgId, kind: 'docket.filed', payload: { docketId: 'd9', label: 'l', orgId } },
            T0,
        )
        let at = T0
        for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt++) {
            await runDueDeliveries(fakeDb, at, fakeDispatchWebhook)
            at = new Date(at.getTime() + backoffDelayMs(attempt) + 1_000)
        }
        const dead = (await listDeliveriesForWorld(fakeDb)).find((d) => d.endpointId === endpointId)!
        expect(dead.status).toBe('dead')
        const trail = await auditOf(dead.id)
        expect(trail).toEqual([
            {
                action: 'webhook.dead',
                detail: {
                    eventKind: 'docket.filed',
                    endpointId,
                    attempts: MAX_DELIVERY_ATTEMPTS,
                    reason: 'retries-exhausted',
                },
            },
        ])
        expect(JSON.stringify(trail)).not.toContain('never-recorded')
    })

    test('a delivery whose endpoint was turned off after it was queued is recorded dead, saying so', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, setEndpointEnabled, enqueueWebhookEvent, runDueDeliveries, listDeliveriesForWorld } =
            await import('./webhooks')
        const { fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        const { tenantId, orgId } = await ids('lakeside', 'wharf')
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://later-off.example.test/hook',
            eventKinds: ['job.status_changed'],
            secret: 'whsec_later_off',
            createdBy: 'test',
        })
        await enqueueWebhookEvent(
            fakeDb,
            {
                tenantId,
                orgId,
                kind: 'job.status_changed',
                payload: { jobId: 'j3', jobKind: 'x', status: 'running', orgId },
            },
            T0,
        )
        await setEndpointEnabled(fakeDb, tenantId, endpointId, false)
        await runDueDeliveries(fakeDb, T0, fakeDispatchWebhook)
        const dead = (await listDeliveriesForWorld(fakeDb)).find((d) => d.endpointId === endpointId)!
        expect(dead.status).toBe('dead')
        expect(await auditOf(dead.id)).toEqual([
            {
                action: 'webhook.dead',
                detail: { eventKind: 'job.status_changed', endpointId, reason: 'endpoint-disabled' },
            },
        ])
    })

    test('a disabled endpoint receives no deliveries', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, setEndpointEnabled, enqueueWebhookEvent, listDeliveriesForWorld } =
            await import('./webhooks')
        const { tenantId, orgId } = await ids('harbor', 'depot')

        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://off.example.test/hook',
            eventKinds: ['job.status_changed'],
            secret: 'whsec_off',
            createdBy: 'test',
        })
        await setEndpointEnabled(fakeDb, tenantId, endpointId, false)

        // Other enabled endpoints in this org (from earlier tests) may still match; assert specifically
        // that the DISABLED endpoint got no delivery row.
        await enqueueWebhookEvent(
            fakeDb,
            {
                tenantId,
                orgId,
                kind: 'job.status_changed',
                payload: { jobId: 'j2', jobKind: 'x', status: 'running', orgId },
            },
            T0,
        )
        const forOff = (await listDeliveriesForWorld(fakeDb)).filter((d) => d.endpointId === endpointId)
        expect(forOff).toHaveLength(0)
    })
})

describe('the delivery drain is bounded per tick and fair across tenants (safeinsights/sssb#97)', () => {
    test("a tenant with a long backlog to a slow endpoint cannot starve another tenant's delivery, and nothing it leaves is lost or sent twice", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries, listDeliveriesForWorld } =
            await import('./webhooks')
        const { fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        // Long before every other test's rows, so only this test's deliveries are due at `due`.
        const enqueuedAt = new Date('2025-01-01T00:00:00.000Z')
        const due = new Date('2025-01-01T01:00:00.000Z')

        const busy = await ids('harbor', 'annex')
        const quiet = await ids('lakeside', 'wharf')
        const endpoint = async (who: { tenantId: string; orgId: string }, url: string) =>
            (
                await createEndpoint(fakeDb, {
                    ...who,
                    url,
                    eventKinds: ['job.status_changed'],
                    secret: 'whsec_fair',
                    createdBy: 'test',
                })
            ).id
        const slowId = await endpoint(busy, 'https://slow.example.test/hook')
        const quietId = await endpoint(quiet, 'https://quiet.example.test/hook')
        const event = (who: { tenantId: string; orgId: string }, jobId: string, at: Date) =>
            enqueueWebhookEvent(
                fakeDb,
                {
                    ...who,
                    kind: 'job.status_changed',
                    payload: { jobId, jobKind: 'export-dockets', status: 'completed', orgId: who.orgId },
                },
                at,
            )
        // The busy tenant's twenty deliveries are all older than the quiet tenant's one.
        for (let i = 0; i < 20; i++) await event(busy, `busy-${i}`, enqueuedAt)
        await event(quiet, 'quiet-0', new Date(enqueuedAt.getTime() + 60_000))

        // Every POST to the slow endpoint takes ten seconds of the tick's clock, the real dispatcher's timeout.
        let clock = 0
        const sent: string[] = []
        const dispatch: typeof fakeDispatchWebhook = (input) => {
            sent.push(input.deliveryId)
            if (input.endpointId === slowId) clock += 10_000
            return fakeDispatchWebhook(input)
        }
        const mine = async (endpointId: string) =>
            (await listDeliveriesForWorld(fakeDb)).filter((d) => d.endpointId === endpointId)

        const first = await runDueDeliveries(fakeDb, due, dispatch, {
            maxItems: 100,
            deadline: 25_000,
            clock: () => clock,
        })
        // Whichever tenant the tick's shuffle puts first, the quiet tenant's one delivery is in the first round, and the
        // busy tenant's start at 0, 10 and 20 seconds; at 30 the window had closed.
        expect(first).toEqual({ delivered: 4, failed: 0, dead: 0, deferred: 17, stoppedBy: 'time' })
        expect((await mine(quietId)).map((d) => d.status)).toEqual(['delivered'])
        const afterFirst = await mine(slowId)
        expect(afterFirst.filter((d) => d.status === 'delivered')).toHaveLength(3)
        // The rest were never claimed: still pending, no attempt, still due.
        const untouched = afterFirst.filter((d) => d.status !== 'delivered')
        expect(untouched).toHaveLength(17)
        for (const d of untouched) {
            expect(d.status).toBe('pending')
            expect(d.attemptCount).toBe(0)
            expect(new Date(d.nextAttemptAt).getTime()).toBeLessThanOrEqual(due.getTime())
        }

        // The next tick, with a row bound this time, takes up where the first left off.
        clock = 0
        const second = await runDueDeliveries(fakeDb, due, dispatch, {
            maxItems: 10,
            deadline: Number.MAX_SAFE_INTEGER,
        })
        expect(second).toEqual({ delivered: 10, failed: 0, dead: 0, deferred: 1, stoppedBy: 'items' })
        const third = await runDueDeliveries(fakeDb, due, dispatch, { maxItems: 10, deadline: Number.MAX_SAFE_INTEGER })
        expect(third).toEqual({ delivered: 7, failed: 0, dead: 0, deferred: 0, stoppedBy: null })

        // All twenty-one delivered, each sent exactly once.
        const all = [...(await mine(slowId)), ...(await mine(quietId))]
        expect(all).toHaveLength(21)
        expect(all.every((d) => d.status === 'delivered' && d.attemptCount === 1)).toBe(true)
        expect(new Set(sent).size).toBe(sent.length)
        expect(sent).toHaveLength(21)
    })

    test('a drain whose deadline has already passed lists nothing and sends nothing', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { runDueDeliveries } = await import('./webhooks')
        const sent: string[] = []
        const result = await runDueDeliveries(
            fakeDb,
            new Date('2030-01-01T00:00:00.000Z'),
            (input) => {
                sent.push(input.deliveryId)
                return { delivered: true }
            },
            { maxItems: 100, deadline: 0, clock: () => 0 },
        )
        expect(result).toEqual({ delivered: 0, failed: 0, dead: 0, deferred: 0, stoppedBy: 'time' })
        expect(sent).toEqual([])
    })
})

describe('the delivery drain and the database (safeinsights/sssb#394)', () => {
    test('stops at a delivery that meets the database unavailable, and throws it, rather than count it failed', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent, runDueDeliveries } = await import('./webhooks')
        const { tenantId, orgId } = await ids('harbor', 'depot')
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId,
            orgId,
            url: 'https://throttled.example.test/hook',
            eventKinds: ['docket.filed'],
            secret: 'whsec_throttled',
            createdBy: 'test',
        })
        const at = new Date('2031-01-01T00:00:00.000Z')
        for (const docketId of ['d1', 'd2']) {
            await enqueueWebhookEvent(
                fakeDb,
                { tenantId, orgId, kind: 'docket.filed', payload: { docketId, label: 'l', orgId } },
                at,
            )
        }
        let dispatched = 0
        // The dispatch stands in for any database call of a delivery's run that meets the database unavailable.
        const throttled = () => {
            dispatched += 1
            throw new DatabaseUnavailableError('throttled', 'fixture: throttled')
        }
        await expect(runDueDeliveries(fakeDb, at, throttled)).rejects.toBeInstanceOf(DatabaseUnavailableError)
        expect(dispatched, 'the deliveries after it are not attempted').toBe(1)
        expect(endpointId).toBeTruthy()
    })
})

describe('enqueueWebhookEventIn and listDeliveriesForOrg', () => {
    // Earlier tests leave endpoints in both teams; each test here starts with none (their deliveries go with them).
    beforeEach(async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { listEndpointsForOrg, deleteEndpoint } = await import('./webhooks')
        for (const orgSlug of ['depot', 'annex']) {
            const team = await ids('harbor', orgSlug)
            for (const e of await listEndpointsForOrg(fakeDb, team.tenantId, team.orgId)) {
                await deleteEndpoint(fakeDb, team.tenantId, e.id)
            }
        }
    })

    async function deliveriesOf(endpointId: string): Promise<{ status: string }[]> {
        const { fakeDb } = await import('../adapters/fake/db')
        return fakeDb
            .getDb()
            .selectFrom('webhook_deliveries')
            .select(['status'])
            .where('endpoint_id', '=', endpointId)
            .execute()
    }

    async function makeEndpoint(
        orgSlug: string,
        eventKinds: ('docket.filed' | 'job.status_changed')[] = ['docket.filed'],
    ) {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint } = await import('./webhooks')
        const team = await ids('harbor', orgSlug)
        const { id } = await createEndpoint(fakeDb, {
            ...team,
            url: `https://${orgSlug}.in-tx.example.test/hook`,
            eventKinds,
            secret: 'whsec_in_tx',
            createdBy: 'test',
        })
        return { id, ...team }
    }

    const filed = (orgId: string, label: string) =>
        ({ orgId, kind: 'docket.filed', payload: { docketId: label, label, orgId } }) as const

    test('a failure after the enqueue rolls the deliveries back with the change they belong to', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { enqueueWebhookEventIn } = await import('./webhooks')
        const { recordAuditEventIn } = await import('./audit')
        const endpoint = await makeEndpoint('depot')
        await expect(
            fakeDb.withTenant(endpoint.tenantId, async (trx) => {
                await recordAuditEventIn(fakeDb, trx, {
                    orgId: endpoint.orgId,
                    actorUserId: 'test',
                    action: 'docket.filed' as never,
                    subjectType: 'Docket' as never,
                    subjectId: 'rolled-back-docket',
                })
                expect(await enqueueWebhookEventIn(fakeDb, trx, filed(endpoint.orgId, 'rb'))).toBe(1)
                throw new Error('boom')
            }),
        ).rejects.toThrow('boom')
        expect(await deliveriesOf(endpoint.id)).toEqual([])
        expect(await auditOf('rolled-back-docket')).toEqual([])
    })

    test('committed, it leaves a pending delivery and returns the count, skipping disabled endpoints and other kinds and orgs', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { enqueueWebhookEventIn, setEndpointEnabled } = await import('./webhooks')
        const live = await makeEndpoint('depot')
        const disabled = await makeEndpoint('depot')
        await setEndpointEnabled(fakeDb, disabled.tenantId, disabled.id, false)
        const otherKind = await makeEndpoint('depot', ['job.status_changed'])
        const otherOrg = await makeEndpoint('annex')
        const count = await fakeDb.withTenant(live.tenantId, (trx) =>
            enqueueWebhookEventIn(fakeDb, trx, filed(live.orgId, 'ok')),
        )
        expect(count).toBe(1)
        expect(await deliveriesOf(live.id)).toEqual([expect.objectContaining({ status: 'pending' })])
        expect(await deliveriesOf(disabled.id)).toEqual([])
        expect(await deliveriesOf(otherKind.id)).toEqual([])
        expect(await deliveriesOf(otherOrg.id)).toEqual([])
    })

    test('an input that names a tenantId is refused', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { enqueueWebhookEventIn } = await import('./webhooks')
        const team = await ids('harbor', 'depot')
        await expect(
            fakeDb.withTenant(team.tenantId, (trx) =>
                enqueueWebhookEventIn(fakeDb, trx, { tenantId: team.tenantId, ...filed(team.orgId, 'x') } as never),
            ),
        ).rejects.toThrow(/takes no tenantId/)
    })

    test("a transaction that is no tenant's is refused, so no event is lost to row-level security", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { enqueueWebhookEventIn } = await import('./webhooks')
        const team = await ids('harbor', 'depot')
        await expect(
            fakeDb
                .getDb()
                .transaction()
                .execute((trx) => enqueueWebhookEventIn(fakeDb, trx, filed(team.orgId, 'x'))),
        ).rejects.toThrow(/runs inside db.withTenant/)
    })

    test("listDeliveriesForOrg pages only the org's deliveries, newest first, clamps the limit and drops a deleted endpoint's", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { enqueueWebhookEvent, listDeliveriesForOrg, listEndpointsForOrg, deleteEndpoint, DELIVERY_PAGE_LIMIT } =
            await import('./webhooks')
        const depot = await ids('harbor', 'depot')
        // Start from a clean team, so the page holds exactly this test's deliveries.
        for (const e of await listEndpointsForOrg(fakeDb, depot.tenantId, depot.orgId)) {
            await deleteEndpoint(fakeDb, depot.tenantId, e.id)
        }
        const mine = await makeEndpoint('depot')
        const theirs = await makeEndpoint('annex')
        for (let i = 0; i < 52; i += 1) {
            await enqueueWebhookEvent(fakeDb, { tenantId: mine.tenantId, ...filed(mine.orgId, `m${i}`) })
        }
        await enqueueWebhookEvent(fakeDb, { tenantId: theirs.tenantId, ...filed(theirs.orgId, 'other') })

        const page = await listDeliveriesForOrg(fakeDb, { ...depot, after: null, limit: 1000 })
        expect(DELIVERY_PAGE_LIMIT).toBe(50)
        expect(page.rows).toHaveLength(50)
        expect(page.nextCursor).not.toBeNull()
        expect(page.rows.every((r) => r.endpointId === mine.id)).toBe(true)
        const times = page.rows.map((r) => r.createdAt)
        expect(times).toEqual([...times].sort().reverse())

        const annex = await listDeliveriesForOrg(fakeDb, { ...theirs, after: null, limit: 10 })
        expect(annex.rows.map((r) => r.endpointId)).toEqual([theirs.id])

        await deleteEndpoint(fakeDb, mine.tenantId, mine.id)
        const after = await listDeliveriesForOrg(fakeDb, { ...depot, after: null, limit: 10 })
        expect(after.rows).toEqual([])
    })
})
