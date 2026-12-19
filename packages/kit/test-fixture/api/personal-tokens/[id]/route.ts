/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE mounts the kit's revoke handler as every app does (safeinsights/sssb#108), so the kit's own scan holds it
 * to the cross-site guard and `authorize(...)` on its own path, in the kit's source.
 */
export { revokePersonalTokenDELETE as DELETE } from '@sssb/kit/server-lib/personal-token-handlers'
