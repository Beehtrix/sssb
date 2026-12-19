---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### A person who joins by invitation under a multi tenancy gets their tenant claim, and lands in the team

**Kind.** operator

**Action.** required

**What changed.** Under a multi tenancy (`params.auth.tenancy` `multi`, the default) the tenant a person acts in is the
claim in their identity provider's public metadata, and nothing wrote it for someone who joined by invitation: Clerk
stores an organization invitation's metadata on the membership, never on the user. So a new member acted in no team
until an operator wrote their claim by hand. Clerk's adapter now carries the team's tenant on the invitation, beside
the role, and writes the claim from the membership the first time the person's session is read, when they hold none
and their memberships name exactly one tenant. A claim is never moved: an address whose account claims another tenant
joins the organization and keeps its claim. `params.auth.tenantMetadataKey` (and `AUTH_TENANT_METADATA_KEY`) may no
longer be `role`, the name the role is stored under beside it on the membership; `SssbApp` and the server both refuse
it.

**To adopt.** If `params.auth.tenantMetadataKey` is `role`, move every user's claim to another key and name that key
before upgrading. Invitations sent before the upgrade carry no tenant: write the claim by hand for anyone who accepts
one, as before. Then follow the `auth-tenancy` cutover row's new step for an invitee.

**Now deletable.** An operator's routine, or a script, that writes the tenant claim of each person who joins by
invitation.
