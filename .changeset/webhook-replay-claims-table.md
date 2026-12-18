---
'@sssb/kit': minor
---

### Inbound webhooks refuse a replay across every server instance

**Kind.** migration

**Action.** required

**What changed.** Framework migration `0035_webhook_replay_claims` adds `webhook_replay_claims`, where the inbound
webhook verifiers claim each signed request they accept until its signature stops being fresh. In real mode
`withStandardWebhookSignature` and the new `verifyAndClaimMailgunWebhook` claim there by default, so a captured request
sent to several Lambda environments at once runs its handler once. Before, each environment kept its claims in its own
memory. The table is not tenant-scoped and `app_user` holds nothing on it: the server writes it as the database owner
before any tenant is known. It stores a SHA-256 of each claim key, never the request's id or token, and deletes lapsed
claims as it goes. Simulated mode keeps its claims in the process, as before.

**To adopt.** Run the migrator with the release, before the new server takes traffic. A server whose database lacks
the table cannot claim, so it answers each inbound webhook with a 5xx until the migration has run, and the sender
retries.

**Now deletable.** A `replayStore` of your own, over a table of your own, passed to `withStandardWebhookSignature` only
to make its guard hold across instances.
