---
'@sssb/kit': minor
---

### A person who joins by invitation under a multi tenancy gets their tenant claim, and lands in the team

**Kind.** operator

**Action.** optional

**What changed.** Under a multi tenancy (`params.auth.tenancy` `multi`, the default) the tenant a person acts in is the
claim in their identity provider's public metadata, and nothing wrote it for someone who joined by invitation: Clerk
stores an organization invitation's metadata on the membership, never on the user. So a new member acted in no team
until an operator wrote their claim by hand. Clerk's adapter now carries the team's tenant on the invitation (as
`invitedTenantSlug`, beside the role), and the first time the person's session is read, when their account holds
nothing under the claim key, the auth port writes the claim: only from a team of this deployment's, an org row in that
tenant bound to the organization the membership is in, and only when those teams name one tenant. A claim is never
moved, and an empty one an operator wrote stays empty: an address whose account claims another tenant joins the
organization and keeps its claim. The claim and a mark in the account's private metadata,
`sssbTenantClaimedAt:<claim key>` (when it was written), go in one write, and an account that carries the mark is never
claimed from an invitation again: the invitation is a one-time bootstrap, not a standing grant.

**To adopt.** Nothing, for invitations sent after the upgrade. Anyone who accepts an invitation sent before it, or
whose invitations named teams of several tenants (the server logs it once), still needs their claim written by hand.
Before a multi tenancy goes live, follow the new invitee step of the `auth-tenancy` row in SSSB's cutover checklist
(`docs/cutover-checklist.md` in SSSB's repository, at your release: your workspace's checklist names the row and not its
steps). To revoke a claim the auth port wrote (the account carries the mark), write `''` under the claim key, delete
the key (or set it `null` through Clerk's metadata merge, `updateUserMetadata`, which deletes it), or remove the
membership: each holds, since a marked account is never claimed again. Remove the mark as well only to let an
invitation claim the account again. A claim the account held without the mark (written by hand, before or after this
release) is revoked by writing `''` under the key or by removing the membership. Deleting that key leaves an account
with neither a claim nor the mark, which an invitation sent after the upgrade can claim from the tenant it left on the
membership.

**Now deletable.** Writing the claim by hand for each person who joins by one invitation sent after the upgrade.
