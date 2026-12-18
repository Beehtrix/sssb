---
'@sssb/kit': minor
---

### Setting up an authenticator app asks a person who holds a phone factor for a texted code first

**Kind.** seam

**Action.** required

**What changed.** In real mode, SSSB's security page asks a person who already holds a second factor (a phone, or backup
codes Clerk still counts as one) for a fresh proof before it creates an authenticator secret: a code Clerk texts to their
phone, or an authenticator or backup code, every time, whatever the session's age (safeinsights/sssb#448). It confirms
only a secret it created itself, so a session alone no longer adds, through the page, an app that a later step-up would
accept. If Clerk itself asks for a check before creating or confirming the secret, the page asks for a texted code there
too, so a person whose only factor is a phone is not stuck where Clerk offers texted codes. `ProofNeeded`
(`@sssb/kit/ports/second-factor`) gains `'phone-code'`, and `SecondFactorProof.kind` gains `'phone'`; SSSB's confirm
step shows the texted code first and lets the person switch to an authenticator or backup code. A person with no second
factor is asked for nothing new. The page's check holds only in the page: someone holding a stolen session who calls
Clerk's API directly is stopped by Clerk alone, which the row `auth-second-factor` of SSSB's cutover checklist now says
how to check.
Simulated mode and the static demo have no phone factor, and already refuse a set-up to a person who holds an
authenticator.

**To adopt.** Required where your own code reads a `SecondFactorClient` outcome's `needs` or builds a
`SecondFactorProof` (rather than rendering SSSB's `SecurityScreen`): the two unions are wider, so a
`Record<ProofNeeded, …>` or an exhaustive `switch` over either stops compiling until it handles `'phone-code'` (the
client has texted a code) and `'phone'` (the proof carries it as `{ code, kind: 'phone' }`). An app that only renders
SSSB's screens changes no code. Turn on the SMS strategy on your Clerk instance if your people hold phone factors, and
walk the phone-only steps of the cutover row `auth-second-factor` in SSSB's cutover checklist
(`docs/cutover-checklist.md` in its repository) against it.
