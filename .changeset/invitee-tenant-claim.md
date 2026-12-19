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
organization and keeps its claim.

**To adopt.** Nothing, for invitations sent after the upgrade. Anyone who accepts an invitation sent before it, or
whose invitations named teams of several tenants (the server logs it once), still needs their claim written by hand.
Follow the `auth-tenancy` cutover row's new step for an invitee before a multi tenancy goes live.

**Now deletable.** Writing the claim by hand for each person who joins by one invitation sent after the upgrade.
