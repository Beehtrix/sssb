# SSSB app guide: Teams and the audit trail

Read this before touching team management, member roles, or anything that shows or records audit events. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- An org slug names one team within a tenant; under a multi tenancy another tenant may hold it too. So every
  org-scoped call to the auth port (`listMembers`, `getMember`, `createInvite`, `updateMemberRole`, `removeMember`,
  `revokeInvite`, `updateOrgName`) names the tenant as its last argument, or as `tenant` in its input (`OrgTenant`,
  `@sssb/kit/ports/auth`): `auth.listMembers(user.orgSlug, { tenantSlug: user.tenantSlug })`, or `{ tenantId }` where
  the code has the id. Named by its slug alone, a slug two tenants hold names no team: no members, no standing,
  nothing to manage. A job's and an inbound-email handler's `ctx.auth` names their own tenant where the handler names none.
- Your operators have a team of their own, the one `staffOrgSlug` in `src/app-config/abilities.ts` names, never a
  customer's: a person with standing who acts in it from their session may manage everything in its tenant, past the
  per-subject rules (all but the few SSSB keeps for a person alone, their own personal tokens and the copy of their
  data), so a customer placed there is an operator and no rule's denial can be seen from it. Its powers stop at its
  tenant: operators in one tenant act in no other. The match is on the slug alone, so a team with that slug in any
  tenant is that tenant's operator team, and no customer's team may take it. Where every tenant is a customer's, which
  tenant your operators sit in (and whether another needs a team of its own) is a product decision: ask its owner.
- Team management is the kit's. Mount its handlers, one line each, from
  `@sssb/kit/server-lib/team-handlers` under `src/app/api/org/`, as the generated app does:
    - `invites/route.ts`: `inviteToTeamPOST` as POST;
    - `invites/[id]/route.ts`: `revokeInviteDELETE` as DELETE;
    - `members/[id]/route.ts`: `changeMemberRolePUT` as PUT and `removeMemberDELETE` as DELETE;
    - `route.ts`: `renameTeamPUT` as PUT.

    The generated app's team page, `src/app/[locale]/(protected)/org/`, shows them through `OrgScreen` and
    `useTeamActions` (`@sssb/kit/components/team-actions`). An invitation's link lands on `src/app/[locale]/accept-invite/page.tsx`,
    which renders `AcceptInvitationPage` (`@sssb/kit/server-lib/accept-invite-page`), and in simulated mode posts to
    `src/app/api/auth/accept-invite/route.ts`, which mounts `acceptInvitePOST` from
    `@sssb/kit/server-lib/simulated-session-handlers` (404 outside simulated mode): an app that invites mounts both. Who may do what is `Membership`'s and `Org`'s rule:
    - a team's managers act;
    - an admin acts on anyone and grants any role but `none`, admin included;
    - staff never acts on an admin and never grants admin;
    - nobody acts on themselves;
    - the auth port refuses to take the team's last admin away (`LastAdminError`, a 409 `last-admin`).

    If a route of your own calls the auth port's `updateMemberRole`, `removeMember` or `revokeInvite`, it keeps the
    handlers' rules itself:
    - it reads the target in the session's active team's `auth.listMembers` (the active member, or the pending
      invitation), which lists a member whose account lost its standing too;
    - it passes the session's tenant (`tenant: { tenantSlug: user.tenantSlug }`) to the call, as to the list;
    - it authorizes `update` or `delete` on `Membership` with the target's `ownerId` and `memberRole` and, for a change,
      the `grantRole`;
    - it answers a refusal as a missing target;
    - it passes the role it read as `expectedRole`, so the change is refused (a 409) if an admin changed it meanwhile;
    - it asks for a recent second factor before it changes or removes a role;
    - once the auth port has removed a member, it revokes their personal API tokens in the team with
      `revokeMemberPersonalTokens` (`@sssb/kit/server-lib/personal-tokens`), as `removeTeamMember` does.

    A team's name lives in its row and in its identity provider's organization, so rename both with `renameTeam`
    (`@sssb/kit/server-lib/team`), never the row alone. Whatever reads a team's name without a session reads the row.

- The session's own routes are the kit's too, one line each, under `src/app/api/auth/`: `org/route.ts` mounts
  `switchTeamPOST` and `signout/route.ts` `signOutPOST` (`@sssb/kit/server-lib/session-handlers`); in simulated mode
  `dev-signin/route.ts` mounts `devSignInPOST` and `accept-invite/route.ts` `acceptInvitePOST`
  (`@sssb/kit/server-lib/simulated-session-handlers`), each 404 outside it. None calls `authorize(...)`: each passes the
  check by the framework's exemption for its path, whose gate the check reads in the kit's body, so mounted where no
  exemption's gate holds it fails. Their client halves are the kit's as well: the sign-in page renders
  `SimulatedSignInPicker` and `SimulatedAccountRefused` (`@sssb/kit/components/auth/simulated-sign-in`) in simulated
  mode, and the security page `SimulatedSecurityScreen` (`@sssb/kit/components/auth/simulated-security-screen`), which
  post to those paths.

- A team's audit trail shown as a list is read on `AuditEvent`: the team's admins and staff, operators through the
  staff org, and nobody else. Its route calls
  `authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))` (`@sssb/kit/server-lib/audit-list`; both
  helpers are async) on its own path before it reads anything; its page sends a person `await canReadAuditList(user)`
  refuses elsewhere, then authorizes the same. Never leave it un-awaited: a promise is always truthy, so
  `if (!canReadAuditList(user)) redirect(…)` never redirects, and the compiler does not say so (`sssb/await-audit-list-check`
  does, in the app; it does not check a workspace package of yours, so await the call there by hand). The rule also
  passes React's `use(canReadAuditList(user))`, and the promise started early in a `const` when every read of the
  `const` awaits it (`await p`, `Promise.all([p, …])`); a read that tests it as a value fails. Under a fixed org source
  `AuditEvent` admits no one: export
  `auditListSubject`, returning a subject of your own that your rules grant to your admins (the fixed-org-source rule in
  the authorization topic), never one of SSSB's, from ONE seam: `src/app-config/audit.ts` (`AuditListSubjectOf`), or the
  server-only `src/app-config/server.ts` (`ServerAuditListSubjectOf`, which may answer with a promise, so it can name
  your admins from your deployment's parameters or your own data). Both is refused when the list is read. The
  conformance suite's `audit-seam` check fails one that admits a stranger: of role `none`, or `restricted` unless the
  org source is `provider`, in an org of nobody's, and of the source's `defaultRole` in your home org. Where your server
  seam cannot load under Vitest (it imports your registry, and so `server-only`), pass the suite the same function over
  your fakes, `conformanceSuite({ appDir, auditListSubject })`, or the check fails, since a seam that does not load and exports `auditListSubject` goes unjudged. Your `AppSubjectType` names no subject of SSSB's, or the kit does not compile. Under a fixed org source
  the list names people only from your `appPeople` reader (passed to `loadAuditPage`) or a `peopleDirectoryRecords`
  rule: with neither, every actor is "Someone" and the actor filter is hidden. The list passes `authorizedByApp`
  itself.
- A row of the list and a row your detail hook is handed (`AuditListItem`, `AuditHookRow`, `@sssb/kit/core/audit-list`)
  always carry `credentialKind`: how the actor proved who they were (`session`, `api-token`, `service-key`,
  `inbound-email`, or a kind of your own), or `null` where the writer recorded none, as every row written before the
  column existed. It is required, never absent: a row you seed or hand-build (a story, a test's rows for
  `expectAuditHooksScoped`) says `credentialKind: null` when it has none, and a hook never has to tell `undefined` from `null`.
- An audit row is shown through `describeAuditEvent` (`@sssb/kit/core/audit`): label each of your audit verbs in your
  catalog's `auditActions` namespace (`auditActions.<verb>`), as plain text, in every locale, nested by its dots as
  next-intl reads a key: `visit.created` is `{ "auditActions": { "visit": { "created": "logged a visit" } } }`, and a
  key holding `"visit.created"` whole never resolves. The conformance suite's `audit-seam` check fails a verb of your
  `AppAuditAction` (declared as a union of string literals) without that label. Name actors from
  `loadAuditActors(deps, user, { ids })` (`@sssb/kit/server-lib/audit-actors`), `ids` being the actors of the rows your
  server read for the team (at most 500), never ids a request sends. It authorizes the member list first, then names current members, former members of the team from the people directory (on the team's own rows only), and last the people of an `appPeople` reader of your own (your own table, by id). Under a fixed org source, which lists no members, pass `authorizedByApp: true` after your own authorization (Authorization): the directory, then your reader. `loadPeopleNames`
  (`@sssb/kit/server-lib/people-names`) names people by id the same way for any other screen. An operator acting on a team from the operator org is recorded only in the operator org, so that team's rows name them only if they are, or were, one of its members. Never look up an erased
  person's pseudonym (`erased:<uuid>`).
- A team's activity page is SSSB's list, not a query of your own (another surface that shows audit rows follows the
  bullet above). A `GET` route of yours parses the cursor (`parseDbKeysetCursor`) and the filters
  (`parseAuditListQuery`, `@sssb/kit/core/audit-list`), answering 400 for either it cannot read, and calls
  `loadAuditPage` (`@sssb/kit/server-lib/audit-list`) with them, the zone the screen sends as `tz`, a translator with
  no namespace over the merged catalog in the reader's locale (`getTranslations({ locale: user.locale })`) and a
  clamped limit, and `offerActors` when the screen asks for the filter's actors on a later page; answer its
  `AuditListQueryError` with a 400. Your page parses the same filters, and the page it shows (`position`: a `cursor`
  and the `back` cursors of the pages before it), from its URL, sending one it cannot read (a cursor
  `parseDbKeysetCursor` refuses included) to the plain path, so the address never claims a filter or a page that is not
  applied. Your `'use client'` glue renders `AuditListScreen` (`@sssb/kit/components/audit-list-screen`), fetches your
  route with the page's `cursor` and `tz` set to `useDisplayTimeZone()`, else the browser's zone, and keeps the page in
  the URL: Previous and Next push `auditListQueryString(query, previousAuditListPosition(position))` (or
  `nextAuditListPosition(position, nextCursor)`), so a reload, Back and a shared link land on the same page, and new
  filters replace the URL with their first page. Search matches verbs by label or name, the shown names of the team's
  200 most recent actors, SSSB's writers and your `subjectSearch`, never a row's `detail`. Group your verbs for the
  filter with `auditVerbGroups` in `src/app-config/audit.ts`, labelling each group `auditGroups.<id>` as plain text in
  every catalog you ship, and list `auditGroups` (and `auditActions`, for your verbs' labels) in `APP_NAMESPACES` in
  `src/app-config/messages.ts`.
- SSSB records sign-ins on the trail, which the list groups as `sign-ins`: `sign-in.succeeded`, a browser session's
  first request in a team, once per session per team, written by the auth port where it resolves the session, for the
  people the people directory records (under a fixed org source, only those your `peopleDirectoryRecords` admits, and
  nobody without one: the personal-data topic); and
  `sign-in.failed`, a personal API token refused against its own stored token (the callers-and-tokens topic). The list
  leaves failed sign-ins out unless the query asks (`failed=1`, `AuditListQuery.failed`, the screen's "Show failed
  sign-ins"), in every group and search, the `sign-ins` group included: a glue that rebuilds its URL with
  `auditListQueryString` keeps it. Never write either verb yourself. An auth adapter of your own names the session an
  `AuthUser` was read from in `session` (`{ id, startedAt? }`, the provider's own id), or its people's sign-ins are not
  recorded; the trail holds a hash of it, and nothing should log it.
- The list never shows the rows of a person's copy of their own data (`PERSONAL_COPY_AUDIT_ACTIONS`,
  `@sssb/kit/core/audit`). Any other surface that reads `audit_events` leaves them out too, and authorizes on
  `await auditListSubjectFor(user)` or a narrower subject, never `Membership` or `Org`, which every member may read.
- The list's detail lines and links are your hooks, which your route passes to `loadAuditPage` (`details`, by verb, for
  your own verbs only, SSSB's keeping their own; `subjectSearch`; and `appPeople` if you keep people of your own), never
  exports of a seam module, which the static demo bundles. A hook is handed rows an erasure did not touch, never their
  actors. It reads your tables only in `context.scope.orgId`, answers only for a subject `context.can('read', …)` admits
  (its `orgId` the row's `org_id`, never the slug), and names a person only through `context.personLabels`, called
  outside `context.withTenant`. Prove it with `expectAuditHooksScoped` (`@sssb/kit/testing`), handing it every hook
  your route passes; its seed must create real records in another team of the tenant, since a foreign row naming a
  record that does not exist passes without proving anything. What a hook should say
  about a change, record on the audit row as an id or a code (`detail`), never a name or an address.
- The audit trail is append-only for the app: `app_user` reads it and adds to it, and nothing of the app's changes or
  deletes a row, nor holds a database role that could. A deployment that keeps it for a period sets
  `params.audit.retentionDays` (30 to 36,500; `SssbApp` passes it as `AUDIT_RETENTION_DAYS`), and the scheduled tick
  deletes what is older itself, from the start of that UTC day, a batch per tenant per tick, through a database
  function only the server's own connection may call. It records an `audit.purged` row in each team it purged (but for its own earlier rows) and logs
  the counts (the `auditPurged` record line, `@sssb/kit/core/log-terms`). Left undefined, the trail is kept forever. An
  erasure's rows and a person's copy's go at the same age as the rest, but not while their request is open or has a
  run due, since SSSB reads them as the request's state; the erasure log, the request rows and the agreement
  acceptances are not audit rows and stay. Under a legal hold, leave the period undefined until it ends. A database
  restore brings purged rows back, and the next ticks purge them again. An app that purged its trail with a role of
  its own drops that role's DELETE once the period is set.
- Under `pnpm dev`, a person who accepts an invitation has the team's agreements recorded then (once any second-factor
  step completes, and never for an account of another tenant, which keeps its own), and in a deployment they meet the
  agreements gate on their first visit instead; the fake signs a person out by deleting the cookie, where the identity
  provider revokes the session. Neither shows in dev what a deployment will.
