---
'@sssb/kit': patch
---

### The auth port reads an org slug in the caller's tenant

**Kind.** seam

**Action.** optional

**What changed.** Under a multi tenancy, a team whose slug another tenant also holds had no members, no standing for a
credential and could not be managed (safeinsights/sssb#802). The auth port's org-scoped methods now take the tenant:
`listMembers(orgSlug, tenant?)`, `getMember(orgSlug, userId, tenant?)`, `updateOrgName(orgSlug, name, tenant?)`, and
`tenant` in the inputs of `createInvite`, `updateMemberRole`, `removeMember` and `revokeInvite`, where `tenant` is an
`OrgTenant` (`@sssb/kit/ports/auth`): `{ tenantSlug }` or `{ tenantId }`. SSSB's own runtime callers pass it, a job's and an
inbound-email handler's `ctx.auth` passes their tenant where the handler names none, and `OrgIdentity` carries its `tenantId`. Without a
tenant, a call behaves as before.

**To adopt.** Pass the tenant from your own routes and pages:
`auth.listMembers(user.orgSlug, { tenantSlug: user.tenantSlug })`, `auth.getMember(orgSlug, userId, { tenantId })`.
Only a multi tenancy with a slug two tenants hold behaves differently; nothing breaks if you do nothing.

**Now deletable.** Nothing.
