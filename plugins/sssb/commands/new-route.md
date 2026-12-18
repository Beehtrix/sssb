---
description: Add a route or a page on an entity the app already has, authorized the way the conformance suite reads it
argument-hint: <the route or page, and who may use it>
---

Add a route or page for: $ARGUMENTS

**The app** is the directory the workspace root `package.json` lists in `sssb.apps` (with more than one, the one the
request names, or ask). Paths below are relative to that directory; run `pnpm` scripts from the workspace root. Before
you start, read the app guide's `authorization` topic in full (the core's table names its file), and its `data` topic
if the route reads or writes a table. The generated app's `src/app/api/items/route.ts` is the worked example of a list
and a create (after `pnpm exec sssb remove-items`, read it at
`https://github.com/safeinsights/sssb/blob/<ref>/apps/starter/src/app/api/items/route.ts`, where `<ref>` is the commit
your project's Claude Code settings pin the `sssb` marketplace to). A new entity, with its table, is `/sssb:new-entity` first.

1. **Who may do it** is a rule on the entity's subject in `src/app-config/abilities.ts`, granted through the `sameOrg`
   you are handed, never by a role alone. A new action or a new kind of person is a rule and a case in its test (create
   `src/app-config/abilities.test.ts` if the app has none); everything is denied unless a rule allows it.
2. **The route**, `src/app/api/<name>/route.ts` (and `src/app/api/<name>/[id]/route.ts` for one record). Every exported
   handler, a read as much as a write, calls `authorize(...)` from `@sssb/kit/authz/authorize` on its own path, before
   it reads or changes anything, on a path every request takes:
    - the actor is `const user = await auth.requireUser()` in the handler, never a parameter or the body;
    - the org is the session's: `user.orgSlug`, or the id `orgIdForSlug` (`@sssb/kit/db/org-lookup`) gives for it after
      `tenantIdForSlug` (`@sssb/kit/db/tenant-lookup`), never one the request names;
    - a mutation is `return withPortErrors(request, async () => …)` from `src/app/api/respond.ts`, which runs SSSB's
      cross-site guard first, and reads its body with `readJsonObject` and its `[id]` with `requireUuidParam` from the
      same module; the browser sends a JSON content type;
    - a person who may not act gets the same answer whether or not the record exists: authorize on the session's org,
      then look the record up scoped to it (a missing one is `NotFoundError`);
    - queries run in `src/domain/db/<name>.ts`, inside `db.withTenant()`; a list that can grow pages through
      `@sssb/kit/db/keyset`; a change writes its audit row in the same transaction (`recordAuditEventIn`);
    - an action that outlives the session (a token, a role, an invitation, a webhook endpoint) asks for a recent second
      factor after `authorize`, as the guide's `second-factor` topic says.
3. **The page**, if any: `src/app/[locale]/(protected)/<name>/page.tsx`, a thin wrapper that authorizes before it reads
   anything (a page is a read), renders a router-agnostic screen from `src/components/`, and hands it the data. Copy
   goes in `messages/en.json` and `messages/es.json` under the app's namespace, listed in `APP_NAMESPACES`
   (`src/app-config/messages.ts`). A page of the signed-in frame gets its twin in the static demo through `DemoShell`'s
   `appRoute` (`src/demo-static/app.tsx`).
4. **Tests**: a route test beside the route that sends, as a person who may not act, an existing id and a missing one,
   and expects identical answers; the conformance suite's `authz-mutations` check reads every handler and page. An e2e
   spec in `tests/e2e/` signs in through `tests/people.ts` and opens the user menu with `openUserMenu` or
   `clickUserMenuItem` (`tests/page-frame.ts`).
5. Finish with `pnpm verify`.
