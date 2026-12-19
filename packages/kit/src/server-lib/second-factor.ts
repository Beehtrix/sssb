import { hasSecondFactor, passedSecondFactor } from '../core/second-factor'
import type { AuthUser } from '../ports/auth'
import { SecondFactorStepUpError } from '../ports/errors'

/** The most a step-up may allow, in minutes: a day. Anything older is no step-up. */
const MAX_STEP_UP_MINUTES = 24 * 60

/**
 * A step-up (safeinsights/sssb#421): throws `SecondFactorStepUpError` (`@sssb/kit/ports/errors`) unless `user`'s session
 * passed a second factor, of a person who has one set up, at most `maxAgeMinutes` ago. Call it in a route on its own
 * path, after `authorize(...)` and before a sensitive action: minting a token, approving a command-line sign-in,
 * granting anything that outlives the session. The person then proves one on SSSB's own screen
 * (`useSecondFactorStepUp`, `SecondFactorClient.verify`) and the call is tried again. A person with no factor set up gets
 * the error with `enrol`, and so does one whose only factor is a phone and whose session's check is not recent enough,
 * since a step-up cannot ask for a texted code: there is nothing to prove one with until they set up an authenticator
 * app. The age is in whole minutes as the provider counts them
 * (Clerk's `fva`), so a bound of 10 admits a check made up to just under 11 minutes ago, and 0 one made this minute.
 *
 * It reads only the session (`AuthUser.sessionSecondFactor`, Clerk's `fva`), never what the person has set up alone, so
 * a fresh password is never a fresh second factor. Whether a factor on the account is the person's own is the identity
 * provider's to keep: where the instance has reverification on, Clerk asks a session for a recent check of its strongest
 * factor before it adds or removes one (cutover row `auth-second-factor`).
 *
 * @throws Error (a programming error, a 500, never a 403) when `maxAgeMinutes` is not a whole number from 0 to 1440.
 */
export function requireRecentSecondFactor(user: AuthUser, { maxAgeMinutes }: { maxAgeMinutes: number }): void {
    if (!Number.isInteger(maxAgeMinutes) || maxAgeMinutes < 0 || maxAgeMinutes > MAX_STEP_UP_MINUTES) {
        throw new Error(
            `requireRecentSecondFactor: maxAgeMinutes must be a whole number from 0 to ${MAX_STEP_UP_MINUTES}, got ${String(maxAgeMinutes)}`,
        )
    }
    if (hasSecondFactor(user) && passedSecondFactor(user, maxAgeMinutes)) return
    // `enrol` unless they hold what a step-up proves (`SecondFactorClient.verify`: an authenticator app, or its backup
    // codes): a person whose only factor is a phone cannot prove one there, so they are sent to set one up.
    const provable = user.secondFactor?.factors.includes('authenticator') === true
    throw new SecondFactorStepUpError(maxAgeMinutes, !provable)
}
