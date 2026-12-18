---
'@sssb/kit': patch
---

### A personal-data erasure acts only on the tenant's bound teams at the identity provider

**Kind.** none

**Action.** none

**What changed.** Under a multi tenancy, an erasure in one tenant could revoke invitations to, or count as its own, a
team of another tenant that has the same slug (safeinsights/sssb#839). The auth port's `memberOrgs`, `removeFromOrgs`,
`revokeInvites` and `deleteAccount` now act only on the tenant's teams whose rows are bound to the identity provider's
organizations, and `revokeInvites` takes the tenant as an optional third argument, which SSSB's erasure passes.
