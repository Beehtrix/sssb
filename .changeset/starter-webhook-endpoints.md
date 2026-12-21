---
'@sssb/create': patch
---

### The generated app offers its teams outbound webhook endpoints

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app mounts SSSB's webhook endpoint handlers (`src/app/api/webhook-endpoints/route.ts`,
`src/app/api/webhook-endpoints/[id]/route.ts`, `src/app/api/webhook-deliveries/route.ts`), renders the endpoints and
deliveries cards on the team page for its managers, no longer exports `webhookEndpoints = false` from
`src/app-config/webhooks.ts`, and carries `src/app/api/webhook-endpoints/webhook-endpoints.test.ts`, which registers an
endpoint through the route, queues an event in a transaction, drains it and verifies its signature.
`/sssb:new-webhook-event` now walks a new kind through to a delivered event.

**To adopt.** To offer endpoints, take the three route files, the team glue's `useWebhookEndpoints` lines
(`apps/starter/src/app/[locale]/(protected)/org/team-glue.tsx` at this release), the test, and the seam change; update
`src/app-config/capabilities.test.ts`, which pins the setting. To offer none, keep `webhookEndpoints = false` and register
no event kinds of your own. The kit's entry "Outbound webhook endpoints a team can register" is the required half: its
new check decides which of the two your app must do.
