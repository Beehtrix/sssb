---
'@sssb/kit': minor
---

### A job's or an inbound-email handler's `ctx.auth` refuses to invite

**Kind.** seam

**Action.** required

**What changed.** The identity provider invites only from a signed-in person's session: Clerk's adapter reads the
inviter from it and refuses without one. A job handler and an inbound-email handler have none, so an invitation from
one worked in `pnpm dev` and failed deployed. `ctx.auth.createInvite` is now refused (`ForbiddenError`, a 403 should
it reach a route) in every mode, and the app guide's `jobs` topic says so.

**To adopt.** A handler that invites moves the invitation to a route the person calls, as the kit's `inviteToTeamPOST`
(`@sssb/kit/server-lib/team-handlers`) does.
