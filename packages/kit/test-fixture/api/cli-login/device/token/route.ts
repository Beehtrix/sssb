/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `cli-login/device/token/route.ts` EXACT exemption with the kit's own handler (safeinsights/sssb#108,
 * RFC 8628): a CLI polls with its device code, the credential, for the token a person approved. The scan follows the
 * re-export and checks the gate, `pollDeviceLogin(`, on the kit's body (@sssb/kit/server-lib/device-login-handlers). The gate is
 * pinned to the kit's src/server-lib/device-login.ts, a module the kit does not publish (safeinsights/sssb#1001), so this
 * re-export is the one way a route's call to it counts.
 */
export { deviceLoginTokenPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'
