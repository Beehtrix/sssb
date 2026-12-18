import { auth, db } from '@sssb/kit/adapters/index'
import { InboundRunInFlightError, intakeInboundEmail } from '@sssb/kit/inbound-email/intake'
import { mailgunMessageId, mailgunSenderVerdict } from '@sssb/kit/service-auth/mailgun'
import { withMailgunSignature } from '../respond'

/**
 * Inbound email webhook — the RECEIVING half of the Mailgun vendor. Mailgun's inbound route
 * forwards a parsed message here as multipart form fields; withMailgunSignature verifies the signature,
 * freshness, and single-use token BEFORE this handler runs (a bad signature is a 401 before intake).
 *
 * Field mapping (Mailgun's inbound "parsed messages" format): `recipient` is the intake address, `from` the
 * author's `From` header, `stripped-text` the body with quoted history + signature already removed by Mailgun
 * (preferred), falling back to `body-plain`; `body-html` is kept when present. `subject` may be absent (a
 * body-only email).
 *
 * WHO SENT IT. The signature proves Mailgun posted this, not who wrote the message. The author is
 * authenticated only by Mailgun's DKIM verdict on it (`mailgunSenderVerdict`, read from the headers Mailgun
 * forwards): intake checks that the `From` names one plain address and that a passing signature was made by
 * exactly its domain. Without that the handler gets no `fromEmail` and matches no member. `sender`, the SMTP
 * envelope's MAIL FROM, is not used: no signature covers it, so a signed message can be replayed under any
 * envelope sender.
 *
 * ALWAYS 200 after verification (poison-safe): intake catches handler failures internally and records
 * them, so a verified-but-unhandleable message returns 200 and Mailgun never retries it. Only an
 * infrastructure failure inside intake BEFORE the handler runs propagates → a real 500 → an appropriate Mailgun retry;
 * once the handler has been called, intake answers whatever happens next.
 *
 * REDELIVERY. `Message-Id` (`mailgunMessageId`) is how intake knows a message it has filed: a retry Mailgun sends
 * anyway (a timeout, a response it never saw) is answered from the first delivery's row, `duplicate: true`, and runs
 * no handler. One that arrives while another delivery of it is running its handler is answered 503
 * (`InboundRunInFlightError`), and Mailgun's later retry finds the outcome. A message with no `Message-Id` is filed on
 * every delivery.
 *
 * DELIVERABILITY (bounce/complaint). A real Mailgun instance routes bounce/complaint events to a webhook
 * too; they'd enter through this same seam (a `deliverability` handler slug, or a sibling route sharing
 * verifyAndClaimMailgunWebhook). NOT built here — noted in the `email-inbound` cutover row and ADR-0011
 * as the near-universal next handler.
 */
export const POST = withMailgunSignature(async ({ form }) => {
    const field = (name: string): string => String(form.get(name) ?? '')
    let outcome
    try {
        outcome = await intakeInboundEmail(db, auth, {
            to: field('recipient'),
            from: field('from'),
            senderVerdict: mailgunSenderVerdict(form),
            subject: field('subject'),
            bodyText: field('stripped-text') || field('body-plain'),
            bodyHtml: field('body-html') || null,
            messageId: mailgunMessageId(form),
        })
    } catch (error) {
        // Another delivery of this message is running its handler now: nothing ran here, so have Mailgun retry later.
        if (error instanceof InboundRunInFlightError) {
            return Response.json({ error: 'in-flight' }, { status: 503, headers: { 'Retry-After': '120' } })
        }
        throw error
    }
    return Response.json({
        ok: true,
        status: outcome.status,
        handler: outcome.handler,
        id: outcome.id,
        ...(outcome.duplicate ? { duplicate: true } : {}),
    })
})
