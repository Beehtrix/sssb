---
'@sssb/kit': minor
---

### A framework exemption's `calls` gate counts only the kit's own function

**Kind.** seam

**Action.** required

**What changed.** The conformance suite's `authz-mutations` check exempts eight paths from `authorize(...)` on the
strength of one call: `profile/route.ts` (`auth.updateProfile`), `analytics/page-view/route.ts` (`analytics.capture`),
`auth/org/route.ts` (`auth.setActiveOrg`), `auth/signout/route.ts` (`auth.signOut`), `auth/accept-invite/route.ts`
(`acceptInvite`), `cli-login/token/route.ts` (`redeemCliLoginCode`), and the device login's `cli-login/device/route.ts`
(`startDeviceLogin`) and `cli-login/device/token/route.ts` (`pollDeviceLogin`). The call used to count by its name, from any
module, so a route of the app's own at one of those paths that called a function of its own under that name was exempt.
It now counts only when the name is imported from the kit's own module, known by the file the import lands on, as
`authorize` is: SSSB's `auth` and `analytics` from `@sssb/kit/adapters/index`, `acceptInvite` from
`@sssb/kit/adapters/fake/auth`, and, for the command-line login's trade and the device login's two routes, whose
functions the kit does not publish, SSSB's own handler re-exported. An app's own `authz-exemptions.mjs` is unchanged: its `calls` gates still name its own calls.

**To adopt.** Run the conformance suite. A route at one of those paths that now fails reaches its call some other way:
import `auth` or `analytics` from `@sssb/kit/adapters/index` directly (not through a module of the app's own that
re-exports it), and mount SSSB's handlers with one line each, as SSSB's showcase does:
`export { switchTeamPOST as POST } from '@sssb/kit/server-lib/session-handlers'` (and `signOutPOST`),
`export { acceptInvitePOST as POST } from '@sssb/kit/server-lib/simulated-session-handlers'`,
`export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'`,
`export { startDeviceLoginPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'` (and
`deviceLoginTokenPOST`). A route there that does
something else calls `authorize(...)`.

**Now deletable.** A module of the app's own that re-exports SSSB's `auth` or `analytics` for the routes above, once
nothing else imports it.
