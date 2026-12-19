/**
 * The app's server-only seam module: what SSSB asks the app on the server alone, so it may read what the
 * browser must never hold, the deployment's parameters (`../../config/params.ts`) and modules that load server code.
 * Nothing the browser bundles imports it, unlike `./abilities.ts`, which the browser bundles too.
 *
 * Optional exports, each found by lookup:
 * - `peopleDirectoryRecords` (`PeopleDirectoryRule`, `@sssb/kit/core/people-directory`): under a fixed org source, a
 *   person the people directory records, and whose sign-ins the audit trail records, beside the abilities seam's rule
 *   of the same name. Name people by `userId`,
 *   from your deployment's parameters or your own data (`ctx.db`), never by address.
 * - `appContext`: your own server-side services (your ports' registry, an outside tool's client), which SSSB hands your
 *   personal-data hooks and job handlers as `context.app`: `export const appContext = { crm }`, with `crm` imported
 *   from your registry here. Those hooks and handlers are registered in seam modules the browser bundles too, so they
 *   never import such code themselves, not even with `import()`.
 * - `smsChannel` (`SmsChannel`, `@sssb/kit/server-lib/sms`): the SMS channel a deployment sends through, for an app that
 *   lists `'sms'` in `notificationChannels` (`./notifications.ts`): your SMS adapter's send function, from your registry
 *   (`export { smsChannel } from '../adapters/index'`). SSSB ships no SMS vendor; its SMS recipe writes one for Twilio.
 *
 * EMPTY REGISTRATION: this app exports none of them.
 */
export {}
