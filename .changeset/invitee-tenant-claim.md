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
organization and keeps its claim. With any claim it writes, the auth port writes a mark in the account's private
metadata, `sssbTenantClaimedAt:<claim key>` (by default `sssbTenantClaimedAt:tenantSlug`; its value is when), and it
backfills the mark, when the person is next signed in, for a claim the account already holds (any value, `''`
included) beside a membership an invitation made. A marked account is never claimed from an invitation again: the
invitation is a one-time bootstrap, not a standing grant. A marked account invited again lands in no team, and the
server logs one warning per process naming the account's id and the mark's key.

**To adopt.** Nothing, for invitations sent after the upgrade. Anyone who accepts an invitation sent before it, or
whose invitations named teams of several tenants (the server logs it once), still needs their claim written by hand.
Before a multi tenancy goes live, follow the new invitee step of the `auth-tenancy` row in SSSB's cutover checklist
(`docs/cutover-checklist.md` in SSSB's repository, at your release: your workspace's checklist names the row and not its
steps). To revoke a person's claim:

- **An account signed in since it accepted the invitation** carries the mark: write `''` under the claim key, delete
  the key (a `null` through Clerk's metadata merge, `updateUserMetadata`, deletes it), or remove the membership.
- **An account not signed in since it accepted** has no mark yet: only writing `''` or removing the membership holds.
  A deleted key is written back once, from the invitation, and the account is then marked.
- **To let an invitation claim an account again**, remove the private-metadata key `sssbTenantClaimedAt:<claim key>`;
  nothing else re-allows it.

An account from before this release holds no membership an invitation of SSSB's made (no released version wrote
`invitedTenantSlug`), so none is affected.

**Now deletable.** Writing the claim by hand for each person who joins by one invitation sent after the upgrade.
