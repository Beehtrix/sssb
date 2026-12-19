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
  counter, and a restore brings revoked tokens back, as it brings erased people back.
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

**Now deletable.** A hand-written step in a restore runbook that asks people to revoke and re-mint their tokens, and an
app's own sweep that revokes a person's tokens when their tenant claim moves.
