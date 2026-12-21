/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../dockets/route.ts for what this tree is.
 *
 * THIS FILE mounts the kit's list of a team's webhook deliveries as every app does (safeinsights/sssb#1115), so the
 * kit's own scan holds the read to `authorize(...)` on its own path, in the kit's source.
 */
export { webhookDeliveriesGET as GET } from '@sssb/kit/server-lib/webhook-endpoint-handlers'
