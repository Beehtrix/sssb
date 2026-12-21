---
description: Add an outbound webhook event kind registered through the app-config seam
argument-hint: <entity.event, and when it fires>
---

Add an outbound webhook event kind for: $ARGUMENTS

**The app** is the directory the workspace root `package.json` lists in `sssb.apps` (with more than one, the one
the request names, or ask). Paths below are relative to that directory; run `pnpm` scripts from the workspace root.
SSSB's reference app is cited by URL, where `<ref>` is the commit your project's Claude Code settings pin the `sssb`
marketplace to (in SSSB's own repository, read its local showcase app instead).

Outbound webhooks are the framework's: signed delivery, retries and backoff, the endpoint and delivery rows, the
route handlers a team's managers register endpoints and read deliveries through, the cards on the team page, and the
Simulator's Hooks tab. Event kinds are vocabulary you register, and an event reaches only an endpoint a team has
registered, so the steps below end at an event that is delivered, not one that is queued for nobody:

1. **Register** in `src/app-config/webhooks.ts`: add the kind to `appWebhookEventKinds` (`<entity>.<event>`) and
   its payload shape to `AppWebhookEventPayloadMap`. Payloads are the signed envelope's `data`: keep them small,
   stable and id-bearing (consumers dedupe on the delivery id), and never a secret.
2. **Let teams register endpoints**, if the app does not yet. The generated app does: its team page renders
   `WebhookEndpointsCard` and `WebhookDeliveriesCard` (`@sssb/kit/components/webhook-endpoints-card`) for the team's
   managers through `useWebhookEndpoints`, and mounts SSSB's handlers, one line each, from
   `@sssb/kit/server-lib/webhook-endpoint-handlers` (its header lists them): `src/app/api/webhook-endpoints/route.ts`
   (`webhookEndpointsGET`, `createWebhookEndpointPOST`), `src/app/api/webhook-endpoints/[id]/route.ts`
   (`updateWebhookEndpointPATCH`, `deleteWebhookEndpointDELETE`) and `src/app/api/webhook-deliveries/route.ts`
   (`webhookDeliveriesGET`). They authorize on SSSB's `WebhookEndpoint` subject (the team's managers), check the
   target with `checkWebhookTarget`, ask for a recent second factor before registering one where the deployment
   requires one, and audit every change.
   An app whose seam exports `webhookEndpoints = false` turns those back on by removing the export, mounting the
   routes and rendering the cards; `src/app-config/capabilities.test.ts` pins the setting, so change it there too. The
   conformance suite's `webhook-endpoints` check fails an app that registers kinds and offers no endpoints, or offers
   them with no route that registers one. Under a fixed org source (`params.auth`), SSSB's `WebhookEndpoint` rule admits no one (everyone is `none` or `restricted`), so those handlers refuse everybody there: register endpoints through a route of your own that authorizes on a subject of your own and calls `createEndpoint` (`@sssb/kit/db/webhooks`) in the route, which the check counts, or opt the check out with its reason. The card's event picker offers what the glue passes as `eventKindOptions`
   (`WEBHOOK_EVENT_KINDS` from `@sssb/kit/core/webhook-events` is every kind, the framework's `job.status_changed`
   included, which fires only for jobs).
3. **Emit** at the mutation choke point, in the transaction that makes the change:
   `await enqueueWebhookEventIn(db, trx, { orgId, kind, payload })` (`@sssb/kit/db/webhooks`) inside the route's
   `withTenant`, beside its `recordAuditEventIn`, or in the `alongside` of a data function that takes one. The change,
   its audit row and its event then commit together: a failed enqueue rolls the change back, so a client's retry
   cannot make the record twice. Never `enqueueWebhookEvent` after the commit for a change of your own; it opens a
   transaction of its own. The reference app's escalations routes (`escalation.created`, `escalation.decided`) are the
   worked examples: `https://github.com/safeinsights/sssb/tree/<ref>/apps/showcase/src/app/api/escalations`.
   Delivery is at-least-once; the scheduled tick's drain does the network effect (in `pnpm dev`, `pnpm tick` or the
   Simulator's Hooks tab, Deliver due now).
4. **Signature headers** derive from the app's slug (`WEBHOOK_*_HEADER` in `@sssb/kit/core/webhook-signing`): never
   hard-code them; receivers pin these names at integration time.
5. **Test** the whole path: register an endpoint through the route, queue the event in a transaction, drain, and
   verify the caught delivery's signature, as `src/app/api/webhook-endpoints/webhook-endpoints.test.ts` does for
   `job.status_changed` (copy it, with your kind and payload); and the route that emits, that it queues on its own
   transaction. A Playwright spec registers an endpoint through the card with `registerWebhookEndpoint` from
   `@sssb/kit/testing/e2e`, which picks the kinds for it: the picker's input sits under Mantine's pills, so a plain
   click never opens it. If the static demo emits your kind, mirror the emit in `src/demo-static/app.tsx` with
   `world.enqueueWebhook(kind, payload)` and inspect it in the panel's Hooks tab. Finish with `pnpm verify`.
