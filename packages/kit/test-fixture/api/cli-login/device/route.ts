/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `cli-login/device/route.ts` EXACT exemption with the kit's own handler, as every app mounts it
 * (safeinsights/sssb#108, RFC 8628): a CLI that is nobody yet asks for a device login's codes. The scan follows the
 * re-export and checks the gate, `startDeviceLogin(`, on the kit's body (@sssb/kit/server-lib/device-login-handlers).
 */
export { startDeviceLoginPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'
