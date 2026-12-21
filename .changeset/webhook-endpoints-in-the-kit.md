---
'@sssb/kit': minor
---

### Outbound webhook endpoints a team can register, their deliveries, and the event queued in the change's transaction

**Kind.** seam

**Action.** required

**What changed.** SSSB ships the route handlers a team's managers register, list, turn off and remove outbound webhook
endpoints with, and read their deliveries through (`@sssb/kit/server-lib/webhook-endpoint-handlers`), a deliveries card
and a hook that feeds both cards (`WebhookDeliveriesCard`, `useWebhookEndpoints` in
`@sssb/kit/components/webhook-endpoints-card`), `enqueueWebhookEventIn` and `listDeliveriesForOrg`
(`@sssb/kit/db/webhooks`), and a Playwright helper that registers an endpoint through the card (`registerWebhookEndpoint` in
`@sssb/kit/testing/e2e`). A new conformance check, `webhook-endpoints`, fails an app that registers event kinds of its
own and exports `webhookEndpoints = false`, and an app that offers endpoints (no such export) with no route that
registers one. Reading a team's endpoints is now its managers' alone (`WebhookEndpoint` read was every member's), since
an endpoint's URL may carry its receiver's credential.

**To adopt.** If the check fails: mount the handlers, one line each, as the module's header lists them
(`src/app/api/webhook-endpoints/route.ts`:
`export { webhookEndpointsGET as GET, createWebhookEndpointPOST as POST } from '@sssb/kit/server-lib/webhook-endpoint-handlers'`,
then `[id]/route.ts` and `src/app/api/webhook-deliveries/route.ts`), and render the cards on the team page for its
managers (`const webhooks = useWebhookEndpoints({ run, enabled: canManage })`, then
`<WebhookEndpointsCard {...webhooks.endpointsCard} eventKindOptions={[...WEBHOOK_EVENT_KINDS]} />` and
`<WebhookDeliveriesCard {...webhooks.deliveriesCard} />`); or, for an app that offers no endpoints, export
`webhookEndpoints = false` from `src/app-config/webhooks.ts`. A route that emits an event for a change it makes queues
it in that change's transaction: `await enqueueWebhookEventIn(db, trx, { orgId, kind, payload })` beside its
`recordAuditEventIn`, in place of `enqueueWebhookEvent` after the commit. A route of yours that lets a plain member read
`WebhookEndpoint` now answers 403.

**Now deletable.** Hand-written routes that list, register, toggle or delete a team's webhook endpoints, a hand-written
query or card for a team's deliveries, team-page glue that fetches the endpoints itself, and a spec helper that
force-clicks the card's event picker.
