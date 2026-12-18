---
'@sssb/kit': patch
---

### The step-up dialog offers to sign out and sign in again, and returns to the screen

**Kind.** seam

**Action.** optional

**What changed.** When a step-up refuses a session as older than a second factor on the account, the dialog said to
sign out and sign in again, but offered no way to. `useSecondFactorStepUp` takes a new optional `signInAgain`. Given
it, the dialog offers "Sign out and sign in again", which signs the session out and brings the person back to the
screen they were on once they have signed in again. `useStepUp` (`@sssb/kit/components/auth/step-up`) gives it: in real
mode through the identity provider's client, which ends this session alone. `RealSecondFactorClientBridge` takes an
optional `onSignOut` for that. `AuthPort` gains the optional `sweepSecondFactorsSeen`, the sweep's page, which SSSB's
real Clerk adapter implements.

**To adopt.** Nothing, if your glue calls `useStepUp`. If it calls `useSecondFactorStepUp` itself, pass `signInAgain`:
sign out, then go to `/<locale>/signin?returnTo=<the current path>`. In real mode sign out through the provider's client,
which `RealSecondFactorClientBridge`'s `onSignOut` hands you, so the sign-in page does not still see the old session.
