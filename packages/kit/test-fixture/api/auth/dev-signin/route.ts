/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `auth/dev-signin/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#114): session lifecycle, simulated-mode only. The scan follows the re-export and checks that the
 * kit's body (@sssb/kit/server-lib/simulated-session-handlers) opens with the `if (!isSimulated)` gate, then the
 * cross-site guard.
 */
export { devSignInPOST as POST } from '@sssb/kit/server-lib/simulated-session-handlers'
