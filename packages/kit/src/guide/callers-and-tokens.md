# SSSB app guide: Callers, tokens and inbound mail

Read this before accepting a personal API token, a service key, a machine upload or inbound email, or granting anything by email address. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- SSSB ships personal API tokens: a person mints one from their profile, through their session, and a command-line
  tool, a script or an agent sends it in `x-sssb-token`, acting as that person in the team they were acting in when
  they minted it. Mount the kit's handlers, one line each, from `@sssb/kit/server-lib/personal-token-handlers`, under
  `src/app/api/`: `personal-tokens/route.ts` re-exports `personalTokensGET` as GET and `mintPersonalTokenPOST` as POST,
  and `personal-tokens/[id]/route.ts` `revokePersonalTokenDELETE` as DELETE; render `PersonalTokensSection`
  (`@sssb/kit/components/personal-tokens/personal-tokens-section`) on the profile, its mint call made through the
  step-up hook (the second-factor topic), since minting asks for a recent second factor where the deployment requires
  one. A route that takes a token resolves its caller with `requirePersonCaller(request, personalTokens)` (below),
  `personalTokens` imported from `@sssb/kit/server-lib/personal-tokens`. SSSB stores only a hash, erases a person's
  tokens with them, and lists them (never the hash) in their copy of their data. A token is refused once its person is
  no longer a member of its team; SSSB revokes it then when the team's member list confirms they left (never under a
  fixed org source, whose teams list no one), and at once when a manager removes them through the kit's team handler.
  A token minted before its person's current membership of its team began (removed and added again since, at the
  identity provider directly) is refused and revoked, where the identity provider says when it began (Clerk does). A token never mints, lists or revokes tokens (only a session
  does), never wields `manageAll`, and reaches a session-only subject only where your `nonSessionAdministration` names
  `api-token`. After a database restore, the scheduled tick revokes every live token of a tenant where a revocation made
  since the backup had been counted, and each person mints again: SSSB keeps a counter of revocations beside the erasure log, in
  storage, which a restore does not touch. With storage `none` nothing is kept, and a restore brings revoked tokens
  back. A database that loses a tenant's counter row while the bucket keeps the counter (rebuilt or recreated beside
  the bucket it used, or migration 0044 rolled back and run again) reads as restored too, and the next tick revokes
  every token then live in each tenant where a revocation had been counted: when you reset a database on purpose and
  keep its bucket, delete `personal-data-log/personal-tokens/` from the bucket with it.
- A person holds at most 25 live tokens in a team, SSSB's own cap, and mints at most 50 there a day. A deployment may
  lower the first in `params.auth.personalTokens` (`{ maxLivePerPerson, onCap }`, kept in `config/personal-tokens.ts`
  and exported from the identity seam as `personalTokens`, which the conformance suite's `personal-tokens` check holds
  equal and `SssbApp` checks at synth), never raise it. Every mint applies it in its own transaction, the profile's and
  both command-line logins' alike, so a route of yours needs nothing for it. `onCap: 'refuse'` (the default) answers a
  mint at the cap 409 `too-many`; `'revoke-least-recently-used'` makes the token and revokes the person's live tokens in
  the team past the cap, the least recently used first (by its last use, or when it was made for one never used), each
  shown in their list as revoked to make room and audited as `personal-token.revoked` with reason `cap`; a cap lowered
  below what someone holds leaves them exactly the cap at their next mint. The day's 50 still refuse under either.
  Mints of one person in one team take turns, so two at the same instant never pass the cap. Under `'refuse'`, a
  command-line or device login a person approves at the cap is refused at its trade or poll, its code spent: they
  revoke a token and approve again.
- To revoke a person's tokens as part of a change of your own (taking away a role of your app's that their tokens rely
  on), call `revokePersonalTokensIn(db, trx, { personId, code, by })` from `@sssb/kit/server-lib/personal-tokens` on the
  `trx` of the `withTenant` that makes the change, after the route authorizes it, as `recordAuditEventIn` records on
  it: the revocations and their audit rows commit with your change, or roll back with it. It revokes every live token of
  the person in the transaction's tenant, or one team's with `orgId`, and answers how many; outside a tenant's
  transaction it throws. Nothing made for the person before your change outlives it: it waits for a mint of theirs
  already under way and revokes its token, and cancels their command-line and device logins approved and not yet
  traded in its scope (a command-line trade then answers `invalid-grant`, a device poll `invalid_grant`). A mint or an
  approval of theirs that starts while your transaction is open waits for it to end, with nothing to bound the wait,
  so call it last and never mint for the person in the same transaction; one that comes after it is a new token the
  person asked for, with your change in place. It cannot reach what you decided yourself: a mint you let through on
  your role, already past that check, still mints after the change, and a login you approve yourself is yours to
  cancel in the same transaction, so a route a token may call still checks your role when the token is used. A transaction that has locked the team's or the
  tenant's row first (`FOR UPDATE`, or deleting it) can deadlock with such a mint, and Postgres then aborts one of the
  two. Each is revoked with reason
  `app`, which the person's list shows as revoked by the app, and audited under `by` (`{ actorUserId, credential }`,
  the person acting, or a system actor of yours) with your `code`, a lower-case slug of up to 32 characters
  (`role-removed`): a code, never a name. Never write `personal_tokens` yourself: it is SSSB's store, and its shape
  is not part of SSSB's surface.
- SSSB ships a command-line login a CLI on the person's own machine runs (OAuth's for a native app, with PKCE): the
  CLI listens on `127.0.0.1` or `[::1]`, opens your approval page with its loopback `redirect_uri` (path `/callback`), an `S256`
  `code_challenge`, a `state` and a `label`, the person approves from their session, and the CLI trades the one-time
  code it is sent back, with its verifier, for a personal API token. Mount the kit's handlers, one line each, from
  `@sssb/kit/server-lib/cli-login-handlers`, under `src/app/api/`: `cli-login/approve/route.ts` re-exports
  `approveCliLoginPOST` as POST and `cli-login/token/route.ts` `cliLoginTokenPOST` as POST (the trade, which acts as
  nobody and passes the authorization check only by SSSB's exemption for that path, so mount it there). Render
  `CliLoginApproval` (`@sssb/kit/components/cli-login/cli-login-approval`) from a page at `cli-login/` under your locale
  segment, handing it the page's query and an approve call made through the step-up hook (approving asks for a recent
  second factor where the deployment requires one). Keep that page outside a layout that sends a signed-out visitor to
  sign in without the page's query: the page sends them itself, with its whole address (path and query) as `returnTo`
  for `auth.signInPath`, and send `frame-ancestors 'self'` (or `'none'`) for it, so no other origin frames its Approve
  button. A code lives five minutes, is used once (a trade whose verifier or redirect does not match
  spends it, and a person no longer in the team gets nothing for theirs), and is erased with its person; the scheduled tick deletes an untraded one fifteen minutes after it expires. The token's audit row says `via: 'cli-login'`. Your CLI copies SSSB's
  reference client (SSSB's recipe `cli-login`).
- For a CLI on a machine the person's browser cannot reach (over SSH, an agent in a sandbox), SSSB ships a device login
  (OAuth's device authorization grant): the CLI asks for a device code and a short user code, shows the person the
  page's address and the code, and polls; the person opens the page anywhere, types the code, and approves from their
  session. Mount the kit's four handlers, one line each, from `@sssb/kit/server-lib/device-login-handlers`, under
  `src/app/api/`: `cli-login/device/route.ts` re-exports `startDeviceLoginPOST` and `cli-login/device/token/route.ts`
  `deviceLoginTokenPOST` (the CLI's two, which act as nobody and pass the authorization check only by SSSB's exemptions
  for those paths, so mount them there), `cli-login/device/lookup/route.ts` `deviceLoginLookupPOST` and
  `cli-login/device/decide/route.ts` `deviceLoginDecidePOST`, each as POST. Render `DeviceApproval` (`@sssb/kit/components/cli-login/device-approval`) from a
  page at `device/` under your locale segment, with the session's team and lookup and decide calls (the decision made
  through the step-up hook), outside a layout that drops the page's address on sign-in, and framed by no other origin.
  The page must never read a code from its address: the person types it, so a link someone sends cannot pre-fill it.
  A request names its tenant (the CLI sends its slug) unless the deployment has one; it lives ten minutes, and the scheduled tick deletes it fifteen minutes later, collected or not; a request's polls are
  held by its interval (`slow_down`), requests asked for are capped per network, and the page's lookups and decisions
  per person. The token's audit row says
  `via: 'device-login'`. SSSB's reference client has a device mode (SSSB's recipe `cli-login`).
- A login your app approves itself issues its token with
  `issuePersonalToken({ tenantId, orgId, userId, label, expiresAt, secondFactor })` from
  `@sssb/kit/server-lib/personal-tokens`, `secondFactor` being `sessionPassedOwnSecondFactor(user)`
  (`@sssb/kit/core/second-factor`) read in the approval and kept with it until the token is issued: a token issued
  without it is revoked once the deployment requires a second factor of its person. The
  approval is a request from the person's own session that calls
  `authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })` and the step-up
  (`if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })`), with the
  session's tenant and active org from the kit's lookups. Issue the token there, or in the route that trades the code
  the approval recorded (below), with the person, tenant and team that approval recorded, never ones the trade's
  request names. The function authorizes nothing and checks no caller: whatever calls it has decided that the person
  at the keyboard owns the token.
- A route a person may call with a token of your own in a header (a command-line tool's personal API token) as well as
  with the session resolves the caller with `requirePersonCaller(request, verifier)` from
  `@sssb/kit/server-lib/person-caller`, inside `withPortErrors`, and authorizes its `actor`:
  `const { actor, tenantId, org } = await requirePersonCaller(request, cliTokens)`, then
  `authorize(actor, action, subject)`. The verifier (`PersonCredentialVerifier`, `{ header, verify }`) lives in a
  module of its own and is imported by name (or as a namespace import's member, never a property of an imported
  object); one written in the route fails the check. Its `header` is `x-` and
  lowercase letters, digits and hyphens, never `Authorization`, which the distribution replaces; `verify(token)` returns
  the person, tenant, org and credential (`kind` one of your `AppPersonCredentialKind`s, never SSSB's `api-token`, `id`
  the token row's), and optionally `issuedAt`, when the token was issued, or null. A token issued before its person's
  current membership of the org began is refused. Its optional `standingLost(credential)` is told when a token verified
  but its person is no longer a member of its org, or it was issued before their membership began, before the 401, so a
  store can revoke it.
  With the header present the token decides: one that does not verify, or a person no longer a member, is a 401, never
  the session. Without it, the session is read. A person whose account names another tenant now has no standing in
  this one's orgs, so their tokens there are refused. The cross-site guard still runs first, so a token caller sends a JSON
  body on a POST, PUT or PATCH. Never resolve a token in a helper of your own: one that reads the header through
  `headers()` inside itself passes the check unseen, which is the shape this rule replaces. A login trade (a route that
  turns a one-time code a signed-in person approved into a token) acts as nobody. A command-line login's is the kit's
  `cliLoginTokenPOST`, mounted at `cli-login/token/route.ts` (above), which SSSB's own exemption covers: an entry of
  yours for that path, or a prefix over it, overlaps SSSB's and fails the check, and a route of your own there is
  judged by SSSB's entry, not yours, so mount the kit's handler there and nothing else. A trade for a login of your own
  (a device login) lives at another path, named in `authz-exemptions.mjs` with a `calls` gate on the function that
  redeems its code.
- SSSB's own verifier, `personalTokens`, records a token it refuses against its stored token (revoked, expired, or its
  owner no longer a member of its team) on that team's audit trail as `sign-in.failed`, as the owner, at most once per
  token, about 20 per person per team and about 500 per team in 15 minutes, never for a token stopped over 7 days ago
  or revoked when its owner left the team, and holds the 401 at most a second for it; the answer is the same 401 whether a row was written or not. The tenant, team and person are the stored token's, never the request's. A token that matches none is a line
  in the server's log. A verifier of your own records nothing of the kind.
- A `service/` route, one a machine calls with a service key, is a call to SSSB's
  `withServiceCaller` (`@sssb/kit/server-lib/service-caller`):
  `export const POST = withServiceCaller(async ({ actor, identity }) => { authorize(actor, …); … }, options)`. It
  verifies the caller (every failure the same 401), hands the handler the verified `identity` and the machine `actor`
  built from it, which the handler authorizes, and answers a refused state-machine hop (409) and the port errors as
  HTTP. The conformance suite's `authz-mutations` check knows it by the file it resolves to, as it knows `authorize`: a
  wrapper of your own under the same name is not the gate a `service/` route needs, and its `actor` is no caller. Its
  `actor` is the caller only in a function nothing else can call: write it in place, or name a function that is not
  exported and that the file names only in `withServiceCaller(…)` calls.
- A service key's token must name the app in `aud`. Only a counterparty that cannot be changed is let off: an operator
  sets `no_audience_reason` on that one row of `service_keys`, saying who and why, and its tokens may then leave `aud`
  out, for at most five minutes each, on a route that admits them. A route admits them by passing
  `{ allowNoAudience: true }` as `verifyServiceCaller`'s options (`@sssb/kit/service-auth/verify`), which
  `withServiceCaller` takes as its second argument and hands on: `withServiceCaller(handler, options)`.
  Every other route refuses such a token with the same 401 as any other failure, so a named key reaches only the routes
  that pass the option: pass it on the routes that counterparty calls, and on no other. Never set the reason for a
  caller you can change, nor on a key the counterparty also signs with for another service: whoever it sends such a
  token to can use it here. The identity then has `noAudience: true`.
- A token may be at most 15 minutes old, or 5 with no audience. A route that wants its callers' tokens younger passes
  `maxTokenAge`, in seconds, in the same options: the smaller limit applies, so a value above SSSB's changes nothing, and
  one that is not a finite number above zero throws on every request.
- A machine's payload over 1 MB, the most a request body may hold behind `SssbApp`, goes straight to the store:
  `mintMachineUpload` and `confirmMachineUpload` (`@sssb/kit/server-lib/machine-upload`), each called by a `service/`
  route of yours after it authorizes. Pass the owner from the verified `identity`, never from the request, and keep the
  name, the content type and the ceiling constants of the route's. Use only the key confirm returns: the upload's own
  key can still be written to. Mint with the id of the row the payload belongs to
  (`uploadId`), or record the id you are given in a row of your own when you mint: nothing expires a confirmed object, and
  without its id you can neither delete it nor find it in the `erase` hook. That row then has one upload, apart from
  confirms at the same instant, which can each keep an object; use the key your own route recorded. Delete each upload
  with `deleteMachineUpload` when you are done with it, and in the `erase` hook where it holds personal data;
  `storage.list(machineUploadsPrefix(spec, owner))` finds one that nothing names. Confirm copies
  the object within its own request, so keep the ceiling to what the store copies well inside 30 seconds.
- An inbound-email handler (`src/app-config/inbound-email.ts`) matches a person only by `ctx.fromEmail`, which is null
  unless the message's `From` header names one plain address and the mail provider verified a DKIM signature made by
  that address's domain itself (`ctx.senderAuthenticated`). File anything else `unmatched`, or attribute it to a system
  actor of your own, never to a person found by `ctx.claimedFrom`, which anyone can write. A handler's static-demo half
  (`DemoInboundHandler`, `@sssb/kit/demo-static/contracts`) gets the same three fields by the same rule, so it matches by
  `fromEmail` too; the Simulator's compose can send mail whose sender is not authenticated. A provider's webhook
  signature proves only that the provider posted the message. A route that feeds intake passes the `From` header as
  `from` and the provider's verdict as `senderVerdict` (for Mailgun, `mailgunSenderVerdict(form)` from
  `@sssb/kit/service-auth/mailgun`), never the envelope sender, which no signature covers. It passes the message's
  `Message-Id` as `messageId` (for Mailgun, `mailgunMessageId(form)`), so a provider's redelivery is answered from the
  first delivery's row and runs no handler; without one, every delivery runs the handler again. A handler runs at most
  once per message, so `ctx.emailId` is the key for any side effect it must not repeat. Answer
  `InboundRunInFlightError` (`@sssb/kit/inbound-email/intake`), a delivery that arrived while another runs the
  handler, with a 503, so the provider comes back later. A handler whose run was never recorded is filed `failed`, with
  a line in the server's log to alert on (`SssbApp` does; otherwise build the alarm from `@sssb/kit/core/log-terms`,
  `inboundOutcomeLost`), and a person decides whether its work happened. Keep a handler's run inside `INBOUND_RUN_IN_FLIGHT_MS` (two minutes, or the server's limit plus 90 seconds when that is longer):
  past it, a redelivery takes the run for lost.
- An inbound address names the team's tenant, `<tenant-slug>.<org-slug>+<handler>@<domain>`: build the addresses you
  hand out with `formatInboundRecipient({ tenantSlug, orgSlug, handler, domain })` (`@sssb/kit/core/inbound-email`),
  `tenantSlug` the team's (`user.tenantSlug`). Intake looks the team up in that tenant alone. The single-tenant shape,
  `<org-slug>+<handler>@`, names the tenant a fixed tenancy configures, else the deployment's only tenant, and nothing
  once a multi tenancy has two, so never hand it out where a second tenant may come. Your mail provider's route matches both (`.*\+.*@<domain>`, or every
  address of the domain).
- Anything granted by email address, such as a role an admin pre-authorized for an address and a person takes up when
  they sign in, is granted only when `user.emailVerified` is `true` (`AuthUser`, from `auth.getCurrentUser()` or
  `requireUser()`): an unverified address is whatever the person who signed up typed, and a provider that lets one sign
  up without confirming it would hand your grant to anyone who types the address.
  `if (!user.emailVerified) throw new ForbiddenError('email address not verified')`, before the lookup by address, and
  compare `user.email` only after it. It is fail-closed: `false` when the provider says the primary address is unverified,
  says nothing, or has none, and only the primary address counts, never a secondary one. The check belongs to every
  path that grants by address, a credential's too: `getMember(orgSlug, userId)` carries the same field in
  `MemberStanding`, which is absent (read as `false`) from a stand-in that does not say. `auth.listMembers` does not
  carry it (the provider's member list does not say, and one call per member would): decide a grant from the person's own
  session or standing, never from a member list. Seed a person with `emailVerified: false` (`SeedPerson`) to see the
  refusing path in a simulated world.
- A credential in a URL (an invitation's ticket, a one-time code, a signed link's signature) goes in its query string or
  its fragment, never in a path segment: SSSB's error tracking drops every query string and fragment from what it sends
  to Sentry, on spans, breadcrumbs and errors alike, and keeps the path. So a route that takes a code from its address
  reads it from `searchParams`, never from a `[code]` segment.
- Under `pnpm dev` the fakes differ from a deployment in four places that touch a caller. The auth port's `getMember`
  never gives `memberSince`, so a token issued before its person's current membership is never refused there. A device
  login's per-network rates do not apply, since the server cannot know the visitor's address off `SssbApp`'s
  distribution: requests share one ceiling of 1,000 waiting per tenant. A message composed in the Simulator passes sender
  authentication unless the compose says it does not, and replay claims are held in memory, not in the database. There
  is no banned account to simulate.
