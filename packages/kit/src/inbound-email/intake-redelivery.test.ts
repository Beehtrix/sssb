import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient, normalizeEmailAddress } from '../core/inbound-email'
import { DatabaseUnavailableError } from '../ports/errors'
import { logLineMatches } from '../core/log-terms'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { InboundHandler } from './handlers'

/**
 * A provider redelivers a message it thinks failed (safeinsights/sssb#324): one message runs its handler at most once,
 * however often it arrives. The fixture's seed world, under a slug no seam uses, so each test counts its own handler's runs.
 */

const SIGNED = { dkimPass: ['example.test'] }
const ADA = 'ada.keeper@example.test' // seed admin of the `depot` org (tenant `harbor`)
const SLUG = 'counted'
const TO = formatInboundRecipient({
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    handler: SLUG,
    domain: DEMO_INBOUND_DOMAIN,
})

const tmp = makeTestTmpDir('app-inbound-redelivery-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

let counter = 0
/** A fresh `Message-Id` per test, so one test's message is never another's redelivery. */
function messageId(): string {
    counter += 1
    return `<redelivery-${counter}-${Date.now()}@mail.example.test>`
}

async function harbor(): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const tenant = await fakeDb
        .getDb()
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'harbor')
        .executeTakeFirstOrThrow()
    return tenant.id
}

/** Registers `handler` under `slug` for one test (afterEach removes it). */
async function register(slug: string, handler: InboundHandler): Promise<void> {
    const { inboundHandlers } = await import('./handlers')
    inboundHandlers[slug] = handler
}
afterEach(async () => {
    const { inboundHandlers } = await import('./handlers')
    for (const slug of [SLUG, 'counted-too']) delete inboundHandlers[slug]
})

/** The fake database, until `down` is set: then every transaction throws as an unavailable database's would. */
function flakyDb(base: DbPort): DbPort & { down: boolean } {
    const port = {
        down: false,
        isolation: base.isolation,
        getDb: () => base.getDb(),
        ready: () => base.ready(),
        migrateToLatest: () => base.migrateToLatest(),
        withTenant<T>(tenantId: string, fn: Parameters<DbPort['withTenant']>[1]): Promise<T> {
            if (port.down) return Promise.reject(new DatabaseUnavailableError('unavailable'))
            return base.withTenant(tenantId, fn) as Promise<T>
        },
    }
    return port
}

async function rowsFor(tenantId: string, ids: string[]) {
    const { fakeDb } = await import('../adapters/fake/db')
    return fakeDb.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('inbound_emails')
            .select(['id', 'status', 'handler', 'error', 'message_key'])
            .where('id', 'in', ids)
            .execute(),
    )
}

async function trailFor(tenantId: string, id: string) {
    const { fakeDb } = await import('../adapters/fake/db')
    return fakeDb.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select(['action', 'actor_user_id', 'detail'])
            .where('subject_id', '=', id)
            .orderBy('at')
            .execute(),
    )
}

/**
 * Files a message as a first delivery that died, or lost its answer, after filing it and before claiming the run: a
 * `received` row with the message's key and no handler started.
 */
async function fileUnclaimed(tenantId: string, to: string, id: string): Promise<string> {
    const { fakeDb } = await import('../adapters/fake/db')
    const { insertInboundEmail } = await import('../db/inbound-email')
    const { inboundMessageKey } = await import('./intake')
    const org = await fakeDb
        .getDb()
        .selectFrom('organizations')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('slug', '=', 'depot')
        .executeTakeFirstOrThrow()
    const toEmail = normalizeEmailAddress(to)
    const filed = await insertInboundEmail(fakeDb, {
        tenantId,
        orgId: org.id,
        fromEmail: ADA,
        toEmail,
        subject: 's',
        bodyText: 'b',
        bodyHtml: null,
        // as intake keys a delivery from ADA that the provider authenticated (`SIGNED`)
        messageKey: inboundMessageKey(toEmail, id, { from: ADA, authenticated: true }),
    })
    if (!filed.filed) throw new Error('the message was already filed')
    return filed.id
}

/** Moves a row's claim well past `INBOUND_RUN_IN_FLIGHT_MS` (or `ageMs` back), as a provider's later retry finds it. */
async function ageClaim(tenantId: string, id: string, ageMs?: number): Promise<void> {
    const { fakeDb } = await import('../adapters/fake/db')
    const { INBOUND_RUN_IN_FLIGHT_MS } = await import('./intake')
    const age = ageMs ?? 5 * INBOUND_RUN_IN_FLIGHT_MS
    await fakeDb.withTenant(tenantId, (trx) =>
        trx
            .updateTable('inbound_emails')
            .set({ handler_started_at: new Date(Date.now() - age).toISOString() })
            .where('id', '=', id)
            .execute(),
    )
}

describe('intakeInboundEmail: a redelivered message', () => {
    test('the recording failing after the handler returned, then a redelivery: the handler ran once', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const tenantId = await harbor()
        const db = flakyDb(fakeDb)

        let runs = 0
        await register(SLUG, async () => {
            runs += 1
            // The database goes away after the handler did its work, before intake records the outcome.
            db.down = true
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 'hi', bodyText: 'b', messageId: messageId() }

        // Delivery 1: intake answers (the route 200s) rather than rejecting into a 5xx the provider would retry.
        const first = await intakeInboundEmail(db, fakeAuth, input)
        expect(first).toMatchObject({ stored: true, status: 'failed' })
        expect(runs).toBe(1)

        // The provider redelivers anyway (a timeout, a response it never saw), once the database is back. Straight
        // away, the claim is too fresh to tell from a run still going: come back later, nothing run or recorded.
        db.down = false
        const { InboundRunInFlightError } = await import('./intake')
        await expect(intakeInboundEmail(db, fakeAuth, input)).rejects.toBeInstanceOf(InboundRunInFlightError)
        expect(await trailFor(tenantId, first.id!)).toEqual([])
        // Minutes later, as the provider's retry comes: the run is lost, and a person decides.
        await ageClaim(tenantId, first.id!)
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
        let second: Awaited<ReturnType<typeof intakeInboundEmail>>
        try {
            second = await intakeInboundEmail(db, fakeAuth, input)
            // said where an operator alerts, once: only the delivery that marked the row
            expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([
                `SSSB inbound email: ${first.id} ran its handler, and its outcome was never recorded (outcome-unknown)`,
            ])
            // An operator's alarm finds it by `@sssb/kit/core/log-terms`: a rewording that loses a term fails here.
            expect(logLineMatches('inboundOutcomeLost', String(logged.mock.calls[0]?.[0]))).toBe(true)
            await intakeInboundEmail(db, fakeAuth, input)
            expect(logged).toHaveBeenCalledTimes(1)
        } finally {
            logged.mockRestore()
        }
        expect(runs).toBe(1)
        expect(second).toMatchObject({ stored: true, id: first.id, status: 'failed', duplicate: true })

        // One row, now marked for a person: whatever the handler did may have happened, and nothing recorded it.
        const rows = await rowsFor(tenantId, [first.id!])
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ status: 'failed', handler: SLUG })
        expect(await trailFor(tenantId, first.id!)).toEqual([
            {
                action: 'inbound-email.received',
                actor_user_id: 'system:inbound-email',
                detail: { outcome: 'failed', cause: 'outcome-unknown' },
            },
        ])
    })

    test('a message already handled is answered from its row, the handler not run again', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const tenantId = await harbor()

        let runs = 0
        await register(SLUG, async () => {
            runs += 1
            return { status: 'handled', actorUserId: 'fixture-lead', subjectId: 'docket-1' }
        })
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 'hi', bodyText: 'b', messageId: messageId() }

        const first = await intakeInboundEmail(fakeDb, fakeAuth, input)
        const second = await intakeInboundEmail(fakeDb, fakeAuth, input)
        expect(runs).toBe(1)
        expect(first).toMatchObject({ stored: true, status: 'handled', handler: SLUG, subjectId: 'docket-1' })
        expect(first.duplicate).toBeUndefined()
        expect(second).toEqual({ stored: true, id: first.id, status: 'handled', handler: SLUG, duplicate: true })
        // The redelivery records nothing: one row, one audit event.
        expect(await trailFor(tenantId, first.id!)).toHaveLength(1)
    })

    test('a declined or failed message keeps its outcome on a redelivery', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')

        let runs = 0
        await register(SLUG, async () => {
            runs += 1
            return { status: 'unmatched', reason: 'not a member' }
        })
        await register('counted-too', async () => {
            runs += 1
            throw new Error('poison')
        })
        const declined = {
            to: TO,
            from: ADA,
            senderVerdict: SIGNED,
            subject: 's',
            bodyText: 'b',
            messageId: messageId(),
        }
        const poison = {
            ...declined,
            to: formatInboundRecipient({
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                handler: 'counted-too',
                domain: DEMO_INBOUND_DOMAIN,
            }),
            messageId: messageId(),
        }

        for (const input of [declined, poison]) await intakeInboundEmail(fakeDb, fakeAuth, input)
        const again = [
            await intakeInboundEmail(fakeDb, fakeAuth, declined),
            await intakeInboundEmail(fakeDb, fakeAuth, poison),
        ]
        expect(runs).toBe(2)
        expect(again).toMatchObject([
            { status: 'unmatched', handler: SLUG, reason: 'not a member', duplicate: true },
            { status: 'failed', handler: 'counted-too', reason: 'poison', duplicate: true },
        ])
    })

    test('one message to two of the team’s addresses is two deliveries, each run once', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')

        const seen: string[] = []
        await register(SLUG, async () => {
            seen.push(SLUG)
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        await register('counted-too', async () => {
            seen.push('counted-too')
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        const id = messageId()
        const base = { from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: id }
        const a = await intakeInboundEmail(fakeDb, fakeAuth, { ...base, to: TO })
        const b = await intakeInboundEmail(fakeDb, fakeAuth, {
            ...base,
            to: formatInboundRecipient({
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                handler: 'counted-too',
                domain: DEMO_INBOUND_DOMAIN,
            }),
        })
        expect(seen).toEqual([SLUG, 'counted-too'])
        expect(a.id).not.toBe(b.id)
        expect(b.duplicate).toBeUndefined()
    })

    test('a delivery with no Message-Id is filed and run every time, as before', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const tenantId = await harbor()

        let runs = 0
        await register(SLUG, async () => {
            runs += 1
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        const ids: string[] = []
        for (const messageId of [undefined, null, '', '   ']) {
            const outcome = await intakeInboundEmail(fakeDb, fakeAuth, {
                to: TO,
                from: ADA,
                senderVerdict: SIGNED,
                subject: 's',
                bodyText: 'b',
                ...(messageId === undefined ? {} : { messageId }),
            })
            ids.push(outcome.id!)
        }
        expect(runs).toBe(4)
        expect(new Set(ids).size).toBe(4)
        const rows = await rowsFor(tenantId, ids)
        expect(rows.map((row) => row.message_key)).toEqual([null, null, null, null])
    })

    test('the key is a digest that holds no address: the recipient, the Message-Id trimmed, the sender and its verdict', async () => {
        const { inboundMessageKey } = await import('./intake')
        const ada = { from: ADA, authenticated: true }
        const key = inboundMessageKey(TO, '  <abc@mail.example.test> ', ada)
        expect(key).toMatch(/^[0-9a-f]{64}$/)
        expect(key).toBe(inboundMessageKey(TO, '<abc@mail.example.test>', ada))
        expect(key).not.toBe(inboundMessageKey(TO, '<abd@mail.example.test>', ada))
        expect(key).not.toBe(
            inboundMessageKey(
                formatInboundRecipient({
                    tenantSlug: 'harbor',
                    orgSlug: 'depot',
                    handler: 'x',
                    domain: DEMO_INBOUND_DOMAIN,
                }),
                '<abc@mail.example.test>',
                ada,
            ),
        )
        // anyone can write a Message-Id: a copy claiming another sender, or one the provider did not authenticate, is
        // another message
        expect(key).not.toBe(
            inboundMessageKey(TO, '<abc@mail.example.test>', { from: 'mallory@example.test', authenticated: true }),
        )
        expect(key).not.toBe(inboundMessageKey(TO, '<abc@mail.example.test>', { from: ADA, authenticated: false }))
        expect(inboundMessageKey(TO, ' ', ada)).toBeNull()
        expect(inboundMessageKey(TO, null, ada)).toBeNull()
    })

    // safeinsights/sssb#324's key, reviewed on the integration branch: a recipient copied on a message knows its
    // Message-Id, and could send a forged copy that reaches intake before the provider delivers the real one.
    test('a forged copy of a message, filed first, does not keep the authenticated message from running', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        await harbor()
        const ran: string[] = []
        await register(SLUG, async (message) => {
            ran.push(message.bodyText)
            return { status: 'handled', actorUserId: 'fixture-lead', subjectId: 'docket-1' }
        })
        const id = messageId()
        const forged = { to: TO, from: ADA, senderVerdict: null, subject: 'hi', bodyText: 'forged', messageId: id }
        const real = { ...forged, senderVerdict: SIGNED, bodyText: 'real' }
        const first = await intakeInboundEmail(fakeDb, fakeAuth, forged)
        const second = await intakeInboundEmail(fakeDb, fakeAuth, real)
        expect(second.duplicate).toBeUndefined()
        expect(second.id).not.toBe(first.id)
        expect(ran).toEqual(['forged', 'real'])
    })

    test('a redelivery while the first delivery still runs is told to come back, and records nothing', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const tenantId = await harbor()

        let runs = 0
        let release!: () => void
        const held = new Promise<void>((resolve) => {
            release = resolve
        })
        let started!: () => void
        const running = new Promise<void>((resolve) => {
            started = resolve
        })
        await register(SLUG, async () => {
            runs += 1
            started()
            await held
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: messageId() }

        const first = intakeInboundEmail(fakeDb, fakeAuth, input)
        await running
        const { InboundRunInFlightError } = await import('./intake')
        await expect(intakeInboundEmail(fakeDb, fakeAuth, input)).rejects.toBeInstanceOf(InboundRunInFlightError)
        release()
        const done = await first
        expect(runs).toBe(1)
        expect(done.status).toBe('handled')
        const [row] = await rowsFor(tenantId, [done.id!])
        expect(row).toMatchObject({ status: 'handled', error: null })
        expect((await trailFor(tenantId, done.id!)).map((event) => event.detail)).toEqual([{ outcome: 'handled' }])
    })

    test("under a longer server limit, a claim is in flight for that limit plus the clocks' room (#951)", async () => {
        const { inboundRunInFlightMs, INBOUND_RUN_IN_FLIGHT_MS } = await import('./intake')
        expect(inboundRunInFlightMs(30_000)).toBe(INBOUND_RUN_IN_FLIGHT_MS)
        expect(inboundRunInFlightMs(120_000)).toBe(210_000)
        expect(inboundRunInFlightMs(180_000)).toBe(270_000)

        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail, InboundRunInFlightError } = await import('./intake')
        const tenantId = await harbor()
        const db = flakyDb(fakeDb)
        let runs = 0
        await register(SLUG, async () => {
            runs += 1
            db.down = true
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: messageId() }
        const first = await intakeInboundEmail(db, fakeAuth, input)
        db.down = false
        // Claimed 150 seconds ago: lost under a 30-second server, still possibly running under a 180-second one.
        await ageClaim(tenantId, first.id!, 150_000)
        process.env['SERVER_TIMEOUT_SECONDS'] = '180'
        try {
            await expect(intakeInboundEmail(db, fakeAuth, input)).rejects.toBeInstanceOf(InboundRunInFlightError)
        } finally {
            delete process.env['SERVER_TIMEOUT_SECONDS']
        }
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            expect(await intakeInboundEmail(db, fakeAuth, input)).toMatchObject({ status: 'failed', duplicate: true })
        } finally {
            logged.mockRestore()
        }
        expect(runs).toBe(1)
    })

    test('a first delivery that filed the message and never called its handler: the redelivery runs it, once', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const tenantId = await harbor()

        let runs = 0
        await register(SLUG, async () => {
            runs += 1
            return { status: 'handled', actorUserId: 'fixture-lead' }
        })
        const id = messageId()
        const rowId = await fileUnclaimed(tenantId, TO, id)
        const input = { to: TO, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: id }

        const redelivery = await intakeInboundEmail(fakeDb, fakeAuth, input)
        expect(redelivery).toMatchObject({ stored: true, id: rowId, status: 'handled', handler: SLUG })
        expect(redelivery.duplicate).toBeUndefined()
        const again = await intakeInboundEmail(fakeDb, fakeAuth, input)
        expect(again).toMatchObject({ id: rowId, status: 'handled', duplicate: true })
        expect(runs).toBe(1)
        expect((await trailFor(tenantId, rowId)).map((event) => event.detail)).toEqual([{ outcome: 'handled' }])
    })

    test('a redelivery to an address with no handler records what the first delivery would have', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const tenantId = await harbor()

        const to = formatInboundRecipient({
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            handler: 'nobody-here',
            domain: DEMO_INBOUND_DOMAIN,
        })
        const id = messageId()
        const rowId = await fileUnclaimed(tenantId, to, id)
        const input = { to, from: ADA, senderVerdict: SIGNED, subject: 's', bodyText: 'b', messageId: id }

        const redelivery = await intakeInboundEmail(fakeDb, fakeAuth, input)
        expect(redelivery).toEqual({
            stored: true,
            id: rowId,
            status: 'unmatched',
            handler: null,
            reason: 'no handler: nobody-here',
            duplicate: true,
        })
        await intakeInboundEmail(fakeDb, fakeAuth, input)
        const [row] = await rowsFor(tenantId, [rowId])
        expect(row).toMatchObject({ status: 'unmatched', handler: null })
        expect((await trailFor(tenantId, rowId)).map((event) => event.detail)).toEqual([
            { outcome: 'unmatched', cause: 'no-handler' },
        ])
    })

    test('a handler that throws something unprintable, with the database gone: intake still answers', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { intakeInboundEmail } = await import('./intake')
        const db = flakyDb(fakeDb)

        await register(SLUG, async () => {
            db.down = true
            throw Object.create(null) as unknown
        })
        const outcome = await intakeInboundEmail(db, fakeAuth, {
            to: TO,
            from: ADA,
            senderVerdict: SIGNED,
            subject: 's',
            bodyText: 'b',
            messageId: messageId(),
        })
        expect(outcome).toMatchObject({ stored: true, status: 'failed', handler: SLUG, reason: 'unprintable error' })
    })
})
