---
'@sssb/kit': patch
---

### A one-time sweep records the second factors people already had, so a fresh sign-in passes the first step-up

**Kind.** operator

**Action.** optional

**What changed.** A person who already had a second factor when you upgraded to 0.32.0 could not pass their first
step-up (before a sensitive action), even after a fresh sign-in. SSSB first read their factors from
a request of their own, so it recorded them inside a session, and refused that session as older than the factors. The
scheduled tick now runs a one-time sweep, on the time its other work leaves: it walks your identity provider's users
oldest first, and records the factors of each account that has some and no record yet. A session that begins after the
sweep reaches an account passes. A session from before the sweep, and one from before a factor added later, are still
refused, as before. The sweep keeps its progress in a new framework table, `second_factor_sweep` (migration 0036; not
`app_user`'s, and it holds no person's id). It stops once it has read the last user, and the tick's answer says what it
did while it runs (`secondFactorSweep`). It reads and writes every user of a Clerk instance, those of another product on
a shared instance included, under SSSB's own key, and nothing turns it off. `AuthPort` gains the optional `sweepSecondFactorsSeen`, the sweep's
page, which SSSB's real Clerk adapter implements.

Correction to 0.32.0's note on a step-up refusing a session older than its second factor: a person who already had a
factor does not pass after "signing in again once after the upgrade" if their first request after that sign-in is the
first time SSSB reads their account. The sign-in that counts is one made after this release's sweep has reached their
account.

**To adopt.** Nothing to do on an identity provider your deployment has to itself. Where a Clerk instance serves
another product too, tell its owners before you deploy: the sweep reads each of their users once and, for those with a
second factor, writes SSSB's key, `sssbSecondFactorsSeen`, in their private metadata beside what is there. It writes nothing else, and there
is no switch to keep it to your own users.
