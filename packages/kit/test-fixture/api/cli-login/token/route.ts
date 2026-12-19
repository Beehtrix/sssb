/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `cli-login/token/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#108): a command-line login's trade acts as nobody, and is authorized by possession of the
 * one-time code a person approved and its PKCE verifier. The scan follows the re-export and checks the gate,
 * `redeemCliLoginCode(` (the code-redeeming call), on the kit's body (@sssb/kit/server-lib/cli-login-handlers). The gate
 * is pinned to the kit's src/server-lib/cli-login.ts, a module the kit does not publish (safeinsights/sssb#1013), so
 * this re-export is the one way a route's call to it counts.
 */
export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'
