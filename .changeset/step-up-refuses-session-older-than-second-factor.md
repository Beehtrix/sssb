---
'@sssb/kit': minor
---

### A step-up refuses a session that began before a second factor on the account was added

**Kind.** seam

**Action.** required

**What changed.** `requireRecentSecondFactor` (`@sssb/kit/server-lib/second-factor`) now refuses a session that began
before a second factor now on the person's account was added, however recent its check and whichever factor it used
(safeinsights/sssb#806). Someone holding only a stolen session could add their own authenticator app or phone through
Clerk's own API and pass the session's check with it. The refusal is `SecondFactorStepUpError` with `signInAgain`
(`@sssb/kit/ports/errors`), which `mapPortError` answers 403
`{ error: 'second-factor-step-up', maxAgeMinutes, enrol: false, signInAgain: true }`. `useSecondFactorStepUp` then asks for
no code and tells the person to sign out and sign in again (`auth.stepUpSignInAgainLead`, a new message in SSSB's
catalog). In real mode SSSB's Clerk adapter records the factors it sees on an account (the authenticator app, each phone
reserved for second factor, backup codes) and when it first saw each, in the account's private metadata under
`sssbSecondFactorsSeen`, and sets the new `AuthUser.sessionPredatesSecondFactor`. Every person who already has a factor
signs in again once after the upgrade before a step-up passes, and every person who adds one later does the same. For a
person with a factor, the adapter reads their session's start from Clerk's Backend API once per session on each server.
Simulated mode is unchanged.

**To adopt.** Nothing, if your `src/app/api/respond.ts` answers through `mapPortError`, as the generated one does.
Required if it answers `SecondFactorStepUpError` itself, as earlier releases' guide told an app to (`{ error:
'second-factor-step-up', maxAgeMinutes, enrol }` before the `ForbiddenError` line): that body has no `signInAgain`, so
`useSecondFactorStepUp` asks for a code where the person must sign in again, and the retried call is refused again,
for every person with a factor until they sign in again. Delete that branch and let `mapPortError` answer, or build
the body with `stepUpBody(error)` from `@sssb/kit/ports/errors`. Leave `sssbSecondFactorsSeen` in your users' private metadata to SSSB, and never replace a
user's private metadata whole. Walk the new steps in the cutover row `auth-second-factor`.
