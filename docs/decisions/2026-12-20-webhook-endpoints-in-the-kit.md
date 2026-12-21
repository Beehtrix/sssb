# Outbound webhooks a generated app can use: the kit's endpoint handlers, a team's deliveries, and the enqueue in the change's transaction

2026-12-20 · `feat/webhooks-usable-in-generated-app` · safeinsights/sssb#1115, safeinsights/sssb#1116

The 2026-12-20 adoption probe built an app whose event kinds no team could subscribe to, gate-green, by following
`/sssb:new-webhook-event` to the letter; and the command's emit, after the commit, could lose an event and invite a
duplicate record. Decided while building both:

1. **The handlers are the kit's, mounted one line each**, as team management's and personal data's are:
   `@sssb/kit/server-lib/webhook-endpoint-handlers` (`webhookEndpointsGET`, `createWebhookEndpointPOST`,
   `updateWebhookEndpointPATCH`, `deleteWebhookEndpointDELETE`, `webhookDeliveriesGET`), at the paths the showcase
   already used (`/api/webhook-endpoints`, `/api/webhook-endpoints/[id]`) plus `/api/webhook-deliveries`. The showcase
   now mounts them too, so its hand-written routes (and their tests) are gone and the kit's tests carry the rules. The
   handlers authorize on the session's active team before reading the body or the endpoint; registering asks for a
   recent second factor where the deployment requires one, then checks the target; every change is audited with the
   session as its credential.
2. **Reading endpoints is the team's managers', not every member's.** The `WebhookEndpoint` read rule was `sameOrg`.
   An endpoint's URL may carry its receiver's credential (a chat tool's incoming-webhook URL is one), and the kit now
   ships the list to every adopter, so read, like create, update and delete, is `canManageOrg && sameOrg`. The
   showcase's card was already shown to managers alone; nothing read the list as a member.
3. **The deliveries are read on `WebhookEndpoint`, not `WebhookDelivery`.** `WebhookDelivery` stays system-managed
   (denied to everyone, named only in the audit trail). A team's deliveries are its endpoints' (a delivery carries no
   team of its own), so the list authorizes `read` on the team's `WebhookEndpoint`, and its query scopes every page to
   the team's endpoints (`endpoint_id IN (…)`, a subquery, since the keyset pager names `id` and `created_at`
   unqualified). No index was added: the table's only other index serves the drain (`webhook_deliveries_due_idx`, on
   `(status, next_attempt_at)`), so each page scans the deliveries row-level security lets it see and sorts them. A tenant with a long history may want one on
   `(endpoint_id, created_at DESC, id DESC)`; that is a migration, left to safeinsights/sssb#1138.
4. **The delivery list is a card of its own** (`WebhookDeliveriesCard`), exported beside the endpoints card with
   `useWebhookEndpoints`, the hook that feeds both through `useKitFetch`. The issue left this open; a separate card
   keeps the endpoints card's props unchanged for the static demo's shell, which renders it over the in-memory world
   and shows deliveries in the Simulator's Hooks tab instead.
5. **The gate is a conformance check, `webhook-endpoints`.** It fails an app that registers kinds of its own and
   exports `webhookEndpoints = false`, and an app that offers endpoints with no route whose POST reaches the kit's
   `createEndpoint`, known by the kit's file through the authorization scan's facts, so both the kit's handler
   re-exported and a route of the app's own that calls the store pass. A plugin test was the alternative; it would
   only check the command's text, not the app.
6. **The starter offers endpoints.** It mounts the handlers, renders both cards for its team's managers, and its seam
   no longer exports `webhookEndpoints = false` (#515's default for the generated app). With kit handlers and a check,
   the cheap path is on; an app that wants none sets the export back and removes the routes, as the seam's comment
   says. The starter's `src/app/api/webhook-endpoints/webhook-endpoints.test.ts` is the worked example the command
   now cites: register through the route, queue in a transaction, drain, verify the signature.
7. **`enqueueWebhookEventIn(db, trx, input, now?)`** queues on the caller's transaction, in the tenant the transaction
   is scoped to (`family.scopedTenant()`, as `recordAuditEventIn` does), and refuses an input with a `tenantId`.
   `enqueueWebhookEvent` is now its wrapper, and both default `now` to the database port's world clock where it has one.
   The showcase's escalation routes queue in their `alongside`.
8. **The framework's own emitter stays after the commit** (#1116's open question). `recordJobStatus` queues
   `job.status_changed` after the status commits, on purpose: a job's status must stand whether or not its event could
   be queued, or a runner that saw `running` throw would never run the handler. A lost event there is logged.
9. **The event picker still offers every kind** (`WEBHOOK_EVENT_KINDS`, the framework's `job.status_changed`
   included). Offering only the kinds an app can emit would have `@sssb/kit/core/webhook-events` read the jobs seam,
   which imports job handlers, into every client bundle that imports the event kinds. Left as a follow-up issue,
   with the Simulator's delivery test-id prefix the probe also named: safeinsights/sssb#1137.
10. **Under a fixed org source the check is met by an opt-out.** There every person is `none` or `restricted`, so the
    `WebhookEndpoint` rule admits no one, and `appAbilityRules` never sees a kit subject: an app there that registers
    event kinds registers its endpoints its own way (a route of its own authorizing on a subject of its own, which the
    check counts when it calls `createEndpoint`), or opts the check out with its reason, as its message says.
