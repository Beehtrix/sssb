/**
 * The APP's outbound-webhook event kinds (the seam side of @sssb/kit/core/webhook-events.ts). The
 * framework owns the backoff policy, the signed envelope, and its own kind (job.status_changed).
 *
 * EMPTY REGISTRATION: no app events, and no endpoints offered: this app mounts no route that registers one, so
 * `webhookEndpoints` is false, which hides the endpoints card in the static demo too. To offer them, add the routes and
 * the card to your team page, and remove the export (or set it true); an endpoint then receives the framework's own
 * event, `job.status_changed`, and any you register here.
 */
export const appWebhookEventKinds = [] as const

/** Whether this app offers its teams outbound webhook endpoints. */
export const webhookEndpoints = false
export type AppWebhookEventKind = (typeof appWebhookEventKinds)[number]

/** Per-kind payload shapes for the app kinds. There are none, so this contributes nothing to the
 *  intersection the framework builds (`Framework & App`). */
export type AppWebhookEventPayloadMap = Record<never, never>
