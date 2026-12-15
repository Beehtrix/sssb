---
'@sssb/kit': minor
---

### A redelivered inbound email runs its handler at most once

**Kind.** seam

**Action.** optional

**What changed.** Inbound intake now knows a message it has already filed. `IntakeInput` takes the message's
`Message-Id` as `messageId`, and `mailgunMessageId(form)` (`@sssb/kit/service-auth/mailgun`) reads it from Mailgun's
form. One message to one address is filed once, and its handler is called only by the delivery that claims the run,
just before calling it. Another delivery of the message runs no handler: it answers the outcome recorded, with
`duplicate: true` on `IntakeOutcome`; runs the handler itself if the first delivery died before calling it; throws
`InboundRunInFlightError` if another delivery's run started under two minutes ago and has not recorded its outcome;
and, for a run older than that and never recorded, files the row `failed`, audited `inbound-email.received` with the
new cause `outcome-unknown`, for a person, and logs `SSSB inbound email: <id> ran its handler, and its outcome was
never recorded (outcome-unknown)`. One message is one recipient, `Message-Id`, claimed sender and DKIM verdict: a copy
claiming another sender, or one the provider did not authenticate, is another message, so a forged copy cannot have
the real message taken for its redelivery. Once a handler has been called, intake no longer rejects: if its outcome
cannot be recorded, it logs `SSSB inbound email: <id> ran its handler, and its outcome could not be recorded`, and the
route answers 200 rather than a 5xx the provider would retry. A delivery with no `Message-Id` is filed and run every
time, as before.

**To adopt.** In a route of yours that feeds intake, pass the `Message-Id` and answer a run in flight with a 503:

```ts
import { InboundRunInFlightError, intakeInboundEmail } from '@sssb/kit/inbound-email/intake'
import { mailgunMessageId } from '@sssb/kit/service-auth/mailgun'

try {
    const outcome = await intakeInboundEmail(db, auth, {
        // ...to, from, senderVerdict, subject, bodyText, bodyHtml as before
        messageId: mailgunMessageId(form),
    })
    // ...answer 200 as before
} catch (error) {
    if (error instanceof InboundRunInFlightError) return Response.json({ error: 'in-flight' }, { status: 503 })
    throw error
}
```

A route that does not catch it answers a 500, which the provider also retries. Keep each handler's run under two
minutes (`INBOUND_RUN_IN_FLIGHT_MS`). Code of yours that switches over `InboundReceivedDetail`'s `cause` gains
`outcome-unknown`. Alert on both log lines above. Code of yours that calls `insertInboundEmail`
(`@sssb/kit/db/inbound-email`) itself passes `messageKey` (`null` files every delivery, as before) and reads its new
answer, `{ filed: true, id }` or `{ filed: false, … }` for a message already filed.

**Now deletable.** A check of your own, in an inbound handler, for a ticket or record the same email already made.
