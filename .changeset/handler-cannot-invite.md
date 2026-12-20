---
'@sssb/kit': minor
---

### A job's or an inbound-email handler's `ctx.auth` refuses to invite

**Kind.** seam

**Action.** required

**What changed.** The identity provider invites only from a signed-in person's session: Clerk's adapter reads the
inviter from it and refuses without one. A job handler and an inbound-email handler have none, so an invitation from
one worked in `pnpm dev` and failed deployed. `ctx.auth.createInvite` is now refused (`ForbiddenError`, a 403 should
it reach a route) in every mode, and the app guide's `jobs` topic says so. Only `ctx.auth` refuses: a handler that
invites through `sendOrgInvite` (`@sssb/kit/server-lib/invite`), or through the `auth` port it imports, still works in
`pnpm dev` under a multi tenancy and still fails deployed, so dev does not show that path's failure.

**To adopt.** A handler that invites, through `ctx.auth.createInvite`, `sendOrgInvite` or the `auth` port, moves the
invitation to a route the person calls, as the kit's `inviteToTeamPOST` (`@sssb/kit/server-lib/team-handlers`) does.
