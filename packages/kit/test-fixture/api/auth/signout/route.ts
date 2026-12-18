/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `auth/signout/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#114): session lifecycle, no product resource. The scan follows the re-export and checks the gate,
 * `auth.signOut(`, and the cross-site guard on the kit's body (@sssb/kit/server-lib/session-handlers).
 */
export { signOutPOST as POST } from '@sssb/kit/server-lib/session-handlers'
