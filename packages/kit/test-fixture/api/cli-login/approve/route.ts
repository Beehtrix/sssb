/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE mounts the kit's command-line login approval as every app does (safeinsights/sssb#108), so the kit's own
 * scan holds `approveCliLoginPOST` to what it holds any mutation to: it follows the re-export and judges the kit's body,
 * which must open with the cross-site guard and reach `authorize(...)` on its own path. It is no exemption.
 */
export { approveCliLoginPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'
