/**
 * The APP's outbound-webhook event kinds (the seam side of @sssb/kit/core/webhook-events.ts). The
 * framework owns the backoff policy, the signed envelope, and its own kind (job.status_changed).
 *
 * No app events yet. Teams are offered endpoints: the team page's managers register them through SSSB's handlers,
 * mounted under src/app/api/webhook-endpoints/ and src/app/api/webhook-deliveries/, and an endpoint receives the
 * framework's own event, `job.status_changed`, and any kind you register here (`/sssb:new-webhook-event`). To offer
 * none, export `webhookEndpoints = false` and remove those routes and the team page's webhook cards.
 */
export const appWebhookEventKinds = [] as const
export type AppWebhookEventKind = (typeof appWebhookEventKinds)[number]

/** Per-kind payload shapes for the app kinds. There are none, so this contributes nothing to the
 *  intersection the framework builds (`Framework & App`). */
export type AppWebhookEventPayloadMap = Record<never, never>
