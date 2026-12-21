/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../dockets/route.ts for what this tree is.
 *
 * THIS FILE mounts the kit's outbound webhook endpoint handlers as every app does (safeinsights/sssb#1115), so the
 * kit's own scan holds the list (a read) and the registration (a mutation) to the cross-site guard and `authorize(...)`
 * on their own paths, in the kit's source.
 */
export {
    webhookEndpointsGET as GET,
    createWebhookEndpointPOST as POST,
} from '@sssb/kit/server-lib/webhook-endpoint-handlers'
