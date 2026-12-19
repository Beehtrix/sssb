/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `auth/accept-invite/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#114): acceptance is authorized by possession of the invite token, the only credential that can
 * exist before any membership does. The scan follows the re-export and checks the gate, `acceptInvite(` (the
 * token-redeeming call), on the kit's body (@sssb/kit/server-lib/simulated-session-handlers). The gate is pinned to the
 * kit's file that exports it (src/adapters/fake/auth.ts, safeinsights/sssb#1001), so a function of an app's own of that
 * name would not pass.
 */
export { acceptInvitePOST as POST } from '@sssb/kit/server-lib/simulated-session-handlers'
