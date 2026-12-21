---
'@sssb/kit': minor
---

### Reading a team's webhook endpoints is its managers' alone

**Kind.** seam

**Action.** required

**What changed.** SSSB's `WebhookEndpoint` rule now admits only a team's managers (admin, staff) to `read`, as it already
did to create, update and delete: an endpoint's URL may carry its receiver's credential. The rule covers the endpoints'
deliveries, which SSSB's handlers read on it.

**To adopt.** For a plain member, a route of yours that authorizes `read` on `WebhookEndpoint` now answers 403, a page
that authorizes it throws `ForbiddenError`, and `canInActiveOrg(user, 'read', 'WebhookEndpoint')` answers false: show
those screens to the team's managers only.
