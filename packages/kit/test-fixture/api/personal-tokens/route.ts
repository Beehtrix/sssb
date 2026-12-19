/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../dockets/route.ts for what this tree is.
 *
 * THIS FILE mounts the kit's personal API token handlers as every app does (safeinsights/sssb#108), so the kit's own
 * scan holds the list (a read) and the mint (a mutation) to `authorize(...)` on their own paths, in the kit's source.
 */
export { personalTokensGET as GET, mintPersonalTokenPOST as POST } from '@sssb/kit/server-lib/personal-token-handlers'
