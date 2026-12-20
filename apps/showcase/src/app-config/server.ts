/**
 * The app's server-only seam module (ADR-0012): what SSSB asks the app on the server alone, so it may read what the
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
 *   lists `'sms'` in `notificationChannels`.
 *
 * - `auditRetentionDays`: how many days the SIMULATED world keeps its audit trail, `params.audit.retentionDays`, which
 *   `SssbApp` sets as `AUDIT_RETENTION_DAYS` for a deployment but nothing sets under `pnpm dev`; with it, advancing the
 *   Simulator's clock ages audit rows out, as the deployment's tick would. A deployment ignores it and reads the variable.
 *
 * EMPTY REGISTRATION: the showcase runs the provider's organizations, where the directory asks no rule. It lists `'sms'`
 * to show SMS in the simulated world, and is deployed nowhere, so it supplies no `smsChannel` (its conformance suite
 * opts the `sms-channel` check out).
 */
import { params } from '../../config/params'

export const auditRetentionDays = params.audit.retentionDays
