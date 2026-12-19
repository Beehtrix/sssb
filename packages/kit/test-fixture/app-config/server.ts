import type { SmsChannel, SmsMessage } from '@sssb/kit/server-lib/sms'

/**
 * The fixture's server-only seam module (ADR-0012): what SSSB asks an app on the server alone.
 *
 * - `peopleDirectoryRecords`: not exported. The fixture runs the provider's organizations, where the people directory
 *   asks no rule, and its tests mock the module (`packages/kit/src/adapters/people-directory-rule.test.ts`), as they
 *   mock the abilities seam's rule.
 * - `appContext`: the fixture's own server-side services, which SSSB hands its personal-data hooks and job handlers as
 *   `context.app` (`packages/kit/src/adapters/server-seam.test.ts`). A stand-in for an app's port registry, with
 *   nothing to load, so that SSSB's code compiles against a seam that exports one.
 * - `smsChannel`: the SMS channel real mode sends through, since the fixture lists `'sms'` (./notifications.ts). A
 *   stand-in for an app's SMS adapter: it keeps each message in `sentSms`, for `packages/kit/src/server-lib/sms.test.ts`.
 *   The fixture is never deployed.
 */
export const appContext = {
    docketClerk: { stamp: (docketId: string): string => `stamped:${docketId}` },
}

/** What the fixture's `smsChannel` was handed, in order. */
export const sentSms: SmsMessage[] = []

export const smsChannel: SmsChannel = async (message) => {
    sentSms.push(message)
}
