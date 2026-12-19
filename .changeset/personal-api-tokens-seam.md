---
'@sssb/kit': minor
---

### Personal API tokens, minted from the profile and taken by `requirePersonCaller`

**Kind.** seam

**Action.** required

**What changed.** SSSB issues personal API tokens, kept in the table framework migration 0039 adds.
`@sssb/kit/server-lib/personal-tokens` issues, lists and revokes tokens and exports `personalTokens`, a ready verifier
for `requirePersonCaller`, which now tells a verifier's optional `standingLost` when a token's person is no longer a
member of its team (SSSB's revokes their tokens there once the team's member list confirms they left).
`@sssb/kit/server-lib/personal-token-handlers` holds the three routes a person mints, lists and revokes their tokens
through (minting asks for a recent second factor where the deployment requires one, and is bounded at 25 live tokens
and 50 a day per person per team), and `@sssb/kit/components/personal-tokens/personal-tokens-section` is the profile
section. A manager's removal through SSSB's team handler revokes the member's tokens in the team. The person's copy of
their data gains a `personalTokens` section (never the hash). New in the seam: the base subject `PersonalToken` (its
owner's alone, minted only through a session, decided before an operator's `manageAll`), the person credential kind
`api-token`, and the audit verbs `personal-token.created` and `personal-token.revoked`.

**To adopt.** Required only of an app that already uses one of SSSB's new names:

- a subject `PersonalToken` in its `AppSubjectType`, which no longer compiles (`appSubjectTypeNamesAFrameworkSubject`):
  rename yours;
- a person credential kind `api-token` in its `AppPersonCredentialKind`, which no longer compiles, nor may its verifier
  claim it: rename yours;
- a section `personalTokens` in its personal-data inventory's export or its `export` hook, whose rows a person's copy
  now files in SSSB's section of that name: rename yours;
- an audit verb `personal-token.created` or `personal-token.revoked` of its own, which SSSB's list labels and groups
  as SSSB's: rename yours.

To offer tokens, mount the handlers, one line each: `src/app/api/personal-tokens/route.ts` holds
`export { personalTokensGET as GET, mintPersonalTokenPOST as POST } from '@sssb/kit/server-lib/personal-token-handlers'`,
and `src/app/api/personal-tokens/[id]/route.ts` holds
`export { revokePersonalTokenDELETE as DELETE } from '@sssb/kit/server-lib/personal-token-handlers'`. Render
`PersonalTokensSection` on the profile with the person's `tokens` (the GET answers `{ tokens }`), an `onMint` that
posts through your step-up hook and an `onRevoke` that deletes; SSSB's demonstration app's
`apps/showcase/src/app/[locale]/(protected)/profile/profile-glue.tsx` wires it. A route that takes a token calls
`requirePersonCaller(request, personalTokens)`. A login your app approves itself (a device login) issues its token
with `issuePersonalToken`, only after its own
`authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })` and step-up (the guide's
`callers-and-tokens` topic). A route of your own that removes a member calls `revokeMemberPersonalTokens`
(`@sssb/kit/server-lib/personal-tokens`) after the auth port's `removeMember`.

**Now deletable.** An app-built personal API token store: its hashing and verifier, its issue, list and revoke routes,
its profile list, its erasure of tokens, and its revocation of a removed member's tokens.
