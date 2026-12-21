/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE mounts the kit's handlers for one webhook endpoint as every app does (safeinsights/sssb#1115), so the kit's
 * own scan holds turning it on or off and removing it to the cross-site guard and `authorize(...)` on their own paths.
 */
export {
    updateWebhookEndpointPATCH as PATCH,
    deleteWebhookEndpointDELETE as DELETE,
} from '@sssb/kit/server-lib/webhook-endpoint-handlers'
