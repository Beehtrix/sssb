/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `cli-login/token/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#108): a command-line login's trade acts as nobody, and is authorized by possession of the
 * one-time code a person approved and its PKCE verifier. The scan follows the re-export and checks the gate,
 * `redeemCliLoginCode(` (the code-redeeming call), on the kit's body (@sssb/kit/server-lib/cli-login-handlers).
 */
export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'
