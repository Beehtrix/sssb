---
'@sssb/kit': minor
'@sssb/create': minor
---

### An inbound email address names its tenant, and mail is filed only in that tenant

**Kind.** seam

**Action.** required

**What changed.** An inbound address is now `<tenant-slug>.<org-slug>+<handler>@<domain>`, and intake looks the team
up in the tenant the address names, so mail to one tenant's team is never filed in another tenant, and is not refused
at the address because another tenant holds the same slug, or took one a deleted team gave up. (Under a multi tenancy
a handler that matches senders through `ctx.auth.listMembers` still sees no members for a team whose slug another
tenant also holds: that is the auth port's limit, safeinsights/sssb#802.) The old shape,
`<org-slug>+<handler>@<domain>`, names the tenant a fixed tenancy configures (`AUTH_TENANCY=single`), and otherwise
the deployment's one row of `tenants`; it reaches nothing once there are two, and the server logs a warning, once per process.
Before, it was filed wherever one tenant alone held the slug. Under a fixed tenancy an address naming any other tenant
reaches nothing. `formatInboundRecipient` takes one
object, `{ tenantSlug, orgSlug, handler, domain }` (`tenantSlug` null builds the old shape), `parseInboundRecipient`
answers `tenantSlug` beside `orgSlug` and `handler` (null for the old shape), and `resolveOrgBySlugGlobally`
(`@sssb/kit/db/inbound-email`) is replaced by `resolveInboundOrg(db, { tenantSlug, orgSlug }, { fixedTenantSlug })`. The Simulator's
inbound compose call takes `tenantSlug` too.

**To adopt.** Required for an app that takes inbound email:

- Build every address you hand out with the tenant:
  `formatInboundRecipient({ tenantSlug: user.tenantSlug, orgSlug, handler, domain })`, from
  `@sssb/kit/core/inbound-email`. A call with three arguments no longer compiles.
- A multi tenancy with two or more rows in `tenants`: addresses already handed out in the old shape stop reaching
  their team. Send the new addresses to whoever mails them.
- A fixed tenancy, or a multi tenancy with one row in `tenants`: the old addresses keep working (in the latter, until
  a second tenant exists). Move to the new ones anyway.
- The mail provider's route must accept the dot. A catch-all on the domain, or Mailgun's
  `match_recipient(".*\+.*@<domain>")`, already does; a narrower expression (one that lists the characters of the local
  part) adds `.`.
- Code that called `resolveOrgBySlugGlobally(db, orgSlug)` calls
  `resolveInboundOrg(db, parseInboundRecipient(to), { fixedTenantSlug })` (after checking the parse is not null), with
  `fixedTenantSlug` the configured tenant under a fixed tenancy and null otherwise.

**Now deletable.** A check, of your own, that a team's slug is unique across tenants so that its mail resolves.
