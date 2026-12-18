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
   handler, a read as much as a write, is `return withPortErrors(request, async () => { … })` (from
   `src/app/api/respond.ts`, which runs SSSB's cross-site guard first and answers a refusal with a 403 rather than a
   500), and inside it calls `authorize(...)` from `@sssb/kit/authz/authorize` on a path every request takes (never
   inside a condition, a loop or a `try` that swallows its refusal), before it reads or changes the record:
    - the actor is `const user = await auth.requireUser()`, never a parameter or the body;
    - the org is the session's: `user.orgSlug`, or the id `orgIdForSlug` (`@sssb/kit/db/org-lookup`) gives for it after
      `tenantIdForSlug` (`@sssb/kit/db/tenant-lookup`), never one the request names;
    - the body is `readJsonObject(request)` and an `[id]` is `requireUuidParam(...)`, both from
      `@sssb/kit/server-lib/route-respond`; the browser sends a JSON content type;
    - a person who may not act gets the same answer whether or not the record exists. Where the rule needs only the
      org, authorize on the session's org, then look the record up scoped to it (a missing one is `NotFoundError`).
      Where it needs the row (its owner, or a second org), look the row up first, scoped to the session's org, then
      `if (!row) throw new NotFoundError()` and
      `try { authorize(…the row…) } catch (error) { throw error instanceof ForbiddenError ? new NotFoundError() : error }`
      (both errors from `@sssb/kit/ports/errors`), so a refusal and a missing row are one answer;
    - queries run in `src/domain/db/<name>.ts`, inside `db.withTenant()`; a list that can grow pages through
      `@sssb/kit/db/keyset` (the `data` topic: an unreadable cursor is a 400, the limit clamped, the order fixed);
    - a change writes its audit row in the same transaction (`recordAuditEventIn`, `@sssb/kit/db/audit`). A new verb is
      a member of `AppAuditAction` (`src/app-config/audit.ts`) with a label `auditActions.<verb>` in every catalog (a
      dotted verb nests), and `auditActions` is in `APP_NAMESPACES` (the `teams-and-audit` topic);
    - an action that outlives the session (a token, a role, an invitation, a webhook endpoint) asks for a recent second
      factor after `authorize`, as the guide's `second-factor` topic says;
    - a read that is genuinely public (no org data) instead names an exemption, with its reason and a `reads-only` gate,
      in the app's `authz-exemptions.mjs`.
3. **The page**, if any: `src/app/[locale]/(protected)/<name>/page.tsx`, a thin wrapper that sends a person
   `canInActiveOrg` refuses elsewhere, authorizes before it reads anything (a page is a read), renders a
   router-agnostic screen from `src/components/`, and hands it the data. A link to it goes in the frame's nav. Copy
   goes in every locale's catalog (`messages/<locale>.json`) under the app's namespace, listed in `APP_NAMESPACES`
   (`src/app-config/messages.ts`). A page of the signed-in frame gets its twin in the static demo through `DemoShell`'s
   `appRoute` (`src/demo-static/app.tsx`; read the route with `matchHashRoute`, `@sssb/kit/demo-static/hash-route`).
4. **Tests**: a route test beside the route that sends, as a person who may not act, an existing id and a missing one,
   and expects identical answers; the conformance suite's `authz-mutations` check reads every handler and page. An e2e
   spec in `tests/e2e/` signs in through `tests/people.ts` and opens the user menu with `openUserMenu` or
   `clickUserMenuItem` (`tests/page-frame.ts`).
5. Finish with `pnpm verify`.
