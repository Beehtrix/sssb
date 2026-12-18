/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `auth/org/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#114): setActiveOrg enforces membership at the auth port itself (ForbiddenError for non-members),
 * so the check is the port's, not the route's. The scan follows the re-export and checks the gate, `auth.setActiveOrg(`,
 * and the cross-site guard on the kit's body (@sssb/kit/server-lib/session-handlers).
 */
export { switchTeamPOST as POST } from '@sssb/kit/server-lib/session-handlers'
