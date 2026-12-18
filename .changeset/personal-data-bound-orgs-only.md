---
'@sssb/kit': patch
---

### A personal-data erasure acts only on the tenant's bound teams at the identity provider

**Kind.** operator

**Action.** optional

**What changed.** Under a multi tenancy, an erasure in one tenant could revoke invitations to, or count as its own, a
team of another tenant that has the same slug (safeinsights/sssb#839). The auth port's `memberOrgs`, `removeFromOrgs`
and `revokeInvites` now act only on the tenant's teams whose rows are bound to the identity provider's organizations,
`deleteAccount` counts a membership of any other team as outside the tenant, which keeps the account, and `revokeInvites` takes the tenant as an optional third argument, which SSSB's erasure passes. A team
of the tenant not bound yet is skipped as well: an erasure leaves the person's membership and invitations there, and
the server logs `SSSB personal data: an erasure in tenant <tenant> leaves a membership of team <team>`.

**To adopt.** Bind every team's row to its provider organization (cutover row `auth-org-binding`) before your operators
erase anyone. If the log line appears, check that team's members at the identity provider before you bind its row: the erasure left
the person in it. A team whose organization another tenant's row is bound to is that tenant's, so leave it.
