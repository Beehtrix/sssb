import { db, email, isSimulated } from '../adapters/index'
import type { NotifyDeps } from './notify'
import { sendSms } from './sms'

/**
 * Build the notification fan-out's injected dependencies for a request path (routes call this; the fake
 * job executor assembles its own, `fakeNotifyDeps` in ../adapters/fake/jobs.ts, to stay off the @/adapters cycle, with
 * the email the app declares, as this one's registry email is).
 * In simulated mode it wires the person-locale and person-zone resolvers so demo emails/SMS render in the recipient's
 * language and name days in their display zone; in real mode both are omitted, so copy falls back to the app default
 * locale and to the team's zone, then the deployment's (the auth port exposes no per-user locale or zone outside the
 * person's own session — a noted simplification, see the decision log).
 */
export async function makeNotifyDeps(): Promise<NotifyDeps> {
    if (!isSimulated) return { db, email, sms: sendSms }
    const { personLocale, personTimeZone } = await import('../adapters/fake/auth')
    return { db, email, sms: sendSms, resolveLocale: personLocale, resolveTimeZone: personTimeZone }
}
