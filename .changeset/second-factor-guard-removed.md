---
'@sssb/kit': minor
---

### A step-up leans on Clerk's own reverification: SSSB no longer records second factors in Clerk

**Kind.** seam

**Action.** required

**What changed.** 0.32.0 made a step-up refuse a session that began before a second factor on the account was first
seen. To do that, SSSB recorded each account's factors in its Clerk private metadata (`sssbSecondFactorsSeen`), and
0.33.0 swept every user of the Clerk instance to record them. Both are gone, and SSSB reads and writes nothing in a
user's metadata for second factors.

Stopping a session from adding its own factor is Clerk's job. Where the instance has reverification on (below), Clerk
refuses to add or remove an authenticator app, a
phone, backup codes, a passkey or an email address unless the session checked its strongest factor within the
instance's reverification window (`session_reverification_required`). Within that window a session passes a step-up
anyway. So the guard stopped nothing Clerk does not, and it cost:

- a Clerk session read for each session on each server;
- writes to every user's metadata;
- refusals of people who had had a factor for weeks.

A step-up now asks only that the session passed a second factor within `maxAgeMinutes`, as before 0.32.0. The cutover
row `auth-second-factor` now has a go-live gate: your instance must refuse those calls from a session past its window.

Removed:

- `AuthUser.sessionPredatesSecondFactor`;
- `AuthPort.sweepSecondFactorsSeen`, with `SecondFactorSweepPage` and `SecondFactorSweepRead`;
- `SecondFactorStepUpError`'s `signInAgain`, and its third constructor argument;
- `signInAgain` from the step-up's 403 body (`stepUpBody` stays, now `{ error, maxAgeMinutes, enrol }`);
- `useSecondFactorStepUp`'s `signInAgain` option, and the dialog's "Sign out and sign in again";
- `RealSecondFactorClientBridge`'s `onSignOut`;
- the scheduled tick's `secondFactorSweep` result;
- the catalog keys `auth.stepUpSignInAgainLead` and `auth.stepUpSignInAgainAction`.

**To adopt.** Delete any use of the names above: a route mapper or test that reads `signInAgain`, an `onSignOut` passed
to `RealSecondFactorClientBridge`, a `signInAgain` passed to `useSecondFactorStepUp`. Remove any override of the two
catalog keys from your `messages/*.json`, or the `i18n-partition` check names it. If your glue calls `useStepUp`,
nothing changes there.

Clerk's changelog (2025-03-31) says reverification is on for new applications, and that an existing one activates it
on the dashboard's Updates page; each instance (development, production) has its own setting. The real auth
adapter now reads the setting once per server process and logs `SSSB auth: Clerk reverification is off` when it is
off: alert on that line. Keep the instance's reverification window (10 minutes by default) at or below the smallest
`maxAgeMinutes` your routes ask for, since inside it a stolen session can change the account's factors and password.

Before you go live, walk the new gate in the cutover row on each of your Clerk instances:

- its Frontend API's `/v1/environment` says `"reverification": true`;
- `createTOTP()` is refused from a session past the window, and so are `createBackupCode()`, `createEmailAddress()`,
  `createPasskey()`, `updatePassword()` without the current password, `disableTOTP()`, and `createPhoneNumber()` and
  `createExternalAccount()` where those strategies are on. Walk these as a person with an authenticator app, as one
  whose only second factor is a phone, and as one with none.

If you ran 0.32.0 or 0.33.0 against a Clerk instance, the `sssbSecondFactorsSeen` key it wrote stays in those users'
private metadata until you remove it. SSSB never reads it again. Remove it with `sssb clear-second-factor-records`
(below). Skip 0.32.0 and 0.33.0: upgrade to this release.

**Now deletable.** A route mapper's branch or a client check that reads `signInAgain` from a step-up's 403. A
"sign out and sign in again" action wired to the step-up dialog.
