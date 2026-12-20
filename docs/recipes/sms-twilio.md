# Recipe: SMS via Twilio

SSSB delivers notifications by SMS only for an app that supplies the channel: it ships no SMS vendor. An app that
lists `'sms'` in its `notificationChannels` exports its channel from its server-only seam as `smsChannel`, and real
mode sends every SMS through it. The simulated world never calls it: it records each message to `.data/sms/`, which
the Simulator's Messages tab shows. This page writes the channel for Twilio, in your app's own tree. Nothing here is
built in SSSB's repository (§6).

Without the channel an app offers no SMS: the default channels are `in_app` and `email`. An app that lists `'sms'`
and exports no `smsChannel` fails the conformance suite's `sms-channel` check, and, deployed, logs every SMS it could
not send (`SSSB deferred work "notify-sms:<kind>" failed`).

## 1. The contract

`@sssb/kit/server-lib/sms` defines what your channel is handed:

```ts
export interface SmsMessage {
    to: string // the recipient as the notice names them: a display label, never a phone number
    body: string // the message, already in the recipient's language
    kind: string // the notification kind
    recipientUserId: string // whom to send to: look the number up by this
}
export type SmsChannel = (message: SmsMessage) => Promise<void>
```

The channel sends one message, and throws when it was not sent. The fan-out runs it after the response, so a throw
is a line in the server's log, never an answer to anyone. SSSB holds no phone numbers: the channel finds the number
for `recipientUserId` itself (§3).

## 2. Where the code goes

It is an adapter your app owns, laid out as `docs/recipes/app-owned-adapter.md` says, with SSSB's catch-store as its
fake:

```
apps/<app>/src/adapters/real/sms.ts      the only module that imports `twilio`, and reads its secrets
apps/<app>/src/adapters/index.ts         the registry: loads the real adapter with import(), in real mode only
apps/<app>/src/app-config/server.ts      the server-only seam: re-exports the registry's channel as smsChannel
apps/<app>/src/app-config/notifications.ts   lists 'sms'
```

The real adapter, `apps/<app>/src/adapters/real/sms.ts`:

```ts
import type { SmsMessage } from '@sssb/kit/server-lib/sms'
import twilio from 'twilio'
import { params } from '../../../config/params'
import { phoneNumberOf } from './phone-numbers'

// Built at the first send, not when the module loads: a process without the secrets (a job build) loads it unharmed.
let client: ReturnType<typeof twilio> | undefined

export async function sendTwilioSms(message: SmsMessage): Promise<void> {
    const to = await phoneNumberOf(message.recipientUserId)
    if (!to) throw new Error(`no verified phone number for ${message.recipientUserId}`)
    // The secrets' values, which the deployment sets from the names in `params.twilio` (section 4).
    client ??= twilio(process.env['TWILIO_ACCOUNT_SID'], process.env['TWILIO_AUTH_TOKEN'])
    await client.messages.create({ to, body: message.body, messagingServiceSid: params.twilio.messagingServiceSid })
}
```

The registry loads it only in real mode, as it loads every real adapter. The simulated world never calls the channel,
so it needs no fake of its own:

```ts
// apps/<app>/src/adapters/index.ts
import { isSimulated } from '@sssb/kit/adapters/index'
import type { SmsChannel } from '@sssb/kit/server-lib/sms'

export const smsChannel: SmsChannel = async (message) => {
    if (isSimulated) throw new Error("the simulated world records SMS to SSSB's catch-store, never through the app")
    const { sendTwilioSms } = await import('./real/sms')
    await sendTwilioSms(message)
}
```

The server-only seam hands it to SSSB, and the notifications seam turns the channel on:

```ts
// apps/<app>/src/app-config/server.ts
export { smsChannel } from '../adapters/index'

// apps/<app>/src/app-config/notifications.ts
export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email', 'sms']
```

Add `twilio` to the vendors the lint bans outside `adapters/real/`, in the app's `package.json`:
`"sssb": { "vendors": ["twilio", "twilio/*"] }`.

## 3. The phone number

`phoneNumberOf` is yours. Two places hold one:

- **The identity provider's account.** A Clerk user's verified phone number, read with Clerk's Backend API in another
  module of `adapters/real/` (`(await clerkClient()).users.getUser(id)`, then the primary phone number, only when its
  verification status is `verified`). The person manages it in their Clerk account.
- **A table of your own**, with a profile field the person sets. Read it inside `withTenant` with the tenant the
  person belongs to, which your channel finds from its own data: `SmsMessage` names no tenant.

Send only to a verified number. A notice can carry a team's data, and an unverified number is whatever someone typed.

## 4. Parameters, secrets and the cutover row

Add a `twilio` block to `apps/<app>/config/params.ts`, plain values for identifiers and the names of secrets, never a
secret value:

```ts
twilio: {
    // cutover: twilio-sms
    messagingServiceSid: 'PLACEHOLDER_TWILIO_MESSAGING_SERVICE_SID',
    accountSidName: 'PLACEHOLDER_TWILIO_ACCOUNT_SID_NAME',
    authTokenName: 'PLACEHOLDER_TWILIO_AUTH_TOKEN_NAME',
},
```

The two `…Name` entries record where the secrets are kept in your secret store, as the generated app's
`clerk.secretKeyName` does, and nothing in the app reads them: the adapter in section 2 reads the values from the
server's environment. Your deployment reads each secret by its name and passes its value to the server as
`TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`; the adapter uses only `messagingServiceSid` from `params`. Add a row to
your workspace's cutover checklist:

| Status | Item         | What it is                                                                | What unlocks it                           | Deferred verification                                                     |
| ------ | ------------ | ------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| ⬜     | `twilio-sms` | Twilio account SID and auth token, and a Messaging Service SID (`twilio`) | you provision a Twilio account and number | a notice reaches a real phone; a person with no verified number gets none |

## 5. Tests

- The conformance suite's `sms-channel` check passes once the seam exports `smsChannel`. A server seam that imports your
  registry cannot load under Vitest (`server-only`), so the check reads its source: keep the export by name, as above.
- Test `sendTwilioSms` with Twilio's client replaced, and `phoneNumberOf` against each source you read.
- `pnpm dev` and the static demo show SMS in the Simulator's Messages tab, through SSSB's catch-store, without Twilio.

## 6. Why this is a recipe, not shipped code

Run it against the two tests `docs/development-approach.md` applies to every candidate for SSSB's vendor code:

- **Universality**: will every app send SMS? No. Most apps never touch a phone number, and shipping Twilio by default
  is a maintenance bill nobody but SMS-using apps pays.
- **New class**: does it teach an integration SSSB does not already show? No. Twilio is an outbound, authenticated
  vendor API call, the class the LLM, email and webhook adapters already show.

It fails both, so SSSB ships the seam (`smsChannel`) and its catch-store, and each app that sends SMS supplies the
vendor.
