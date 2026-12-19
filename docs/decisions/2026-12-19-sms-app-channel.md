# SMS is sent through a channel the app supplies, and offered only where the app lists it

2026-12-19 · `fix/sms-app-channel` · the fake-vs-real parity plan's slice 6a

SSSB ships no SMS vendor. `sendSms` recorded every message to `.data/sms/` in simulated mode and did nothing in real
mode, and the only way to send one was the Twilio recipe, which told the adopter to edit `packages/kit/src/server-lib/sms.ts`:
since ADR-0014 the kit is an installed package, so no adopter could. Meanwhile an app that declared no
`notificationChannels` offered every channel, SMS included, so `pnpm dev` showed SMS delivered and a deployment
dropped it, with `notifyMember` reporting it handed off.

**Decided:**

- **The channel is the app's, on the server-only seam.** `src/app-config/server.ts` exports `smsChannel`
  (`SmsChannel`, `@sssb/kit/server-lib/sms`), and real mode's `sendSms` calls it. The server seam, beside the people
  directory's rule and `appContext`, because a channel loads a vendor SDK and reads secrets: nothing the browser
  bundles may import it, and the kit loads that seam lazily, so a channel that imports the app's registry closes no
  cycle. The app's adapter stays in its own `adapters/real/`, loaded with `import()` by its registry, as every app-owned
  adapter is (`docs/recipes/app-owned-adapter.md`). Rejected: an `sms` port in `@sssb/kit/ports`, whose real adapter
  SSSB would then have to ship (it fails both vendor tests, `docs/development-approach.md`); a channel on the
  notifications seam, which the browser and the static demo bundle.
- **The simulated world keeps SSSB's catch-store and never calls the app's channel.** `pnpm dev` stays hermetic and the
  Simulator's Messages tab keeps working without a vendor account.
- **The default channels are `in_app` and `email`.** SMS is offered, in every mode, only where the app lists it in
  `notificationChannels`. The static demo and the Simulator read the same `NOTIFICATION_CHANNELS_IN_USE`, so they
  follow. A list that is not a valid one counts as absent and gives the default, as it gave every channel before.
- **Real mode with no channel throws on every send**, so the drop is a line in the server's log (the fan-out runs SMS
  after the response, and logs a failure there), never silent.
- **A conformance check, `sms-channel`,** fails an app that lists `'sms'` and whose server seam exports no
  `smsChannel` function. A seam that cannot load under Vitest (one that imports its registry, and so `server-only`) is
  read from its source, which must export the name itself (an `export { … }` naming it, an exported function, or an
  exported `const`). The reader is strict, where the `audit-seam` check's is lenient (there a name that may be exported
  fails, here one that surely is passes), and both live in
  `packages/kit/src/testing/conformance/server-seam-source.ts`, with the files a seam may be. No suite option stands in
  for the channel, unlike the audit list's subject: the check only asks that it exists, which the source says.
- **The showcase lists `'sms'` and opts the check out**, with its reason: it shows SMS in the simulated world and is
  deployed nowhere. Supplying a stand-in channel would have passed the check while sending nothing, which is the drop
  this removes. SSSB's fixture lists `'sms'` and exports a recording stand-in, so the kit's own tests keep fanning out
  on all three channels and the check runs passing in the `kit` project.
- **`SmsMessage` keeps no phone number.** SSSB holds none; the app's channel looks the verified number up by
  `recipientUserId`, from the identity provider or its own data. The recipe says to send only to a verified number.

The web-push recipe has the same flaw (it plans edits to the kit): safeinsights/sssb#1074.
