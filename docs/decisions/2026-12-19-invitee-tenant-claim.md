# An invitee's tenant claim rides the invitation to the membership, and is written at their first session

2026-12-19 · `fix/auth-fake-parity` · safeinsights/sssb#1064

**The bug was real.** Under a multi tenancy the tenant a person acts in is the claim in their Clerk public metadata,
and nothing in SSSB wrote it for an invitee. Checked without a live instance: the only writers of a user's public
metadata were the locale and the time zone; Clerk's guide to organization invitations ("Invitation metadata") says an
invitation's public metadata is stored on the membership the invitee gets, never on the user, and the adapter already
relies on that for the role. (The `@clerk/shared` type comment on `OrganizationInvitation.publicMetadata` says the
user's instead, repeating the application-invitation wording; the guide and the adapter's own reliance agree, and
the fix works under either reading, since a claim that landed on the user would simply be read.) The fake always gave
its invitee the team's tenant, which is why nothing showed it.

**Decided:**

- **Carry the tenant on the invitation, write the claim at the first session.** The configured port hands the adapter
  the tenant slug of the org row the invitation is to (whatever the caller named it by), and Clerk's `createInvite`
  puts it beside the role in the invitation's public metadata. Clerk's `getCurrentUser`, under a multi tenancy, for an
  account that holds no claim, writes the one tenant its memberships name. Only the Backend API writes either kind of
  metadata, so the tenant comes from SSSB's own server, as the claim always has. Rejected: a Clerk webhook on
  membership creation (SSSB consumes none, and it adds an endpoint and a secret to every deployment); writing the claim
  in the accept page (it runs in the browser, which cannot write public metadata); and putting the tenant on the
  configured port's side (it would need a new write method on the identity source for one caller).
- **A claim is never moved.** An account that already claims a tenant, or holds something else under the key, is not
  asked. Otherwise an admin of one tenant could pull a person out of another by inviting their address. Clerk keeps one
  account per address per instance, so such an invitee joins the organization and acts in no team of the inviting
  tenant; one instance per tenant avoids it. The fake now does the same: it finds the account by address in every
  tenant, where it used to mint a second account of one address in the new tenant.
- **Several tenants: write nothing.** An account invited into two tenants' teams before its first sign-in cannot be
  placed by the adapter; it logs once per process and the person acts in no team until an operator writes the claim.
- **`role` may not be the tenant metadata key.** It is the name the role is stored under beside the tenant on the
  membership, so the server and `SssbApp` both refuse it.
- **Refused here too: a handler's `ctx.auth.createInvite`.** Clerk's `createInvite` reads the inviter from the session,
  so a job or inbound-email handler (which has none) can never invite deployed. `authInTenant`, which builds every
  handler's `ctx.auth`, refuses it in both modes. The bare fake still invites without a session, because a demo
  preset's replay does; that is documented in the auth contract suite's world, not hidden.
- **The fake's accept-invite asks an existing account for its second factor**, as Clerk's ticket sign-in does
  (safeinsights/sssb#194), and changes nothing until the code is taken. The static demo's twin is not changed here: it
  is the static-demo slices' to bring in line.
