---
'@sssb/kit': minor
'@sssb/create': minor
---

### An inbound email address names its tenant, and mail never crosses tenants

**Kind.** seam

**Action.** required

**What changed.** An inbound address is now `<tenant-slug>.<org-slug>+<handler>@<domain>`, and intake looks the team
up in the tenant the address names, so mail to one tenant's team is never filed in, nor refused because of, another
tenant's team (a slug two tenants hold, or one a deleted team gave up and another tenant took). The old shape,
`<org-slug>+<handler>@<domain>`, still reaches a team while the deployment has exactly one tenant, and reaches nothing
once it has two: before, it was filed wherever one tenant alone held the slug. `formatInboundRecipient` takes one
object, `{ tenantSlug, orgSlug, handler, domain }` (`tenantSlug` null builds the old shape), `parseInboundRecipient`
answers `tenantSlug` beside `orgSlug` and `handler` (null for the old shape), and `resolveOrgBySlugGlobally`
(`@sssb/kit/db/inbound-email`) is replaced by `resolveInboundOrg(db, { tenantSlug, orgSlug })`. The Simulator's
inbound compose call takes `tenantSlug` too.

**To adopt.** Required for an app that takes inbound email:

- Build every address you hand out with the tenant:
  `formatInboundRecipient({ tenantSlug: user.tenantSlug, orgSlug, handler, domain })`, from
  `@sssb/kit/core/inbound-email`. A call with three arguments no longer compiles.
- A deployment with two or more tenants: addresses already handed out in the old shape stop reaching their team. Send
  the new addresses to whoever mails them.
- A deployment with one tenant: the old addresses keep working until a second tenant exists. Move to the new ones
  before then.
- The mail provider's route must accept the dot. A catch-all on the domain, or Mailgun's
  `match_recipient(".*\+.*@<domain>")`, already does; a narrower expression (one that lists the characters of the local
  part) adds `.`.
- Code that called `resolveOrgBySlugGlobally(db, orgSlug)` calls
  `resolveInboundOrg(db, parseInboundRecipient(to))` (after checking the parse is not null).

**Now deletable.** A check, of your own, that a team's slug is unique across tenants so that its mail resolves.
