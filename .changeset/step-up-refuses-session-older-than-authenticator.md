---
'@sssb/kit': patch
---

### A step-up refuses a session that began before the person's authenticator app was set up

**Kind.** seam

**Action.** optional

**What changed.** `requireRecentSecondFactor` (`@sssb/kit/server-lib/second-factor`) now refuses a session that began
before the person's authenticator app was set up, however recent its code, because someone holding only a stolen
session could have added that app through Clerk's own API (safeinsights/sssb#806). The refusal is
`SecondFactorStepUpError` with `signInAgain` (`@sssb/kit/ports/errors`), which `mapPortError` answers 403
`{ error: 'second-factor-step-up', maxAgeMinutes, enrol: false, signInAgain: true }`. `useSecondFactorStepUp` then asks for
no code and tells the person to sign out and sign in again (`auth.stepUpSignInAgainLead`, a new message in SSSB's
catalog). In real mode SSSB's Clerk adapter records when it first sees an app on an account, in the account's private
metadata under `sssbAuthenticatorSeenAt`, and sets the new `AuthUser.sessionPredatesAuthenticator`. Every person who
already has an app signs in again once after the upgrade before a step-up passes, and every person who sets one up later
does the same. For a person with an app, the adapter reads their session's start from Clerk's Backend API once per
session on each server. Simulated mode is unchanged.

**To adopt.** Nothing, if your `src/app/api/respond.ts` answers through `mapPortError`. If it builds the step-up's body
itself, add `signInAgain: true` when `error.signInAgain` is set, or use `stepUpBody(error)` from
`@sssb/kit/ports/errors`. Leave `sssbAuthenticatorSeenAt` in your users' private metadata to SSSB. Walk the new steps in
the cutover row `auth-second-factor`.
