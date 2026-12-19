---
'@sssb/kit': minor
---

### Personal API tokens, minted from the profile and taken by `requirePersonCaller`

**Kind.** migration

**Action.** optional

**What changed.** Framework migration 0039 adds `personal_tokens`, SSSB's store for personal API tokens: one row per
token, holding the person, the team it acts in, a label, a SHA-256 of the token (never the token), and when it was
made, expires, was last used and was revoked. It is tenant-scoped under the standard forced policy, `app_user` may only
insert, read, and update the use and the revocation (a trigger keeps a revoked token revoked), and `sssb_erase_person`
is replaced to delete a person's tokens when they are erased. The person's copy of their data gains a `personalTokens`
section (never the hash). `@sssb/kit/server-lib/personal-tokens` issues, lists and revokes tokens and exports
`personalTokens`, a ready verifier for `requirePersonCaller`, which now tells a verifier's optional `standingLost` when
a token's person is no longer a member of its team (SSSB's revokes their tokens there once the team's member list
confirms they left). `@sssb/kit/server-lib/personal-token-handlers` holds the
three routes a person mints, lists and revokes their tokens through (minting asks for a recent second factor where the
deployment requires one, and is bounded at 25 live tokens and 50 a day per person per team), and `@sssb/kit/components/personal-tokens/personal-tokens-section` is the profile section.
A manager's removal through SSSB's team handler revokes the member's tokens in the team. New: the base subject
`PersonalToken` (its owner's alone, minted only through a session, decided before an operator's `manageAll`), the person
credential kind `api-token` (an app's `AppPersonCredentialKind` may not name it, nor its verifier claim it), and the
audit verbs `personal-token.created` and `personal-token.revoked`. The migration names only the objects it creates or
replaces, so it runs the same before or after your own migrations.

**To adopt.** To offer tokens, mount the handlers, one line each:
`src/app/api/personal-tokens/route.ts` holds
`export { personalTokensGET as GET, mintPersonalTokenPOST as POST } from '@sssb/kit/server-lib/personal-token-handlers'`,
and `src/app/api/personal-tokens/[id]/route.ts` holds
`export { revokePersonalTokenDELETE as DELETE } from '@sssb/kit/server-lib/personal-token-handlers'`. Render
`PersonalTokensSection` on the profile, its mint made through your step-up hook. A route that takes a token calls
`requirePersonCaller(request, personalTokens)`. A command-line login your app approves itself issues its token with
`issuePersonalToken`, only after its own `authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })`
and step-up (the guide's `callers-and-tokens` topic). If your inventory names an export section `personalTokens`, or
your app registers a person credential kind `api-token`, rename yours. A route of your own that removes a member calls
`revokeMemberPersonalTokens` after the auth port's `removeMember`.

**Now deletable.** An app-built personal API token store: its table and migration, its hashing and verifier, its
issue, list and revoke routes, its profile list, its erasure of tokens, and its revocation of a removed member's tokens.
