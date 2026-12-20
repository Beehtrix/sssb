# An invitee's tenant claim rides the invitation to the membership, and is written at their first session

2026-12-19 · `fix/auth-fake-parity` · safeinsights/sssb#1064

**The bug was real.** Under a multi tenancy the tenant a person acts in is the claim in their Clerk public metadata,
and nothing in SSSB wrote it for an invitee. Checked without a live instance: the only writers of a user's public
metadata were the locale and the time zone; Clerk's guide to organization invitations ("Invitation metadata") says an
invitation's public metadata is stored on the membership the invitee gets, never on the user, and the adapter already
relies on that for the role. (The `@clerk/shared` type comment on `OrganizationInvitation.publicMetadata` says the
user's instead, repeating the application-invitation wording; the guide and the adapter's own reliance agree, and the
tenant rides under a key of its own, below, so the second reading could not move a claim.) The fake always gave
its invitee the team's tenant, which is why nothing showed it.

**Decided:**

- **Carry the tenant on the invitation, write the claim at the first session.** Under a multi tenancy the configured
  port hands the adapter the tenant slug of the org row the invitation is to (whatever the caller named it by), and
  Clerk's `createInvite` puts it beside the role in the invitation's public metadata, under `invitedTenantSlug`, a key
  of its own. When a session's account holds nothing under the claim key, the configured port asks the identity source
  for the teams an invitation put it in (`invitedTenants`) and writes the one tenant they name (`writeTenantClaim`).
  Rejected: a Clerk webhook on membership creation (SSSB consumes none, and it adds an endpoint and a secret to every
  deployment); writing the claim in the accept page (it runs in the browser, which cannot write public metadata).
  Also rejected: deriving the tenant from the bound org row alone, for any claimless member of a bound team. It would
  also place people who joined before this change, but it lets whoever can add a member to the Clerk organization
  (the dashboard, a Clerk-level organization admin) grant tenancy, where the metadata says SSSB's own server invited
  them. People who joined before it keep needing their claim written by hand, as the changeset says.
- **Only this deployment's teams count.** A team counts only where an org row in the tenant it names is bound to the
  very organization the membership is in. Another deployment sharing the Clerk instance writes the same metadata on
  its own invitations, and its tenants are not this one's to grant; the independent review found that the first cut,
  which counted every membership, let a sibling deployment's invitation set the claim here. That is why the decision
  lives in the configured port, which reads the org rows, and not in the adapter.
- **The tenant rides under its own key, not the claim's.** Clerk's guide says invitation metadata lands on the
  membership; a `@clerk/shared` type comment says the user's. Under the claim's key, the second reading would let an
  invitation from one tenant overwrite an existing account's claim to another. Under `invitedTenantSlug` it cannot: at
  worst the account gains a key nothing reads, and the invitee gets no claim, which the cutover step catches.
- **A claim is never moved, and an empty one is held.** An account that holds anything under the claim key, an empty
  value included, is not asked about: otherwise an admin of one tenant could pull a person out of another by inviting
  their address, and an operator who blanked a claim to keep someone out would see it rewritten. Clerk keeps one
  account per address per instance, so an invitee who claims another tenant joins the organization and acts in no
  team of the inviting tenant; one instance per tenant avoids it. The fake now does the same: it finds the account by
  address in every tenant, where it used to mint a second account of one address in the new tenant, signs it in to
  its own team, and records no agreement of the inviting tenant for it.
- **Several tenants: write nothing.** An account invited into teams of two tenants before its first sign-in cannot be
  placed; the server logs it once per process and the person acts in no team until an operator writes the claim. A
  log term an operator can alarm on is left for later (safeinsights/sssb#1067).
- **Refused here too: a handler's `ctx.auth.createInvite`.** Clerk's `createInvite` reads the inviter from the session,
  so a job or inbound-email handler (which has none) can never invite deployed. `authInTenant`, which builds the
  `ctx.auth` that SSSB's job runners and inbound intake hand a handler, refuses it in both modes, with a
  `ForbiddenError`: an `AuthRequiredError` that reached a route would send the person to sign in. The bare fake still
  invites without a session, because a demo preset's replay does; that is documented in the auth contract suite's
  world, not hidden.
- **The fake's accept-invite asks an existing account for its second factor**, as Clerk's ticket sign-in does
  (safeinsights/sssb#194), and changes nothing until the code is taken. The static demo's twin is not changed here
  (safeinsights/sssb#1066).
