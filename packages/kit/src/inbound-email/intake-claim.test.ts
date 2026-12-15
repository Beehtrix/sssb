import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient } from '../core/inbound-email'
import { makeTestTmpDir } from '../testing/tmp-dir'

/**
 * The run claim (`claimInboundRun`), which decides which of two deliveries of one message calls its handler
 * (safeinsights/sssb#324). The fake database has one connection, so two deliveries cannot claim at the same instant
 * here (the contract proofs race two on a real server): `rival` makes another delivery claim the row first, between
 * this delivery's filing and its own claim, the one moment that decides.
 */

const SIGNED = { dkimPass: ['example.test'] }
const ADA = 'ada.keeper@example.test' // seed admin of the `depot` org (tenant `harbor`)
const SLUG = 'claimed'
const TO = formatInboundRecipient({
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    handler: SLUG,
    domain: DEMO_INBOUND_DOMAIN,
})

const rival = vi.hoisted(() => ({
    before: null as null | ((tenantId: string, id: string) => Promise<void>),
    beforeRecording: null as null | ((tenantId: string, id: string) => Promise<void>),
}))
vi.mock('../db/inbound-email', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../db/inbound-email')>()
    return {
        ...actual,
        claimInboundRun: async (...args: Parameters<typeof actual.claimInboundRun>) => {
            const [, tenantId, id] = args
            await rival.before?.(tenantId, id)
            return actual.claimInboundRun(...args)
        },
        setInboundStatusIfReceived: async (...args: Parameters<typeof actual.setInboundStatusIfReceived>) => {
            const [, tenantId, id] = args
            await rival.beforeRecording?.(tenantId, id)
            return actual.setInboundStatusIfReceived(...args)
        },
    }
})

const tmp = makeTestTmpDir('app-inbound-claim-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(async () => {
    rival.before = null
    rival.beforeRecording = null
    const { inboundHandlers } = await import('./handlers')
    delete inboundHandlers[SLUG]
})

let counter = 0
function messageId(): string {
    counter += 1
    return `<claim-${counter}-${Date.now()}@mail.example.test>`
}

async function harbor(): Promise<{ tenantId: string; orgId: string }> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    const org = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenant.id)
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    return { tenantId: tenant.id, orgId: org.id }
}

async function countingHandler(): Promise<{ runs: () => number }> {
    let runs = 0
    const { inboundHandlers } = await import('./handlers')
    inboundHandlers[SLUG] = async () => {
        runs += 1
        return { status: 'handled', actorUserId: 'fixture-lead' }
    }
    return { runs: () => runs }
}

describe('claimInboundRun', () => {
    test('claims a received, unclaimed row once; a claimed or recorded row is not claimed again', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { claimInboundRun, insertInboundEmail, setInboundStatus } =
            await vi.importActual<typeof import('../db/inbound-email')>('../db/inbound-email')
        const { tenantId, orgId } = await harbor()
        const file = async () => {
            const filed = await insertInboundEmail(fakeDb, {
                tenantId,
                orgId,
                fromEmail: ADA,
                toEmail: TO,
                subject: 's',
                bodyText: 'b',
                bodyHtml: null,
                messageKey: null,
            })
            return filed.id
        }

        const fresh = await file()
        expect(await claimInboundRun(fakeDb, tenantId, fresh)).toEqual({ claimed: true })
        const again = await claimInboundRun(fakeDb, tenantId, fresh)
        expect(again).toMatchObject({ claimed: false, row: { id: fresh, status: 'received' } })
        expect(again.claimed ? null : again.row.handlerStartedAt).not.toBeNull()

        const recorded = await file()
        await setInboundStatus(fakeDb, tenantId, recorded, { status: 'unmatched', handler: null, error: 'x' })
        expect(await claimInboundRun(fakeDb, tenantId, recorded)).toMatchObject({
            claimed: false,
            row: { status: 'unmatched', handlerStartedAt: null },
        })
    })
})

describe('intakeInboundEmail: another delivery wins the claim', () => {
    test('moments before: this delivery runs nothing, records nothing, and is told to come back', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail, InboundRunInFlightError } = await import('./intake')
        const { claimInboundRun } = await vi.importActual<typeof import('../db/inbound-email')>('../db/inbound-email')
        const { tenantId } = await harbor()
        const handler = await countingHandler()

        let rowId = ''
        rival.before = async (tenant, id) => {
            rowId = id
            expect(await claimInboundRun(fakeDb, tenant, id)).toEqual({ claimed: true })
        }
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: messageId() }
        await expect(intakeInboundEmail(fakeDb, fakeAuth, input)).rejects.toBeInstanceOf(InboundRunInFlightError)
        expect(handler.runs()).toBe(0)
        const row = await fakeDb.withTenant(tenantId, (trx) =>
            trx.selectFrom('inbound_emails').select(['status']).where('id', '=', rowId).executeTakeFirstOrThrow(),
        )
        expect(row.status).toBe('received')
    })

    test('long ago, and never recorded: this delivery runs nothing and fails the row for a person', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const { tenantId } = await harbor()
        const handler = await countingHandler()

        rival.before = async (tenant, id) => {
            await fakeDb.withTenant(tenant, (trx) =>
                trx
                    .updateTable('inbound_emails')
                    .set({ handler_started_at: new Date(Date.now() - 10 * 60_000).toISOString() })
                    .where('id', '=', id)
                    .execute(),
            )
        }
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: messageId() }
        const outcome = await intakeInboundEmail(fakeDb, fakeAuth, input)
        expect(handler.runs()).toBe(0)
        expect(outcome).toMatchObject({ stored: true, status: 'failed', handler: SLUG, duplicate: true })
        const trail = await fakeDb.withTenant(tenantId, (trx) =>
            trx.selectFrom('audit_events').select('detail').where('subject_id', '=', outcome.id!).execute(),
        )
        expect(trail.map((event) => event.detail)).toEqual([{ outcome: 'failed', cause: 'outcome-unknown' }])
    })

    test('and recorded its outcome: this delivery answers it', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const { setInboundStatus } = await vi.importActual<typeof import('../db/inbound-email')>('../db/inbound-email')
        await harbor()
        const handler = await countingHandler()

        rival.before = async (tenant, id) => {
            await setInboundStatus(fakeDb, tenant, id, { status: 'handled', handler: SLUG, error: null })
        }
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: messageId() }
        const outcome = await intakeInboundEmail(fakeDb, fakeAuth, input)
        expect(handler.runs()).toBe(0)
        expect(outcome).toMatchObject({ status: 'handled', handler: SLUG, duplicate: true })
    })

    test('to an address with no handler, a redelivery that records it first: one record, one audit row', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const { setInboundStatusIfReceived } =
            await vi.importActual<typeof import('../db/inbound-email')>('../db/inbound-email')
        const { tenantId } = await harbor()

        rival.beforeRecording = async (tenant, id) => {
            rival.beforeRecording = null
            await setInboundStatusIfReceived(fakeDb, tenant, id, {
                status: 'unmatched',
                handler: null,
                error: 'no handler: nobody-here',
            })
        }
        const to = formatInboundRecipient({
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            handler: 'nobody-here',
            domain: DEMO_INBOUND_DOMAIN,
        })
        const outcome = await intakeInboundEmail(fakeDb, fakeAuth, {
            to,
            from: ADA,
            senderVerdict: SIGNED,
            subject: 's',
            bodyText: 'b',
            messageId: messageId(),
        })
        expect(outcome).toMatchObject({ status: 'unmatched', handler: null, duplicate: true })
        const trail = await fakeDb.withTenant(tenantId, (trx) =>
            trx.selectFrom('audit_events').select('detail').where('subject_id', '=', outcome.id!).execute(),
        )
        // The rival recorded without an audit row here, so any row is this delivery writing over a recorded outcome.
        expect(trail).toEqual([])
    })
})
