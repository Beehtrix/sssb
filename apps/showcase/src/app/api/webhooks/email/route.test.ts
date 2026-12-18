import { beforeEach, describe, expect, test, vi } from 'vitest'

// The route's wiring, end to end through the real Mailgun verdict: what it hands intake. Intake itself is
// @sssb/kit/inbound-email/intake's, tested there; the signature check is withMailgunSignature's (../respond.test.ts).
const h = vi.hoisted(() => ({ intake: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({ auth: {}, db: {}, isSimulated: true }))
vi.mock('@sssb/kit/inbound-email/intake', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/inbound-email/intake')>()),
    intakeInboundEmail: h.intake,
}))
vi.mock('@sssb/kit/service-auth/mailgun', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@sssb/kit/service-auth/mailgun')>()),
    verifyAndClaimMailgunWebhook: async () => ({ release: async () => undefined }),
}))

const { POST } = await import('./route')

function delivery(fields: Record<string, string>): Request {
    const form = new FormData()
    for (const [name, value] of Object.entries({ timestamp: '1700000000', token: 't', signature: 's', ...fields })) {
        form.set(name, value)
    }
    return new Request('http://localhost/api/webhooks/email', { method: 'POST', body: form })
}

const HEADERS = JSON.stringify([
    ['Authentication-Results', 'mxa.mailgun.org; dkim=pass header.d=example.test header.s=s1'],
    ['Received', 'from mail.example.test by mxa.mailgun.org'],
    ['From', 'Ada <ada@example.test>'],
    ['DKIM-Signature', 'v=1; a=rsa-sha256; d=example.test; s=s1; h=from; b=abc'],
    ['Message-Id', '<m1@example.test>'],
])

beforeEach(() => {
    h.intake.mockReset()
    h.intake.mockResolvedValue({ stored: true, id: 'x', status: 'handled', handler: 'support' })
})

describe('the inbound email route', () => {
    test("passes the From header and Mailgun's verdict, never the envelope sender", async () => {
        const response = await POST(
            delivery({
                recipient: 'depot+support@inbound.example.test',
                sender: 'bounces@esp.test',
                from: 'Ada <ada@example.test>',
                subject: 'Hi',
                'body-plain': 'text',
                'message-headers': HEADERS,
            }),
        )
        expect(response.status).toBe(200)
        expect(h.intake).toHaveBeenCalledTimes(1)
        expect(h.intake.mock.calls[0]![2]).toMatchObject({
            from: 'Ada <ada@example.test>',
            senderVerdict: { dkimPass: ['example.test'] },
            messageId: '<m1@example.test>',
        })
        expect(await response.json()).toEqual({ ok: true, status: 'handled', handler: 'support', id: 'x' })
    })

    test('says a redelivery is one, answering 200 so Mailgun stops', async () => {
        h.intake.mockResolvedValue({ stored: true, id: 'x', status: 'handled', handler: 'support', duplicate: true })
        const response = await POST(
            delivery({ recipient: 'depot+support@inbound.example.test', 'message-headers': HEADERS }),
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            ok: true,
            status: 'handled',
            handler: 'support',
            id: 'x',
            duplicate: true,
        })
    })

    test('hands intake no verdict when Mailgun posted no headers, and no From when only the envelope has one', async () => {
        await POST(delivery({ recipient: 'depot+support@inbound.example.test', sender: 'ada@example.test' }))
        expect(h.intake.mock.calls[0]![2]).toMatchObject({ from: '', senderVerdict: null, messageId: null })
    })

    test('answers 503 while another delivery of the message is running its handler, so Mailgun retries later', async () => {
        const { InboundRunInFlightError } = await import('@sssb/kit/inbound-email/intake')
        h.intake.mockRejectedValue(new InboundRunInFlightError('x'))
        const response = await POST(
            delivery({ recipient: 'depot+support@inbound.example.test', 'message-headers': HEADERS }),
        )
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({ error: 'in-flight' })
    })
})
