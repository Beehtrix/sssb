# SSSB app guide: Authorization

Read this before adding or changing any route handler, page, layout, Server Action, ability rule or authorization exemption. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- Every exported route handler in a `route.ts` anywhere under `src/app`, not only under `src/app/api`, calls
  `authorize(...)` from `@sssb/kit/authz/authorize` on its own path: a mutation (POST, PUT, PATCH, DELETE) and a read
  (GET, HEAD, OPTIONS) alike, as `src/app/api/items/route.ts` does for both (the generated app's; once you have removed
  it, read it in SSSB's repository at your release). The conformance suite's `authz-mutations` check reads each
  handler: a string, a
  comment, a dead branch or a helper in another module does not count. Neither does a call whose denial cannot stop
  the handler: in an `async` helper or a callback whose promise the handler neither awaits nor returns, in a callback
  handed to a function the route file defines, in a callback a timer, a listener, `after()` or a `.catch`/`.finally`
  runs, or in a `try` whose `catch` does not rethrow. `await` the helper that authorizes, and let `withPortErrors`
  answer the 403. Over many items, `await Promise.all(items.map(...))`; `Promise.allSettled` does not count, and
  neither does a `.then(...)` chained after it.
- The check knows SSSB's `authorize` by the file it resolves to, never by how the import is spelled: the file
  `@sssb/kit/authz/authorize` resolves to from the app's directory through its installed `@sssb/kit`. Import it by that
  name. A tsconfig `paths` entry that sends `@sssb/kit/*` (or one module of it) to a file of your own makes every
  handler fail, and so does an app whose own package is named `@sssb/kit`; one that cannot resolve the kit at all fails
  the check with one line that says so. The same holds for SSSB's `auth` and `requirePersonCaller`.
- A route may instead be one line that re-exports a handler SSSB's kit declares,
  `export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'`: the check follows the
  re-export and judges the kit's own handler by these same rules, in the kit's source, with no exemption. Mount each
  under the verb its name ends with (any other method answers 405, but `HEAD`, which a `GET` handler takes). Such a route answers through the kit's
  `withPortErrors` (`@sssb/kit/server-lib/route-respond`), not through your `respond.ts`. Only a re-export is
  followed: a route that calls the handler from a function of its own is judged on that function, which must authorize
  itself and, for a mutation, open with the guard. A re-export of a handler
  from a module of your own is followed the same way and judged there.
- SSSB exempts a few paths from `authorize(...)` because of one call the handler makes there, and the check knows that
  call by the kit's file, never by its name: `profile/route.ts` (`auth.updateProfile`), `analytics/page-view/route.ts`
  (`analytics.capture`), `auth/org/route.ts` (`auth.setActiveOrg`) and `auth/signout/route.ts` (`auth.signOut`), each
  with `auth` or `analytics` imported from `@sssb/kit/adapters/index` itself, not through a module of your own, or by
  re-exporting SSSB's handler for the path, as `auth/org`, `auth/signout`, `auth/accept-invite/route.ts`,
  `cli-login/token/route.ts`, `cli-login/device/route.ts` and `cli-login/device/token/route.ts` usually are. A function of your own under the same name does not count, and the route
  then has to authorize.
- The actor `authorize(...)` is handed is the caller the handler resolved for its own request, or the call does not
  count: `const user = await auth.requireUser()` (or `auth.getCurrentUser()`) in the handler, `abilityActorFromUser`
  over such a user, a service route's `withServiceCaller` `actor`, the `actor` of `requirePersonCaller` (the callers-and-tokens topic),
  a helper imported from another module that is handed nothing of the request (`await currentUser()`; no parameter,
  body, `headers()` or `cookies()`), or a module-level value. Never `auth.pendingSecondFactor()`, whose person has not
  passed a required second factor. Never a parameter of the handler or of another wrapper's
  function, a value read from the request (`(await request.json()).user`), or one captured from an enclosing function.
- The subject's `orgId` is the same token as the org you pass `authorize`: rules compare them as text, so
  `authorize(user, user.orgSlug, 'create', { type: 'Item', orgId: uuid })` (or the reverse) is a 403, but for an
  operator, whom `manageAll` passes whatever the org.
- The org of `authorize(user, orgId, action, subject)` and `abilityActorFromUser(user, orgId)` is the session's
  active org, since the person is judged with the role they hold there: `user.orgSlug`, or the id the kit's lookups
  resolve for it (`orgIdForSlug(db, tenantId, user.orgSlug)` from `@sssb/kit/db/org-lookup`, after
  `tenantIdForSlug(db, user.tenantSlug)` from `@sssb/kit/db/tenant-lookup`; `orgIdentityForSlug` too). Both lookups
  are the kit's, on each request, before `authorize`: they note in the process which row the session's slugs name, and
  the id is checked against that. For a person with standing anything else is refused with a 403 when it runs: another
  org's slug or id, and an id, or a tenant id, read with a query of your own or taken from a lookup cached across
  requests (`unstable_cache`, `'use cache'`). Such an id passes while another request has read the same rows in that
  process, so it can work in development and fail on a fresh server instance: the server's log then says that a row
  was never read (`SSSB authorize: refused an org…`). (A person without standing, role `none`, is in no org for any rule,
  so their org decides nothing.) The check
  fails an org taken from the request (a body, a path segment, the query string, an id looked up for a slug the body
  names). To act in another org a person switches to it, and a person who must be judged in an org their session is
  not in (a token bound to it) is built with `abilityActorFromCredential`, which reads their standing there. A unit
  test that mocks those lookups tells the kit which row the session's org is with `noteSessionOrg` from
  `@sssb/kit/testing/session-org`, passing the ids the mocks answer; never call it outside a test.
- Two checks hold the rule above. The conformance suite's `org-id-sources` check reads each module of `src` and
  `config` (tests, `src/app-config/db/` and `src/demo-static/` aside) and fails three things:
    - a query of the app's own on `organizations` or `tenants`;
    - a cache that outlives a request (`unstable_cache`, `'use cache'`);
    - module state (a top-level `let`, a `Map`, a memoiser's result, an assignment to a `globalThis` property) in a
      module that loads a kit lookup, directly or through the app's own modules (relative, `@/` and
      `@sssb/app-config/` imports).

    A module you know hands `authorize` no such id (a join for another org's name) goes in the suite's `orgIdSources`
    option, by the kind of finding it excuses, with its reason:
    `orgIdSources: { 'src/domain/db/reports.ts': { 'own-query': '...' } }`. The check cannot follow a value (an id from
    another table's row) or read a workspace package, so a route test is the other half.
    `forgetSessionOrgFacts()` (`@sssb/kit/testing/session-org`) forgets every row the kit's lookups noted, as a fresh
    instance starts. Over the simulated database, make each kind of caller's request, forget, and make it again: a route
    that leaned on an earlier request's facts answers 403 the second time. It forgets the kit's facts, not your modules'
    state. After `vi.resetModules()`, import it again to reach the kit's new copy. It models none of Next's caches, and
    it throws where no Vitest test file is running.

- The check proves that a handler can reach `authorize(...)`, not that every path through it does, nor that it
  comes before the mutation. Call it before the mutation and before any `try` (except one whose `catch` always
  rethrows, as in the next rule), on a path every request takes: after `auth.requireUser()` and the lookups that give it the org, never
  inside a condition or a loop.
- Every mutation (POST, PUT, PATCH, DELETE) runs inside `withPortErrors(request, async () => …)` from
  `src/app/api/respond.ts`, which calls SSSB's cross-site guard, `refuseCrossSite(request)` from
  `@sssb/kit/server-lib/cross-site`, before anything else and returns its refusal: 403 to a request a browser marks as
  sent from another site (`Sec-Fetch-Site` other than `same-origin` or `none`), and 415 to a POST, PUT or PATCH that is
  not `application/json`, a body-less one included. The session is a cookie the browser attaches by itself, so without
  the guard a page on a sibling subdomain could send a plain-text POST, with no preflight, that runs as the person. Keep
  the guard's two lines (`const refused = refuseCrossSite(request)`, `if (refused) return refused`) as the first
  statements of your `withPortErrors`, and send `content-type: application/json` on every mutating `fetch`. The
  `authz-mutations` check fails a mutating handler whose first statement (after the simulated-mode 404, if it has one,
  with no `else`) is neither `return withPortErrors(request, …)` on its own request, its other arguments function
  literals or names, with an imported `withPortErrors` that opens with those two lines, nor those two lines themselves,
  an authorization exemption notwithstanding: nothing may run before the guard, a parameter's default included.
  A route whose caller is a machine, which sends no cookie, is spared while it passes its gate: under `webhooks/` a
  signature or shared-secret wrapper (Mailgun posts a form), under `service/` `withServiceCaller`; their wrappers map
  errors without the guard. A Server Action is not asked: Next aborts one whose `Origin` names another host, unless
  `serverActions.allowedOrigins` lists it.
- A person who may not act gets the same answer, status and body, whether or not a thing the request names exists:
  a row by its id in the path, an org by a slug in the body, anything a lookup keyed by request input finds. So no such
  lookup answers before `authorize` when the session alone can decide: authorize on the active org the session
  resolves to first, then look the thing up, scoped to the active org (another org's row is missing too). When the
  decision needs the row itself (a two-sided subject, whose requester and responder orgs only the row knows), the
  lookup comes first, and a missing row and a refusal are the one error:
  `if (!row) throw new NotFoundError()`, then
  `try { authorize(…) } catch (error) { throw error instanceof ForbiddenError ? new NotFoundError() : error }`, both
  errors from `@sssb/kit/ports/errors`, so `withPortErrors` gives both one answer. That `catch` always rethrows, so the
  check still counts the call. The check cannot see the order of a lookup and an `authorize`, so this rule is kept by
  hand; pin it with a route test that sends an existing id and a missing one as a person who may not act, and expects
  identical answers.
- A request that names a person a record will point at (an assignee, a reviewer) is checked after `authorize`, so a
  refused caller learns nothing about who is a member: the person must be a member of the session's team with standing,
  `const standing = await auth.getMember(user.orgSlug, personId, { tenantSlug: user.tenantSlug })`, then
  `if (!standing || !hasStanding(standing.role))` (`@sssb/kit/core/roles`) the request is a 400: `getMember` answers null
  for anyone who is not a member. An id from the body is otherwise
  anyone's, and a notice to them would show them the team's data.
- A Server Action is a POST endpoint: every export of a `'use server'` file, and every function whose body opens
  with `'use server'`, calls `authorize(...)` by the same rules, lives under `src`, and can match no exemption. It
  resolves the user inside the action, `const user = await auth.requireUser()` as its first line, never from a closure
  or an argument: an inline action that closes over the `user` its page resolved replays the person as they were when
  the page rendered (Next encrypts the closure into the page), and an argument is whatever the client sends. The
  app serves routes and pages from `src/app` alone: a root-level `app/` directory, a `pages` directory beside `src` or
  inside it (the Pages Router), a file named `route.<ext>` with an extension the check does not read (`route.mts`), a
  page file below named with `.mts`, `.cts`, `.cjs`, `.mdx` or `.md` (`page.mdx`), or a `next.config` that sets
  `pageExtensions` at all (the check does not read custom extensions) fails it. A private folder
  (`_lib`), which Next does not route, holds no route or page the check reads; a Server Action there is still judged.
- An exemption is an entry in the app's `authz-exemptions.mjs` (`{ files, prefixes }`, keys relative to
  `src/app/api`), with a reason and a `mustMatch` gate; it covers every verb of the routes it names (a `reads-only`
  entry, reads only), each judged on
  its own. A mutating route outside `src/app/api` can match no exemption.
- A route or screen that reads org-scoped data authorizes the read too, as `src/app/api/items/route.ts`'s GET does
  (`authorize(user, orgId, 'read', …)`): the session's org says where a person is placed, not that they may read there.
  The role `none` (a fixed org source gives it to every signed-in user by default: `params.auth`) is placed in the home
  org with no standing in it. The check enforces it for route handlers and pages (the next rule), and does not guess
  which reads are org-scoped: a read handler that names an import (other than those below), a helper, `fetch` or
  `process.env` authorizes. A
  read of the caller's own things authorizes its self-only subject (`Notification`, `NotificationPref`), and a service
  caller its machine actor. A read handler that reads nothing passes without it: it names nothing from outside itself
  but inert globals (`Response`, `Date`, `URL`, `JSON`), a `const` bound to a primitive literal (not an object or
  array), `NextResponse`, `redirect`, `permanentRedirect` and `notFound` from `next/navigation`, and SSSB's `appMode`
  and `isSimulated`, so it works only on its request, as a liveness probe does, or a CORS preflight whose headers are
  written inline (under the `service/` prefix too, where any other read is wrapped by `withServiceCaller`). Any other read that is genuinely not org-scoped (a public one, a preflight whose headers object comes from a module,
  a provider's verification handshake) names an exemption with a `reads-only` gate,
  `{ kind: 'reads-only', names: { corsHeaders: '@/lib/cors' } }`: the read may then name, besides those inert
  values, only the listed imports (by exported name; not a default import), each from the module the entry pins it to,
  so the reason covers exactly what it reads; every name listed must be in use. A pin is the specifier the import
  writes when it is not relative and resolves (`'next/headers'`, `'@sssb/kit/adapters/fake/auth'`, an alias's
  `'@/lib/cors'`), or the path from the app's directory, with its extension, of the file the import resolves to or of
  the one that declares the name under that name (`'src/seed/index.ts'`); a pin that is the path of a file in the app
  is only ever a path. An import of the name from any other module fails the read and the entry. The gate holds for a handler that is a function: one exported as a
  wrapper's result (`export const GET = withPortErrors(…)`) cannot use it. A
  value of the route's own file (a headers object, a helper) cannot be listed, since code of the file can change it:
  put it in a module and list the import. Such an
  entry applies to reads only (a mutation at its path keeps the gate it had), and it is the one kind that may sit
  outside `src/app/api`, under `outsideApi: { files, prefixes }` with keys relative to `src/app`, or name one file
  under SSSB's `webhooks/` prefix (a provider's verification handshake). A key names a dynamic segment literally
  (`[locale]/feed.xml/route.ts`), and a route group's `(name)` or a slot's `@name` is not part of it, as it is not
  part of the URL. A route under an
  intercepting segment (`(.)x`, `(..)x`) fails the check: serve the handler from a route that does not intercept.
- A page is a read too. Every `page`, `layout`, `template`, `default`, `loading`, `not-found`, `global-not-found`,
  `forbidden` and `unauthorized` file under `src/app`, and every metadata route (`sitemap`, `robots`, `manifest`,
  `opengraph-image`, `twitter-image`, `icon`, `apple-icon`), with a route's extensions: its `default` export,
  `generateMetadata`, `generateImageMetadata`, `generateSitemaps` and `generateViewport` are each judged as a read
  handler is, and fail the check the same way. A `'use client'` component file is not judged: it reaches data only
  through routes (a metadata route always is). Besides the inert values above, a page reads nothing when it names only
  the session (`auth.getCurrentUser()`, `auth.requireUser()`, `auth.signInPath()`, `auth.refusal()`,
  `auth.pendingSecondFactor()` and `auth.listMyOrgs()`, never `auth` itself, another member of it, or an `auth` from any other module: `auth.listMembers`
  is a team's member list), its copy and locale (`setRequestLocale`, `getTranslations`, `getMessages` and `getLocale`
  from `next-intl/server`, `hasLocale` and `useTranslations` from `next-intl`, `routing.locales`), React's `use` (a sync
  page's `use(params)`; not `headers()` or `cookies()` from `next/headers`, whose Cookie and Authorization carry the
  session's credential: a page that reads them names them in its entry, `{ headers: 'next/headers' }`),
  `canInActiveOrg`, `isDemoMode`, `sameOriginPath`, `getTenantTheme`, Mantine's `mantineHtmlProps` and a default-imported stylesheet or
  image named by a relative specifier or a tsconfig `paths` alias, with no `?` or `#`, whose file exists and is not
  code beside one of the same name (a bare specifier, a package's asset included, is never one); a component it only
  renders as a JSX tag, declared in a `'use client'` module (a barrel's re-export is followed to it), in an installed
  package (under a `node_modules` at the app or above it, not a workspace link or a pnpm `file:` or `link:`
  dependency, which are your own code) or in SSSB's kit; a component of its own file it only renders, which is read as part of it; a real adapter's component it loads with
  `const { Form } = await import('…')` (alone, or in an awaited `Promise.all`) only to render it; and an imported Server
  Action it only hands on as a JSX attribute's whole value (`<form action={saveItem}>`, never called), declared in a
  `'use server'` module under `src` (a barrel's re-export is followed to it) or opening its own body with
  `'use server'`, written as such (an escaped `'use\x20server'` is no directive). A component it hands the action to may
  call it, even while rendering; that is safe because the check judges the action itself, which must reach `authorize`
  on its own path. Anything else it names
  (the seed, a port, a data helper, a server component of your own, in the app or a workspace package) means it
  authorizes, as `src/app/[locale]/(protected)/dashboard/page.tsx` would before reading the team's data, or, only if
  it reads nothing org-scoped, has a `reads-only` entry under `outsideApi` keyed by its file, as `authz-exemptions.mjs`
  names the sign-in page's, or an `outsideApi.prefixes` entry above it, which covers the pages under it as it covers the
  routes. A route group is dropped from the key, so a group's layout shares its parent's (`[locale]/layout.tsx`). A page
  under an intercepting segment (`(.)x`) can match no entry: it authorizes or reads nothing. `auth` used any other way,
  and a value of the page's own file, are refused outright: no entry can excuse them, so such a page authorizes. For a
  value of the file (a `const LINKS = [...]`), write it inline where the page uses it, or move it into a module and
  list the import in the page's entry; a `const` bound to a primitive literal is already inert.
- A component from an installed package, SSSB's kit or a `'use client'` module is out of the check's sight, as a
  helper in another module is. A server component of your own (in the app, or a workspace package it links or reaches
  by a path or an alias) is named instead, since it may load its own data: load the data in the page,
  authorize there, and hand the component the rows. A person the page's `authorize` refuses gets its `ForbiddenError`
  instead of the page, so a page a person without standing may open checks `canInActiveOrg` first and sends them
  where they have something to see.
- In `appAbilityRules`, grant org-scoped access through the `sameOrg` you are handed, never by a role alone: `sameOrg` is
  false for a person without standing, and a rule that grants because a role is not some other role would grant
  `none` too.
- Under a fixed org source (`params.auth.orgSource` `'fixed'`) everyone has the role `none` or `restricted`, and both
  are restricted (`AuthUser.restricted` and the actor's `restricted`), so `restricted` cannot tell your own admins from
  anyone else. Grant your own people from your own data (a field on the subject, such as its publishers; your own table
  in a route or screen) BEFORE any denial on `restricted`, in `appAbilityRules` and wherever a route or screen reads
  `user.restricted`: a check that denies on `restricted` first locks out everyone, your own admins included. Key that
  grant on `actor.userId`, never an email, which another product on a shared instance may let anyone claim. Every person
  credential reaches your rules (a token, an inbound email from an authenticated sender: the same `userId`), so a grant
  meant for the person at the keyboard also checks `actor.credential?.kind === 'session'`. Your rules see `none` in no
  org (`sameOrg` is false), so a grant that must be scoped to the home org needs `defaultRole: 'restricted'`. Before a
  route or page passes `authorizedByApp: true` to `loadPeopleNames` or `loadAuditActors`, it authorizes on such a
  subject of your own (your own admins, from your own data), never on `Membership`, which under `restricted` admits
  every signed-in person, another product's people included; an `appPeople` reader it passes keeps to the tenant and
  team of the `scope` it is handed.
