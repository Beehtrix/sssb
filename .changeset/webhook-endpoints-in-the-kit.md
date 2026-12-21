---
'@sssb/kit': minor
---

### Outbound webhook endpoints a team can register, their deliveries, and a new conformance check that asks for them

**Kind.** seam

**Action.** required

**What changed.** SSSB ships the route handlers a team's managers register, list, turn off and remove outbound webhook
endpoints with, and read their deliveries through (`@sssb/kit/server-lib/webhook-endpoint-handlers`), a deliveries card
and a hook that feeds both cards (`WebhookDeliveriesCard`, `useWebhookEndpoints` in
`@sssb/kit/components/webhook-endpoints-card`), `enqueueWebhookEventIn` and `listDeliveriesForOrg`
(`@sssb/kit/db/webhooks`), and a Playwright helper that registers an endpoint through the card (`registerWebhookEndpoint`
in `@sssb/kit/testing/e2e`). A new conformance check, `webhook-endpoints`, fails (a) an app whose
`src/app-config/webhooks.ts` registers event kinds of its own and exports `webhookEndpoints = false`, and (b) an app that
offers endpoints (no `webhookEndpoints` export, or `true`) with no route under `src/app` whose POST registers one.
`enqueueWebhookEvent`'s `now` now defaults to the simulated world's clock where there is one (the server's clock
otherwise, as before).

**To adopt.** If the check fails, do one of these:

- Mount SSSB's handlers, one line each: in `src/app/api/webhook-endpoints/route.ts`,
  `export { webhookEndpointsGET as GET, createWebhookEndpointPOST as POST } from '@sssb/kit/server-lib/webhook-endpoint-handlers'`;
  in `src/app/api/webhook-endpoints/[id]/route.ts`,
  `export { updateWebhookEndpointPATCH as PATCH, deleteWebhookEndpointDELETE as DELETE } from '@sssb/kit/server-lib/webhook-endpoint-handlers'`;
  in `src/app/api/webhook-deliveries/route.ts`,
  `export { webhookDeliveriesGET as GET } from '@sssb/kit/server-lib/webhook-endpoint-handlers'`. Then render the cards on
  the team page for its managers: `const webhooks = useWebhookEndpoints({ run, enabled: canManage })`, `run` being your
  step-up's (`useStepUp({ simulated, locale })` from `@sssb/kit/components/auth/step-up`), then
  `<WebhookEndpointsCard {...webhooks.endpointsCard} eventKindOptions={[...WEBHOOK_EVENT_KINDS]} />` and
  `<WebhookDeliveriesCard {...webhooks.deliveriesCard} />` (`WEBHOOK_EVENT_KINDS` from `@sssb/kit/core/webhook-events`).
  For (a), also remove the `webhookEndpoints = false` export.
- Or, for an app that offers no endpoints: export `webhookEndpoints = false` and register no event kinds of your own.
- Or, under a fixed org source, where SSSB's handlers admit no one: register through a POST route of your own that
  authorizes on a subject of yours and calls `createEndpoint` (`@sssb/kit/db/webhooks`) in the route; or opt the check
  out with its reason.

A route that emits an event for a change it makes should queue it in that change's transaction,
`await enqueueWebhookEventIn(db, trx, { orgId, kind, payload })` beside its `recordAuditEventIn`, rather than call
`enqueueWebhookEvent` after the commit, which can lose the event and invite a duplicate record.

**Now deletable.** Hand-written routes that list, register, toggle or delete a team's webhook endpoints, a hand-written
query or card for a team's deliveries, team-page glue that fetches the endpoints itself, and a spec helper that
force-clicks the card's event picker.
