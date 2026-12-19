/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `cli-login/device/token/route.ts` EXACT exemption with the kit's own handler (safeinsights/sssb#108,
 * RFC 8628): a CLI polls with its device code, the credential, for the token a person approved. The scan follows the
 * re-export and checks the gate, `pollDeviceLogin(`, on the kit's body (@sssb/kit/server-lib/device-login-handlers).
 */
export { deviceLoginTokenPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'
