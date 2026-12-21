---
'@sssb/kit': patch
'@sssb/tools': patch
'@sssb/create': patch
---

### Fixes to the static demo's tours, token revocation and the secret-scan report

**Kind.** none

**Action.** none

**What changed.** After a reload that ended a tour, the static demo's welcome page replaces the tour's address in the
browser's history, so Back no longer returns to the page the tour had reached. A tour's end is told to `onTourEnd`
even when the engine unmounts in the same commit that ends it. `revokePersonalTokensIn` takes the same per-person lock
as a mint however the transaction's tenant scope spells the tenant's uuid. `sssb doctor` reports an empty
`PUSH_BRANCHES` whatever the workflow's push trigger, and prints job ids without their control characters. The
generated app's webhook endpoints test (`src/app/api/webhook-endpoints/webhook-endpoints.test.ts`) now proves that a
plain member of the team is refused the endpoints, a registration and the deliveries.
