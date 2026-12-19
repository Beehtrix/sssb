# The step-up leans on Clerk's reverification: the "factor newer than the session" guard and its sweep are removed

2026-12-18 · `fix/second-factor-guard` · safeinsights/sssb#806, #956, #973

This supersedes the decision-log record "A step-up refuses a session older than a second factor on the account"
(2026-12-17, safeinsights/sssb#806) and `2026-12-18-second-factor-sweep.md` (safeinsights/sssb#956).

0.32.0 made a step-up refuse a session that began before a second factor now on the account was first seen. The real
auth adapter recorded each account's factors, and when it first saw them, in the account's Clerk private metadata
(`sssbSecondFactorsSeen`). 0.33.0 added a one-time sweep from the scheduled tick that wrote that record on every user
of the Clerk instance. #973 found that the sweep had no timeouts, could end early for good on a short page, and read and
wrote another product's users on a shared instance. Asked to scope the sweep, the maintainer asked instead why SSSB
writes into Clerk at all, when Clerk handles second factors itself.

- **#806's premise was never checked.** The guard assumed that Clerk lets a session with no recent check call
  `createTOTP`. #806's own open question was whether the guard was needed at all, "only if the cutover row shows Clerk
  lets `createTOTP` through on a stale session". Nobody ran that row.
- **Clerk's documentation and its client say it does not.**
    - Clerk's reverification guide lists "Add/remove MFA (TOTP, phone number, backup codes)" among the sensitive actions
      Clerk protects itself. So are adding an email address, a passkey or an external account, setting a password,
      revoking a session and deleting the account. Each asks for the person's strongest factor, checked within the
      reverification window: 10 minutes by default, 1 to 10 on the dashboard.
    - `@clerk/shared` 4.50.0's `useReverification` hook catches the Frontend API error code
      `session_reverification_required`. That hook is how Clerk's own components wrap calls such as `createTOTP`, so the
      refusal comes from Clerk's server, not from its UI.
    - Neither has been seen live. The instance type also has an instance-wide `authConfig.reverification` flag. Clerk's
      changelog (2025-03-31) says reverification is on for new applications, and that an existing one activates it on
      the dashboard's Updates page. So it can be off. The cutover row `auth-second-factor` is now a go-live gate, to be
      walked on each instance: the flag is on, and a session past its window is refused each of these calls.
- **An instance with reverification off is reported, not refused** (the security review, on Fable, raised it). The real
  auth adapter reads the Frontend API's `/v1/environment` once per server process
  (`packages/kit/src/adapters/real/clerk-reverification.ts`) and logs `SSSB auth: Clerk reverification is off` when
  `auth_config.reverification` is not `true`, for an alarm.
    - It does not refuse to serve, nor fail every step-up. Either would tie the app's availability to one read of
      Clerk's API. And on an instance with reverification off, the failure the guard would have caught is already
      possible through other changes (backup codes renewed, a replaced app), which the guard never saw.
    - A read it cannot make is a warning only under `NODE_ENV=production` with a production key (`pk_live_`): a
      development instance may refuse a request without its browser token.
- **A step-up is only as tight as the instance's window.** Inside it, a stolen session can change the account's factors
  and password, so the guide and the cutover row say to keep the window at or below the smallest `maxAgeMinutes` the
  routes ask for.
- **What the guard bought, given that.**
    - After the window, Clerk refuses to add a factor, so the guard stopped nothing.
    - Inside the window, a thief who stole the session already passes a step-up, since `fva` is fresh. In that same
      window, Clerk also lets them add a passkey or an email address they control. They could sign in afresh with it
      and their own authenticator app, and the new session passes the guard.
    - So it narrowed one case without closing it.
- **What it cost.**
    - a Clerk `getSession` call for each session on each server;
    - writes to private metadata on the request path;
    - the false refusals of #956;
    - an instance-wide sweep (#973);
    - about 1,800 lines, counting its tests, that had never run against Clerk.
- **Rejected options.**
    - **Switch it off and keep the code until the live check.** If the check fails, the answer is to turn Clerk's
      reverification on, not to rebuild the guard, for the reason above.
    - **Keep the record in SSSB's database (#806's original proposal).** The record still needs a first entry for every
      account. That brings back #956's problem: either an instance-wide read, or everyone signs in twice.
    - **Scope the sweep to known people (#973's fix).** It still writes into Clerk, and still pays every other cost.
- **Removed outright, in a minor (0.34.0).** No adopter has deployed SSSB, so the maintainer chose a clean removal over
  deprecation:
    - `AuthUser.sessionPredatesSecondFactor`;
    - `AuthPort.sweepSecondFactorsSeen` and its page types;
    - `SecondFactorStepUpError.signInAgain`, and the `signInAgain` field of the 403 body;
    - `useSecondFactorStepUp`'s `signInAgain` option and the dialog's "Sign out and sign in again";
    - `RealSecondFactorClientBridge`'s `onSignOut`;
    - the tick result's `secondFactorSweep`.

    `stepUpBody` stays, without the field. `useRealSignOut` (`packages/kit/src/adapters/real/sign-out.ts`), which #956
    factored out of the real user menu, stays too: the menu uses it.

- **The table.** `second_factor_sweep` is dropped by framework migration 0037. 0036 stays registered, because a
  database that ran it records it, and the migrator refuses a list that has lost one.
- **What 0.32.0 and 0.33.0 wrote into Clerk is left to the operator.** SSSB never reads `sssbSecondFactorsSeen` again.
  `sssb clear-second-factor-records` removes it, and only it. It is a dry run unless given `--apply`, and logs each
  account by its Clerk id, never by address. On an instance shared with another product, listing every user is what
  its owners forbid, and Clerk's user list cannot filter by metadata. So the command reads only the users it is given
  (`--user`, `--users-file`), and walks the whole instance only with `--all-users`. No automatic cleanup: that would be
  one more instance-wide write.
- **0.32.0 and 0.33.0 are to be deprecated on npm** once 0.34.0 is published. The npm owner runs that by hand; it is
  not part of this change.
