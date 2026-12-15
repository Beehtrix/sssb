---
'@sssb/kit': minor
'@sssb/create': minor
---

### `authorize` judges a signed-in person only in their session's active org

**Kind.** seam

**Action.** required

**What changed.** `authorize(user, orgId, action, subject)` and `abilityActorFromUser(user, orgId)` judge the person
with the role they hold in their session's active org, and now refuse, with a 403 (`ForbiddenError`), for a person
with standing (any role but `none`), an `orgId` that is not that org: another org's slug or id, an id the request
names, and an id the kit's lookups did not resolve, such as one an app read with a query of its own. The kit's lookups
note in the process which rows the session's tenant and org slugs name, and the id is checked against that, so an id
read another way passes while another request has read the same rows in that process and fails on a fresh server
instance: the server's log then says that a row was never read (`SSSB authorize: refused an org…`), once per tenant or id. Before, they judged the person with that role in whatever org they
were handed, so a route that took the org from the request let a team's admin act as an admin of any team they named
(safeinsights/sssb#377). The conformance suite's `authz-mutations` check now also fails a call whose org comes from
the request (a body, a path segment, the query string, an id looked up for a slug the body names), as it fails such an
actor. A new subpath, `@sssb/kit/testing/session-org`, gives route tests that mock the lookups what the lookups would
have noted. The `/sssb:new-slice` command says so.

**To adopt.** Pass the session's own org: `user.orgSlug`, or the id the kit resolves for it, with both of the kit's
lookups on the same request:

```ts
const tenantId = await tenantIdForSlug(db, user.tenantSlug) // @sssb/kit/db/tenant-lookup
if (!tenantId) return Response.json({ error: 'unknown tenant' }, { status: 404 })
const orgId = await orgIdForSlug(db, tenantId, user.orgSlug) // @sssb/kit/db/org-lookup
if (!orgId) return Response.json({ error: 'unknown org' }, { status: 404 })
authorize(user, orgId, 'update', { type: 'Item', orgId })
```

(`orgIdentityForSlug` and the kit's handlers' scopes count too). A route that resolves the org id, or the tenant id,
with a query of its own, from its own configuration, or through a lookup cached across requests (`unstable_cache`,
`'use cache'`) switches to the kit's lookups, called on each request: search for these rather than wait for a 403,
which may come only on a fresh server instance. A test that calls `authorize(user, 'org-a', …)` with a made-up org gives the user that org as
`orgSlug` (`{ ...user, orgSlug: 'org-a' }`). A route test that mocks `@sssb/kit/db/org-lookup` and
`@sssb/kit/db/tenant-lookup` reads no row, so the route answers 403 until the test says which row the session's org is,
with the ids its mocks answer:

```ts
import { noteSessionOrg } from '@sssb/kit/testing/session-org' // new
noteSessionOrg({ tenantSlug: 'northwind', tenantId: 'tenant-northwind', orgSlug: 'frontline', orgId: 'org-frontline' })
```

A person who must be judged in an org their session is not acting in (a token bound to that org) is built with `abilityActorFromCredential`, which reads their standing there through the auth
port. Then run the conformance suite: a failure that names "its org" is a call to fix the same way.

**Now deletable.** A check in a route that the org it is about to authorize in is the session's own (comparing a
looked-up org's slug with `user.orgSlug` before `authorize`).
