---
'@sssb/kit': minor
'@sssb/create': minor
---

### SMS is sent through a channel the app supplies, and offered only where the app lists it

**Kind.** seam

**Action.** required

**What changed.** SSSB ships no SMS vendor, and real mode dropped every SMS silently, while an app that declared no
`notificationChannels` offered SMS by default. Now the default channels are `in_app` and `email`, in every mode (the
preferences grid, the fan-out, the Simulator's Messages tab and the static demo); SMS is offered only where the
notifications seam lists `'sms'`. Real mode sends SMS through the server-only seam's `smsChannel` export
(`SmsChannel`, `@sssb/kit/server-lib/sms`), and throws, into the server's log, on a send with none; the simulated world
keeps recording to its catch-store. A new conformance check, `sms-channel`, fails an app that lists `'sms'` and exports
no `smsChannel`.

**To adopt.** An app that exports no `notificationChannels` and relied on SMS being offered lists it:
`export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email', 'sms']` in
`src/app-config/notifications.ts`. An app that lists `'sms'` exports its channel from `src/app-config/server.ts`,
`export { smsChannel } from '../adapters/index'`, over an adapter of its own in `src/adapters/real/` (SSSB's SMS recipe
writes one for Twilio), or opts the check out with a reason (`optOut: { 'sms-channel': '...' }`), or takes `'sms'` out.

**Now deletable.** A local patch to the installed kit's `server-lib/sms.ts` that wires an SMS vendor.
