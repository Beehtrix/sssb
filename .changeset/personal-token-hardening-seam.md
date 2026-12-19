---
'@sssb/kit': minor
---

### Personal API tokens: revoked after a restore, a rejoin or a new second-factor requirement, and never listed by a token

**Kind.** seam

**Action.** required

**What changed.** Five changes to personal API tokens, and to the credentials `requirePersonCaller` takes.

- After a database restore, the scheduled tick revokes every live token of a tenant where a revocation made since the
  backup had been counted by a tick (reason `restore`). It keeps a counter beside the erasure log, at
  `personal-data-log/personal-tokens/<tenant id>.json`, which a restore does not touch. With storage `none` there is no
  counter, and a restore brings revoked tokens back, as it brings erased people back. The guard misses a revocation no
  tick had counted before the restore (one made after the guard last stepped the tenant). It fails safe the other way:
  a database that has lost a tenant's counter row while the bucket keeps its counter reads as restored (one rebuilt or
  recreated beside the bucket it used, the tenant's id the same, or migration 0044 rolled back and run again), and the
  next tick revokes every token then live in each tenant where the guard had counted a revocation. When you reset a
  database on purpose and keep its bucket, delete `personal-data-log/personal-tokens/` from the bucket with it.
- A token minted before its person's current membership of its team began, by someone removed at the identity provider
  and added again since, is refused and revoked (`standing`). `MemberStanding` gains `memberSince`, which Clerk's
  adapter fills from the membership. `VerifiedPersonCredential` gains `issuedAt`, and `abilityActorFromCredential` takes
  it: a credential issued more than five minutes before `memberSince` has no standing.
- Under a multi tenancy, the configured auth port's `getMember` now also requires the account's tenant claim to name the
  tenant of the team. A person whose claim has moved to another tenant has no standing in the old tenant's teams: not
  through a token, an app's own credential, inbound mail or a job's requester. This costs one more read from the
  identity provider per call, which a single tenancy already made.
- The `PersonalToken` ability takes a session for `read` and `delete`, as it already did for `create`. A token never
  lists or revokes its owner's tokens.
- A token records whether the session that minted it, or approved its command-line or device login, had passed a
  second factor of a person who has one set up (`sessionPassedOwnSecondFactor`, `@sssb/kit/core/second-factor`).
  A token minted without one is revoked on its next use once the deployment requires a second factor of its person
  (`second-factor`), so turning `AUTH_SECOND_FACTOR` on now reaches tokens minted before. `issuePersonalToken` takes
  `secondFactor`. The auth port gains an optional `secondFactorCoversAccount(tenantSlug, userId)`, which SSSB's
  configured port answers.

**To adopt.** These apps must act:

- An app whose own login issues tokens with `issuePersonalToken` passes `secondFactor: sessionPassedOwnSecondFactor(user)`,
  read in its approval and kept with it until the token is issued. A token issued without it is revoked once the
  deployment requires a second factor of its person. SSSB's own mint, loopback login and device login do this already.
- An app route that let a non-session credential list or revoke personal tokens through the `PersonalToken` subject is
  now refused (403). Have the person do it from their session.
- An app whose people act under a multi tenancy with an account that claims no tenant, or another tenant, loses their
  credentials' standing there. Write the claim the people's sessions already need.
- A deployment whose database is reset on purpose beside a bucket it keeps (a staging database rebuilt, say) deletes
  `personal-data-log/personal-tokens/` from the bucket in the same step, or the next tick revokes every live token.

**Now deletable.** An app's own sweep that revokes a person's tokens when their tenant claim moves. A restore runbook's
step that asks people to revoke and re-mint their tokens narrows to the revocations the guard misses (above) and to a
deployment with storage `none`; it does not go.
