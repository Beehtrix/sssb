---
'@sssb/kit': minor
---

### A redelivered inbound email runs its handler once

**Kind.** seam

**Action.** optional

**What changed.** Inbound intake now knows a message it has already filed. `IntakeInput` takes the message's
`Message-Id` as `messageId`, and `mailgunMessageId(form)` (`@sssb/kit/service-auth/mailgun`) reads it from Mailgun's
form. A delivery of a message already filed to the same address runs no handler: it answers the first delivery's
outcome, with `duplicate: true` on `IntakeOutcome`. When that first delivery recorded no outcome (its handler may have
run), the row is filed `failed`, audited `inbound-email.received` with the new cause `outcome-unknown`, for a person to
look at. And once a handler has been called, intake no longer rejects: if its outcome cannot be recorded, it logs
`SSSB inbound email: <id> ran its handler, and its outcome could not be recorded`, and the route answers 200 rather
than a 5xx the provider would retry. A delivery with no `Message-Id` is filed and run every time, as before.

**To adopt.** In a route of yours that feeds intake, pass the `Message-Id`:

```ts
import { mailgunMessageId, mailgunSenderVerdict } from '@sssb/kit/service-auth/mailgun'

const outcome = await intakeInboundEmail(db, auth, {
    // ...to, from, senderVerdict, subject, bodyText, bodyHtml as before
    messageId: mailgunMessageId(form),
})
```

Code of yours that switches over `InboundReceivedDetail`'s `cause` gains `outcome-unknown`. Alert on the log line
above: the row it names stays `received` until a redelivery or a person settles it.

**Now deletable.** A check of your own, in an inbound handler, for a ticket or record the same email already made.
