# @sssb/kit

## 0.39.0

### Minor Changes

- Seams in the static demo's world and the Simulator's actors for an app's demo of its own
- `revokePersonalTokensIn` no longer leaves a mint in flight or an approved login to make a token after it
- The Migrator makes a single tenancy's tenant and home org rows
- Read the running tour, hear its end, and a click in a show-only step's light is Next
- Reading a team's webhook endpoints is its managers' alone
- Outbound webhook endpoints a team can register, their deliveries, and a new conformance check that asks for them

### Patch Changes

- `sssb check-real-env --network` asks the Clerk instance whether a required second factor can be set up
- Guide: CI limits for tour specs, and a smoke test per locale
- The app guide and the commands say what an agent trial tripped on
- A tour's script and a Simulator notice stop with the host that started them
- Fixes to the static demo's tours, token revocation and the secret-scan report

The release notes: https://github.com/safeinsights/sssb/blob/v0.39.0/docs/releases/v0.39.0.md

## 0.38.0

### Minor Changes

- A deployment cap on a person's live personal API tokens, and revoking them on your own transaction

### Patch Changes

- Framework migration 0046 lets a personal token be revoked for the cap or by the app

The release notes: https://github.com/safeinsights/sssb/blob/v0.38.0/docs/releases/v0.38.0.md

## 0.37.0

### Minor Changes

- Accepting an invitation in the simulated world asks an existing account for its second factor
- A new `simulated-only` check, and the demo fill takes an app's own secrets and plays the product that keeps them
- A demo fill on secret fields in simulated worlds
- The static demo's twins follow the server's rules, read from one place
- A job's or an inbound-email handler's `ctx.auth` refuses to invite
- A person who joins by invitation under a multi tenancy gets their tenant claim, and lands in the team
- The simulated database returns `int8` as a string, as production does
- The simulated download route is the kit's handler, which the authorization scan requires
- The simulated world asks for a password before a set-up past the reverification window
- The simulated world leaves out every optional port the app declares `none`, as its deployment does
- SMS is sent through a channel the app supplies, and offered only where the app lists it

### Patch Changes

- The audit-seam check reads most seams without loading the app, and the device-login proof never straddles a rate window
- The guide's notification-email rule is back, and its simulated-mode details say what the code does
- The guide says where simulated mode differs from a deployment
- The simulated world ages audit rows out by the period your server seam declares
- The world clock expires tokens, logins and codes in the simulated world
- Simulated download links are signed and expire

The release notes: https://github.com/safeinsights/sssb/blob/v0.37.0/docs/releases/v0.37.0.md

## 0.36.0

### Minor Changes

- An un-awaited `canReadAuditList(user)` fails lint, and `credentialKind` is required on the audit list's rows
- A framework exemption's `calls` gate counts only the kit's own function
- A device login: a CLI with no browser gets a personal API token from the person's own session
- Framework migration 0043 adds `device_logins` and `device_login_rates`, the store of a device login
- The scheduled tick sweeps expired command-line login codes and device login requests
- Framework migration 0044: personal tokens' second-factor mark and restore guard
- Personal API tokens: revoked after a restore, a rejoin or a new second-factor requirement, and never listed by a token

### Patch Changes

- The contract runner's embedded Postgres keeps its server log out of the test output
- The contract runner says its embedded Postgres exited before it was ready, not "undefined"
- The device login's rate rows stay bounded for one holder of an IPv6 /48, and the login sweep keeps up with a burst
- `kitFetch` refuses an `attemptTimeoutMs` that is no time
- `kitFetch` fails fast offline, lets a slow read finish, and frees its abort listeners
- Sentry no longer receives credential headers an app or provider names
- Sentry no longer receives query strings, fragments, user names or session identities
- Sentry no longer receives a URL's user name and password, nor the SDK's internal error events unscrubbed
- The scheduled tick no longer spends its whole time limit waiting on a database that does not answer
- The personal tokens section labels a token revoked after a restore or for a missing second factor
- The static demo can show the personal API tokens section
- A tour script press whose page never leaves is reported as the step's miss
- A tour's script press whose page is slow to come is no longer called a miss after 15 seconds

The release notes: https://github.com/safeinsights/sssb/blob/v0.36.0/docs/releases/v0.36.0.md

## 0.35.0

### Minor Changes

- The audit list pages with Previous and Next, and keeps its page in the URL
- The audit list groups sign-ins, and shows failed ones only when asked
- `auditListSubjectFor` and `canReadAuditList` are async, and the server seam may name the list's subject
- The audit list offers SSSB's own writers in its "Who" filter, and an unlabelled writer reads "System"
- Framework migration 0038 adds the audit purge's function and an index on the trail
- `params.audit.retentionDays`: the scheduled tick purges audit rows older than a period you set
- Framework migration 0041 adds two partial indexes on the audit trail for its sign-in rows
- A command-line login: a CLI gets a personal API token from the person's browser
- Framework migration 0040 adds `cli_login_codes`, the one-time codes of a command-line login
- `kitFetch` rides out a slow or failing read, not only a 503
- Personal API tokens, minted from the profile and taken by `requirePersonCaller`
- Framework migration 0039 adds `personal_tokens`, the store for personal API tokens
- A longer server timeout is one parameter, and the tick's windows follow it
- `walkTour` and the tour bar's settled signal: tour specs read a step's misses once they are all in

### Patch Changes

- The audit list says how an actor came: a badge for an API token, a service key or an email
- The audit trail records sign-ins: a session's first request in a team, and a refused personal API token
- `kitFetch` answers a retried read's response with its body still readable
- SSSB's menus pass axe when open, and the notification bell is a dialog
- A team's `sign-in.failed` rows are capped, and a long-dead or left token's refusals are not recorded

The release notes: https://github.com/safeinsights/sssb/blob/v0.35.0/docs/releases/v0.35.0.md

## 0.34.0

### Minor Changes

- A step-up leans on Clerk's own reverification: SSSB no longer records second factors in Clerk

### Patch Changes

- Framework migration 0037 drops the second-factor sweep's table

The release notes: https://github.com/safeinsights/sssb/blob/v0.34.0/docs/releases/v0.34.0.md

## 0.33.0

### Minor Changes

- Hooks and job handlers reach the app's own ports through `context.app`
- `withServiceCaller` is the kit's, and the authorization scan accepts only the kit's
- The conformance suite checks where your org and tenant ids come from, and a route test can model a fresh instance

### Patch Changes

- The request's Content-Security-Policy nonce reaches Clerk's provider and the layout's scripts
- The generated app's locale layout passes the request's CSP nonce on
- A client fetch that rides out a waking database and sends a refused session on
- `@sssb/kit/core/log-terms`: the warning lines an operator alarms on, as terms
- A one-time sweep records the second factors people already had, so a fresh sign-in passes the first step-up
- The step-up dialog offers to sign out and sign in again, and returns to the screen
- SSSB's theme shows the hand cursor over clickable controls
- Theme functions on both hosts, and an overlays slot in the static demo
- Your own entries in SSSB's user menu, and a touch size for it and the bell

The release notes: https://github.com/safeinsights/sssb/blob/v0.33.0/docs/releases/v0.33.0.md

## 0.32.0

### Minor Changes

- An app chooses the languages it serves
- The conformance suite fails an audit verb with no label in some locale
- The replay after a backup restore keeps its progress between ticks
- The app guide is a short core your agents always load, with topic files they read on demand
- `verifyAndClaimMailgunWebhook` claims Mailgun's token in the shared replay store
- `sssb check-fences --packages` fails a package that ships only built code, and says how to fence a member
- A server-only seam module, and the people directory's rule on it
- The simulated world is bounded on a dev server's host and on a hosted demo
- A step-up refuses a session that began before a second factor on the account was added
- A recurring app job is declared in `teamSchedules`, and runs for every team in a deployment
- Inbound webhooks refuse a replay across every server instance

### Patch Changes

- An invitation finishes for an existing account that has a second factor
- An agreement's heading is read in linear time, and `sssb check-gitleaks`'s canary is uniform
- The auth port reads an org slug in the caller's tenant
- Fence messages and the generated app cite SSSB's guide, not documents a workspace does not have
- A hosted demo's world has a size bound
- SSSB's emails take the deployment's theme
- The replay after a backup restore reopens erasures in batches
- An every-tenant query and a cross-tenant org lookup by slug
- The guide no longer tells an app to map the step-up error in `respond.ts`
- A job handler notifies through `ctx.notify`
- An API index of `@sssb/kit`, and a README in each package
- The session routes, the Simulator route and their client glue come from the kit
- SSSB's notices name their days in the reader's display zone
- The notification bell's routes are kit handlers, and its feed a kit hook
- An app with no notification kinds exports no notification copy
- A personal-data erasure acts only on the tenant's bound teams at the identity provider
- SSSB's packages cite nothing a workspace cannot open
- The Simulator has an LLM tab: which fixture answered each model call
- The generated app's own tests no longer fail on a slow or loaded machine
- The static demo re-themes when the signed-in person's tenant changes
- Two ticks racing on a team no longer give it a declared schedule twice
- The guide states three rules an agent had to guess

The release notes: https://github.com/safeinsights/sssb/blob/v0.32.0/docs/releases/v0.32.0.md

## 0.31.0

### Minor Changes

- An operator can erase a person the identity provider does not hold
- A workspace's own packages keep an app's fences: `configs.package` and `sssb check-fences --packages`
- An inbound email address names its tenant, and mail is filed only in that tenant
- A framework migration holds a team's slug change to the rule its creation follows
- `@electric-sql/pglite` is a peer, 0.5 or 0.6
- The RLS coverage check fails a SECURITY DEFINER function `app_user` may execute
- Setting up an authenticator app asks a person who holds a phone factor for a texted code first
- Text in every theme color clears 4.5:1, and the conformance suite checks your app's themes
- Outbound webhooks are delivered only to public addresses

### Patch Changes

- A CodeBuild job build boots without the erasure log's key and `WEBHOOK_SECRET`

The release notes: https://github.com/safeinsights/sssb/blob/v0.31.0/docs/releases/v0.31.0.md

## 0.30.0

### Minor Changes

- `authorize` judges a signed-in person only in their session's active org
- Erasure notices that must reach someone go out in-app, and an approval names its operator
- A framework migration lets inbound email tell a redelivery from a new message
- A redelivered inbound email runs its handler at most once
- The conformance suite checks each notification kind's label and copy in every locale
- Text on filled buttons and badges clears 4.5:1 in every theme color

### Patch Changes

- An export's end and the replay's reopening commit with their events; the conformance suite refuses a nested transaction
- A Next whose advance loads another document enters the next step there; an email card shows the whole body

The release notes: https://github.com/safeinsights/sssb/blob/v0.30.0/docs/releases/v0.30.0.md

## 0.29.1

### Patch Changes

- A tour's light waits out a closing dialog, a Back replay runs at the page's pace, and every miss is named

The release notes: https://github.com/safeinsights/sssb/blob/v0.29.1/docs/releases/v0.29.1.md

## 0.29.0

### Minor Changes

- A token with no audience reaches only the service routes that admit it
- A service route can hold its callers' tokens to a shorter age

The release notes: https://github.com/safeinsights/sssb/blob/v0.29.0/docs/releases/v0.29.0.md

## 0.28.0

### Minor Changes

- The header's name can go home through the app's router, and a demo page can leave out the security screen's link
- One backdrop held between tour cards, coloured by their kind, and a switch scene that says who is next
- The tour bar alone moves a tour: no buttons in its cards
- Every tour card is a frame with a label in its top edge
- A tour's presses land early where the page stays put, and a Back replay sets typed fields at once

### Patch Changes

- A tour's light no longer reports a target below the fold as missed when the scroll to it starts late
- A Back replay through a link ends on a server host, and the tour bar says while the tour is moving the page
- The tour bar keeps a keyboard's place, and a held Enter runs one step

The release notes: https://github.com/safeinsights/sssb/blob/v0.28.0/docs/releases/v0.28.0.md

## 0.27.0

### Minor Changes

- The static demo's account pages sit in your layout, and its links follow your routes
- SSSB's page screens sit inside your own page, and take your classes by part
- The header's name can link home, and the static demo takes the app's own signed-out screen
- The real-mode security page takes `continueTo`, `headingId` and the layout keys

### Patch Changes

- A static demo no longer carries the actor-log bus's frame transport
- The static demo's own security address keeps its way on, and the no-tours swap writes a portable id

The release notes: https://github.com/safeinsights/sssb/blob/v0.27.0/docs/releases/v0.27.0.md

## 0.26.2

### Patch Changes

- The static demo's notification email can carry its kind's one link
- A tour's Next keeps an open menu open, and a derail is said, focused and recovered from cleanly
- A tour card's foot no longer covers its content, and an actor's log keeps its size
- A running tour holds the browser's Back and Forward, and asks
- A tour step that lights before its script no longer ends with its target cut off
- The tour's light comes back on after it went out at the same place
- The tour's press ring shows on a button of its own colour, and sits on the point pressed
- A tour judges what is in view around an app's own fixed or sticky bars

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.2/docs/releases/v0.26.2.md

## 0.26.1

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.1/docs/releases/v0.26.1.md

## 0.26.0

### Minor Changes

- An audit row can commit with the change it describes
- The simulated database refuses a transaction inside a transaction
- A framework migration adds a column to the service keys

### Patch Changes

- A machine caller can upload a payload past the 1 MB request cap
- A personal-data request moves only with its audit event
- One named service key may verify a token with no audience
- A machine caller can send its token as `Authorization: Bearer` through the distribution

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.0/docs/releases/v0.26.0.md

## 0.25.0

### Minor Changes

- An app can place the Simulator's coachmark, or turn it off on a route
- An app's own HTML for notification emails (`notificationEmailHtml`)
- Tour actor card and pace: an actor held until its card is up, one piece of work, a done signal, and Slow, Normal or Fast
- Tours: an opening page, switch scenes, and starting a tour from the app

### Patch Changes

- Tour Back replays across a Next that changed the world, and a static demo's reload ends a tour
- Tour chrome: step-scoped misses, theme tokens, a fixed-height bar, a steady cast switcher and a guarded page
- Tour light and reach: a cut-out spotlight that fades, one scroll at most, fading cards and a foot clearance
- Tour cards that show something outside the app are framed as outside it
- Tour fixes from a whole-branch review: takeovers, reloads, Back, the light, and keyboard and screen-reader reach

The release notes: https://github.com/safeinsights/sssb/blob/v0.25.0/docs/releases/v0.25.0.md

## 0.24.0

### Minor Changes

- `AppHeader` restyles without `!important`
- The static demo renders your page frame and your pages

### Patch Changes

- The generated app's page frame, one component in both hosts

The release notes: https://github.com/safeinsights/sssb/blob/v0.24.0/docs/releases/v0.24.0.md

## 0.23.0

### Minor Changes

- Migrating refuses an `app_user` that bypasses row-level security
- The authorization check knows `authorize` by the file it resolves to
- `JobsPort.sweep` may answer a `SweepOutcome` instead of a count
- The RLS coverage check refuses TRUNCATE and its kin, judges a policy by its predicate, and checks partitions

### Patch Changes

- Each package's changelog entry lists the release's changes and links its notes
- A framework migration records how long an erasure has waited for the replay
- The operators are told when a personal-data erasure keeps failing
- The scheduled tick says what personal-data work stays due
- A scheduled tick that meets the database unavailable, or whose sweep cannot list the tenants, answers 503

The release notes: https://github.com/safeinsights/sssb/blob/v0.23.0/docs/releases/v0.23.0.md

## 0.22.1

### Patch Changes

- cf30d20: ### A remounted demo shell no longer runs a tour twice

    **Kind.** none

    **Action.** none

    **What changed.** When `DemoShell` (or anything that calls the tour hook) remounted during a tour, the old mount kept
    driving the cursor beside the new one. Now one tour engine drives the page: the newest mount resumes the step, and the
    old one stops.

- 06f7e24: ### A tour can declare its cast and switch person through a cast switcher

    **Kind.** seam

    **Action.** optional

    **What changed.** A tour definition (`@sssb/app-config/tours`, typed by `@sssb/kit/demo-static/tour/contracts`) may
    declare `cast` (the seed people it uses, each with a role line from your catalog), `tabs` (the Simulator tabs it
    needs), `focus.jobs` (the job kinds it is about) and `hideSimulator`. While it runs, the Simulator panel shows only those
    people, tabs and jobs, with a count of the rest, and `hideSimulator` hides the pill (the tour bar's Simulator button
    opens the panel). A new action, `['switchTo', '<seed person id>']`, in a step's `advance`, shows the cast as large
    tiles over the blurred app, and the ghost cursor picks one: the pick is the People tab's own switch, so the app's state
    matches. `SimulatorPanel` takes the running tour's `focus` and an `expandRequest`, and `useTours` a `stage` source;
    both hosts SSSB ships pass them. A tour without these fields behaves as before.

    **To adopt.** In a tour, add `cast: [{ person: 'person-admin', roleKey: 'tours.castAdmin' }]` (and the key to both
    catalogs), then replace a step's `advance: [['click', '[data-testid="people-person-admin"]']]` with
    `advance: [['switchTo', 'person-admin']]`. Add `tabs: [...]` listing every tab the tour's `panel` actions open: a tab
    left out is hidden while the tour runs, and its `panel` action misses.

- ceb7159: ### A running tour keeps the viewer's clicks and keys off the app

    **Kind.** seam

    **Action.** optional

    **What changed.** While a guided tour runs, a click anywhere on the page or the Simulator panel no longer reaches the
    app, where it used to change the world under the story and break the tour's next step. A click on the element the
    step's Next would click counts as Next; any other click asks "You're in a guided tour", with Continue and Leave the
    tour. Enter is Next and Esc offers to leave. The tour bar gains a Fast switch, since the Tours tab sits under the
    guard. Every app's tours get this with no change.

    **To adopt.** Nothing, unless a test of your own clicks or types into the app while a tour is running: such a test
    must now leave the tour first (`tour-exit`, or Esc then `tour-guard-leave`), or drive the app through the tour's own
    Next (`tour-next`).

- 490d85b: ### A tour can show an email, a job or an actor at work as a card over the app

    **Kind.** seam

    **Action.** optional

    **What changed.** Three new tour actions (`@sssb/kit/demo-static/tour/contracts`) put a card over the blurred app, so a
    tour shows what the world did without sending the viewer into the Simulator panel:
    `['showEmail', { to, subject? }]` (an email the world sent, `to` a seed person id or an address, `subject` a piece of
    its subject), `['showJob', kind]` (a job of that kind, followed live, its card carrying
    `[data-testid="tour-stage-job"][data-status]`) and `['showActor', { actor, titleKey, job? }]` (one of the app's actors,
    with the entries its log writes from the moment the card opens, and the job it works). A card shows only a row its
    step's own Next made, by its place in the list (Back shows it again); one that never arrives, or that the engine cannot
    tell apart (the step's Next reset the world), is a miss. It stays up until the
    step ends, and its Continue is Next. `useTours`' `stage` source takes `mail` and `jobs`, and `DemoWorld.mail` has
    `all`, every caught email; both hosts SSSB ships pass them. `/sssb:new-tour` describes the actions.

    **To adopt.** Replace a step that opens a Simulator tab to point at the result of the previous Next, such as
    `script: [['panel', 'mail'], ['expectText', '[data-testid="mail-list"]', '…']]`, with
    `script: [['showEmail', { to: 'person-…', subject: '…' }]]`; for a job,
    `['showJob', 'kind']` then `['expect', '[data-testid="tour-stage-job"][data-status="completed"]']`. Put the action in
    the step right after the Next that caused it, and give that step no `spotlight`. A tour that picks a Mantine combobox
    option should scope its selector to the open dropdown (`:not([style*="display: none"] *)`): closed dropdowns stay
    mounted, so a bare `[data-combobox-option][value=…]` can land on another row's.

    **Now deletable.** A tour step that opens the Mail, Jobs or Actors tab only to watch the result of the step before.

## 0.22.0

### Minor Changes

- b20aee3: ### Team management: change roles, remove members, withdraw invitations, rename a team

    **Kind.** seam

    **Action.** required

    **What changed.**

    - `AuthPort` has four new methods, `updateMemberRole`, `removeMember`, `revokeInvite` and `updateOrgName`, with fake
      and Clerk adapters.
    - `@sssb/kit/server-lib/team-handlers` mounts them as routes, and `OrgScreen` shows controls for them.
    - An admin may now invite an admin.
    - Staff may not grant admin, nor change, remove or withdraw the invitation of an admin. Nobody acts on themselves, and
      the auth port refuses to take a team's last admin away (a 409 `last-admin`).
    - No invitation offers the role `none` any more.
    - In the simulated world, accepting an invitation to an address an account of the tenant already holds adds the
      membership to that account, as Clerk does, rather than making a second person. An invitee no longer gets the
      person-level `restricted` flag: the `restricted` role still restricts them.

    **To adopt.**

    - A stand-in `AuthPort` of your own (a test double, an adapter you wrote) must implement the four methods.
    - To give your app the controls, mount the handlers as the guide's "Team management" rule lists, one line each:

        ```ts
        // src/app/api/org/members/[id]/route.ts
        export { changeMemberRolePUT as PUT, removeMemberDELETE as DELETE } from '@sssb/kit/server-lib/team-handlers'
        ```

        Then render a page as the generated app's `src/app/[locale]/(protected)/org/` does: it authorizes the read, then
        hands `teamScreenProps(user)` (`@sssb/kit/server-lib/team`) and the spread of `useTeamActions(...)`
        (`@sssb/kit/components/team-actions`) to `OrgScreen`.

    - Rename a team with `renameTeam` (`@sssb/kit/server-lib/team`), never by writing its row alone.
    - SSSB now owns four more audit verbs: `membership.role-changed`, `membership.removed`, `membership.invite-revoked`
      and `org.renamed`. If your app's `AppAuditAction` already uses one, rename yours: a row with a framework verb is
      labelled with SSSB's text, and your `details` hook is not asked about it.

    **Now deletable.** A hand-written invite route that checks the role and the address, mails the link and audits the
    invitation itself; a team page that reads its name from the seed.

### Patch Changes

- 38f0301: ### SSSB's accept-invitation page and the simulated accept route's helpers

    **Kind.** seam

    **Action.** optional

    **What changed.**

    - `@sssb/kit/server-lib/accept-invite-page` exports `AcceptInvitationPage`, the page an invitation's link lands on.
        - In simulated mode it shows the invitation with its team's current name, and posts the name to the app's accept
          route.
        - In real mode it shows the identity provider's ticket sign-up.
    - `@sssb/kit/server-lib/accept-invite` exports `acceptInviteRequest` and `recordJoinAcceptances`. A simulated accept
      route reads its body with the first and records the clickwrap on join with the second.

    **To adopt.**

    - Render it from `src/app/[locale]/accept-invite/page.tsx`:
      `return <AcceptInvitationPage locale={locale} search={await searchParams} />`.
    - Add a simulated accept route if your app has none, or keep yours (`src/app/api/auth/accept-invite/route.ts`): it
      opens with the simulated-mode 404 and calls `acceptInvite` from `@sssb/kit/adapters/fake/auth`, as the generated
      app's does.
    - Pass `legal` to it, as to SSSB's other auth screens.

    **Now deletable.** A hand-written accept page and its client glue that read the invitation, post the name and record
    the tenant's agreements.

- 6b1f199: ### An app's catalog can override a framework message

    **Kind.** seam

    **Action.** optional

    **What changed.** An app can change any framework wording by putting the key in its own catalog under the framework's
    namespace; its message wins on the server, in emails, in a person's copy of their data and in the static demo.
    Every load site composes the catalogs with `composeMessages({ framework, app })` from `@sssb/kit/i18n/messages`. The
    conformance suite's `i18n-partition` check now accepts such an override, holding it to a key the framework's catalog
    has, present in every locale, with no argument or tag the framework does not pass, each argument formatted as a value
    the framework passes can be. The sign-in screen's subtitle is
    now neutral ("Sign in to continue.").

    **To adopt.** To change a framework message, add it to `messages/en.json` and `messages/es.json` under its namespace,
    for example `"auth": { "signInSubtitle": "Sign in with your work account." }`. Where your app composes catalogs itself
    (a component workshop, a static demo), call `composeMessages({ framework, app })` in place of
    `mergeMessages(framework, app)`.

    **Now deletable.** A wrapper or prop that replaces a framework screen's copy, or a copy of a framework screen kept only
    to change its words.

- 3be51fb: ### Notification channels and webhook endpoints an app does not use are hidden

    **Kind.** seam

    **Action.** optional

    **What changed.** Two optional seam exports say what an app uses. `notificationChannels` in
    `src/app-config/notifications.ts` lists the channels it delivers notifications on: the preferences grid offers no
    other, the fan-out sends on no other, and the Simulator shows its SMS tab only when SMS is listed. `webhookEndpoints` in `src/app-config/webhooks.ts`, when `false`, hides the
    webhook endpoints card on the static demo's team page. Without either export nothing changes. The preferences grid also
    leaves out the held-erasure notice when the personal-data policy's `notifyDuringHold` is `'none'`, and
    `NotificationPrefsSection` takes optional `kinds`, `channels`, `title` and `hint` props.

    **To adopt.** If the app sends no SMS, add
    `export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email']` to
    `src/app-config/notifications.ts` (`NotificationChannel` from `@sssb/kit/core/notifications`). If it offers no webhook
    endpoints, add `export const webhookEndpoints = false` to `src/app-config/webhooks.ts`. To group the preferences, render
    one `NotificationPrefsSection` per group with its `kinds`, `title` and `hint`.

    **Now deletable.** A copy of the notification preferences grid kept only to drop a channel or a kind, and CSS or code
    that hides the SMS column or the webhook endpoints card.

## 0.21.0

### Minor Changes

- 35bd571: ### A team's audit list: who may read it, its query, and its seam

    **Kind.** seam

    **Action.** optional

    **What changed.** The kit's audit list (safeinsights/sssb#473): who may read it, its query and its seam. Its page and
    its screen are entries of their own in this release ("A team's audit list: one page, …" and "A team's audit list: the
    screen").

    - **A new framework subject, `AuditEvent`.** One org's audit trail. Its admins and staff may read it, operators through
      the staff org, and nobody else; no machine, and nothing but a read. `BASE_SUBJECT_TYPES`
      (`@sssb/kit/core/abilities`) is new too: SSSB's own subjects, `AuditEvent` among them, which `AppSubjectType` may
      not name.
    - **The query:** `listAuditEvents` and `listAuditActorIds` (`@sssb/kit/db/audit-list`). They read one org's trail
      newest first, with filters and a resolved search, and never list a person's own copy of their data.
    - **The authorization:** `authorizeAuditList` and `auditListSubjectFor` (`@sssb/kit/server-lib/audit-list`).
      `authorizeAuditList` authorizes the session's read, then returns the scope the query reads in. That scope is the
      session's own tenant and org, never one a request names.
    - **The pure half** (`@sssb/kit/core/audit-list`): verb groups, the query a page holds in its URL
      (`parseAuditListQuery`, `auditListQueryString`), what a row becomes on its way to a browser (no actor id, no erased
      person's pseudonym), and the in-memory filter a static demo uses.
    - **Day bounds.** `zonedDayStart`, `zonedDayEnd` and `isFilterDay` (`@sssb/kit/core/time-zone`) turn a day in a zone
      into instants.
    - **A new framework catalog namespace, `auditList`.**
    - **A new conformance check, `audit-seam`.**

    The audit seam (`src/app-config/audit.ts`) takes two optional exports, `auditVerbGroups` and `auditListSubject`. An app
    that exports neither needs no change. Three things now break an app's build or its conformance suite, each only where
    the app already has it:

    - `AppSubjectType` naming one of SSSB's subjects fails to compile in `@sssb/kit/core/abilities`. An `AuditEvent` of
      the app's own would otherwise be decided by SSSB's rule.
    - An app catalog namespace named `auditList` fails `i18n-partition`.
    - Code of the app's that is exhaustive over `SubjectType` (a `Record<SubjectType, …>`, or a `switch` checked with
      `never`) needs a case for `AuditEvent`.

    **To adopt.** Your build or your conformance suite breaks on this release only if your app has one of these three.
    Check for each before you upgrade:

    - Your `AppSubjectType` names `AuditEvent`, or another of SSSB's subjects. Rename yours.
    - Your catalog has an `auditList` namespace. Rename it.
    - Code of yours is exhaustive over `SubjectType`. Add a case for `AuditEvent`.

    With none of them, nothing is required. To show the list:

    - You run a fixed org source (`params.auth.orgSource: 'fixed'`) and will show the list. `AuditEvent` admits no one
      there, so export the subject the list is read on, one of your own that your `appAbilityRules` grant to your admins:
      `export const auditListSubject: AuditListSubjectOf = (user) => ({ type: 'Desk', orgId: user.orgSlug })`, with
      `AuditListSubjectOf` from `@sssb/kit/core/audit-list`. The `audit-seam` check fails it if it admits a person of role
      `none` or `restricted` that you have not granted.
    - You want your verbs grouped in the list's filter. Export
      `auditVerbGroups = { tickets: ['ticket.created', 'ticket.assigned'] } satisfies AuditVerbGroups<AppAuditAction>`
      (`AuditVerbGroups` from `@sssb/kit/core/audit-list`), and label each group in every locale under
      `auditGroups.<id>`, a namespace you register in `APP_NAMESPACES`.
    - Add its route and its page: the two entries named above say how.

- 428860f: ### The people directory in the guide, and its switch in the generated app's params

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The app guide now says what the people directory keeps and how long ("Personal data"), what a fixed
    org source authorizes on before `authorizedByApp` and what an `appPeople` reader keeps to ("Authorization"), and how an
    audit page names its actors with `loadAuditActors(deps, user, { ids })` ("UI"). The generated app's `config/params.ts`
    declares `auth.peopleDirectory: 'sign-in'`, the default, with a comment saying what `'off'` does.

    **To adopt.** Rerun `pnpm exec sssb guide` and review the diff. In your `config/params.ts`, add under `auth`
    `peopleDirectory: 'sign-in' as const` (or `'off'`, if your app names people from a table of its own and wants no
    directory kept); left out, `SssbApp` sets nothing and the framework records people as they use the app. Say in your privacy notice
    that the app keeps each person's name and verified address per team until they are erased.

    **Now deletable.** Nothing.

- 0a7209e: ### Name people by id, from the people directory, under either org source

    **Kind.** seam

    **Action.** optional

    **What changed.** `loadPeopleNames(deps, user, ids, { appPeople?, authorizedByApp? })`, from the new
    `@sssb/kit/server-lib/people-names`, names up to 500 people by id in the session's own team. Under the identity
    provider's organizations it authorizes `Membership` read, then names from the current member list, the people
    directory of that team (former members included, on the team's own records), and last the app's own `appPeople`.
    Under a fixed org source, where SSSB's `Membership` rule cannot tell your admins from anyone else, it reads the
    directory and `appPeople` only for a caller that passes `authorizedByApp: true` after authorizing on a subject of its
    own; without it, it refuses `none` and names nobody for `restricted`, as before. `loadAuditActors` takes the same
    options with `ids`, the actors of the rows on the page; without `ids` it is unchanged. `chainDirectories`
    (`@sssb/kit/core/people-directory`) composes readers. An erased person's pseudonym is never looked up.

    **To adopt.** Pass the page's actor ids to `loadAuditActors(deps, user, { ids })`: ids your server read from the
    team's own rows, never ids a request sends, since the directory would tell whoever asks whether a person ever acted in
    the team. On a fixed org source, authorize the page or route on a subject of your own first (your own admins, from your
    own data; not `Membership`, which under `restricted` admits every signed-in person), then
    `loadAuditActors(deps, user, { ids, appPeople, authorizedByApp: true })`, where `appPeople` is a
    `PeopleDirectoryReader` (`@sssb/kit/core/people-directory`) that names your own people by id from your own table and
    keeps to the `scope` it is handed (that tenant, that team).

    **Now deletable.** A hand-rolled lookup that names audit actors from your own people table and rebuilds the
    `AuditActors` map yourself: hand your table to `loadAuditActors` as `appPeople` instead.

- 27e6197: ### The people directory records people from their own sessions

    **Kind.** operator

    **Action.** optional

    **What changed.** The auth port now records each signed-in person in the people directory (migration 0028), from
    their own session, in the team it acts in: their name and, only while the identity provider says it is verified, their
    primary address. A name that is the person's id or holds an `@` (an identity provider may put the address in place
    of a missing name) is recorded as none. It writes at most once an hour per person per team per server process (at
    once when the name or address changes), waits at most a second for the database, never fails a request over it, and
    writes nothing while an erasure of the person runs or once the sighting is two minutes old. A session still owing
    a second factor the deployment requires, a refused one, and a token or inbound-email caller are never recorded. Under
    the identity provider's organizations it records a person with standing in a bound team; under a fixed org source,
    nobody unless the app's `peopleDirectoryRecords` rule admits them (the seam entry in this release). New setting
    `params.auth.peopleDirectory`, which `SssbApp` passes on as `AUTH_PEOPLE_DIRECTORY`: `'sign-in'` (the default) or
    `'off'`, which records nothing.

    **To adopt.** Nothing is required. The directory holds people's names and verified addresses: say so in your privacy
    notice. An app that names people from a table of its own and wants none kept sets
    `auth: { …, peopleDirectory: 'off' }` in `config/params.ts`.

    **Now deletable.** What naming people from the directory replaces is under "Name people by id, from the people
    directory, under either org source", in this release.

- 27e6197: ### Name the people the directory records under a fixed org source

    **Kind.** seam

    **Action.** optional

    **What changed.** A fixed org source places everyone the identity provider signs in in the home org, another
    product's people included on a shared instance, so the people directory records nobody there unless the app says
    whom. The abilities seam takes an optional `peopleDirectoryRecords` export, a `PeopleDirectoryRule` from the new
    `@sssb/kit/core/people-directory`, which also holds the directory's reader types. Only `true` records; anything else, a
    throw included, records nothing; a throw holds off that person a while, and the rule is asked again. Under the
    provider's organizations the rule is not asked.

    **To adopt.** On a fixed org source, to have your own people named, export the rule from
    `src/app-config/abilities.ts`, keyed on the user id from your own data and never on an address:
    `export const peopleDirectoryRecords: PeopleDirectoryRule = async ({ userId }, { db }) => isOneOfOurs(db, userId)`,
    with `import type { PeopleDirectoryRule } from '@sssb/kit/core/people-directory'`. The module is bundled for the browser
    too, so import types only.

- ce00b82: ### The people directory's table, erased and copied with the person

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration 0028 adds `people_directory`: one row per person per team, holding the name and,
    only while the identity provider says it is verified, the primary address their own session carried, the team's
    provider binding when the row was written, and when the person was first and last seen there. It is tenant-scoped
    under the standard forced policy, its team is held to its own tenant (`(tenant_id, org_id)` references
    `organizations`, cascading when the team is deleted), and `app_user` may SELECT and INSERT, UPDATE only the name,
    address, binding and last sighting, and never DELETE. The migration also replaces `sssb_erase_person`: an erasure now
    deletes the person's directory rows and clears one of their addresses from any other account's row, reported
    together as `people_directory` in its counts. Their copy of their data gains a `peopleDirectory` section (labels in
    both of SSSB's catalogs), and the replay after a restore finds a person by a restored row's id or address. From this
    release on, the auth port writes the table as people use the app, unless you turn it off ("The people directory
    records people from their own sessions", in this release). The migration names only the objects it creates or
    replaces, so it runs the same before or after your own migrations.

    **To adopt.** Nothing in your code. Your privacy notice should say what the table keeps (see the recording entry). If
    your inventory names an export section `peopleDirectory`, in any case, rename it: the conformance suite's
    `personal-data` check fails two sections whose names differ only by case.

### Patch Changes

- 91fe8a5: ### Migration 0029: an index for paging a team's audit trail

    **Kind.** migration

    **Action.** optional

    **What changed.** Framework migration 0029 adds `audit_events_org_at_id_idx` on
    `audit_events (tenant_id, org_id, at DESC, id DESC)`, the index a page of one org's trail, newest first, reads
    (safeinsights/sssb#473). Inserts into `audit_events` wait while it builds, so on a deployment with a large trail run
    the upgrade at a quiet time. It names only the index it creates, so it runs the same before or after your own
    migrations.

    **To adopt.** If your app pages its audit trail and built its own index on `audit_events` for that (an
    `audit_events_keyset_idx`, say), drop it in a migration of your own once this one has run; a second index over the
    same columns only slows every audited write. Nothing to do otherwise.

    **Now deletable.** An app migration that creates an index on `audit_events` over `org_id`, `at` and `id` for paging.

- 8cb51a7: ### The app guide's rules for a team's audit list

    **Kind.** none

    **Action.** none

    **What changed.** The app guide says how to show a team's activity with the audit list (safeinsights/sssb#473): the
    route, page and screen, the detail hooks and how to prove them, who may read it and the fixed-org-source subject, that
    any other surface reading `audit_events` leaves out a person's copy of their own data and authorizes on the list's
    subject, and that `keysetPage`'s `orderBy` is required for a table with no `created_at`. Run `pnpm exec sssb guide` to
    refresh your copy; if a screen of yours reads `audit_events` itself, check it against those two rules.

- 173a8fe: ### A team's audit list: one page, with its filters, search, names and the app's hooks

    **Kind.** seam

    **Action.** optional

    **What changed.** `loadAuditPage` (`@sssb/kit/server-lib/audit-list`) reads one page of the session's own team's
    audit trail, after authorizing the read (safeinsights/sssb#473). It takes the URL's filters (`parseAuditListQuery`),
    the zone the reader's screen shows times in, and a translator in the reader's locale. It returns:

    - the page's rows, as the screen shows them (no actor id, and no erased person's pseudonym);
    - the next cursor;
    - the groups the filter offers;
    - on a walk's first page, the people it offers as actors.

    How it reads the page:

    - **Actor filter.** It accepts only a person who acted in the team and whom the reader's people source names
      (`loadAuditActors` by id, so the team's members, its people directory, then your `appPeople`), and refuses any
      other id alike.
    - **Day range.** Read as days in that zone.
    - **Search.** Resolved to verbs (by their label in the reader's language), offered people (by the name shown),
      SSSB's writers, and the subjects your `subjectSearch` finds. It never reads a row's `detail`.

    Your detail hooks run once per verb on the page. They are handed rows no erasure touched, without their actors, and a
    context holding:

    - the reader's scope;
    - a transaction in the tenant;
    - `can`, the reader's abilities;
    - `personLabels`, names through the reader's people source.

    What they answer is kept as a line of text and a link on this origin. A query the reader may not ask throws
    `AuditListQueryError`, naming the field, which your route answers with a 400. `expectAuditHooksScoped`
    (`@sssb/kit/testing`) proves in your own tests that your hooks never detail, link or find a subject the reader may not
    see.

    **To adopt.** To show your team's activity, add a `GET` route:

    1. `auth.requireUser()`, then `authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))`.
    2. `parseDbKeysetCursor` and `parseAuditListQuery` on the request's parameters. Answer an `invalid` result with a 400.
    3. Call
       `loadAuditPage({ db, auth }, user, { query, after, limit: clampKeysetLimit(limit, AUDIT_LIST_PAGE_SIZE), timeZone, translator: await getTranslations({ locale: user.locale }), locale: user.locale }, { details, subjectSearch })`.
       `timeZone` is the `tz` parameter your screen sends.
    4. Answer `AuditListQueryError` with a 400.

    Each hook keeps to `context.scope.orgId` and asks `context.can('read', subject)` before it answers; it names a person
    only through `context.personLabels`, outside `withTenant`'s callback. Prove it with
    `expectAuditHooksScoped({ deps, reader, details, subjectSearch, seed })`. `seed` creates, in your own tables:

    - a subject in another team of the tenant;
    - a subject of the reader's own team;

    and returns, for each side, rows naming them (one per verb your hooks handle) and the subjects themselves, plus
    search terms that both subjects' text holds. The helper runs each hook on a mixed batch and each search term, and
    fails a hook that answers for the other team's subject, or a proof that proves nothing, one handed no hook and no
    search among them. It cannot tell that your seed's subject in another team exists: seed real records. The screen is
    "A team's audit list: the screen", in this release.

    **Now deletable.** An app's own audit-list query, its search, its actor and day filters, and its detail lookups per
    verb.

- 533f319: ### A team's audit list: the screen

    **Kind.** seam

    **Action.** optional

    **What changed.** `AuditListScreen` (`@sssb/kit/components/audit-list-screen`) shows the page `loadAuditPage` returns
    (safeinsights/sssb#473): each row's actor, verb and which, its time in the display zone, and your hook's line and
    link, with filters for the group, the person, a range of days and a search, and "Show more". It is router-agnostic and
    fetches nothing: your glue holds the filters in the URL (`parseAuditListQuery`, `auditListQueryString`) and calls your
    route. The filters apply when the form is submitted. `canReadAuditList(user)` (`@sssb/kit/server-lib/audit-list`) says
    without throwing whether a person may read the list, on the same subject `authorizeAuditList` checks, for a page's
    redirect and a link you offer only to those who may. The static demo shows its team activity at `#/org/activity`,
    linked from its team page.

    **To adopt.** Add a page for your team's activity:

    1. `auth.getCurrentUser()`, redirect a signed-out person; redirect anyone `canReadAuditList(user)` refuses.
    2. `authorize(user, user.orgSlug, 'read', auditListSubjectFor(user))`.
    3. `parseAuditListQuery(await searchParams)`, replacing an `invalid` URL with the plain one.
    4. A `'use client'` glue that renders `AuditListScreen`, fetches your route (see the release note for `loadAuditPage`)
       with the query, `tz` (`useDisplayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone`) and the cursor,
       and on a query change replaces the URL with `auditListQueryString(query)`.

    Under a fixed org source (`params.auth.orgSource: 'fixed'`) your team page is closed to most people, so offer the
    link to this page from your own header, to those `canReadAuditList(user)` admits.

    Label your own verbs in `auditActions` and your groups in `auditGroups`, in every locale.

    **Now deletable.** An app's own activity screen and its filter and paging components.

- 91fe8a5: ### `keysetPage` pages a table with no `created_at`, given its ordering column

    **Kind.** seam

    **Action.** optional

    **What changed.** `keysetPage` (`@sssb/kit/db/keyset`) used to accept only tables with both an `id` and a
    `created_at`, so a list over a table whose time column has another name (`audit_events`, ordered by `at`) needed a cast.
    It now pages any table with an `id`. For a table without a `created_at`, the trailing `orderBy` is required, so leaving
    it out is a compile error rather than a runtime SQL error. Every existing call compiles unchanged, `orderBy` stays
    optional where the table has a `created_at`, and `KeysetTableName` keeps its meaning. The new
    `KeysetPagedTableName` names every pageable table. A page's rows are now typed with the `keyset_at` they always
    carried: the ordering key as Postgres renders it, in UTC with microseconds.

    **To adopt.** Page such a table with its NOT NULL `timestamptz` column, and a `build` whose parameter is typed so
    TypeScript reads the table before it checks the column:
    `keysetPage(db, { tenantId, after, limit }, (trx: Transaction<DB>) => trx.selectFrom('audit_events').select(['id', 'action']).where('org_id', '=', orgId), 'at')`.

    **Now deletable.** A cast of `keysetPage`'s `build` or table type, written to page a table whose time column is not
    `created_at`.

- ac13398: ### The Simulator shows where the people directory has seen each person

    **Kind.** seam

    **Action.** none

    **What changed.** The Simulator's People tab, on `pnpm dev` and in the static demo, shows under each person the teams
    the people directory has recorded them in, and when. The static demo records a person it signs in, and their copy of
    their data now holds those rows. A `Person` handed to `PeopleApp` takes an optional `lastSeen`, and the static
    demo's `DemoWorld` gains `directory`. A name saved on the demo's profile now stays with that person: it no longer
    shows as the name of the next person signed in.

## 0.20.2

### Patch Changes

- 2700ec1: ### Mount the person's own personal-data view and copy request from the kit

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/server-lib/personal-data-handlers` ships route handlers that an app mounts with a one-line
    re-export instead of a copied route: the person's own "Your data" view (`ownDataGET`) and their request for a copy of
    their data (`askForOwnCopyPOST`). `@sssb/kit/server-lib/route-respond`
    ships what they answer through: `withPortErrors` (the cross-site guard, then the port errors as HTTP), `mapPortError`,
    `readJsonObject`, `requireUuidParam` and `refuseOtherMethod`. The conformance suite's `authz-mutations` check follows
    such a re-export into the kit and judges the kit's own handler by the rules it judges a route by (it reaches
    `authorize(...)` with the session's caller, and a mutation opens with the cross-site guard), with no exemption, so a
    route of the same name that an app writes itself is judged on its own body, as before.

    **To adopt.** Replace a route's body with the re-export, under the verb the handler's name ends with:

    ```ts
    // src/app/api/personal-data/route.ts
    export { ownDataGET as GET } from '@sssb/kit/server-lib/personal-data-handlers'
    ```

    ```ts
    // src/app/api/personal-data/export/route.ts
    export { askForOwnCopyPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
    ```

    A kit handler answers any other method 405 (a `GET` handler also takes `HEAD`, which Next serves with it). It answers through the kit's `withPortErrors`, not your
    `src/app/api/respond.ts`: a mapping or log line you added to yours does not run on that route. A route whose body you
    changed (another answer, a check of your own) stays yours: keep it.

    **Now deletable.** A copied personal-data route whose body is `withPortErrors` around `auth.requireUser()`,
    `requireScope`, `authorize` on the person's own `User`, then `selfViewFor` (the view) or `askForCopy` (a copy), once
    its file is the one-line re-export.

- 0e5f0d7: ### Mount the rest of the person's own personal-data routes from the kit

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/server-lib/personal-data-handlers` now ships every one of the person's own routes: beside
    the view and the copy request, `downloadOwnCopyGET` (the link to their copy, with the `?check` step-up),
    `askToBeErasedPOST` (the address typed in full) and `cancelErasurePOST` (their own while waiting or held; an operator's
    any). Each keeps what the starter's route did.

    **To adopt.** Replace each route's body with the re-export:

    ```ts
    // src/app/api/personal-data/export/[id]/download/route.ts
    export { downloadOwnCopyGET as GET } from '@sssb/kit/server-lib/personal-data-handlers'
    // src/app/api/personal-data/erase/route.ts
    export { askToBeErasedPOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
    // src/app/api/personal-data/requests/[id]/cancel/route.ts
    export { cancelErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-handlers'
    ```

    Your own rules (a person who still owns live content, tokens to revoke at erasure) belong in the inventory's `precheck`
    and `erase` hook. A route whose body you changed stays yours: keep it.

    **Now deletable.** Copied bodies of `src/app/api/personal-data/**/route.ts` that compose `requireScope`,
    `requestForRoute`, `authorize`, `askForErasure`, `moveErasure` or `redirectToCopy`, and the tests of those bodies (the
    kit's own tests cover the handlers).

- e8ea3ca: ### Mount the operators' personal-data routes from the kit

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/server-lib/personal-data-operator-handlers` ships the operators' side of personal data,
    which was only in SSSB's demonstration app: the list of open requests, finding a person by address, approving, pausing,
    resuming, a copy or an erasure for someone, the held notice's page, and finding an agreement acceptance again by
    address. A team admin may use the pause and the held notice, nothing else. Each is judged by the authorization scan in
    the kit, as a route of your own would be, and each refuses a method other than its own (a `GET` handler takes `HEAD`).

    **To adopt.** In an app with operators, mount each as a one-line re-export under `src/app/api/personal-data/`:

    ```ts
    // requests/route.ts
    export { openRequestsGET as GET } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // requests/[id]/route.ts
    export { heldNoticeGET as GET } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // requests/[id]/approve/route.ts
    export { approveErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // requests/[id]/pause/route.ts
    export { pauseErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // requests/[id]/resume/route.ts
    export { resumeErasurePOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // find/route.ts
    export { findPersonPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // people/export/route.ts
    export { copyForPersonPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // people/erase/route.ts
    export { eraseForPersonPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    // acceptances/route.ts
    export { findAcceptancesPOST as POST } from '@sssb/kit/server-lib/personal-data-operator-handlers'
    ```

    Each file holds its one export. Don't mount them under a fixed org source: they refuse everyone there.

    **Now deletable.** Routes copied from SSSB's demonstration app whose bodies compose `sessionScope` or `requireScope`,
    `authorize` on `PersonalDataRequest`, then the list, the lookup, `moveErasure`, `pauseRequest`, `askForCopy`,
    `askForErasure` or `findErasedPseudonyms`, and the tests of those bodies.

## 0.20.1

### Patch Changes

- 9330e5a: ### An in-process job that overruns the deliveries' window by up to 4 seconds no longer keeps erasures from starting

    **Kind.** operator

    **Action.** optional

    **What changed.** When the scheduled tick's earlier work runs past the deliveries' window, its personal-data windows
    now move later by as much, up to 4 seconds. That work includes a job that the in-process jobs runner runs inline for a
    schedule or a retry. Erasures may then start until 22 seconds and the erasure log's replay until 24.
    A due erasure now starts on a tick whose earlier work ended by 22 seconds. A copy of a person's data starts only when the
    tick reaches it by 21 seconds on the wall clock, as before, and the erasures, the replay and the exports' listing run
    ahead of it, so on a small deployment that is after a job that ended by about 19 seconds. A copy reached later waits for
    the next tick. The copy's own deadline, 27 seconds, does not move: in a tick whose windows moved, an export the tick
    reaches with under 6 seconds left before it makes no copy on that tick and stays due, with no attempt spent, and the
    tick's server log says so once (`export.deadline`). The run takes a new `exportMinBudgetMs` (a second unless given, as
    before), and its outcome's `reason` union widens with `'export.deadline'`: code that switches on it exhaustively needs a
    case for it. The app guide's job rules now say that under the in-process runner a job a schedule or a retry starts runs
    inside the tick and starves the tick's later work, for as long as that recurs, and that a long one belongs on the
    CodeBuild runner.

    **To adopt.** If one of your scheduled or retried job kinds takes more than a few seconds under `ports.jobs`
    `'in-process'`, run the app's jobs on the CodeBuild runner (`ports.jobs` `'codebuild'`, cutover row `job-runner`): the
    tick's job retries and webhook deliveries still get no time on a tick where such a job runs past their windows, and its
    personal-data work gets less. Run `pnpm exec sssb guide` to refresh your copy of the guide.

- b82db60: ### The `auth-second-factor` row and the guide say what a live run against Clerk showed

    **Kind.** operator

    **Action.** optional

    **What changed.** A required second factor has now run against a real Clerk instance, on an app's sandbox. The
    cutover row `auth-second-factor` that `sssb doctor` reads now says it ran live, except for a phone-only person and
    cancelling the step-up dialog. The guide no longer calls the security page's continue path unverified: Clerk counts a
    code given there with no new sign-in. It also says that in real mode a pending session's `fetch` was seen to answer 401
    `unauthorized`, not `second-factor-required`, so a client reads either 401 as a refusal.

    **To adopt.** Run `pnpm exec sssb guide` to refresh your copy of the guide. When you work the row on your own Clerk
    instance, the proof column of `docs/cutover-checklist.md` in SSSB's repository lists what that run covered and what is
    left.

    **Now deletable.** Nothing.

## 0.20.0

### Minor Changes

- 06fbeaa: ### A deployment's display time zone: `params.ui.timeZone`

    **Kind.** operator

    **Action.** optional

    **What changed.** `SssbApp` reads `params.ui.timeZone`, an IANA name such as `America/Chicago`, refuses one that is not
    (and any key under `ui` it does not know) at synth, and sets `DISPLAY_TIME_ZONE` on the server. The server throws on a
    `DISPLAY_TIME_ZONE` that is not a zone name. Left out, nothing is set and times render as before.

    **To adopt.** To show times in one zone to everyone whose team and profile set none, add
    `ui: { timeZone: 'America/Chicago' }` to `config/params.ts`. A deployment not built by `SssbApp` sets
    `DISPLAY_TIME_ZONE` itself. `pnpm dev` reads `DISPLAY_TIME_ZONE` alone, not `params.ui.timeZone`: set it in your dev
    environment to see the zone there. If your `config/params.ts` already has a `ui` block of its own and passes it to
    `SssbApp`, move or rename its keys: `SssbApp` now refuses any key under `ui` but `timeZone` and `theme`.

- 06fbeaa: ### A layered display time zone

    **Kind.** seam

    **Action.** optional

    **What changed.** SSSB shows times in a display time zone, with the zone's short name ("Dec 5, 2026, 12:30 PM CST"): the
    person's own (an IANA name, or "use my browser's zone"), else their team's, else the deployment's
    (`params.ui.timeZone`); with none set, every time renders exactly as before. SSSB's screens and the Simulator read it
    (emails, notification copy and schedule summaries keep their UTC days and times: safeinsights/sssb#460), and SSSB's
    next-intl request config gives it to next-intl as `timeZone`. Storage stays UTC. Four subpaths are new:
    `@sssb/kit/core/time-zone` (`isIanaTimeZone`, `resolveDisplayTimeZone`, `formatInstant`),
    `@sssb/kit/components/time-zone` (`DisplayTimeZoneProvider`, `useDisplayTimeZone`, `TimeZoneSelect`, `OrgTimeZoneCard`),
    `@sssb/kit/server-lib/display-time-zone` (`DisplayTimeZone`, `requestDisplayTimeZone`) and `@sssb/kit/db/org-time-zone`
    (`setOrgTimeZone`, `orgTimeZone`). `AuthUser` carries an optional `timeZone`, and `ProfileUpdate` takes one (`null` or
    `''` clears it); SSSB's auth adapters keep it beside the locale. `ProfileScreen` shows a time zone field when
    `initial.timeZone` is given. A team admin's change is audited as `org.time-zone-set`.

    **To adopt.** In the locale layout, wrap what sits inside `NextIntlClientProvider` in `DisplayTimeZone`:

    ```tsx
    import { DisplayTimeZone } from '@sssb/kit/server-lib/display-time-zone'

    ;<NextIntlClientProvider>
        <DisplayTimeZone>
            <MantineProvider theme={theme}>…</MantineProvider>
        </DisplayTimeZone>
    </NextIntlClientProvider>
    ```

    Without it SSSB's screens keep their old zones (the request config still sets next-intl's). To let a person choose, pass
    `timeZone: user.timeZone ?? ''` in `ProfileScreen`'s `initial` and send its values to `auth.updateProfile` as they are:
    `''`, the screen's "none of my own", clears the person's zone, as `null` does. To let a team's admins choose, add a
    route that authorizes `authorize(user, user.orgSlug, 'update', { type: 'Org', orgId: user.orgSlug })` and calls
    `setOrgTimeZone(db, { tenantId, orgId, timeZone, actorUserId: user.id })`, with `tenantId` from `tenantIdForSlug(db,
user.tenantSlug)` (`@sssb/kit/db/tenant-lookup`) and `orgId` from `orgIdForSlug(db, tenantId, user.orgSlug)`
    (`@sssb/kit/db/org-lookup`), and render `OrgTimeZoneCard` for them. Under a fixed org source the ordinary rule admits no
    one to update the `Org`: authorize on a subject of your own. An auth adapter of your own may leave `timeZone` out of
    `AuthUser`; one that takes it reads `''` as a clear, as `null`, since that is what `ProfileScreen` sends for "none of my
    own". If your catalogs have a top-level `timeZone` namespace of your own, rename it: the name is now the framework's,
    and the conformance suite's `i18n-partition` check fails an app namespace that takes a framework name.

    **Now deletable.** A hand-rolled `Intl.DateTimeFormat` with a hardcoded `timeZone` around SSSB's times.

- fc1baf3: ### A slot for your legal links on the sign-in and invitation screens

    **Kind.** seam

    **Action.** optional

    **What changed.** `SignInScreen`, `AcceptInviteScreen`, `AcceptInviteShell` and the static demo's `DemoShell` take an
    optional `legal` node, shown below the screen's card. Nothing renders without it. The content, any legal pages and any
    footer stay your app's.

    **To adopt.** Write a `'use client'` component of your own with your links or text, its copy and accessible names from
    your catalog, and pass it as `legal={<LegalLinks />}` in every branch of your sign-in and accept-invite pages and to
    `DemoShell` in your static demo.

    **Now deletable.** A copy or wrapper of SSSB's sign-in or accept-invite screen made only to put legal links on it.

- 7d3c70a: ### Audit rows you can show as one line: which job ran, labels for SSSB's verbs, and actor names

    **Kind.** seam

    **Action.** optional

    **What changed.** SSSB's audit rows now say which thing they acted on, in the row's `detail`: `schedule.fired` the
    `jobKind` and the fired job's `jobId`, `schedule.disabled` the `jobKind`, `webhook.delivered` and `webhook.dead` the
    `eventKind` and `endpointId` (with `attempts` where a delivery was tried, and a death's `reason`), and `membership.invited` the `role` offered.
    Rows written before the upgrade stay as they were. Two new subpaths make a row one readable line:
    `@sssb/kit/core/audit` (`describeAuditEvent`, with `auditActionLabel`, `auditWhich`, `auditActorLabel`,
    `resolveAuditActor` and `auditActorsOf` beside it, and `FRAMEWORK_AUDIT_ACTIONS`) labels SSSB's verbs from the
    framework catalog's new `auditTrail` namespace, in English and Spanish, and your own verbs from your catalog's
    `auditActions` namespace; `@sssb/kit/server-lib/audit-actors` (`loadAuditActors`) names actors from the members of the
    session's own org, after it authorizes reading that team's member list. An erased person's pseudonym is never looked
    up, and the line says "An erased person" without printing it.

    **To adopt.** Nothing breaks unless your app's catalog already has a top-level `auditTrail` namespace, which is now
    SSSB's: the conformance suite's `i18n-partition` check fails on it, so rename yours. To show your trail, read your
    org's `audit_events` rows inside `db.withTenant()` after authorizing, then
    `const actors = await loadAuditActors({ db, auth }, user)` (it throws `ForbiddenError` for a person who may not read
    the team's member list: check `canInActiveOrg(user, 'read', 'Membership')` first and pass `null` for them) and
    `describeAuditEvent(await getTranslations(), { orgId, actorUserId, action, detail }, actors)` for each row, with a
    translator that has no namespace. Label your own verbs, as plain text with no ICU arguments, under `auditActions` in
    `messages/en.json` and `messages/es.json` (`"auditActions": { "item": { "archived": "archived an item" } }`) and add
    `'auditActions'` to `APP_NAMESPACES` in `src/app-config/messages.ts`. If your routes record `job.submitted` or
    `agreement.accepted`, add `detail: { jobKind: kind }` and `detail: { version: agreement.version }` so those rows say
    which.

    **Now deletable.** A hand-written map from audit verbs to display text for SSSB's own verbs, and a lookup of each
    audit actor's id against the identity provider.

- 86bb486: ### A signed-out page and the static demo take the deployment's theme

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's locale layout calls `getTenantTheme(user?.tenantSlug)`, with no fallback slug, so a
    signed-out page takes the deployment's theme tokens and otherwise the first seeded tenant's, as before. It no longer
    imports `tenants`, and its authorization exemption no longer names it. Its static demo calls `getTenantTheme()`, so the
    demo shows the deployment's tokens too.

    **To adopt.** In `src/app/[locale]/layout.tsx`, drop the fallback slug and the `tenants` import, and in
    `src/demo-static/main.tsx` call `getTenantTheme()` and drop its `tenants` import. In
    `authz-exemptions.mjs`, remove `tenants` from the `[locale]/layout.tsx` entry's `names`: the conformance suite fails a
    listed name no page uses. Left as it is, your layout themes a signed-out page as the tenant it names, whose own seed
    tokens beat the deployment's.

    **Now deletable.** A fallback tenant slug passed to `getTenantTheme` in a layout or the static demo.

- 86bb486: ### Theme tokens from deployment config

    **Kind.** seam

    **Action.** optional

    **What changed.** A deployment can set its primary color and radius in config: `params.ui.theme`, which
    `getTenantTheme` reads through a new optional export of the identity seam, `themeTokens`, and `SssbApp` checks at synth.
    Each token is the tenant's own seed value, else the deployment's, else what it was before; it holds under every org
    source. `SeedTenant`'s `themePrimaryColor` and `themeRadius` are now optional, `getTenantTheme`'s slug may be left out,
    and the token types are published at `@sssb/kit/core/theme-tokens`. A conformance check, `theme-tokens`, fails an app whose
    `params.ui.theme` and `themeTokens` differ. With neither set, pages render as before and the check passes.

    **To adopt.** Add `config/theme.ts`:

    ```ts
    import type { ThemeTokens } from '@sssb/kit/core/theme-tokens'

    export const theme: ThemeTokens = { primaryColor: 'violet', radius: 'sm' }
    ```

    Put it under `ui` in `config/params.ts` (`ui: { theme }`, beside any `timeZone`), and in `src/app-config/identity.ts` write `export { theme as
themeTokens } from '../../config/theme'` (both are needed: the app renders the export, synth checks the parameter,
    and the conformance check holds them together). A tenant whose seed record sets a token keeps it, so leave the token
    out of the record of a tenant that should take the deployment's. Code of yours that reads `themePrimaryColor` or
    `themeRadius` from a `SeedTenant` must now allow for `undefined`.

    **Now deletable.** A seed record added or edited only to give a deployment its look; a hand-merged theme override
    around `getTenantTheme` for the primary color or radius.

### Patch Changes

- 06fbeaa: ### Migration 0027: an org's display time zone

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration 0027 adds `organizations.time_zone`, nullable text holding an IANA name's shape
    (at most 64 characters), and grants `app_user` UPDATE on it, which the existing update policy keeps inside the request's
    tenant. Every row starts without one, so nothing renders differently until an org admin sets it. The migration names
    only the table it alters, so it runs the same before or after your own migrations.

- 06fbeaa: ### The generated app shows times in the display time zone

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's locale layout (`src/app/[locale]/layout.tsx`) wraps what sits inside
    `NextIntlClientProvider` in `DisplayTimeZone`, its static demo (`src/demo-static/main.tsx`) gives
    `DisplayTimeZoneProvider` and next-intl the zone a `?time-zone=` in its URL names (none by default; it does not import
    `config/params.ts`, which would put every parameter in the bundle), and `config/params.ts` has `ui: { timeZone:
undefined as string | undefined }`.

    **To adopt.** Apply the same three changes to your app by hand; the seam entry "A layered display time zone" shows the
    layout's.

## 0.19.0

### Minor Changes

- 0f3a47b: ### A deployment can require a second factor of every session, or of some

    **Kind.** operator

    **Action.** optional

    **What changed.** `params.auth.secondFactor` (the server's `AUTH_SECOND_FACTOR`) says which signed-in sessions must
    have passed a second factor. `'off'` is the default, and nothing changes. `'all'` requires it of every session. With
    `{ some: { orgs?, roles?, people? } }`, a person's sessions need it when any scope matches any of their teams: `orgs`
    (team slugs), `roles` (the person's role in a team) and `people: true` (the app's own rule,
    `secondFactorRequiredFor`, exported from its abilities seam). A person covered in one team is covered in all of them,
    since some of what a session reaches is the person's across teams. Under `some`, standing in the operator org, whose
    manage-all reaches every team, always requires it. It is enforced in the auth port, on the server, from the
    session itself: Clerk's factor-verification age (`fva`), never whether the person has set a factor up. A session
    without one is nobody to the app, so every page, layout and API route treats it as signed out, and `requireUser`
    throws `SecondFactorRequiredError` (a 401). Only the security page and the simulated enrolment routes reach the person
    (`auth.pendingSecondFactor()`). A session passes only when the person also has a factor set up. Personal tokens
    and inbound mail have no session and are not covered. `SssbApp` refuses a setting that is half there or means nothing:
    `some` with no scope; under `orgSource: 'fixed'`, `orgs` or `roles`. The server refuses to start with `people: true`
    when the app exports no rule.

    **To adopt.** Leave it out (or `'off'`) to change nothing. To require it, set it in `config/params.ts`:

    ```ts
    auth: { tenancy: 'multi', orgSource: 'provider', secondFactor: 'all' }
    // or: secondFactor: { some: { orgs: ['ops'], roles: ['admin'] } }
    ```

    Then turn on Clerk's authenticator-app and backup-code strategies (cutover row `auth-dev`). Turn it on only once your app's security page is reachable by a person without a second factor (out of `(protected)`) and its sign-in page sends such a person there, which this release's scaffold change describes: until then, they are sent to sign in and cannot get past it. To name people,
    export `secondFactorRequiredFor` from `src/app-config/abilities.ts`
    (`SecondFactorRule`, from `@sssb/kit/ports/auth`) and set `people: true`. Name people by user id, never by email, and
    read through `ctx.db`: the module is bundled for the browser too, so it imports types only. Anything but `false`
    requires a second factor. Before you mint a personal token, approve a command-line sign-in, or grant anything that
    outlives the session, ask for a recent second factor where the setting covers the person:
    `if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })` (the entry "Ask
    for a recent second factor before a sensitive action").

    **Now deletable.** A hand-rolled check of `hasSecondFactor(user)` in a layout that sends people to the security page
    (it never covered API routes).

- 768684c: ### A new conformance check holds the security page where a pending person can reach it

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite gains `second-factor-page`. It fails unless a page serves `/[locale]/security`
    (route groups dropped), that page reads `auth.pendingSecondFactor` and neither `auth.requireUser` nor
    `auth.requireRole`, and no layout or template above it turns away a person who is not a user, with `redirect`,
    `permanentRedirect`, `unauthorized`, `forbidden`, `auth.requireUser` or `auth.requireRole`. App modules those layouts
    import are read too; under one that also wraps the sign-in page, a module counts only when it both reads the session
    and calls one of those
    `next/navigation` functions. It holds whether or not `params.auth.secondFactor` is set. The page rules now let a page call
    `auth.pendingSecondFactor()`, and the authorization scan no longer counts `authorize` over a call that names it, or
    that reads SSSB's `auth` by a key not written out.

    **To adopt.** Your CI fails this check on upgrade, whatever the setting, until the security page meets it:

    1. Move the page out of `(protected)`, to `src/app/[locale]/(account)/security/page.tsx`, under a layout that turns
       nobody away (the starter's `(account)/layout.tsx` sets the locale and renders its children).
    2. In the page, read `const user = await auth.getCurrentUser()`, then
       `const pending = user ? null : await auth.pendingSecondFactor?.()`, and send the person to sign in only when both
       are null. Never call `auth.requireUser()` or `auth.requireRole()` there.
    3. Copy the rest from the starter's `src/app/[locale]/(account)/security/page.tsx` and its `security-glue.tsx` (the
       entry "A person who still needs a second factor can set one up, and is told so everywhere").

    For an app with no security page that will never require a second factor, opt out by name with the reason instead:
    `optOut: { 'second-factor-page': '<why>' }` in `src/sssb.conformance.test.ts`.

- 768684c: ### A person who still needs a second factor can set one up, and is told so everywhere

    **Kind.** scaffold

    **Action.** required

    **What changed.** For `params.auth.secondFactor`. The security page moves from `(protected)` to a new `(account)`
    group whose layout turns nobody away, and serves a person whose session lacks a required factor: the screen says one is
    required, offers set-up, then a code from the new authenticator app (`SecondFactorClient.verify()`, the step-up's
    check) to continue in the same session, with "Sign in again to finish" beside it as the fallback (and alone for a person
    whose one factor is a phone), and returns them to `returnTo`. The sign-in page sends such a person there, and `respond.ts` answers
    `SecondFactorRequiredError` with 401 `{ error: 'second-factor-required' }` and `SecondFactorStepUpError` with 403
    `{ error: 'second-factor-step-up', maxAgeMinutes, enrol }`. `SecurityScreen` takes `pending` and
    `homeHref`, `AccountRefused` takes `reason` and `securityHref` (given no reason, it now names both causes, another
    site's account or a missing second factor, and links to the security page), and real mode has `RealPendingSecurityScreen`
    (`@sssb/kit/adapters/real/pending-security-screen`). The static demo's world takes a `secondFactor` option. The
    starter gains a `second-factor-required` Playwright project on a server of its own, which serves a production build:
    a local `pnpm test:e2e` now builds the app once. The security page no longer carries the app's header. `sssb remove-items` (`@sssb/tools`) follows the starter's
    static demo, which takes the option from `?second-factor=all`.

    **To adopt.** Required for an app that turns the setting on; the security page's move is required either way by the
    `second-factor-page` check. Copy the starter's `src/app/[locale]/(account)/` directory in place of
    `(protected)/security/`. In `signin/page.tsx`, before showing a refusal:

    ```ts
    const refusal = await auth.refusal?.()
    if (refusal?.reason === 'second-factor-required') {
        redirect(`/${locale}/security?returnTo=${encodeURIComponent(target)}` as Route)
    }
    ```

    Pass the reason on to the refusal screen, or it no longer says the account belongs to another site: `<AccountRefused
reason={…}>` in your glue, `<RealAccountRefused reason={refusal.reason} />` in real mode.

    In `src/app/api/respond.ts`, before the `AuthRequiredError` line:

    ```ts
    if (error instanceof SecondFactorRequiredError) {
        return Response.json({ error: 'second-factor-required' }, { status: 401 })
    }
    ```

    and, before the `ForbiddenError` line:

    ```ts
    if (error instanceof SecondFactorStepUpError) {
        return Response.json(
            { error: 'second-factor-step-up', maxAgeMinutes: error.maxAgeMinutes, enrol: error.enrol },
            { status: 403 },
        )
    }
    ```

    Add `secondFactor: 'off' as const` to `params.auth` in `config/params.ts`. A spec that signs out from the security
    page goes back to the app first (`security-home`). The e2e project is optional: copy it from the starter's
    `playwright.config.ts` with `tests/e2e/second-factor-required.spec.ts`.

    **Now deletable.** A layout or client guard of your own that sends people without a second factor to the security page.

- cf83051: ### Ask for a recent second factor before a sensitive action

    **Kind.** seam

    **Action.** required

    **What changed.** `requireRecentSecondFactor(user, { maxAgeMinutes })` (`@sssb/kit/server-lib/second-factor`) throws
    `SecondFactorStepUpError` (`@sssb/kit/ports/errors`, a `ForbiddenError`) unless the session passed a second factor that
    recently. It reads the session itself (Clerk's `fva`), never a fresh password, and carries `enrol` for a person with
    no authenticator app (nothing set up, or a phone alone, which a step-up cannot ask for). `SecondFactorClient` gains `verify()`, which proves a factor now on SSSB's own screen and refreshes the
    session. `useSecondFactorStepUp` (`@sssb/kit/components/auth/second-factor-step-up`) asks for the code in a dialog when a
    call is answered 403 `second-factor-step-up`, then makes the call once more. `useRealSecondFactorClient()`
    (`@sssb/kit/adapters/real/security-form`) is the real client outside the security screen. Where a deployment requires a second factor of the caller (`params.auth.secondFactor`), SSSB's personal-data helpers ask for one in the last ten minutes before a copy is asked for or downloaded, and before an erasure is asked for, approved or resumed. A `SecondFactorClient` of your own needs `verify()`.

    **To adopt.** Required for an app with a `SecondFactorClient` of its own, which needs `verify()`, and for an app that
    turns `params.auth.secondFactor` on, whose personal-data routes now answer the step-up: map the error in `respond.ts`
    (the entry "A person who still needs a second factor can set one up, and is told so everywhere" gives the block) and
    send those calls through `useSecondFactorStepUp`. For the download, which the browser navigates to, have the route
    answer `await stepUpForPersonalData(user)` alone (a 204) when asked with `?check`, call that through `run(...)` first,
    then navigate; the entry "Your screens ask for the second factor a sensitive action needs" walks through both.
    Elsewhere it is optional: before an action that outlives the session (a personal token, a command-line sign-in's
    approval, a role granted, an invitation, a webhook endpoint), ask for it on the route's own path after
    `authorize(...)`, where the deployment requires a second factor of the person:

    ```ts
    if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })
    ```

    Called without the guard it is the stricter choice: it asks every person on that route, with the setting off too, and
    sends one with no authenticator app to set one up first.

    In the component that makes the call, wrap it: `const { run, dialog } = useSecondFactorStepUp(client, { securityHref })`,
    then `await run(() => fetch(...))`, and render `dialog`. The client is `simulatedSecondFactorClient()`
    (`@sssb/kit/adapters/fake/second-factor-client`) in simulated mode. In real mode it is `useRealSecondFactorClient()` in
    a component that may import the real adapter; a component that loads it with `import()` (one that also serves
    simulated mode) cannot call a hook of it, so it renders `RealSecondFactorClientBridge` from the same module and keeps the
    client it hands back, as the starter's `src/app/[locale]/step-up-glue.tsx` does.

    **Now deletable.** A hand-rolled re-authentication before a sensitive action, or Clerk's reverification modal opened by
    the app.

- e3e7643: ### Your screens ask for the second factor a sensitive action needs

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's screens now answer a step-up. Personal-data calls go through `run` from the new
    `src/app/[locale]/step-up-glue.tsx`, which asks for a code in SSSB's dialog, and the copy download is checked first with
    `?check` before the browser navigates to it. `RealSecondFactorClientBridge` (`@sssb/kit/adapters/real/security-form`)
    hands the real client to a component that loads it with `import()`. The static demo asks for a recent second factor before a webhook endpoint or an invitation where it requires one. `YourDataSection`'s `onDownload` may return a promise, and a rejection shows the section's error; `WebhookEndpointsCard` keeps the form and says so when `onCreate` rejects (new copy `webhooks.createFailed`). The
    starter's static-demo budget (`check:demo-size`) is 1010000, for the dialog (its `DEMO-SIZE.md` says why).

    **To adopt.** Nothing while `params.auth.secondFactor` is off. Before you turn it on, required, since your
    personal-data routes then answer a step-up that your screens must act on:

    1. Copy the starter's `src/app/[locale]/step-up-glue.tsx`, and in your profile page pass `simulated={isSimulated}` and
       `locale` to the glue.
    2. In the glue, send each personal-data `fetch` through `run(...)` and render `dialog`.
    3. In the copy's download route, import `stepUpForPersonalData` from `@sssb/kit/server-lib/personal-data-routes`, and
       after your `authorize(...)` and before `redirectToCopy`, add:

    ```ts
    if (new URL(request.url).searchParams.has('check')) {
        await stepUpForPersonalData(user)
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
    }
    ```

    4. In the glue's download, call `run(() => fetch(url + '?check', { cache: 'no-store' }))` and navigate only on a 204.

    Do the same for any action of your own that asks for a recent second factor.

    The real-mode path runs on code that has not been run against a real Clerk instance (cutover rows `auth-dev` and
    `auth-second-factor`).

    **Now deletable.** A hand-rolled "sign in again" step before a sensitive action.

## 0.18.0

### Minor Changes

- 29933b6: ### Bind every org row to its identity-provider organization, or its team is locked out

    **Kind.** operator

    **Action.** required

    **What changed.** Under the provider's org source (`params.auth.orgSource` `'provider'`, the default), a person now
    stands in an org only through the identity provider's organization whose id is stored on the org's row
    (`organizations.provider_org_id`, migration 0026). Until now the org was matched by slug alone, so anyone who could
    create a provider organization with the slug of an org row no organization held yet (the operator org before you
    created it in the provider) became that org's admin, with the operator org's manage-all. **After this upgrade every
    existing row is unbound, and an unbound row gives nobody standing in its team, its operators included**: everyone in
    it acts in no team (role `none`), it is missing from the team switcher, credentials (personal tokens, inbound mail)
    have no standing in it, and its member list is empty, until you bind it. A row bound to one organization refuses
    every other, no request ever binds or rebinds a row, and a refused session or credential is recorded as an
    `org.binding-refused` audit event in the team (once per process for each provider organization, naming the first person
    refused). A fixed org source (`'fixed'`) has no provider organizations and is unaffected.

    **To adopt.** As soon as migration 0026 has run, bind each org row, as the database owner (the role that runs
    migrations, never the app's role). Find each organization's id in your identity provider: for Clerk, the `org_…` id on
    the organization's page in the dashboard, or the `id` that Clerk's Backend API returns for `GET /v1/organizations/<slug>`.
    That is whichever organization holds the slug now, which may be a look-alike someone made before you: check it is
    yours (who created it, when, and who its members are) before you bind. Never bind from the `providerOrgId` an
    `org.binding-refused` audit event names: that is the organization that was refused, which may be the look-alike. Then:

    ```sql
    UPDATE organizations
    SET provider_org_id = 'org_...'
    WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'your-tenant')
      AND slug = 'your-team-slug'
      AND provider_org_id IS NULL;
    ```

    Expect `UPDATE 1` for each row, and list the unbound ones with
    `SELECT slug FROM organizations WHERE provider_org_id IS NULL`. A row you insert for a new team, as the owner, takes the id in
    the same `INSERT`. The app's role holds no grant on the column, so a team your app creates at request time is unbound,
    and gives nobody standing, until you bind it. (Neither SSSB nor its starter creates teams from a request. A grant would
    have let one tenant's request bind its own row to another tenant's provider organization first, which the unique
    constraint would then keep that tenant's operator from binding.)
    To correct a binding, set it to NULL and bind it again, as the owner. In your identity provider, turn off members
    creating organizations unless your app needs it (for Clerk, the dashboard's Organizations settings). Add the cutover row
    `auth-org-binding` to your checklist: `sssb doctor` reports a checklist that does not mention it. Simulated worlds need
    nothing: the seed binds its orgs, including those in an existing `.data`.

    **Now deletable.** Nothing.

### Patch Changes

- 29933b6: ### Migration 0026: an org row's identity-provider organization id

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration 0026 adds `organizations.provider_org_id`, nullable text of 1 to 255 characters,
    unique across every tenant (one provider organization stands for at most one row), and grants `app_user` nothing on it, so a
    request can never bind, rebind or unbind a team: the table's owner binds one. The migration names only
    the table it alters, so it runs the same before or after your own migrations. What it means for a deployment, and the
    binding you must do, is the operator entry "Bind every org row to its identity-provider organization".

## 0.17.0

### Minor Changes

- 6b0db36: ### A simulated-only form route may take a sibling host's same-site form post: `siblingsOf`

    **Kind.** seam

    **Action.** optional

    **What changed.** `refuseCrossSiteAcceptingForms` (`@sssb/kit/server-lib/cross-site`) takes one option,
    `{ siblingsOf: '<parent domain>' }`. With it, a same-site POST passes when it is a form navigation
    (`Sec-Fetch-Mode: navigate`) to a route addressed on a host exactly one label under the parent, its `Origin` is `null`
    or such a host on the app's own scheme and port, and its `Referer`, if any, is one label under the parent too. Every
    other same-site post, and every cross-site one, is still a 403. The parent has at least two labels: a single label,
    `localhost` included, is a public suffix to browsers, so its hosts are cross-site to each other. The conformance
    suite's `authz-mutations` check accepts the option only as a string literal parent domain, and only where it accepts
    the guard: right after the simulated-mode 404. New beside it: `parentDomainProblem` (what a parent may be), and
    `addressedHost` in `@sssb/kit/adapters/edge-headers` (the host a request was addressed to: `Host`, or behind `SssbApp`
    the forwarded host, never `PUBLIC_ORIGIN`).

    **To adopt.** Serve the hosts as `<name>.<app>.localhost` in dev and e2e (`list.app.localhost`), not
    `<name>.localhost`. In the simulated-only route a sibling posts to, right after the simulated-mode 404, write
    `const refused = refuseCrossSiteAcceptingForms(request, { siblingsOf: 'app.localhost' })`, then
    `if (refused) return refused`, with your parent domain as a literal. A post with `Origin: null` names no host, so any
    page of the parent's site can send one: another local program serving hosts under `app.localhost`, or, under a
    subdomain other products share, their pages. Choose a parent that is the whole site.

    **Now deletable.** A stand-in route that answers a sibling host's form post without SSSB's guard, or an opt-out of
    `authz-mutations` taken for one.

## 0.16.0

### Minor Changes

- 7d235fd: ### The static demo's world keeps each person's second factor

    **Kind.** seam

    **Action.** optional

    **What changed.** The static demo's world (`@sssb/kit/demo-static/*`) keeps each person's second factor in memory. Its sign-in asks a person with an authenticator app for a code: `DemoWorld.signIn` may now answer a challenge instead of signing in, and the new `verifySignIn` takes the code. `DemoWorld` also gains `secondFactorState`, `secondFactorClient` and `authenticatorCode`; `DemoShell` has a `security` route and menu item, and its Simulator's People tab shows the app's current code. The security screen reads the state again when a proof step is cancelled.

    **To adopt.** Nothing is required for a static demo built on `DemoShell`. An app that calls `world.signIn` itself may get a challenge back: pass `onVerify={world.verifySignIn}` to `PeoplePicker`.

    **Now deletable.** A demo sign-in that never asks for a second factor.

- 54eae71: ### The security screen runs on Clerk in real mode

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/adapters/real/security-form` exports `RealSecurityScreen`, the security screen over Clerk's client: a person sets up an authenticator app (with backup codes shown once), removes it, and replaces their backup codes, each removal and replacement only after proving it is them on the screen's own step, never Clerk's. A person who already held backup codes when setting up an app is given a new set as the set-up finishes, so codes issued before a removal stop working, and removing the last factor retires a set the identity provider keeps. `RealUserMenu` takes an optional `securityHref`, which adds a security entry to the header menu. The `real-auth-provider` conformance check now counts the security form, so a page that renders it needs `RealAuthProviders` in a layout above it.

    **To adopt.** In real mode, render `RealSecurityScreen` from `@sssb/kit/adapters/real/security-form` (loaded with `import()` when `!isSimulated`) on a page under the layout that mounts `RealAuthProviders`, passing `initial={user.secondFactor}` for the signed-in user (optional: SSSB's adapters always set it, and left out the screen opens on no factor). A page reads only the session, so it imports nothing else for this. `onChanged` is a function, which a server page cannot hand a client component: to refresh the page after a change, render `RealSecurityScreen` from a client component of your own that passes it. Pass that page's path to `RealUserMenu` as `securityHref`. In the Clerk dashboard, enable the authenticator application and backup code multi-factor strategies.

    **Now deletable.** A hand-written enrolment page over Clerk's `createTOTP`, `verifyTOTP`, `disableTOTP` and `createBackupCode`, or a page that embeds Clerk's `<UserProfile>` only for its security section.

- d74f67e: ### The starter's security page and its menu links

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter gains a security page, `src/app/[locale]/(protected)/security/` (`page.tsx` and `security-glue.tsx`): a person sets up an authenticator app, is shown backup codes once, and can replace the codes or remove the app, proving it is them again first. Simulated mode runs `SecurityScreen` over the Simulator's routes; real mode loads `RealSecurityScreen` with `import()`. The page passes the signed-in user's `secondFactor` through as it is and imports nothing for it. The header's user menu links to it (`onSecurity` in `header-glue.tsx`, `securityHref` on `RealUserMenu` in the protected layout). The starter's demo size budget moves to 980000 bytes (from 0.15.0's 910000), for the screen and its QR code on top of the personal-data screens.

    **To adopt.** Optional. In simulated mode, apply this release's dev sign-in scaffold change (the route and the picker glue) first: without it, a person who sets up an app on the page is sent on still signed out at every later sign-in. To offer the page in an app generated earlier, copy the starter's `src/app/[locale]/(protected)/security/` directory into the app, then in `header-glue.tsx` pass `onSecurity={() => window.location.assign(`/${locale}/security`)}` to `UserMenu`, and in the protected layout pass `securityHref={`/${locale}/security`}` to `RealUserMenu`. An app with a profile page passes `onSecurity` and `secondFactor={user.secondFactor}` to `ProfileScreen`. In real mode, turn on the identity provider's authenticator-app and backup-code strategies first.

    **Now deletable.** A hand-written page or component that walks a person through adding an authenticator app and backup codes over the identity provider's hooks.

- a942552: ### A security screen for setting up, removing and renewing a second factor

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/components/auth/security-screen` exports `SecurityScreen({ client, initial, onChanged? })`: a person sets up an authenticator app (a QR code, its secret as text, a code that proves the app has it), is shown backup codes once, and can remove the app or replace the codes, proving it is them again whenever the client asks. It is vendor-free and takes a `SecondFactorClient` (`@sssb/kit/ports/second-factor`) as a prop. `initial` is optional: left out, the screen opens on no factor, as an absent `AuthUser.secondFactor` reads. The sign-in's second step (`SecondFactorStep`) now normalises a backup code before it reaches the identity provider, as the backup-codes panel shows it: lower case, with spaces and hyphens taken out, where it used only to trim the ends; a real-mode app whose provider issues codes with capitals or hyphens should check a sign-in with one before upgrading. `UserMenu` takes an optional `onSecurity`, a "Security" item between Profile and Sign out. `ProfileScreen`'s Security card is now a status line and a Manage button, shown only when the app passes `onSecurity` (and optionally `secondFactor`): the placeholder card ("arrives in a later slice") and its `data-testid="security-soon"` are gone, so an app that passes neither sees no Security card, and a spec of its own that looked for that test id finds nothing. `qrcode.react` joins `@sssb/kit`'s dependencies, and the framework catalog gains the `auth.security*`, `auth.confirmIdentity*`, `profile.securityStatusOff`, `profile.securityStatusOn` and `profile.securityManage` keys in English and Spanish and loses `profile.securitySoon`.

    **To adopt.** Nothing is required. To offer the screen, mount `SecurityScreen` on a page of your own (from `@sssb/kit/components/auth/security-screen`) with a `SecondFactorClient` and, optionally, the person's state (`initial={user.secondFactor}`), pass `onSecurity` to `UserMenu` and `ProfileScreen` to link to it, and pass `onChanged` to refresh what the page shows.

    **Now deletable.** A hand-rolled page that walks a person through adding an authenticator app, showing its QR code and one-time backup codes, over an identity provider's own hooks.

- 6d28507: ### The simulated identity provider sets up second factors, and its sign-in asks for one

    **Kind.** seam

    **Action.** optional

    **What changed.** In simulated mode a person can now set up an authenticator app, remove it and renew their backup codes: `simulatedSecondFactorClient()` (`@sssb/kit/adapters/fake/second-factor-client`) is the `SecondFactorClient` over the Simulator's routes, which act on the signed-in person alone, check each code once, spend each backup code on use, and lock a person out for five minutes after five wrong codes. Removing the authenticator and renewing the codes always ask for a code first. `devSignIn(personId, proof?)` (`@sssb/kit/adapters/fake/auth`) now answers how the sign-in ended: a person who has set up an authenticator is signed in only with a code it takes, and otherwise gets `needs-second-factor` with the factors to choose from, and no session. `PeoplePicker` takes an optional `onVerify(personId, kind, code)` and shows the second step when `onPick` resolves `{ secondFactor }`; `pickerChallenge(body)` reads a dev sign-in route's answer into that. The Simulator's People tab shows the current code of a person's authenticator, so the step can be walked without a phone. The framework catalog gains `auth.pickerTooManyAttempts` and `simulator.peopleAuthenticatorCode` in English and Spanish. The Simulator's "become this person" and a demo preset's viewpoint still sign in without a code.

    **To adopt.** Nothing is required until people in your simulated world set up a second factor. Then apply this release's scaffold change to your dev sign-in route and picker glue (the scaffold entry says how). A route that calls `devSignIn(personId)` and ignores its answer writes no session for such a person: they are never signed in without a code. Code that implements `SecondFactorClient` itself answers `removeAuthenticator` and `regenerateBackupCodes` with `confirm` or `refused` first, as `SecondFactorChallenge` requires.

- c48bd1c: ### AuthUser says which second factors a person has, and SSSB ships a pure-TypeScript TOTP

    **Kind.** seam

    **Action.** optional

    **What changed.** `AuthUser` gains an optional `secondFactor` (`{ factors, backupCodes }`), read from the identity provider by both of SSSB's auth adapters and carried through a single tenancy and a fixed org source. `hasSecondFactor(user)` (`@sssb/kit/core/second-factor`) is the way to read it: fail-closed (absent means no factor) and backup codes never count, since a code only stands in for a factor. `@sssb/kit/core/totp` holds RFC 6238 time-based codes, base32 and the `otpauth://` URI in plain TypeScript, so one module runs on the server and in the static demo, and `@sssb/kit/testing/e2e` exports `totpCode` for a Playwright spec. `@sssb/kit/ports/second-factor` adds the types of `SecondFactorClient`, the browser-side port through which a person sets up and removes an authenticator app and renews their backup codes. Its `removeAuthenticator` and `regenerateBackupCodes` always begin by asking for proof (`SecondFactorChallenge`: `confirm` or `refused`, never `done`), and a refusal says `invalid-code`, `too-many-attempts` or `failed`.

    **To adopt.** Nothing is required. To act on it, read `hasSecondFactor(user)` from `@sssb/kit/core/second-factor` on the user `auth.getCurrentUser()` or `requireUser()` returns, for example to ask a person without one to set one up. An app-supplied auth stand-in may leave the field out: it reads as no second factor. A Playwright spec that needs the current code for a secret imports `totpCode` from `@sssb/kit/testing/e2e`. The app guide (`pnpm exec sssb guide`) now says how to read it and where changes to it go: rerun the command and review the diff.

    **Now deletable.** A hand-rolled TOTP or base32 helper, or an `otplib`-style dependency, used to check or generate authenticator codes.

### Patch Changes

- d2361d7: ### A simulated erasure that stopped part-way finishes on the next run

    **Kind.** none

    **Action.** none

    **What changed.** In simulated mode, an erasure that deletes the account (`AUTH_ACCOUNT_ERASURE=delete`) and stopped after the fake identity provider had marked the account deleted now finishes on its next run: the person's invited record, their profile edits, the Simulator's state of them and their second factor are removed then, where before a retry found the account gone and left them.

- 7639753: ### An erasure that deletes the account forgets its second factor

    **Kind.** none

    **Action.** none

    **What changed.** In simulated mode, an erasure that deletes the account (`AUTH_ACCOUNT_ERASURE=delete`) now also drops the person's second factor from the fake identity provider: the authenticator's secret, the backup-code hashes and any lockout. An erasure that keeps the account leaves its factor, as the provider's account keeps it. The static demo's erasure, which always removes the person, drops theirs too. A Simulator snapshot neither saves nor restores the fake provider's second factors, as it does not its invitations or its erasure overlay: a restore leaves who has a factor, the steps their codes were taken at and any lockout as they are (only a world reset clears them), so an erased person's factor never comes back.

## 0.15.0

### Minor Changes

- 6b12062: ### The auth port finds, un-invites, removes and deletes an account

    **Kind.** seam

    **Action.** required

    **What changed.** `AuthPort` gains five methods for personal-data requests (ADR-0016): `findAccount(tenantSlug, { id }
| { email })`, which throws `AmbiguousAccountError` (`@sssb/kit/ports/errors`) when two accounts of the tenant hold the
    address; `revokeInvites(email, orgSlugs)`, which revokes the pending invitations to one address (`email` is a single
    string, not a list) in each of the given orgs; `memberOrgs(tenantSlug, userId, orgSlugs)`, which of the given orgs the account
    belongs to; `removeFromOrgs(tenantSlug, userId, orgSlugs)`; and `deleteAccount(tenantSlug, userId, orgSlugs)`. Each is
    confined to the tenant it is given, and none authorizes anything. An erasure calls `revokeInvites` once per address
    and team, a few calls at once, so a double must not lose a revocation when two calls overlap.

    **To adopt.** A test double of your own typed as `AuthPort` needs the five methods: it no longer compiles without them.
    The setting that says what an erasure does to the provider's account has its own entry.

- c646159: ### An erasure log in storage, its key, and the replay after a backup restore

    **Kind.** operator

    **Action.** required

    **What changed.** Every finished erasure now writes an entry to storage at
    `personal-data-log/<tenant id>/<request id>.json`, holding keyed hashes of the person's id and addresses (under the new
    secret `ERASURE_LOG_KEY`), the evidence pseudonym and the day, and nothing in the clear. The scheduled tick reads the log
    and erases again anyone a database restore brought back, under the same pseudonym (its answer gains `erasureReplay`).
    `findErasedPseudonyms` (`@sssb/kit/server-lib/personal-data`) finds the pseudonym of a disputed agreement acceptance
    from the address a person gives. A real deployment that uses storage now requires the key; `SssbApp` creates it in
    Secrets Manager and gives the server its ARN, `ERASURE_LOG_KEY_SECRET_ARN`, and `@sssb/tools`' deployment check
    (`secretGrantProblems`) now allows the server's read on that one secret beside the cluster's own, and nothing more.

    **To adopt.** On `SssbApp`, deploy the stack (`cdk deploy`) before the new server code: it creates the secret and sets
    the variable. Elsewhere, set `ERASURE_LOG_KEY` on the server to a random string of at least 32 characters, from a
    secret store, and keep it: an erasure logged under a lost or rotated key is never replayed after a restore. Every process that boots the real
    registry with storage needs the key, or the ARN and the right to read it: the server, and a CodeBuild job runner too;
    `@sssb/tools`' deployment check accepts the read on the server's role alone, so a stack whose runner is given the key
    fails it until safeinsights/sssb#405 is settled.
    With `params.ports.storage` `none`, nothing is required and no log is kept. Then work through the cutover rows
    `erasure-log-key` and `erasure-restore-drill`, and say in your privacy notice how long database backups are kept.

- 6ae3252: ### A copy of a person's data

    **Kind.** seam

    **Action.** required

    **What changed.** A person can be given a copy of their data. `requestExport` and `downloadExport` join
    `@sssb/kit/server-lib/personal-data`; the scheduled tick builds the copy (a zip of JSON sections, the app hook's files
    and a README), stores it, tells the person by a new notification, `personal-data.export-ready`, and deletes it after
    seven days. A copy is made only where the app uses storage: under storage `none`, `requestExport` refuses and
    `sssb doctor` (`@sssb/tools`) reports that export is unavailable. Every entry in an app's personal-data inventory says
    what it exports: `export` is required, with no `null`. The conformance suite's `personal-data` check builds each seed person's
    copy and fails one that misses a row that names them, holds a row that does not, or holds another seed person's id or
    address outside the rows that name them. A new ability action, `download`, admits only the person whose copy it is,
    never an operator.

    **To adopt.** Give every entry of `src/app-config/personal-data.ts` an `export` with a section and an explicit column
    list, never a secret:

    ```ts
    export: { section: 'items', columns: ['id', 'org_id', 'title', 'created_at'] },
    ```

    and give each section a title and a description in both catalogs, under your app's own namespace
    `personalDataSections`:

    ```json
    "personalDataSections": { "items": { "title": "Items", "description": "The items you created." } }
    ```

    adding `personalDataSections` to your app's namespace list. Name no two sections alike but for case, and none like one
    of the framework's (`notifications`, `activity` and the rest) but for case. If your `export` hook returns sections or
    files, hold them to the same rule; its file paths are relative, each once, ignoring case. Read the guide's "Personal data" section for the routes.

    **Now deletable.** A hand-written script that gathers a person's rows into a file for a data-access request.

- 4530aa2: ### A required personal-data inventory, and the erasure service

    **Kind.** seam

    **Action.** required

    **What changed.** A new required seam module, `@sssb/app-config/personal-data`, exports `personalData:
AppPersonalData` (`@sssb/kit/core/personal-data`): the app's policy for erasing a person and for giving a person a copy
    of their data, and every table of the app classified. The conformance suite's new `personal-data` check fails a table
    the inventory does not classify, an entry `app_user` cannot carry out, and an erasure of a seed person that leaves
    their id or an address behind or changes anyone else's rows. The service that carries an erasure out is
    `@sssb/kit/server-lib/personal-data` (`requestErasure`, `approveRequest`, `pauseRequest`, `resumeRequest`,
    `cancelRequest`, `runPersonalDataRequest`), and the scheduled tick resumes due requests in a drain of its own (its
    answer gains `personalData`). New ability actions `erase`, `export`, `approve`, `pause`, `resume` and `cancel`, a new base
    subject `PersonalDataRequest`, a framework notification kind `personal-data.erasure-held`, and six audit verbs.
    `User` is now an administrative subject: `User: update` needs a session, as `Membership` and `Org` do.

    **To adopt.** Write `src/app-config/personal-data.ts`. For each table your migrations create, either list it in
    `tables` (which columns name the person, by `id` or `email`; what each kept column becomes: `pseudonym`, `unlinked`,
    `blank` or `null`; whether rows are kept or deleted; and what goes into the person's copy), or name it in
    `noPersonalData`, or in `covers` when your `erase` hook takes care of it:

    ```ts
    import type { AppPersonalData } from '@sssb/kit/core/personal-data'

    export const personalData: AppPersonalData = {
        policy: { selfErase: 'immediate', holdDays: 14, notifyDuringHold: 'operators', selfExport: true },
        tables: [
            {
                table: 'items',
                match: { created_by_user_id: 'id' },
                erase: { created_by_user_id: 'unlinked' },
                rows: 'keep',
                export: { section: 'items', columns: ['id', 'title', 'created_at'] },
            },
        ],
        noPersonalData: [],
        covers: [],
    }
    ```

    An app with no personal data of its own writes `tables: []` and lists its tables in `noPersonalData`. A table that
    refuses `app_user` the UPDATE or DELETE its entry needs either gets the grant, or an eraser generated by its migration
    (`createPersonEraser`, `@sssb/kit/db/person-eraser`) and `eraser: 'generated'` in its entry. A person acting
    through another credential than a session who was authorized on `User: update` now needs a session, unless the app
    widens `User` to that credential (`nonSessionAdministration`); erasing and exporting oneself always need one. Read the guide's "Personal data" section.

    **Now deletable.** A hand-kept list of the tables and columns that hold a person's data, and a script that erases a
    person from them by hand.

- 0037343: ### Screens for a person's data, the routes' helpers, and the Simulator's clock

    **Kind.** seam

    **Action.** optional

    **What changed.** Three router-agnostic screens, with copy in both catalogs and Ladle stories:
    `@sssb/kit/components/personal-data/your-data-section` (`YourDataSection`: ask for a copy and download it, erase with the
    address typed in full, see a held erasure's date and cancel it; what it offers follows the policy),
    `.../requests-screen` (`PersonalDataRequestsScreen`, for operators: find a person by address, list the open requests,
    approve, pause with a reason, resume and cancel, ask for someone's copy, start someone's erasure, find a disputed
    agreement acceptance; it has no download) and `.../held-notice-screen` (`PersonalDataHeldNoticeScreen`, where a team
    admin pauses a held erasure). Their view models are `@sssb/kit/core/personal-data-view`; the server builds them with
    `@sssb/kit/server-lib/personal-data-views`, and `@sssb/kit/server-lib/personal-data-routes` gives a route the service's
    dependencies, the session's tenant and org, and the person's own view. `NotificationBell` takes an optional `hrefFor`,
    so a notice can link to a page. The Simulator's clock advance and run-due now run due erasures and copies, and the
    replay after a restore, as the scheduled tick does.

    **To adopt.** Nothing breaks. An app with people to erase adds routes in the shape the generated app's
    `src/app/api/personal-data/` shows (each opens with `withPortErrors(request, …)`, authorizes on its own path, then calls
    `@sssb/kit/server-lib/personal-data`) and mounts `YourDataSection` on its profile page; the guide's "Personal data"
    section says how, and the `personal-data` recipe in SSSB's repository composes the routes, the hook and an outside tool.

### Patch Changes

- d219103: ### What an erasure does to the identity provider's account

    **Kind.** operator

    **Action.** optional

    **What changed.** A new auth setting, `params.auth.accountErasure` (`AUTH_ACCOUNT_ERASURE`), says what an erasure does
    to the identity provider's account: `'keep'` (the default) leaves it and removes only your app's footprint (its
    memberships of your teams, its invitations, the team it last had open); `'delete'` deletes it, unless the account also
    belongs to an org outside your tenant's. Under a fixed org source (`params.auth.orgSource: 'fixed'`, a single tenancy)
    your tenant has no provider orgs to place an account by, so `'delete'` deletes only an account whose tenant claim names
    your tenant, and keeps one that claims none, which on a shared instance may be another product's user, as under
    `'keep'`; set the claim on your people's accounts if you want theirs deleted. Under the provider's org source the
    account's orgs decide, claimed or not. `SssbApp` checks the value at synth, and the server at boot.

    **To adopt.** Nothing, unless you want erased accounts deleted from your identity provider: set
    `params.auth.accountErasure: 'delete'` in `config/params.ts`, and only if your app owns its provider instance (never on
    one shared with another product).

- d219103: ### An erasure deletes the notices of its own hold (migration 0024)

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration 0024 replaces `sssb_erase_person` so that an erasure deletes the notices other
    people received while it was held (`personal-data.erasure-held` whose payload names the running request), instead of only
    replacing the person's address in them: once the erasure runs they serve no purpose, and kept beside the request they
    would tie its unlinked token to its pseudonym. Notices of another request (an earlier, cancelled erasure) keep their
    address replaced, as before. The function's signature, guards and return keys are unchanged; the migration names only
    the function, so it runs the same before or after your own migrations.

- b75cd0b: ### An erasure keeps what became of the account, and step 3's progress (migration 0025)

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration 0025 adds two nullable columns to `personal_data_requests`. `account_outcome`
    holds what an erasure's first pass did to the person's identity-provider account: `deleted`, `kept` or `absent`, as the
    auth port's `deleteAccount` answered, or `unknown` from just before a call that may delete the account until an answer
    that says more (a call that failed or was cut off may have deleted it); a CHECK admits those four and NULL. The settle
    pass records it in the `personal-data.erased` audit event's detail as `account` (`{ "account": "deleted" }`); an
    erasure replayed after a backup restore from before its first pass reached that step records no `account`.
    `step3_done` (`text[]`) holds the invitation revocations the current pass's step 3 has finished, one
    `<team slug> <address>` each, so a run released at its deadline, or failing, goes on where it stopped; it is cleared
    when the request moves to `settling` and to `done`. The table's existing grants cover both columns. The migration names
    only the table it alters, so it runs the same before or after your own migrations.

- 5ccf948: ### Erasers for an app's own append-only tables

    **Kind.** seam

    **Action.** optional

    **What changed.** Three new subpaths. `@sssb/kit/db/person-eraser` generates, from an app migration, a narrow
    `SECURITY DEFINER` function that erases a person from one of the app's own tables, under the same rules as the
    framework's eraser: tenant-confined, equality matches only, `app_user` alone may run it, and only for a running erase
    request. `@sssb/kit/db/person-eraser-proofs`
    proves it from the app's `rls-proofs.ts`. `@sssb/kit/db/personal-data` runs the erasers and keeps personal-data
    requests.

    **To adopt.** For a table that refuses `app_user` an UPDATE or a DELETE and names a person, describe it in the
    migration that creates it, then generate and prove its eraser:

    ```ts
    import { createPersonEraser, dropPersonEraser, type PersonEraserSpec } from '@sssb/kit/db/person-eraser'

    export const ledgerEntriesEraser = {
        table: 'ledger_entries',
        match: { posted_by: 'id', posted_by_email: 'email' },
        erase: { posted_by: 'pseudonym', posted_by_email: 'unlinked', memo: 'blank' },
        rows: 'keep',
    } as const satisfies PersonEraserSpec

    export async function up(db: Kysely<any>) {
        // ...create the table, its grant and its policy...
        await createPersonEraser(db, ledgerEntriesEraser)
    }
    ```

    and in `src/app-config/db/rls-proofs.ts`,
    `await provePersonEraser(context, ledgerEntriesEraser, { row: ({ orgId }) => ({ org_id: orgId, memo: 'a memo' }) })`
    with `provePersonEraser` from `@sssb/kit/db/person-eraser-proofs`. The eraser runs only for a running erase request
    that names the person and its replacements (the proof opens one for itself); the personal-data service runs it during
    an erasure. Give the table the tenant policy `FOR ALL` with no `TO`, as the generated app's first
    table has: a policy the migrating role falls outside of leaves the eraser matching nothing, which
    `provePersonEraser` reports in the contract tests' non-superuser owner pass.

    **Now deletable.** A hand-written `SECURITY DEFINER` function that lets the application role rewrite or delete a
    person's rows in an append-only table.

- 6ae3252: ### The size bound on a copy of a person's data

    **Kind.** operator

    **Action.** optional

    **What changed.** A copy of a person's data is built in the server's memory and refused past
    `PERSONAL_DATA_EXPORT_MAX_BYTES` bytes (25 MiB by default). A malformed value stops the server at boot. The cutover row
    `personal-data-export-size` covers measuring it.

    **To adopt.** Nothing, unless a person's copy can be larger: then set `PERSONAL_DATA_EXPORT_MAX_BYTES` on the server to
    a whole number of bytes the function's memory can hold. `SssbApp` has no prop for it yet
    (safeinsights/sssb#382). A copy must also be read and zipped within 10 seconds (`exportBudgetMs`, counted from the end
    of the run's replay of its tenant's erasure log) and, in the scheduled tick, by 27 seconds from the tick's start,
    whichever comes first, or the export fails `export.timeout` and, after five attempts, ends blocked; that budget is not
    a server setting.

- 5ccf948: ### Personal-data requests table and the person eraser (migration 0023)

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration 0023 adds the tenant table `personal_data_requests` (FORCE row-level security,
    SELECT, INSERT and UPDATE for `app_user`, no DELETE) and two functions. `sssb_erase_person` is a `SECURITY DEFINER`
    function only `app_user` may run, and only for an erase request of the tenant that is running or settling. It cuts one person out
    of the framework's tables in the tenant `withTenant` set: their notifications and preferences deleted, their agreement
    acceptances and audit rows kept under a pseudonym, and their jobs, schedules, webhook endpoints, webhook payloads and
    inbound mail unlinked. `sssb_jsonb_replace_strings` is the pure helper it walks JSON with. The personal-data service
    calls the eraser during an erasure's run. The migration names only the objects it creates and
    the framework tables the eraser writes, so it runs the same before or after your own migrations.

- d12a3e3: ### The tick bounds an erasure's run, runs exports after the erasure replay, and an export's run replays its tenant's log first

    **Kind.** seam

    **Action.** optional

    **What changed.** The scheduled tick runs erasures (until 18 seconds), then the replay of erasures after a backup
    restore (until 20), then exports (until 21). Before it makes a copy, an export's run, in the tick or called directly,
    replays its own tenant's erasure log (at most 20 entries, starting none after 3 seconds) unless the tick has already found that
    log clean, and makes no copy until every erasure a restore undid there is open again: otherwise it gives its claim back
    with no attempt spent, the row's `last_error` says `export.replay`, and the tick counts the export as `deferred`. An
    export's run cancels only beside an erasure of the person that is running or settling, not one in its hold (whose
    own run deletes the copy later); `downloadExport` refuses a copy beside such an erasure, and the tick expires it early.
    A copy's build has 10 seconds from the end of that replay and, in the tick, never runs past 27 seconds from the
    tick's start. An erasure's run starts no step, and no identity-provider call (the lookups of the person's addresses
    included), past 19 seconds from the tick's start (`PERSONAL_DATA_ERASE_DEADLINE_MS`): it releases the request where it
    is, due at once with no attempt spent, the row's `last_error` says `erase.deadline`, and the tick counts it `deferred`
    in `personalData`; a later tick goes on where it stopped, every step being idempotent and step 3 keeping its progress
    on the row. A release straight after a release backs off only when the run between them made no progress (finished
    none of step 3's calls): it then keeps its attempt and is due after the backoff, so a request that never fits in a
    tick shows on its row and stops taking every tick's erasure window. An erasure the backup held from before its first
    pass, whose own entry is in the erasure log, is not run until the replay resumes it: it is released untouched, due at once, its
    `last_error` `erase.replay`, counted `deferred`, for the tick's replay to resume. An erasure's claim counts an attempt,
    as an export's does, and a run that ends well gives it back, so a run the server cuts off backs off and shows on the
    row. The replay's read of a tenant's values stops at its deadline too,
    leaving the entry for a later tick and counting it `deferred` in `erasureReplay`. The tick's answer has `personalDataExports` beside
    `personalData` (the erasures alone). The personal-data work runs after the tick's wake of the database, never before it or between its parts, and its
    windows count from the tick's start, not from the wake, so its deadlines stay inside the server's 30 seconds after
    any wake. What it leaves, a later tick runs; it is not among the drains a cold tick reports as starved.

    **To adopt.** Nothing, unless a test of your cron route compares the tick's answer exactly (`toEqual`): add
    `personalDataExports`, or compare with `toMatchObject` as the generated app does.

## 0.14.0

### Minor Changes

- 93f3c5b: ### A route a person calls with the session or a token of your own: `requirePersonCaller`

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/server-lib/person-caller` is new: `requirePersonCaller(request, verifier)` resolves a
    route's caller from a personal API token in a header of your own when the request carries one, and from the session
    when it does not, and returns `{ actor, tenantId, org, user }`. The conformance suite's `authz-mutations` check takes
    its `actor` for the caller, so a route that a command-line tool calls with a token and a browser calls with the session
    now has a shape that passes. A token that does not verify, or whose person is no longer a member, is a 401, never the
    session. `orgIdentityForId` (`@sssb/kit/db/org-lookup`) is new beside `orgIdentityForSlug`.

    **To adopt.** Register your token's kind as an `AppPersonCredentialKind` in `src/app-config/abilities.ts`. Write a
    `PersonCredentialVerifier` in a module of its own: `{ header: 'x-acme-token', verify: async (token) => … }`, where
    `verify` returns `{ userId, tenantId, orgId, credential: { kind, id } }` or null. In each such route, inside
    `withPortErrors`, `const { actor, tenantId, org } = await requirePersonCaller(request, acmeTokens)`, then
    `authorize(actor, action, subject)`. The verifier must be imported by name, or as a namespace import's member: one
    written in the route fails the check. Revoke a person's tokens when they leave a tenant. A
    token caller sends a JSON body on a POST, PUT or PATCH, since the cross-site guard runs for it too. A login trade (a
    one-time code a signed-in person approved, turned into a token) takes an `authz-exemptions.mjs` entry with a `calls`
    gate on the function that redeems the code. SSSB's app guide (Authorization) and `docs/adopting-reference.md` ("People
    who call with a token of your own") have the rule.

    **Now deletable.** A caller resolver of your own that reads a token header and the session, handed the request or
    reading `headers()` inside itself, and a route split into a session half and a token half to get past the check.

- 76f92b8: ### A simulated-only route may take a form: `refuseCrossSiteAcceptingForms`

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/server-lib/cross-site` exports `refuseCrossSiteAcceptingForms(request)`: the cross-site
    guard with its 403 to another site unchanged, which lets a POST, PUT or PATCH through as a form
    (`application/x-www-form-urlencoded`, `multipart/form-data`) as well as JSON. The conformance suite's `authz-mutations`
    check accepts it as a mutation's guard only right after the handler's opening simulated-mode 404, and nowhere else.

    **To adopt.** A simulated-only route that stands in for something a browser posts a form to (an edge gate's password
    form), under `src/app/api/simulator/`, opens with
    `if (!isSimulated) return new Response(null, { status: 404 })`, then
    `const refused = refuseCrossSiteAcceptingForms(request)` and `if (refused) return refused`, then reads the form.

    **Now deletable.** An opt-out of the `authz-mutations` check taken because a simulated route must accept a form post.

## 0.13.0

### Minor Changes

- 00fb1b8: ### `AuthUser` says whether the person's email address is verified

    **Kind.** seam

    **Action.** required

    **What changed.** `AuthUser` and the identity provider's view of a signed-in person (`ProviderIdentity`) now carry
    `emailVerified: boolean`: true only when the identity provider has verified the person's primary address. The Clerk
    adapter reads it from the primary address's verification status, `verified` exactly, and is fail-closed: an
    unverified, expired, failed or unknown status, a missing verification, and an account with no primary address are all
    `false`. A verified secondary address does not count. `MemberStanding` (what `auth.getMember` answers for a person who
    arrived without a session) carries it as an optional field, absent meaning `false`; `auth.listMembers` does not,
    since Clerk's member list does not say and one call per member would. The fake adapter reports `true` for every
    seeded person, and a person accepting an invitation; a seed person that sets the new optional `SeedPerson.emailVerified`
    to `false` is unverified, so a simulated world can exercise the refusing path. The guide has a new rule: anything
    granted by email address checks `emailVerified`.

    **To adopt.** `AuthUser` has a new required field, so a test double or stand-in that builds one needs
    `emailVerified: true` (or `false`, to test the refusal), and so does a hand-written `ProviderIdentity`. Where your app
    grants anything by email address (an admin pre-authorizing a person by address, a role taken up at sign-in), check
    `user.emailVerified` before the lookup by address and refuse when it is `false`, as the guide's authorization section
    now says. An app that grants nothing by address needs nothing more.

- c041b9a: ### The scheduled tick wakes the database first, and answers 503 when it cannot finish

    **Kind.** operator

    **Action.** optional

    **What changed.** On a cluster that pauses (Aurora Serverless v2 at minimum capacity 0), the tick's first database call
    waited for the resume, 12 to 14 seconds, past the schedules' 6-second window, so a cold tick spawned nothing and still
    answered 200. The tick now wakes the database first (one small read) and counts the sweep's, the schedules' and the
    retries' windows from its answer; no delivery starts after 16 seconds from the request's start, and nothing else after
    18, so a tick still ends inside the server's 30 seconds. A tick on a database that is up runs as before. The tick's JSON
    gains `wakeMs`. `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`) now throws `DatabaseUnavailableError` when
    the wake fails or does not answer by 18 seconds (nothing ran), and `ScheduledTickIncompleteError` when the tick ran but
    a wake of a second or more left a drain no time to start anything, or the jobs port's sweep threw. The new
    `scheduledTickResponse` answers those with a 503 and `Retry-After: 5`, and `SssbApp`'s tick function invokes the server
    once more after it (after a 500 too, which is what a route that calls `runScheduledTick` itself now answers); its
    timeout is now two minutes.

    **To adopt.** Make the cron route one line, so a failed tick is a 503 the scheduler retries rather than a 500:

    ```ts
    import { scheduledTickResponse } from '@sssb/kit/server-lib/scheduled-tick'
    import { withWebhookSecret } from '@sssb/kit/service-auth/webhook'

    export const POST = withWebhookSecret(() => scheduledTickResponse())
    ```

    The route's test: a test that matches the whole body with `toEqual` adds `wakeMs: expect.any(Number)` (one that uses
    `toMatchObject` needs nothing). If the test mocks `@sssb/kit/adapters/index`, the tick now calls the database's
    `ready()` and reads one row of `tenants` before anything else, so the mock's `db` must be a working one (the fake
    database is). To pin the new answer, hand the mock a database whose `ready()` rejects and expect a 503 with
    `retry-after: 5` and `{ ok: false, error: 'database-unavailable' }`. A scheduler of your own that POSTs the route should
    run it again on a 503. The tick gives up on its wake at 18 seconds whatever `DATABASE_RESUME_BUDGET_MS` says.

    **Now deletable.** A warm-up call or a separate earlier schedule that wakes the database before the tick.

## 0.12.0

### Minor Changes

- a920b11: ### `authorize(...)` counts only with the caller the handler resolved

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite's `authz-mutations` check now looks at the actor an `authorize(...)` call is
    handed, its first argument, and counts the call only when the handler, page or Server Action resolved that caller for
    its own request. Three shapes used to pass and now fail: an inline `'use server'` function that authorizes the `user`
    its page resolved while rendering (Next replays that value on every call, so a person removed or demoted since keeps
    the action), a `'use server'` export that authorizes a `user` parameter (the client sends it), and a route that
    authorizes a user read from the request's body. A failure names the call and why its actor did not count.

    **To adopt.** Run the conformance suite. Where it names an `authorize(...)` call, resolve the caller inside the
    handler or the action and authorize that:

    ```ts
    export async function removeItem(id: string) {
        'use server'
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'delete', { type: 'Item', orgId: user.orgSlug })
        // …
    }
    ```

    `auth.getCurrentUser()`, `abilityActorFromUser` over that user, a service route's `withServiceCaller` `actor`, a
    helper imported from another module that is handed nothing of the request (`await currentUser()`) and a module-level
    value count too. Shapes that now fail besides the three above: an actor from another wrapper's parameter
    (`withPortErrors(async (request) => …)`), a helper handed the request, its body, `headers()` or `cookies()` (resolve
    the caller with the session instead), and a function of your own that takes the user inside an object
    (`guard({ user })`; pass it as an argument of its own).

    **Now deletable.** A Server Action parameter, or a value closed over from the page, that carries the user only so the
    action can authorize it.

- 267589f: ### An `api/assistant/route.ts` is no longer exempt from `authorize(...)`

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite's `authz-mutations` check exempted any `src/app/api/assistant/route.ts` whose
    handler called `llm.complete`, `llm.stream` or `llm.runToolLoop`, so an assistant route that read the team's rows (as
    tools, or in its prompt) passed with no `authorize(...)`, and a signed-in person with no standing in the team (the
    role `none`) could read them through it. The exemption is gone: such a route is judged as any route is.

    **To adopt.** If your app has `src/app/api/assistant/route.ts`, make each handler authorize the read before it reads,
    as any org-scoped read does:

    ```ts
    const user = await auth.requireUser()
    authorize(user, orgId, 'read', { type: 'Item', orgId })
    ```

    with the subject its tools or prompt read. Run the conformance suite to see whether a handler there still fails.

- f011b4b: ### A Clerk membership with no known role, or no membership at all, now has no standing

    **Kind.** operator

    **Action.** required

    **What changed.** The real auth adapter used to read a Clerk membership whose `publicMetadata.role` is missing or names
    no SSSB role (`Restricted`, `viewer`, a role your app has since dropped) as `guest`, which has standing and may create
    Jobs. It now reads it as `none`, to which SSSB's rules grant nothing org-scoped, in the session, the org switcher, the
    member list, pending invitations and `getMember` (the standing behind a credential other than a session) alike. A
    signed-in account with no membership at all is `none` too (it was `guest`), with `orgSlug` `''` as before. The ability
    layer no longer reads an empty org id as an org: `sameOrg`, for SSSB's rules and for the ones your app registers, is
    false when the actor's active org or the subject's org is `''`, so `canInActiveOrg` and an `authorize` anchored to an
    empty `orgSlug` refuse. Your app's rules are shown such a person, and your machine rules a machine bound to `''`, as
    active in no org, as they already were for `none`.
    The scheduled digest is no longer addressed to a member without standing. The fake auth adapter now signs in a person
    with no membership the same way (the role `none` in org `''`) instead of throwing.

    **To adopt.** Before you deploy this release, check that every membership in your Clerk instance carries one of SSSB's
    roles (`admin`, `staff`, `member`, `guest`, `restricted`) in the membership's `publicMetadata.role`, not the user's.
    Every admin's is set by hand, since SSSB never grants `admin`, and a member added through Clerk's dashboard or UI has
    none: any such member loses access to their team until you set it. SSSB's invitations write the invited role on the
    invitation, and Clerk is expected to carry it to the membership; after deploying, check your team's member list shows
    the roles you expect. A rule of your own that grants from your own data (on `actor.userId`) still grants such a person.

- c154c3b: ### A CodeBuild build reports its job's end with a token for that job alone

    **Kind.** operator

    **Action.** required

    **What changed.** The CodeBuild runner no longer relies on the build holding `WEBHOOK_SECRET`. It hands each build a
    `JOB_COMPLETION_TOKEN` environment override, a token good for that build's own job alone (each retry attempt is a job
    of its own, with a token of its own), and the job-completion webhook now accepts only such a token, for a body naming
    that job: `withWebhookSecret(handler, { jobCompletion: true })` from `@sssb/kit/service-auth/webhook` checks both, and
    answers anything else with the opaque 401 before the handler runs. Before, any holder of the shared secret could complete or fail any job in any tenant,
    and the same secret fired the cron route. `WEBHOOK_SECRET` stays a required server variable (the cron route takes it,
    and the tokens are derived from it), and the webhook refuses it. In simulated mode, `listPendingBuilds`
    (`@sssb/kit/adapters/fake/jobs`) gives each pending build a `completionToken`, and `jobCompletionToken` mints one.

    **To adopt.** Only an app whose `params.ports.jobs` is `codebuild`. In the build project's final step, send
    `x-sssb-webhook-secret: $JOB_COMPLETION_TOKEN` instead of `$WEBHOOK_SECRET`, then remove `WEBHOOK_SECRET` from the
    project's environment. Guard the app's job-completion route (`POST /api/webhooks/jobs`) with
    `export const POST = withWebhookSecret(handler, { jobCompletion: true })` in place of its shared-secret guard (an app
    that mapped port errors in a guard of its own maps them inside `handler`); SSSB's showcase route
    `apps/showcase/src/app/api/webhooks/jobs/route.ts` is the reference. Deploy both together: a build started by the
    previous release has no token, so its completion is refused and the runner's sweep fails its job as lost. A Simulator
    builder of your own that posted the shared secret sends each pending build's `completionToken` instead.

    **Now deletable.** A build project environment variable or Secrets Manager reference that hands the build the
    deployment's `WEBHOOK_SECRET`.

## 0.11.0

### Minor Changes

- 0b40876: ### A production server requires `CLERK_AUTHORIZED_PARTIES`

    **Kind.** operator

    **Action.** required

    **What changed.** Under `NODE_ENV=production`, which `next build` inlines into what it builds, `CLERK_AUTHORIZED_PARTIES`
    is now required: `assertRealEnv` lists it as a missing variable of cutover row `auth-dev`, and `withClerk` refuses to
    load. So a real-mode `next build` fails while it collects page data (the layouts load the adapter registry, which runs `assertRealEnv`), and a server built without it starts but answers every page and `/api` request with a 500 that names it in its log. Unset, Clerk would accept a
    session token minted for any origin its instance serves, and the new cross-site guard passes a request that carries no
    `Sec-Fetch-Site`, as a machine replaying such a token would. `next dev` still runs without it, and `sssb check-real-env`
    notes that a production build would refuse. `packages/kit/release-snapshots/required-env.json` lists it for both
    database transports.

    **To adopt.** Before you upgrade, set `CLERK_AUTHORIZED_PARTIES` wherever your pipeline runs the real-mode `next build`
    and on every deployment's server, to every origin the app is served from, comma-separated, each as the browser's `Origin` names it (`https://app.example.org,https://<id>.cloudfront.net`
    while people use that host, and each preview host), or the build fails and the server answers every request with a 500. A job program or an operations script that builds
    the real ports under `NODE_ENV=production` needs it too. A wrong list signs everyone out, so
    check a signed-in page after the deploy. `NODE_ENV=production pnpm exec sssb check-real-env`, with the server's
    environment, reports it as missing; without `NODE_ENV` it is a notice. Set it for a local `next start` of a real build
    too.

    **Now deletable.** Nothing.

- da5aa54: ### Cookie-authenticated mutations refuse cross-site and non-JSON requests

    **Kind.** seam

    **Action.** required

    **What changed.** A page on another origin of the same site, such as a sibling
    subdomain, could make a signed-in person's browser send a `text/plain` POST, with no CORS preflight, that ran as them.
    The new `refuseCrossSite(request)` (`@sssb/kit/server-lib/cross-site`) answers 403 `{ error: 'cross-site' }` to a POST,
    PUT, PATCH or DELETE whose `Sec-Fetch-Site` is present and is neither `same-origin` nor `none`. It answers 415
    `{ error: 'json-only' }` to a POST, PUT or PATCH that is not `application/json`, a body-less one included. The
    conformance suite's `authz-mutations` check now fails a mutating route handler that does not open with the guard,
    whatever its authorization exemption. Its first statement, after the simulated-mode 404 if it has one (with no `else`),
    must be `return withPortErrors(request, …)` (or `return await …`) on its own first parameter, whose other arguments are
    function literals or names, with an imported `withPortErrors` whose first two statements are the guard on its own first
    parameter (below), or those two statements themselves. No parameter of the handler or of `withPortErrors` may have a
    default. Routes under `webhooks/` that are a signature or shared-secret wrapper's result, routes under `service/`
    wrapped in `withServiceCaller`, and the simulated `simulator/[...path]` and `storage-upload` routes that open with the
    simulated-mode 404 are spared. The Simulator's
    own handler (`@sssb/kit/server-lib/simulator-api`) now runs the guard.

    **To adopt.** In `src/app/api/respond.ts`, give `withPortErrors` the request and run the guard first:

    ```ts
    import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'

    export async function withPortErrors(request: Request, fn: () => Promise<Response>): Promise<Response> {
        const refused = refuseCrossSite(request)
        if (refused) return refused
        try {
            return await fn()
        } catch (error) {
            // ... your existing mappings
        }
    }
    ```

    Keep those two guard lines first: the check reads them there. Then make each route's first statement
    `return withPortErrors(request, async () => …)` (after its simulated-mode 404, if it has one), moving anything that ran
    before it inside, in GET handlers too (add a
    `request: Request` parameter where a handler has none). A webhook or service wrapper of your own that called
    `withPortErrors` keeps a copy of the mapping without the guard, since its callers send no cookie and may post a form.
    Send `content-type: application/json` on every mutating `fetch` your pages make, body-less POSTs included. Run your
    unit tests: a test that posts a bare string or no content type to a mutating route now gets 415. `sssb guide` brings
    the new Authorization rule.

    **Now deletable.** A `refuseNonJson(request)` helper and its calls at the top of individual routes: the guard in
    `withPortErrors` covers every mutation.

- bf2029e: ### Inbound email matches a person only when its sender is authenticated

    **Kind.** seam

    **Action.** required

    **What changed.** Inbound-email intake attributed a message to a member by the
    sender address it claimed: nothing checked the mail provider's SPF or DKIM results, and Mailgun's webhook signature
    proves only that Mailgun posted the message. `intakeInboundEmail` (`@sssb/kit/inbound-email/intake`) now takes a
    required `senderVerdict` (`SenderVerdict`, `@sssb/kit/core/inbound-email`): the domains of the DKIM signatures the
    provider verified as passing. A handler's `ctx.fromEmail` is now `string | null`: the `From` address only when the
    header names one plain address and a passing signature was made by exactly its domain, and null otherwise.
    `ctx.claimedFrom` is the address the message claims, and `ctx.senderAuthenticated` says which case applies. For
    Mailgun, `mailgunSenderVerdict(form)` (`@sssb/kit/service-auth/mailgun`) reads the DKIM results from the
    `Authentication-Results` header Mailgun wrote above its own `Received` line, and gives no verdict for a message it cannot
    read one way only (more than one `From` header, among the cases its doc comment lists).

    **To adopt.** In your inbound webhook route, pass the `From` header and the verdict, and stop passing the envelope
    sender (`form` is the posted `FormData`, after your route has verified Mailgun's signature, and `field(name)` its value
    as a string):

    ```ts
    import { mailgunSenderVerdict } from '@sssb/kit/service-auth/mailgun'

    const outcome = await intakeInboundEmail(db, auth, {
        to: field('recipient'),
        from: field('from'),
        senderVerdict: mailgunSenderVerdict(form),
        subject: field('subject'),
        bodyText: field('stripped-text') || field('body-plain'),
        bodyHtml: field('body-html') || null,
    })
    ```

    In each handler your `src/app-config/inbound-email.ts` registers that matches a person, return `unmatched` when
    `ctx.fromEmail === null`, before you look anyone up. Match by `ctx.fromEmail` only, never by `ctx.claimedFrom`. A
    handler that compares `ctx.fromEmail` with an address still compiles; one that passes it where a `string` is required
    does not until it checks for null. A test that builds an `InboundContext` by hand adds `claimedFrom` and
    `senderAuthenticated`. A direct call of `intakeInboundEmail` elsewhere, such as a script or a test, passes
    `senderVerdict` too: `null`, or for a simulated message `simulatedSenderVerdict(from)` (`@sssb/kit/core/inbound-email`).
    Then work the sender check of the `email-inbound` row in SSSB's own `docs/cutover-checklist.md` on your live route (your
    workspace's checklist names the row, not its proof): among other cases it sends a real member's message, which must be
    matched, and a forged one, which must be filed unmatched. A member whose mail domain does not DKIM-sign as itself, or
    whose `From` is not a plain address, is now filed unmatched too. `pnpm exec sssb guide` brings the new rule.

    **Now deletable.** A route that passes `sender || from`, and a handler that trusts a matched address because the
    webhook's signature verified.

## 0.10.2

### Patch Changes

- c68305c: ### Dependency floors raised to November's releases

    **Kind.** none

    **Action.** none

    **What changed.** The packages' own dependency ranges move up to current releases, with no peer range changed.
    `@sssb/kit`: `@anthropic-ai/sdk` `^1.14.0`, the six `@aws-sdk/*` clients `^3.1179.0`, `@clerk/nextjs` `^7.10.10`,
    `@formatjs/icu-messageformat-parser` `^3.5.23`, `@mantine/form` `^9.8.2`, `@sentry/nextjs` `^11.20.0` and `jose`
    `^6.2.18`. `@sssb/eslint-plugin`: `ignore` `^7.0.17` (from `^5.3.2`; the patterns the preset and your
    `sssb.vendors` entries use match as before), `typescript-eslint` `^8.74.0` and `eslint-config-prettier` `^10.1.9`.
    `@sssb/tools`: `postcss` `^8.5.34`. A newly generated workspace's app asks for `@mantine/core` `^9.8.2`, `next-intl`
    `^4.16.2` and `vite` `^8.4.0`, and its infra for `aws-cdk-lib` `^2.278.0` and `aws-cdk` `^2.1149.0`. Sentry 11.20
    installs two more default integrations on Node, `ClickHouse` and `PiAi`; SSSB's privacy baseline keeps only the
    default integrations on its allowlist (Sentry 10's, and their two 11.x successors), so it drops both and what Sentry
    collects is unchanged.

    **To adopt.** Nothing is required. The new floors resolve on the next `pnpm install` after the upgrade; a workspace
    that lists one of these packages itself keeps its own range.

- c68305c: ### The analytics adapter now runs on posthog-node 6

    **Kind.** operator

    **Action.** optional

    **What changed.** `@sssb/kit` now depends on `posthog-node` `^6.2.0` (it was `^5.56.4`). The real analytics adapter
    calls the same three things it did (the client's constructor, `captureImmediate` and `isFeatureEnabled`), and behaves
    as before: a flag read still answers its default after `FLAG_TIMEOUT_MS` (one second) with no retry, and a capture
    still gives up after `CAPTURE_TIMEOUT_MS` (two seconds), logs the drop and never throws. What posthog-node 6 changes
    underneath is where events go and what it accepts. Capture now posts to `/i/v1/analytics/events` with the project
    token in an `Authorization: Bearer phc_…` header, not in the body; feature flag requests are unchanged. A personal API
    key (`phx_…`) given as the project key now disables the client, which then sends nothing. PostHog drops an event whose
    name or distinct id is over 200 UTF-8 bytes.

    **To adopt.** Nothing, if the host your deployment's server sends to (`POSTHOG_HOST`) is PostHog's own or its managed
    reverse proxy. If it is a reverse proxy of your own, before you deploy this release make it forward
    `/i/v1/analytics/events`, pass `Authorization` through when it starts with `Bearer phc_`, and pass every `PostHog-*`
    header, `Content-Type`, `Content-Encoding` and `User-Agent` through unchanged: posthog-node's `MIGRATION.md`,
    "Prepare your proxy", has the full list. Without that, PostHog refuses the events and they are lost (each failed batch
    logs one `[PostHog]` warning); pages and flag reads are unaffected. Check that the key your deployment sets
    (`POSTHOG_KEY`) is the project key (`phc_…`).

## 0.10.1

No changes in this release.

## 0.10.0

### Minor Changes

- 7a05f2d: ### A reads-only gate for public and inert reads

    **Kind.** seam

    **Action.** required

    **What changed.** An app's `authz-exemptions.mjs` takes a new gate kind,
    `{ kind: 'reads-only', names: { <exported name>: '<module>' } }`, for a read (GET, HEAD or OPTIONS) that names nothing
    from outside itself but inert values and the listed imports, each by its exported name and from the module the entry
    pins it to; a value of the route's own file cannot be listed (import it from a module instead). The pin is the
    module: the specifier the import writes when it is not relative (`'next/headers'`, `'@acme/ui'`,
    `'@sssb/kit/adapters/fake/auth'`, or an alias such as `'@/lib/cors'`) and resolves, from the app's directory and from
    the importing file to the same file; or the path from the app's directory, with its extension, of the file the import
    resolves to or of the file that declares the name under that name (`'src/lib/cors.ts'`; a barrel's
    `export { rows as corsHeaders }` makes it the barrel's). A pin that is the path of a file in the app is only a path,
    never matched as a specifier. A read that imports a listed name from any other module fails, and so does
    the entry, naming both modules: a reason written for one module does not cover another's export of the same name. Such an entry applies to
    reads only: a mutation at its path keeps the gate it had. It is the one kind an app may put outside `src/app/api`,
    under a new key `outsideApi: { files, prefixes }` with keys relative to `src/app` (a public feed, a sitemap route), or
    name one file under SSSB's `webhooks/` prefix (a provider's verification handshake GET, whose POST stays behind the
    webhook guard). It is stale where its path has no read handler, or where it lists a name no read there uses. An
    exemption key may now name a dynamic segment (`[locale]`) literally.

    **Also changed: the path is the URL.** The check matches a route by the URL Next serves it at, so a route group's
    `(name)` and a parallel route's `@slot` segment are dropped from the path exemptions and required gates are matched
    against, and from an exemption key. Before, `src/app/api/(internal)/service/x/route.ts`, served at `/api/service/x`,
    escaped the `service/` gate, and a route under `src/app/(app)/api/` read as one outside `src/app/api`. A route under an
    intercepting segment (`(.)x`, `(..)x`, `(...)x`) now fails outright, since Next also serves it at the URL it intercepts.
    An app with such a route may now fail where it passed, and so may an exemption keyed by its written path: a key is
    matched by URL too, so `'(public)/'` (only a group) is refused, and `'(g)/webhooks/partner/route.ts'` now overlaps the
    framework's `webhooks/` entry. In the other direction, a framework exemption and an app key now reach a route in a
    group or slot at the same URL, and a key may name a dynamic segment (`items/[id]/route.ts`) for every gate kind. A
    listed name is an import by its exported name: a default import cannot be listed, and every read one entry covers
    imports each listed name from the module it pins.

    **To adopt.** Run the conformance suite (`pnpm test:unit`): a route in a route group or slot under `src/app/api` that
    it now names is judged as its URL is (a `service/` route must be wrapped by `withServiceCaller`, as at any other path
    there), and an exemption key written with a group is matched without it (name the URL path).
    For a read that the check refuses and that reads no org-scoped data, name what it reads:

    ```js
    export default {
        files: {
            'cors/route.ts': {
                reason: 'CORS preflight: answers with the constant headers object from src/lib/cors.ts, nothing else',
                mustMatch: { kind: 'reads-only', names: { corsHeaders: 'src/lib/cors.ts' } },
            },
        },
        outsideApi: {
            files: {
                'feed.xml/route.ts': {
                    reason: 'the public feed: published posts only, readable by anyone',
                    mustMatch: { kind: 'reads-only', names: { publicPosts: 'src/domain/public-posts.ts' } },
                },
            },
        },
    }
    ```

    **Now deletable.** A helper invented only to hang a `calls` gate on a read that reads nothing org-scoped.

- 8b90b12: ### The authorization check judges pages, layouts and metadata routes as reads

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite's `authz-mutations` check (its id unchanged; its title and its second test now
    name pages) reads every `page`, `layout`, `template`, `default`, `loading`, `not-found`, `global-not-found`,
    `forbidden` and `unauthorized` file under `src/app`, and every metadata route (`sitemap`, `robots`, `manifest`,
    `opengraph-image`, `twitter-image`, `icon`, `apple-icon`), with the route extensions. Each one's `default`,
    `generateMetadata`, `generateImageMetadata`, `generateSitemaps` and `generateViewport` export is judged as a read
    route handler is: it reaches `authorize(...)`, reads nothing, or passes an app entry's `reads-only` gate. A page that
    reads org-scoped data without authorizing now fails, as a route already did: a page that called `auth.listMembers`
    with no `authorize` showed a person with the role `none` the team's member names.

    What the check newly **accepts**, in a page only (a route is judged as before):

    - the session through `auth.getCurrentUser()`, `auth.requireUser()`, `auth.signInPath()`, `auth.refusal()` and
      `auth.listMyOrgs()` (`@sssb/kit/adapters/index`), each called;
    - `setRequestLocale`, `getTranslations`, `getMessages` and `getLocale` (`next-intl/server`), `hasLocale` and
      `useTranslations` (`next-intl`), `use` (`react`: next-intl's sync page, `const { locale } = use(params)`; `use` only
      unwraps what it is handed, and that value's names are judged), `routing.locales` (`@sssb/kit/i18n/routing`),
      `canInActiveOrg` (`@sssb/kit/authz/authorize`), `isDemoMode` (`@sssb/kit/adapters/index`), `sameOriginPath`
      (`@sssb/kit/core/same-origin-path`), `getTenantTheme` (`@sssb/kit/theme`) and `mantineHtmlProps` (`@mantine/core`),
      each a named import under its exported name;
    - a default import of a static asset (a `.css`, `.module.css` or `.scss` stylesheet, a `.png`, `.jpg`, `.jpeg`, `.gif`,
      `.svg`, `.webp`, `.avif` or `.ico` image) used as a value, only by a relative specifier (`./`, `../`) or a tsconfig
      `paths` alias, with no `?` or `#`, whose literal file exists with one of those extensions, and which TypeScript's
      resolution does not land on code or on a declaration other than the asset's own sibling `.d.<ext>.ts`
      (`allowArbitraryExtensions`);
    - an imported component used only as a JSX tag (by a named, default or namespace import) declared in a client module
      (the module that declares it, followed through a barrel's re-exports, opens with `'use client'`), in an installed
      package (its file's real path runs through a `node_modules` whose parent is the app's directory or an ancestor of it,
      and through no pnpm `file:` or `link:` dependency) or in `@sssb/kit` (its real package directory, as the app resolves
      it, unless the app is inside it);
    - an imported Server Action handed on by reference, the whole value of a JSX attribute (`<form action={saveItem}>`,
      `<Form action={saveItem} />`, `formAction={…}`), by a named or default import, when the module that declares it
      (followed through a barrel's re-exports) is a file under `src` whose prologue is `'use server'`, or the exported
      function's own body opens with `'use server'` (written as such: an escaped `'use\x20server'`, which is no directive,
      is neither an action nor accepted here). A component it is handed to may call it, even during the render; that is safe
      because the check judges the action itself, as the POST it is, which must reach `authorize` on its own path (any
      reachable `authorize` counts, the limit below). Called from the page, used any other way (`saveItem.bind(…)`, inside
      an array or a spread), or declared outside `src` or in a package, it is counted; so is any other import handed on as a
      prop;
    - a component of the page's own file used only as a JSX tag (a function declared once and never reassigned, or a
      `const` bound to a function), whose code is read as part of the page;
    - `const { Form } = await import('…')`, alone or as one element of an awaited global `Promise.all([...])` destructured
      the same way, when every name it binds is used only as a JSX tag and the component is a client one or a package's (the
      guide's shape for a real adapter's component);
    - a `reads-only` entry under `outsideApi.files` keyed by a page, layout or metadata route file (`[locale]/signin/page.tsx`),
      not only a `route.*`; and an existing `outsideApi.prefixes` entry now covers the pages under it as well as the routes;
    - a `'use client'` component file, or a page re-exporting a client component, which is skipped (a metadata route is
      judged whatever its prologue);
    - a page under an intercepting segment (`(.)x`, Next's modal pattern) that authorizes or reads nothing;
    - **for routes too:** a route or page in a private folder (a segment starting with `_`, which Next does not route) is no
      longer read or judged, so a `route.ts` under `src/app/_lib/` that failed before now passes unread (Next never serves
      it). A Server Action there is still judged.

    What it newly **refuses**:

    - a page's export that names anything else and does not reach `authorize(...)`: the seed, the simulated world, a port, a
      data helper, `db`, `analytics`, `next/og`'s `ImageResponse`, `headers` and `cookies` (`next/headers`: the request's
      headers carry its Cookie and Authorization, the session's credential, which a page could render into its HTML; a page
      that reads them names them in its entry, `names: { headers: 'next/headers' }`, with a reason), a value of the page's
      own file (a module-level `const LINKS = [...]` included: code of the file can change it, so no entry can list it;
      write it inline where the page uses it, or move it into a module and list the import in the page's entry, and a
      `const` bound to a primitive literal is already inert), a component passed as a value or called, and a server
      component of your own (a module without `'use client'`, in the app or in a workspace package, linked into
      `node_modules` or reached by a path or an alias, which may load its own data) rendered as a tag or loaded with
      `import()`: its name is counted, so the page authorizes or an entry lists it; and a default import whose specifier
      only looks like an asset (`'./members.css'` beside a `members.css.ts`, `'./x.css?inline'`, a file that does not exist)
      or is bare (`'some-ui/styles.css'`, a `baseUrl` path, a package's self-reference or `imports`, a bundler alias): none
      is an asset here, so each is refused as any default import is; and a component in a `node_modules` folder below the
      app's root (under its `src`) or in a pnpm `file:` or `link:` dependency, which is the adopter's own code, unless it is
      a client one;
    - `auth` (and `routing`) used any other way, whatever an entry lists: another member (`auth.listMembers`,
      `auth.getMember`, `routing.defaultLocale`), the object passed along, aliased, spread, destructured, read by a
      computed key, rendered as a tag (`<auth.listMembers />`) or reached through a namespace or `import()`, a listed method
      that is not called, and an `auth` or `routing` imported from any other module (an app's re-export included);
    - any other `import()` (a module object, a renamed, defaulted or rest binding, a non-literal specifier, a second
      argument, a `let`, a `Promise.all` that is not the global, not awaited or given more than one argument) and a loaded
      name used other than as a JSX tag;
    - any exemption for a page under an intercepting segment: it authorizes or reads nothing;
    - an app entry of any gate kind but `reads-only` for a page, even under `src/app/api`; and a page under
      `src/app/api/service/` that is not wrapped by `withServiceCaller`;
    - a `pages` or `src/pages` directory (the Pages Router), where before only `pages/api` failed, and a file named for a
      page, layout or metadata route with one extension the check does not read (`page.mts`, `page.cts`, `layout.cjs`,
      `page.mdx`, `default.md`); a file with a middle segment (`page.css.ts`, `layout.styles.ts`) is a module of its own;
    - a `next.config.*` that sets `pageExtensions` at all (read with the TypeScript parser: a comment does not count), since
      the check reads no custom extension: leave it at Next's default.

    Pages are matched by URL as routes are, so a route group's layout and its parent layout share one key
    (`[locale]/layout.tsx`): one entry covers both, each judged on its own. The generated app ships an
    `authz-exemptions.mjs` naming its two layouts' seed reads (`tenants`, `findTenant`) and its sign-in page's
    simulated-mode picker (`listAllPeople`, `findTenant`), each pinned to the module it comes from.

    **To adopt.** Run the conformance suite (`pnpm test:unit`). For each page it names:

    - if the page reads org-scoped data, authorize the read in the page before it, as a route does:
      `authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })` before `auth.listMembers`, or
      your own subject before your own query; a read of the caller's own records authorizes its self-only subject
      (`{ type: 'AgreementAcceptance', ownerId: user.id }`). The check proves the page can reach an `authorize`, not that
      it is the right one: any reachable `authorize` satisfies it, so authorize the subject the page reads, and a
      self-only `authorize` does not cover an org read that follows it;
    - if it names a server component of your own, mark it `'use client'` if it is one, or, since it may load its own data,
      load in the page instead, authorize there, and pass the rows: the check cannot see into a component;
    - if it reads nothing org-scoped (the seed, a public list), name it in `authz-exemptions.mjs` beside your
      `package.json`:

    ```js
    export default {
        outsideApi: {
            files: {
                // The locale layout and the (protected) group's layout share this URL, so one entry covers both.
                '[locale]/layout.tsx': {
                    reason:
                        "the seed's tenants, the instance's own list, not an org's data: the locale layout's theme " +
                        "fallback (tenants) and the signed-in header's tenant name (findTenant)",
                    mustMatch: {
                        kind: 'reads-only',
                        names: { findTenant: 'src/seed/index.ts', tenants: 'src/seed/index.ts' },
                    },
                },
                '[locale]/signin/page.tsx': {
                    reason: "signed out by definition: the simulated-mode picker lists the simulated world's people",
                    mustMatch: {
                        kind: 'reads-only',
                        names: { findTenant: 'src/seed/index.ts', listAllPeople: '@sssb/kit/adapters/fake/auth' },
                    },
                },
            },
        },
    }
    ```

    If your app came from an earlier generator, these two entries are what its layouts and sign-in page need (the same
    as the generated app's `authz-exemptions.mjs` in SSSB's `apps/starter` at this release); if you moved the seed, pin
    the file you moved it to. Two keys for one URL (`[locale]/layout.tsx` and `[locale]/(protected)/layout.tsx`) are both
    refused: write the one.

    An app that cannot fix every page at once may leave the check out while it does, by its id with a reason, in its
    suite file (`src/sssb.conformance.test.ts`):

    ```ts
    conformanceSuite({
        appDir: path.resolve(import.meta.dirname, '..'),
        optOut: { 'authz-mutations': 'pages being brought to the 0.10 authorization rule; tracked in <your issue>' },
    })
    ```

    This turns off the whole check, routes and Server Actions included, not only pages: it is a stopgap. Take the opt-out
    out again as soon as the pages pass.

    **Now deletable.** A comment on a page saying it is kept to the authorization rule by hand.

- b1aaea2: ### The authorization check judges read handlers too

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite's `authz-mutations` check now judges every exported route handler, GET, HEAD
    and OPTIONS as well as POST, PUT, PATCH and DELETE, by the same rules: it reaches `authorize(...)` on its own path, or
    its route has an exemption whose gate it passes. A read handler may also pass by reading nothing: it names nothing from
    outside itself but inert globals (`Response`, `Date`, `URL`, `JSON`), a `const` bound to a primitive literal (a
    string, number, boolean or `null`; not an object or array), `NextResponse` (`next/server`), `redirect`,
    `permanentRedirect` and `notFound` (`next/navigation`), and `appMode` and `isSimulated`, as a liveness probe does, or a
    CORS preflight whose headers are written inline; one that names `fetch`, `process.env` or any other import authorizes
    or names an exemption. Such a read passes under `src/app/api/service/` too, without `withServiceCaller`: it reads no
    data, so the wrapper that builds the caller's actor has nothing to add (any other read there, and every mutation, is
    still wrapped by it). Before, a GET that
    read org-scoped data without `authorize` passed, and showed a signed-in person with no standing (the role `none`) their
    org's rows. The check keeps its id, so an `optOut` naming it still applies; its title and its test's name changed. The
    framework exempts one more route, `storage/[...key]/route.ts`, the simulated-mode download twin of
    `storage-upload/route.ts`, when it opens with the simulated-mode 404. The SSSB plugin's `/sssb:new-slice` and
    `/sssb:new-entity` say so, and `/sssb:pre-pr`'s review checklist looks for a read, a page or a Server Action without
    `authorize(...)`, not only a mutating route.

    **To adopt.** Run the conformance suite (`pnpm test:unit`). For each read handler it names, authorize the read where the
    org is known, as the generated app's `src/app/api/items/route.ts` GET does:

    ```ts
    authorize(user, orgId, 'read', { type: 'Item', orgId })
    ```

    A read of the caller's own things authorizes its self-only subject, `authorize(user, user.orgSlug, 'read', { type:
'Notification', ownerId: user.id })` (or `NotificationPref`), and a service route its machine actor,
    `authorize(ctx.actor, 'read', { type: 'Job', orgId: ctx.identity.orgId })`. A read that is genuinely not org-scoped (a
    public one) names an entry in the app's `authz-exemptions.mjs`, with its reason and a `mustMatch` gate it passes; an
    existing entry now also covers a GET at the path it names, which passes its gate, authorizes, or reads nothing.

    A GET under `src/app/api/webhooks/` that neither authorizes nor reads nothing passes only when it is wrapped by the
    webhook guard (`withWebhookSecret`, `withMailgunSignature` or `withStandardWebhookSignature`), the gate of SSSB's
    `webhooks/` exemption. An app's own
    entry cannot replace that gate, but for one: a provider's verification handshake (a GET that checks a token and
    echoes a challenge) that is not wrapped can have a `reads-only` entry for its own file, mapping each import it reads to its module
    (see the reads-only gate's entry in these notes). A public read outside `src/app/api` (a feed, a sitemap route) can
    have one too, under the exemptions file's `outsideApi` key.

- aa98b12: ### Real mode under `next dev` needs Clerk's keyless mode disabled

    **Kind.** operator

    **Action.** required

    **What changed.** Under `next dev` (which sets `NODE_ENV=development`), Clerk's keyless fallback let a request on a path
    the proxy matcher skips carry forged `x-clerk-auth-*` headers that Clerk's `auth()` accepted as anyone. SSSB's Clerk
    adapter now refuses to read a session or call Clerk's Backend API in exactly the two cases Clerk's own code leaves that
    open: `NODE_ENV` is `development` and `NEXT_PUBLIC_CLERK_KEYLESS_DISABLED` is not `1` (or `true`), or `CLERK_SECRET_KEY` is
    unset (in any `NODE_ENV`: Clerk would then check a token against an empty key). Its error names the variable. Nothing
    else is refused: a production build (`next build`, then `next start`), and any other process with the secret key set and
    no `NODE_ENV=development`, such as a CodeBuild job program, an ops script or a test run, needs nothing. The same
    refusals now stop `createRealPorts` at boot and fail `sssb check-real-env` when that process has `NODE_ENV=development`,
    as a cutover item on `auth-dev`; and when it has neither that nor `NODE_ENV=production` (the preflight of `dev:real`
    runs before `next dev` does, with no `NODE_ENV` of its own), `check-real-env` prints a `notice:` saying what `next dev`
    would do with the environment it was given.

    **To adopt.** Wherever you run real mode under `next dev` (a `dev:real` script, say), set the variable for the whole
    script, so the preflight sees it too:

    ```sh
    export NEXT_PUBLIC_CLERK_KEYLESS_DISABLED=1 && APP_MODE=real sssb check-real-env && APP_MODE=real next dev
    ```

    A deployment built for production, and a process that is not `next dev`, needs nothing.

- 59fa027: ### The contract run catches a backslash literal the Data API refuses

    **Kind.** seam

    **Action.** required

    **What changed.** On the RDS Data API transport, a query with a plain string literal that ends in a backslash and a
    parameter after it (`ESCAPE '\'`, as seen live) failed on a real cluster with `syntax error at or near ":"`: the Data
    API's own parameter scanner evidently does not see the literal close. The Data API emulator that `pnpm test:contract` runs now reads
    parameters the same way, so such a query fails the contract run with the same error instead of passing it. Nothing changes
    on the `pg` transport, and the dialect's own behaviour on a real cluster is unchanged. SSSB's Data API runbook (in SSSB's
    repository, `docs/runbooks/data-api.md`, step 2) has the live check. A contract run that passed before can fail now; when
    it does, the same query was already failing on a real cluster over the Data API (it runs for every app, `pg` ones included,
    unless the app opts out of `contract-data-api`).

    **To adopt.** If your contract run now fails with that error, write the one backslash in a form both scanners read
    alike. The simplest is `chr(92)`, which has no backslash in its text at all:

    ```ts
    sql<boolean>`${sql.ref('name')} LIKE ${pattern} ESCAPE chr(92)`
    ```

    Or an escape-string literal, which in SQL text is `E'\\'` (an `E` string, inside which two backslashes are one). Mind the
    TypeScript source: a `sql` template reads its text with JavaScript's own escapes applied, so in source that SQL is written
    with four backslashes, `` sql`... ESCAPE E'\\\\'` ``; written with two, the database receives `E'\'`, an unterminated string.
    Do not write a plain `'\\'` in source either: JavaScript makes it `'\'`, the very literal that fails.

- 3eddf36: ### Framework migration 0019: a job's attempt, its first attempt, and when a retry may run

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration `0019_job_attempts` adds three columns to `jobs`: `attempt` (from 1; every
    existing row is attempt 1), `retry_of` (the first attempt's id on a retry, a foreign key to `jobs`), and `run_after` (set
    only on a retry waiting out its delay). It also adds two partial indexes. The migrator applies it on its next run, after
    any app migrations a database has already run, which the order-independence rule allows. It is numbered 0019, after
    `0018_organizations_write`, which 0.9.0 added.

- 3eddf36: ### A job kind can opt in to retries with backoff

    **Kind.** seam

    **Action.** optional

    **What changed.** A job used to be tried once: a failure, or a job the in-process runner lost, ended it `failed` for
    good. A kind may now say, in the seam's optional `jobRetry` export (`@sssb/app-config/jobs`, beside `jobNotify`), how
    many attempts it allows (at most 10) and the delays between them (each at most 30 days; an entry past either limit is
    ignored and the kind runs once). Each attempt is a job row of its own: the failed one
    stays `failed`, and the next is queued until its delay has passed. The scheduled tick then starts it, so the tick's
    period is the floor under every delay. A handler is told `ctx.attempt` and `ctx.firstJobId`, a key that stays the same
    across attempts. Only the last attempt's outcome notifies, and a failure after several attempts says how many. A kind
    that says nothing runs once, as before. The tick gains a third drain, between schedules and deliveries: it starts at
    most 100 due retries, none after the tick's first 10 seconds (schedules start none after 6, deliveries none after 16),
    and the cron route's JSON gains a `retries` part. `runScheduledTick`'s budget
    takes `maxRetries` and `retriesWindowMs`. The job views carry `attempt` and `retryOf`, and a service caller's job list
    (`listServiceJobs`) leaves out a retry still waiting. `pnpm tick` reports retries.

    **To adopt.** For a kind whose handler is idempotent, add to `src/app-config/jobs.ts`:
    `export const jobRetry: Partial<Record<AppJobKind, JobRetry>> = { 'sweep-items': { attempts: 3, delaysMs: [60_000, 600_000] } }`,
    with `JobRetry` from `@sssb/kit/core/jobs`. Key the handler's side effects on `ctx.firstJobId`. If the static demo
    starts the kind, pass the same map as `useDemoWorld`'s `jobRetry`.

    **Now deletable.** A kind's own resume-at-the-next-scheduled-run discipline, kept only so that a failed or cut-off run
    was picked up an hour later.

- 7fb8a2c: ### A dropped connection to the model provider is `LlmUnavailableError('connection-lost')`

    **Kind.** seam

    **Action.** optional

    **What changed.** A connection to the provider that drops while an answer is being read, or that `fetch` cannot make, ended as the SDK's own error (a plain `AnthropicError('terminated')`, undici's bare `TypeError('terminated')`, or an `APIConnectionError`), neither repeated nor mapped. The real adapter now repeats such a call once, inside its deadline (a stream only if it had delivered no text), and then throws `LlmUnavailableError` from `@sssb/kit/ports/errors` (new in this release; its own entry says what it is) with the reason `connection-lost`. A `withPortErrors` that maps `LlmUnavailableError` (this release's `@sssb/create` entry for it says how to add one) answers it with a 503. `connection-lost` is one of the four reasons of `LlmUnavailableReason`, beside `rate-limited`, `overloaded` and `timed-out`; a fixture entry's `failure` may name it. The static demo's `replayAssistant` now replays a default fixture entry's `conversation` with its tools, as the fake adapter does, where it answered the entry's `response` alone.

    **To adopt.** Nothing breaks at runtime. Code you write that switches exhaustively on an `LlmUnavailableError`'s `reason` covers all four reasons; TypeScript reports one left out. Code that matched the SDK's connection errors around an LLM call must match `LlmUnavailableError` instead.

    **Now deletable.** A hand-written retry or catch that rebuilds the provider's `terminated` or connection errors into an error of the app's own.

- 148ce42: ### LLM calls have a deadline, and a provider's rate limit is `LlmUnavailableError`

    **Kind.** seam

    **Action.** required

    **What changed.** `createRealLlm` built the Anthropic client with the SDK's defaults: ten minutes per attempt, two retries that sleep a provider's whole `Retry-After`, and a vendor 429 or 529 surfacing as the SDK's own error. Every LLM port call (`complete`, `stream`, `runToolLoop`) now ends within 25 s, retries and a tool loop's `execute` calls included, by default (the server function has 30 s). A rate limit (429), an overloaded provider (529) and a call past its deadline throw `LlmUnavailableError` from `@sssb/kit/ports/errors`, with `reason` `rate-limited`, `overloaded` or `timed-out`, the vendor SDK's error as `cause` and a `retryAfterSeconds`. `LlmRequest` and `LlmToolLoopRequest` gain an optional `timeoutMs`, and `createRealLlm(key, { timeoutMs, maxRetries })` takes defaults for an app that builds it. The adapter, not the SDK, retries each request to the provider once, and only when twice the wait is less than what is left of the deadline. The fake adapter rejects a `timeoutMs` that is not a positive number of at most 2^31 - 1 milliseconds with a `RangeError`, as the real one does. The app guide gains a rule on it.

    **To adopt.** One call on a request path (a route, or a job the in-process runner runs inside the server function) needs nothing: 25 s is inside that function's 30 s limit. The deadline is per call, so a route that makes two (a tool loop and then a stream, say) or that first waits for a resuming Data API cluster (up to 18 s) can still outrun the function: pass each call a `timeoutMs` that keeps their sum under it. But an LLM call that takes longer than 25 s now fails where it used to succeed, so an app whose job runs on a runner without the server's limit (the CodeBuild runner) breaks if it does nothing: that job's handler passes a longer `timeoutMs` on the request, to `complete`, `stream` or `runToolLoop`:

    ```ts
    await ctx.llm.complete({ purpose: 'summarize-bundle', messages, timeoutMs: 120_000 })
    ```

    Then let `LlmUnavailableError` propagate from a route into `withPortErrors` (the starter's changeset for `@sssb/create` adds the 503), and from a job handler, which fails the job. Code that matched the SDK's `RateLimitError` or `InternalServerError` around an LLM call must match `LlmUnavailableError` instead; an app's own adapter is not affected.

    **Now deletable.** A hand-written timeout or `Promise.race` around an LLM call, and a catch that rebuilds the provider's 429 or 529 into an error of the app's own.

- 18ee316: ### A stream that fails after text is visible, and a fixture can fail the same way

    **Kind.** seam

    **Action.** optional

    **What changed.** The conformance suite gains a check, `llm-stream-failure`, which every app runs from its own `src/sssb.conformance.test.ts` with no change: a stream that fails after some of its text ends in a thrown `LlmUnavailableError` and not in an end that reads as a complete answer, in the real adapter, the fake adapter and the static demo's replay alike. A fixture entry (`fixtures/llm/<purpose>.json`) may now carry `"failure": { "reason": "overloaded" }` (or `rate-limited`, `timed-out`): the fake adapter's `complete` throws, its `stream` yields the entry's `response` and then throws, its `runToolLoop` runs the recorded tool calls and then throws; the static demo's `replayAssistant` takes the same entry. `@sssb/kit/adapters/fake/llm` exports `createFakeLlm({ fixturesDir, catchRequests })` beside `fakeLlm`. The port's docs and the app guide say what `stream` can throw.

    **To adopt.** Nothing breaks. An app with a route or a screen that consumes `llm.stream` can test its failure path with a fixture entry that has a `failure`, and should say the failure in the response's body once the response has begun (SSSB's reference app, the showcase, does so in its assistant route, whose NDJSON answer ends with an `{ "error": ... }` line). An app that leaves the check out names it in `optOut` with a reason.

    **Now deletable.** A hand-written fixture or mock that throws partway through a stream to test a consumer's failure path.

- 548dce0: ### The CodeBuild runner notices a lost build

    **Kind.** operator

    **Action.** optional

    **What changed.** A CodeBuild job whose build ended without posting the jobs webhook used to stay queued for ever, and
    a kind that retries never retried it. The runner now records each job's build id, and the scheduled tick's sweep asks
    CodeBuild (`BatchGetBuilds`) about each job still open and quiet for five minutes. It fails as lost a job whose build
    ended that long ago, a job whose build CodeBuild no longer knows, a job whose StartBuild CodeBuild refused, and, after an hour, a job
    whose start never recorded a build. A
    failure arms the next attempt of a kind whose `jobRetry` allows one, and notifies as the jobs webhook does. A build
    still in progress is left alone. Jobs written before this release, which have no recorded build, are never judged.

    **To adopt.** Allow the server's role `codebuild:BatchGetBuilds` on the job project's builds, beside the
    `codebuild:StartBuild` it already has. Without it each tick logs that the sweep could not read builds, and judges
    none.

- 7794ad6: ### The pg transport connects over verified TLS

    **Kind.** operator

    **Action.** required

    **What changed.** On the `pg` transport the server and the Migrator now connect to Postgres over TLS that checks the
    server's certificate chains to a trusted root and names the host it connects to (libpq's `verify-full`). Before, TLS
    was only what `DATABASE_URL` asked for, which on `SssbApp` was nothing, and the URL the Migrator builds from the
    secret carried none. Two optional variables set it: `DATABASE_SSL_MODE` (`verify-full`, the default when unset or empty, or `disable`) and
    `DATABASE_SSL_ROOT_CERT` (the absolute path of a PEM file whose certificates are then the only roots trusted). `SssbApp`
    sets both on the server and the Migrator, trusting the Amazon CA bundle in the Lambda Node.js runtime
    (`/var/runtime/ca-cert.pem`). A `DATABASE_URL` that sets `sslmode`, or any other `ssl*` parameter or `uselibpqcompat`,
    is refused at boot, because `pg` would let it override the mode. The Data API transport is unchanged.

    **To adopt.** On `SssbApp`, upgrade `@sssb/kit` and `@sssb/cdk` together, then **deploy the upgraded stack
    (`cdk deploy`) before you ship the server's new code.** The stack sets the two variables on the server and the Migrator;
    the server's code is what your pipeline ships (`aws lambda update-function-code`). The order matters one way only: the
    new code under the old stack's environment has no root file, so it verifies against Node's own roots, which do not hold
    Amazon RDS's, and every database connection fails; the old code ignores the new variables, so a stack deployed first
    changes nothing until the code follows. Then run the Migrator, the first thing to connect with the new settings, and
    ship the code once it succeeds.

    If the Migrator cannot connect over TLS, the way back while you find out why is `DATABASE_SSL_MODE=disable` on both
    functions, which connects as the previous release did, with `DATABASE_SSL_ROOT_CERT` taken off them too: the stack sets
    it, and a root file beside `disable` is refused at boot. In your stack, assign the `SssbApp` it creates and deploy:

    ```ts
    const sssbApp = new SssbApp(stack, 'Default', { ... })
    for (const fn of [sssbApp.server, sssbApp.migrator]) {
        fn.addEnvironment('DATABASE_SSL_MODE', 'disable')
        ;(fn.node.defaultChild as cdk.CfnResource).addPropertyDeletionOverride('Environment.Variables.DATABASE_SSL_ROOT_CERT')
    }
    ```

    This is the one time `disable` belongs on a deployed database, and only until the cause is fixed: take it out then. Then prove TLS on the deployed
    cluster: `pnpm exec sssb doctor` reports a framework cutover row named `db-tls` that your workspace's
    `docs/cutover-checklist.md` does not mention (the file was written when the workspace was generated, before the row
    existed). Add it beside the others, in their shape:

    ```md
    - [ ] `db-tls`: On `pg`, the server and the Migrator reach the database over TLS that verifies its certificate (`DATABASE_SSL_MODE`: `verify-full` when unset, never `disable` deployed; `DATABASE_SSL_ROOT_CERT`: the roots)
    ```

    and close it once the deployed cluster proves it: with `rds.force_ssl` set to 1 in its parameter group the Migrator
    still returns `{ ok: true }` and the app still serves; `pg_stat_ssl` (joined to `pg_stat_activity`, run as the master user)
    shows TLS on every connection the app holds; and both Lambdas show `DATABASE_SSL_MODE` as `verify-full` or unset, since
    `pg_stat_ssl` shows encryption, not that the certificate was checked. (SSSB's own checklist, in SSSB's repository, has
    the full row.) A deployment of your own (another Postgres host) sets `DATABASE_SSL_ROOT_CERT`
    to its host's root bundle unless its certificate chains to a root Node trusts, and removes `sslmode` and the other
    `ssl*` parameters from `DATABASE_URL`. A real-mode run against a local Postgres with no TLS sets
    `DATABASE_SSL_MODE=disable`; never set it on a deployed database but as the stopgap above. A Lambda deployed from a container image may not have
    `/var/runtime/ca-cert.pem`: put the RDS bundle in the image and point `DATABASE_SSL_ROOT_CERT` at it.

    Two more settings are refused: `NODE_PG_FORCE_NATIVE` at boot (pg's native client ignores `DATABASE_SSL_MODE`), and a
    `CONTRACT_DATABASE_URL` that sets `sslmode` or another `ssl*` parameter, when the contract run opens its first
    connection, for the reason a `DATABASE_URL` that sets one is. The contract run connects without TLS, so a server that
    accepts only TLS connections cannot serve it.

    **Now deletable.** An `?sslmode=...` query string appended to `DATABASE_URL` by hand, and a `NODE_EXTRA_CA_CERTS`
    setting added only so the database's certificate would verify.

- 548dce0: ### Framework migrations 0020 and 0021: a job's build, and a schedule's failures

    **Kind.** migration

    **Action.** none

    **What changed.** Framework migration `0020_job_runner_ref` adds a nullable `runner_ref` to `jobs`, where the CodeBuild
    runner records each job's build. `0021_schedule_failures` adds `failure_count` (default 0) and a nullable `last_error`
    to `job_schedules`. The migrator applies both on its next run, after any app migrations a database has already run,
    which the order-independence rule allows.

### Patch Changes

- b026b89: ### A scheduled tick is bounded, and fair across tenants

    **Kind.** none

    **Action.** none

    **What changed.** `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`) used to drain every due schedule and
    every due webhook delivery of every tenant, one tenant's backlog after another's, so a long backlog or a slow endpoint
    could run the cron route past the server's limit and leave later tenants waiting. A tick now spawns at most 100 due
    schedules, none after its first 6 seconds (of which the first 2 are the lost-job sweep's), and attempts at most 100 due deliveries, none after 16, taking each
    tenant's due rows in turn, the tenants in a fresh random order every tick. What a tick leaves stays due for the next one,
    untouched. The route's JSON gains `deferred` and `stoppedBy`, for schedules and inside `deliveries`; `runDueSchedules`
    and `runDueDeliveries` take an optional budget as a last argument (called without one they still drain every due
    row), and `runScheduledTick` takes optional `{ budget }` for a server whose limit differs. `pnpm tick` and the dev
    ticker say when a tick stopped on its bound and what it left.

    A drain lists tenants for at most half of what is left of its window, then runs what it listed, and lists on if it
    finishes with time to spare. With more
    tenants than that half can list (each a transaction of its own: about four calls on the RDS
    Data API), each tick serves a fresh random set of them, and the others wait for a later tick.

    On an RDS Data API stack whose Aurora cluster can pause (minimum capacity 0, `SssbApp`'s default outside production),
    the tick that wakes the cluster first waits for it to resume, 12 to 14 seconds when measured. Every window runs from
    the tick's start, so that tick may judge no lost jobs, spawn no schedules and start no retries; the next tick, on a running cluster, does.

- aa98b12: ### The Clerk adapter reads the signed-in person once per server render

    **Kind.** none

    **Action.** none

    **What changed.** In real mode every `getCurrentUser()`, `listMyOrgs()`, `requireUser()` and `requireRole()` called
    Clerk's Backend API again, twice for `getCurrentUser()`. Within one server render (a layout, its page and their
    components) the person's account and their memberships are now read once each and shared, so reading the signed-in
    person costs a page render at most two Backend API calls (one more per 100 orgs a person belongs to). Other calls (a
    team's members, another person's account, an invitation) are not shared. Nothing is kept past the request, so
    a role change, a removal from an org or a ban shows on the next one. A route handler is not a render, and reads on
    each call as before.

- 9694e30: ### A real-mode user menu that signs out in the browser

    **Kind.** seam

    **Action.** optional

    **What changed.** A new published subpath, `@sssb/kit/adapters/real/user-menu`, exports `RealUserMenu`: the user menu for
    real mode, which signs out through Clerk's client (this session only, then to the page you name), falling back to the
    sign-out route until Clerk has loaded, so the browser does not keep a short-lived session token after the server has
    revoked the session. The conformance check `real-auth-provider` counts it as a real auth form, so a layout that loads it
    must sit under one that mounts `RealAuthProviders`, as the protected layouts already do.

    **To adopt.** Load it only in real mode, with `import()`, as any of SSSB's real adapters; the `@sssb/create` entry
    "The header's sign-out ends the session in the browser too, in real mode" shows where the starter does.

- 67d3f79: ### A CodeBuild job is marked from its first write, and the tick's sweep is bounded

    **Kind.** none

    **Action.** none

    **What changed.** Two fixes to what the CodeBuild runner's lost-build sweep left open.

    - **A CodeBuild job carries its `starting` mark from its first write.** It used to be written just before StartBuild,
      as a write of its own. If that write failed, the job stayed queued with no mark, and the sweep never judged it. The
      jobs port now says what a job's row starts as (`JobsPort.startingRef`, optional), and the row is written with it:
      `submitJob`, a schedule's spawn and a retry's claim all do.
    - **The tick's sweep for lost jobs has a bound of its own.** It is given a budget, a window of the tick's first two
      seconds and at most 100 jobs failed (`JobsPort.sweep(now, budget)`, the budget optional). Both runners' sweeps take
      tenants in a fresh random order and stop when the budget is spent, so a sweep that finds many lost jobs leaves the
      drains their windows. The CodeBuild runner's sweep fails each lost job as soon as it finds it, so time spent asking
      CodeBuild never throws away what it found. `runScheduledTick`'s budget takes `maxSweep` and `sweepWindowMs`, both
      optional, and throws a `RangeError` for one that is not a usable bound (`NaN`, or a `maxSweep` below 1), as it does
      for the drains' fields.
    - **A retry whose StartBuild may have started a build is left to the sweep.** A timeout or a server fault from
      StartBuild may still have started the build. A first attempt already stayed `starting` then, for the sweep to judge
      after the hour; a retry was failed at once, which armed the next attempt beside a build that might be running and
      dropped that build's result. It now stays `starting` too. A client fault (CodeBuild refused) still fails the attempt
      at once. A runner of your own can say the same: `start` throws an error with `mayHaveStarted: true`, and the port
      has a `startingRef` and a `sweep` (`mayHaveStarted`, `@sssb/kit/ports/jobs`).

- 7e64f05: ### The Data API's resume probes that do not answer are aborted

    **Kind.** none

    **Action.** none

    **What changed.** While a paused cluster resumes, the Data API transport probes it with `SELECT 1` and, when a probe has
    not answered in two seconds, leaves it behind and sends the next one after the usual pause. A probe that never answered held a socket of
    the AWS SDK's client for as long as it lived, and one was added about every three seconds, so a long wait could fill the
    client's socket pool and queue the app's own calls behind them. A probe is now aborted six seconds after it was sent (a
    late answer inside that still ends the wait), and every probe still out is aborted when the wait ends or its last
    caller gives up, so at most three are in flight. The transport passes the SDK's own `{ abortSignal }` request option, which
    `RDSDataClient.send` already accepts; the contract suite's emulator, which always answers, ignores it.

- 548dce0: ### A schedule that keeps failing backs off, and one that cannot parse turns off

    **Kind.** none

    **Action.** none

    **What changed.** A schedule whose spawn failed inside its transaction stayed due and failed again on every tick,
    taking one of its tenant's turns each time. Now one whose spec no longer parses is disabled at its first such failure,
    with a `schedule.disabled` audit event saying why. Any other such failure backs the schedule off on the webhook
    deliveries' backoff (one minute, then five, thirty, two hours, then six hours), and the next spawn that commits clears
    it. The schedule keeps the count and the latest error (`failureCount`, `lastError` in the Simulator's schedule view).

- 43242ac: ### One answer for a missing id and a refused one

    **Kind.** seam

    **Action.** optional

    **What changed.** The app guide (`@sssb/kit/guide.md`) has a new rule in its Authorization section: a person who may
    not act gets the same answer, status and body, whether or not a thing the request names exists (a row by its id, an
    org by a slug in the body), so nothing can be probed. Authorize before the lookup when the session alone can decide;
    when the decision needs the row (a two-sided subject), throw `NotFoundError` for a missing row and rethrow a
    `ForbiddenError` as `NotFoundError` in a `catch` that always rethrows. The conformance check cannot see the order of a
    lookup and an `authorize`, so no gate keeps the rule and nothing fails on upgrade: it is kept by hand. The guide's
    earlier "call it before any `try`" now excepts that `try`.

    **To adopt.** Read the guide's rule "A person who may not act gets the same answer, status and body, whether or not a
    thing the request names exists", then review your own routes that look something up by request input: an `[id]` in
    the path, a slug or id in the body. A route that answers 404 for a missing row before it authorizes tells a person who
    may not act which ids exist; move `authorize` before the lookup, or, when it needs the row, use the guide's rethrow.
    Pin each such route with a route test that sends an existing id and a missing one as a person who may not act, and
    expects the same status and body for both.

- 71f299e: ### The dev-ticker marker is written whole and cleared without a gap, and a failing default fixture entry always fails typed

    **Kind.** none

    **Action.** none

    **What changed.** `@sssb/tools`: the dev ticker's marker is written to a name beside it and renamed onto it, so a Playwright config loading at that instant never reads half of it and passes over a ticking dev server; and a stale marker is moved aside and judged from the copy before it is deleted, so a marker another wrapper writes at the same moment is not removed with it. `@sssb/kit`: a default fixture entry with a `failure` and no answer to replay (`response: null`, no `conversation`) now throws `LlmUnavailableError` from the fake adapter's `complete`, `stream` and `runToolLoop`, as the static demo's replay already did; it threw a plain "no default entry" error.

    **Now deletable.** An `response: ""` written only so that a failing default entry would fail typed.

- cc6d105: ### A feature-flag read waits for PostHog one second at most

    **Kind.** none

    **Action.** none

    **What changed.** The protected layout awaits a feature-flag read on every authenticated render, and the PostHog
    adapter had no bound of its own on it: the client's was three seconds with one retry after a delay, so a slow PostHog
    could hold every page for six seconds or more. A flag read now waits `FLAG_TIMEOUT_MS` (one second), with no retry, and answers the
    default the caller passed when PostHog fails or outruns it, as it already did on a failure. Capturing events is
    unchanged (two seconds).

- cc6d105: ### `sssb check-real-env` says when `CLERK_AUTHORIZED_PARTIES` is unset

    **Kind.** operator

    **Action.** optional

    **What changed.** `CLERK_AUTHORIZED_PARTIES` is optional, and unset it leaves a deployment accepting a Clerk session
    token minted for any origin its instance signed. Nothing told an operator the check was off. After a passing
    `sssb check-real-env` prints `real-mode env complete`, it now prints a `notice:` line when the variable is unset, and one
    for any variable spelled like it and not it (`CLERK_AUTHORISED_PARTIES`), which does nothing though a value looks set. The exit code is unchanged: unset is a supported setting, so a notice is advice, never a failure. The lines come
    from `realEnvNotices()` in `@sssb/kit/adapters/real/index`, which `check-real-env` calls if the framework has it. It
    reads the environment the command runs in, so it speaks for your server only when run with the server's.

    **To adopt.** Nothing is required. Read the notice, and set `CLERK_AUTHORIZED_PARTIES` on the server to the origins it is
    served from if you meant to (SSSB's adopting reference, `docs/adopting-reference.md` in SSSB's repository, "Name the origins whose session tokens your app accepts").

- 4cbff8b: ### Real sign-in waits for Clerk to load, and lets a person end a session a failed sign-in left

    **Kind.** none

    **Action.** none

    **What changed.** The real sign-in form (`@sssb/kit/adapters/real/sign-in-form`) no longer submits a password before
    Clerk's browser SDK has loaded: its button shows it is busy until then. Before, a password sent that early could act on
    an attempt the browser already held, sending its account a code or finishing it. And once Clerk has created a session
    for the attempt (the password alone, or an accepted second-step code) but finishing the sign-in fails, the form now
    signs that session out (that session only) when the person goes back from the second step, or offers a "Sign out"
    button on the password form, and then shows the form ready to sign in again, with no error left on it. Before, the session stayed on the browser
    while the form showed the password again, so the next page load could come up signed in.

- 7e64f05: ### A failed rollback no longer replaces the error that made the transaction roll back

    **Kind.** none

    **Action.** none

    **What changed.** When the work inside `db.withTenant()` (or the Data API transport's migrations) throws, Kysely rolls the transaction back, and a rollback that
    fails in turn used to replace the work's error with its own: a handler that threw `ForbiddenError` reached the route as
    a `DatabaseUnavailableError` (a 503, not a 403) when the Data API throttled or timed out the rollback. `withTenant` now
    throws the work's own error, with the rollback's failure kept on it as a non-enumerable `rollbackError` property (where
    the error is an object that takes one) and logged as a warning. `pg` runs the same code (`withTenant` is one for both transports), though only the Data API transport is tested with a failing rollback. A rollback you
    make yourself, through a controlled transaction (`startTransaction()`, then `rollback()`), still fails as it did, and a
    transaction opened on the raw handle (`getDb().transaction()`) keeps Kysely's own behaviour. A failed commit is thrown
    as it was.

## 0.9.1

### Patch Changes

- f50b8d9: ### 0.9.1 is 0.9.0's release

    **Kind.** none

    **Action.** none

    **What changed.** Nothing an adopter runs. v0.9.0's release commit failed one of SSSB's own tests, a test that named
    0.9.0 as "some other version", so its tag was never published. 0.9.1 publishes the same changes, and the test now
    derives that other version from the generator's own.

    **To adopt.** Nothing beyond 0.9.0's notes (`docs/releases/v0.9.0.md`), which list every change in this release.

    **Now deletable.** Nothing.

## 0.9.0

### Minor Changes

- 7fdb607: ### `publicOrigin` and `clientAddress`, and a lint rule against reading the raw request

    **Kind.** seam

    **Action.** required

    **What changed.** A new subpath, `@sssb/kit/adapters/edge-headers`, gives an app the visitor's origin
    (`publicOrigin(request)`) and address (`clientAddress(request)`). Behind `SssbApp`, `request.url` and `nextUrl` name the
    server's own bind address and port (3000), never the visitor's host, and the first `X-Forwarded-For` entry is whatever the visitor
    wrote. A new rule in the app preset, `sssb/no-raw-request-origin`, fails a module under `src/` (tests aside) that:

    - reads a forwarded header by name from a request's headers (`request.headers.get('x-forwarded-for')`, `X-Real-IP`,
      `CF-Connecting-IP`, `Forwarded`, `Host`, the other `X-Forwarded-*`);
    - takes the `origin`, `host`, `hostname` or `href` of `new URL(request.url)` or of `request.nextUrl`, by member or
      destructuring;
    - builds `new URL(path, request.url)` (or on `request.nextUrl`), a redirect included, except in the app's own
      `src/proxy.ts` (or `src/middleware.ts`), where Next relativizes a same-origin redirect or rewrite and nowhere else: a
      route handler's `NextResponse.redirect(new URL('/en/dashboard', request.url))` sends the visitor to the server's bind
      address;
    - passes `baseUrl: request.url`.

    "The request" is an object named `req`, `request` or `nextRequest` (with or without a leading `_`), or a `.req` or
    `.request` member (`ctx.request`): the `url` of a webhook, a row or a form field is someone else's, and reading its
    origin is correct code. The rule reads names, not types, so a request held under another name gets past it, as does
    the request's URL stored in a variable and used later, or a `request.nextUrl.clone()` handed to a redirect
    (safeinsights/sssb#242).

    **To adopt.** Run `pnpm lint` after upgrading. For each finding:

    ```ts
    import { clientAddress, publicOrigin } from '@sssb/kit/adapters/edge-headers'

    // A link a visitor follows: an email, a URL you store.
    const link = new URL(`/${locale}/accept-invite`, publicOrigin(request)).toString()

    // A rate limit, a lockout, an audit record's "from". undefined means unknown: never a free pass.
    const from = clientAddress(request)
    ```

    A redirect needs neither: `redirect('/path')` (from `next/navigation`) and a relative `Location` are right as they are; in
    a route handler, write `NextResponse.redirect(new URL('/en/dashboard', publicOrigin(request)))`. Reading `pathname` or
    `searchParams` from the request's URL is still allowed. Outside a request (a job), `publicOrigin()` needs the server's
    `PUBLIC_ORIGIN` (the operator entry of this release). In `pnpm dev`, `publicOrigin` is the dev server's own origin and
    `clientAddress` is `undefined`.

    **Now deletable.** A helper that builds the app's origin from `x-forwarded-host` and `x-forwarded-proto`, or from
    `request.url`; one that takes the client's address from `X-Forwarded-For`, `X-Real-IP` or `CF-Connecting-IP`; and a
    `baseUrl: request.url` passed to `sendOrgInvite` or `applyDemoPreset` (pass `publicOrigin(request)`).

- 266f4dd: ### A request can create, rename and delete teams in its own tenant

    **Kind.** migration

    **Action.** optional

    **What changed.** Framework migration `0018_organizations_write` grants `app_user` `INSERT` (of a team's tenant, slug
    and name), `UPDATE` (of its name) and `DELETE` on `organizations`, behind row-level security that confines each write
    to the request's tenant: reads stay open across tenants, as before, a new team may not take a slug another tenant's
    team holds, and `TRUNCATE` is not granted. It also adds a
    unique constraint over `(tenant_id, id)`, so an app table can pin its team to its own tenant with a composite foreign
    key. Before this, a route that wrote a team inside `withTenant` failed with `permission denied`.

    **To adopt.** Nothing to do for the migration: it runs with the others. A route that creates, renames or deletes a
    team writes it inside `db.withTenant(tenantId, ...)`, after `authorize(...)` on its own subject. A team's slug and id
    are not a request's to change: the slug names the team to the auth provider and in its inbound mail address. To keep a table's team
    in its own tenant, declare `FOREIGN KEY (tenant_id, org_id) REFERENCES organizations (tenant_id, id)` in a new
    migration of yours. If a database role other than the table owner writes `organizations` outside `withTenant` (a sync
    through a raw handle on a separate application role you granted writes yourself), that write is now held to the tenant
    policies: run it inside `withTenant` for the team's tenant, or as the owner.

    **Now deletable.** A raw-client exception (an entry in `lint-exceptions.mjs`) that exists only so a route can write
    `organizations` as the table owner.

- 7fdb607: ### `PUBLIC_ORIGIN`, and the visitor's address from `SssbApp`'s edge

    **Kind.** operator

    **Action.** required

    **What changed.** `SssbApp`'s viewer-request CloudFront Function now also writes `x-sssb-viewer-address`, the address
    CloudFront took from the visitor's connection, over any a visitor sent, and the construct sets `SSSB_EDGE=cloudfront` on
    the server, which tells `@sssb/kit`'s `publicOrigin` and `clientAddress` to believe that header and `x-forwarded-host`.
    Without `SSSB_EDGE` (in `pnpm dev`, or on a host of your own) neither reads a forwarded header, and the server refuses
    `SSSB_EDGE` off Lambda. A new optional server setting, `PUBLIC_ORIGIN`, is the origin `publicOrigin` returns wherever
    it is set, in a request and outside one. A malformed `PUBLIC_ORIGIN`, or an `SSSB_EDGE` other than `cloudfront` or off
    Lambda, fails `sssb check-real-env` and the server's boot, naming cutover row `domains-and-certs`. `cdk synth` now
    fails a behavior that reaches the server without `sssbApp.forwardedHost` on `viewer-request`, on any distribution in
    the construct's stack, an origin group's included.

    **To adopt.** Redeploy with this `@sssb/cdk`. Once the deployment has a custom domain, set the server's `PUBLIC_ORIGIN`
    to its origin, a bare origin with no trailing slash (`PUBLIC_ORIGIN=https://app.example.org`), so every link names it
    rather than the host a visitor came in on; set it too wherever a job, or the cron route the scheduled tick calls, builds
    a link. If synth now fails naming a behavior, give that behavior the function:
    `functionAssociations: [{ function: sssbApp.forwardedHost, eventType: FunctionEventType.VIEWER_REQUEST }]`. Without it,
    a visitor writes the host and address the server believes. Never set `SSSB_EDGE` yourself.

- 394e053: ### `STORAGE_UPLOAD_TARGET=put` for a store that takes a presigned PUT

    **Kind.** operator

    **Action.** optional

    **What changed.** `STORAGE_UPLOAD_TARGET` (read with `STORAGE_PROVIDER=s3-compatible`) accepts `put` beside `post` and
    `none`: `createUploadTarget` then mints a presigned PUT, which Cloudflare R2 accepts and a presigned POST it does not.
    It is not a new required variable, so the required-environment snapshot is unchanged. `createS3Storage` takes the same
    choice as `uploadTarget: 'put'`; the client it builds then defaults `requestChecksumCalculation` to `WHEN_REQUIRED`,
    and a client you pass in must already be set so (the SDK's default signs the checksum of an empty body into the URL,
    and `createUploadTarget` throws, naming the setting, when it sees one).

    **To adopt.** On R2, set `STORAGE_UPLOAD_TARGET=put`, pass `sizeBytes` when you mint (see the `UploadTarget` change),
    and give the bucket a CORS rule that lets your app's origin `PUT` with the `Content-Type` header. Check on a real
    bucket that an upload lands at the key, that a body of another length or type is refused, and whether R2 holds the
    signed length or your `head` check does; cutover row `storage-compatible-store` says how.

    **Now deletable.** A route that receives the file and calls `put` only because the store had no presigned POST.

- 394e053: ### `UploadTarget` has a PUT form, for stores without presigned POST

    **Kind.** seam

    **Action.** required

    **What changed.** `StoragePort.createUploadTarget` returns an `UploadTarget` that is now one of two shapes: a
    `PostUploadTarget` (`{ url, fields }`, with an optional `method: 'POST'`, unchanged for a store that has presigned
    POST) or a `PutUploadTarget` (`{ method: 'PUT', url, headers }`: the browser PUTs the file as the body). Code that
    reads `target.fields` no longer typechecks until it narrows. An app that stays on `s3` or a POST store gets the same
    value at run time, plus `method: 'POST'` (a test that compares the whole target must expect it). `UploadConstraints` gains an optional `sizeBytes`, the exact size of the file the browser
    will send. A PUT has no size policy, so its URL signs that size, and an adapter minting a PUT refuses a call without
    it. `createFakeStorage({ uploadTarget: 'put' })` (`@sssb/kit/adapters/fake/storage`) is the fake's PUT form, and its
    `/api/storage-upload` twin in the showcase serves it.

    **To adopt.** Where your server passes `createUploadTarget`'s result through as JSON, change nothing but its type
    (`UploadTarget`). Where it reads `.fields`, narrow first: `if (target.method === 'PUT') { … }` (a target whose
    `method` is absent is a POST). In the browser, switch the same way: a POST appends `fields` and then the file to a
    `FormData`; a PUT is `fetch(target.url, { method: 'PUT', headers: target.headers, body: file })`. If your mint route
    has the client's file size, pass it as `sizeBytes` beside `maxBytes` (and refuse one over `maxBytes` first); a POST
    store ignores it. A route that must hold the ceiling on a PUT store should `head` the object when the upload is
    confirmed and `delete` one over `maxBytes`: the store holds a signed length only if it honours one. Your own storage
    adapter (`@sssb/kit/ports/storage`) may keep returning the POST shape as it is.

### Patch Changes

- 2046326: ### The Simulator host takes an app's own tabs, and shows the dev ticker where the app serves it

    **Kind.** seam

    **Action.** optional

    **What changed.** `SimulatorHost` (`@sssb/kit/components/simulator/simulator-host`) takes `extraTabs`, the panel's own
    `SimulatorExtraTab[]`, and exports `useSimulatorWorld()`, which an app's tab content calls to read the world's jobs
    (polled while that tab is open). Both are provisional until safeinsights/sssb#152 decides how an app's tabs reach the
    host, and may change shape then. The Jobs tab's dev ticker control now shows on the host wherever the app's own
    `src/app/api/simulator/ticker/route.ts` answers; where it answers 404, as SSSB's catch-all does, there is no ticker,
    as before.

    **To adopt.** Nothing, unless your app registers its own Simulator tab (`@sssb/app-config/simulator` `tabs`) and kept
    a glue of its own to show it: you can now pass the tab to `SimulatorHost` as `extraTabs` from your locale layout
    instead, as SSSB's reference app does (in SSSB's repository at this release:
    `apps/showcase/src/app/[locale]/simulator-glue.tsx`).

    **Now deletable.** A Simulator glue that re-implements the panel's fetching, polling and notices only to add an app's
    own tab or the dev ticker control, with every `api/simulator/<path>/route.ts` it called that SSSB's catch-all now
    serves; keep the routes your own tab's pages call and the ticker route.

- 27d0a99: ### Corrections from the release review

    **Kind.** none

    **Action.** none

    **What changed.** SSSB's plugin commands `/sssb:new-actor` and `/sssb:a11y-review` now describe the `pnpm dev`
    Simulator panel as this release builds it: `SimulatorHost` takes an app's own tabs (`extraTabs`), and a generated
    app's panel has every framework tab but Actors, and Tours until the app registers one. The starter's Simulator route
    comment names Tours. A comment in `@sssb/cdk`'s viewer-request function no longer says `clientAddress` reads
    `X-Forwarded-For`. Two client races in the Simulator host that this release added, never released, are fixed: a poll
    of the dev ticker no longer overwrites a start or stop, and the Snapshots tab's refreshes no longer land out of order.

- 07e44c6: ### The Simulator's Snapshots tab, demo presets and tours on an app's own `pnpm dev`

    **Kind.** none

    **Action.** none

    **What changed.** `simulatorApi` (`@sssb/kit/server-lib/simulator-api`) now also serves the world's knobs: `reset`,
    `snapshots` (GET a list, POST `{ name }` to save), `snapshots/restore` and `snapshots/delete` (`{ name }`), `flags`
    (GET every known flag, POST `{ flag, enabled }`), `agreements` and `agreements/bump` (`{ agreementId }`), and `presets`
    (`{ name, locale }`, answering `{ redirectTo }`). Each keeps the host's rules: simulated mode only (404 in a real
    build), JSON-only POSTs (415 otherwise), no role gate. `SimulatorHost` wires them into a Snapshots tab (reset, save,
    restore and delete snapshots, flip a feature flag, bump an agreement, load a demo preset) and, when the app registers
    any tours, a Tours tab, whose tours start their world through the same reset, preset and restore calls. A reset, a
    restore or a preset load reloads the page and says what it did in the panel; a flag reloads it too. An app that mounts
    the catch-all route and `SimulatorHost` gets all of it with nothing to change.

- f4d90ee: ### The Simulator's Events, Messages, inbound mail, Hooks and Errors tabs on an app's own `pnpm dev`

    **Kind.** none

    **Action.** none

    **What changed.** `simulatorApi` (`@sssb/kit/server-lib/simulator-api`) now also serves `events` and `audit` (the
    Events tab, the audit trail beneath it), `messages` (every caught SMS), `inbound` and `inbound/compose` (inbound mail
    beside the Mail tab, taken in through the same intake as the real inbound webhook), `webhooks`, `webhooks/fail` and
    `webhooks/run-due` (the Hooks tab), and `error-scenario` (the Errors tab's server event, before and after scrubbing).
    Each keeps the host's rules: simulated mode only (404 in a real build), JSON-only POSTs (415 otherwise), no role gate.
    `SimulatorHost` wires the tabs, so an app that mounts the catch-all route and `SimulatorHost` has every framework tab
    but the Actors tab and the Jobs tab's dev ticker. The Mail tab's inbound section appears only when the app registers
    an inbound handler. `events` answers `{ events }` alone; the flags are on `flags`.

- bfe9fd6: ### A verifier for Standard Webhooks senders

    **Kind.** seam

    **Action.** optional

    **What changed.** A new subpath, `@sssb/kit/service-auth/standard-webhooks`, verifies a sender that signs Standard
    Webhooks (the scheme Svix signs with): the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers, or Svix's
    `svix-*` names, over the exact body. `withStandardWebhookSignature(handler, { secretEnv })` refuses a timestamp more
    than five minutes from the server's clock either way, a signature that does not match one of the configured `whsec_…`
    secrets (keys of at least 16 bytes) in constant time, and the same signed message a second time, with the same opaque 401 the other webhook
    wrappers answer. Several secrets, in one variable or several, verify side by side for a rotation. The `webhooks/`
    exemption of the authorization scan accepts a handler that is this call, as it accepts `withWebhookSecret(…)`. It adds
    nothing to the required environment.

    **To adopt.** Put the sender's secret in a server variable of your choosing and wrap the route under
    `src/app/api/webhooks/`; the handler gets the verified message and should treat its id as the idempotency key, since a
    sender's retry is re-signed and reaches it again:

    ```ts
    import { withStandardWebhookSignature } from '@sssb/kit/service-auth/standard-webhooks'

    export const POST = withStandardWebhookSignature(
        async ({ webhook }) => {
            // webhook.id, webhook.timestamp, webhook.body (the raw text)
            return Response.json({ ok: true })
        },
        { secretEnv: 'PARTNER_WEBHOOK_SECRET' },
    )
    ```

    Make the handler idempotent on `webhook.id` even so: the guard against a replayed message is in memory, and a deployment
    runs on Lambda, where each concurrent execution environment keeps its own. Pass `replayStore` (`claim` and `release`
    over a shared table) to make the guard hold across them.

    **Now deletable.** A hand-rolled Standard Webhooks or Svix signature check (an HMAC over `id.timestamp.body`), and the
    `svix` package where it was only used to verify.

- bfe9fd6: ### A webhook route can read its shared secret from a variable of its own

    **Kind.** seam

    **Action.** optional

    **What changed.** `withWebhookSecret` and `verifyWebhookCaller` (`@sssb/kit/service-auth/webhook`) take an optional
    `{ secretEnv }`, the environment variable real mode reads the shared secret from. It defaults to `WEBHOOK_SECRET`, so
    every existing route behaves as before, and simulated mode still uses the per-checkout dev secret. A name that is not
    a server-only variable (lower case, a dash, or `NEXT_PUBLIC_*`) throws a `TypeError`: from `withWebhookSecret` when
    the route module loads, from `verifyWebhookCaller` on each call.

    **To adopt.** For a sender whose secret is already deployed under another name, pass that name and set it on the
    server; SSSB's real-environment checks know only `WEBHOOK_SECRET`, so add the variable to your own cutover checklist:

    ```ts
    export const POST = withWebhookSecret(handler, { secretEnv: 'PARTNER_HOOK_SECRET' })
    ```

    **Now deletable.** A copy of the constant-time shared-secret check kept only to read a differently named variable.

## 0.8.0

### Minor Changes

- f05a2d0: ### Name the origins whose Clerk session tokens a deployment accepts

    **Kind.** operator

    **Action.** optional

    **What changed.** A new optional server setting, `CLERK_AUTHORIZED_PARTIES`: the app's own origins, comma-separated,
    handed to Clerk's middleware as `authorizedParties`. With it set, a request whose session token was minted for another
    origin, or names none, is signed out. Unset, nothing changes. A malformed value (a path, a trailing slash, upper case, a
    wildcard, a duplicate, `http` other than for `localhost`, `127.0.0.1` or `[::1]`, an empty entry or an empty value)
    fails every request the server answers, naming the entry, and `sssb check-real-env` reports it on cutover row
    `auth-dev`.

    **To adopt.** If your app shares its Clerk instance with another product, or your policy requires the check, set
    `CLERK_AUTHORIZED_PARTIES` in each deployment's server environment to every origin that deployment is served from,
    custom domain, CloudFront host and preview hosts included, each written as a bare origin:
    `CLERK_AUTHORIZED_PARTIES=https://app.example.org,https://d1234abcd.cloudfront.net`. Then sign in and check a page
    and an API route still see you signed in: a wrong list signs everyone out. SSSB's adopting reference, "How sign-in
    places people", has the details.

- 4126c2d: ### Sign in with an enrolled second factor

    **Kind.** seam

    **Action.** required

    **What changed.** `RealSignInForm` (`@sssb/kit/adapters/real/sign-in-form`) now signs in a person whose account has a
    second factor: after the password it asks for a code from an authenticator app, a text message, an email or a set of
    backup codes, whichever the account offers, with a choice and a resend. It does the same for the provider's check of a
    new device. It used to stop there with a message that it was not built. A factor it takes no code for (a passkey, an
    emailed link), and any other status it does not know, gets a message that says so.
    `SignInLabels` loses `mfaNotImplemented`, and the framework catalog loses `auth.mfaNotImplemented`.

    **To adopt.** Delete this line from your sign-in page's `labels` (`src/app/[locale]/signin/page.tsx`); with it left in,
    a page that writes the labels inline no longer typechecks, and any other logs a missing message:

    ```ts
    mfaNotImplemented: t('mfaNotImplemented'),
    ```

    The form reads the rest of its copy from the framework's catalog, so it
    must render under `NextIntlClientProvider`, as `SignInScreen` must. Once you have tried it on your provider's development
    instance (the `auth-dev` row of SSSB's cutover checklist), an operator whose provider requires a second factor can use
    SSSB's form. It signs in with a factor a person already has: enrolling one still happens outside SSSB.

    **Now deletable.** A sign-in form of your own written to handle a second factor or a new-device check.

## 0.7.0

### Minor Changes

- 8909e3c: ### One wait for a paused Data API cluster, and a typed error after it

    **Kind.** operator

    **Action.** required

    **What changed.** On the `data-api` transport, a request that wakes a paused Aurora Serverless v2 cluster now makes one
    wait, shared by every call that waits and polled about every second, instead of a growing backoff in each call. A call
    waits 18 seconds by default. A `BeginTransaction` that is throttled joins the wait; a statement is still sent again
    only after `DatabaseResumingException`, and never once another statement has succeeded in its transaction. When the
    wait runs out, or the Data API throttles a statement, times it out, or says the writer or the service is not available,
    the error is now `DatabaseUnavailableError` (`@sssb/kit/ports/errors`), with AWS's error as its `cause`. A few answers
    that the database is resuming fail at once with it, without a wait: to a commit, whose outcome is then unknown, so
    never assume that it failed; to a statement after another has succeeded in its transaction; and to a statement as a
    `BadRequestException`. A `pg` deployment is unchanged.

    **To adopt.** On `pg`, nothing. On `data-api`, answer the error as you would a busy service; the starter's
    `withPortErrors` does it (the scaffold entry of this release). Code that matched the thrown error's `name` against
    `DatabaseResumingException`, `ThrottlingException`, `StatementTimeoutException`, `DatabaseUnavailableException` or
    `ServiceUnavailableError` must use the typed error instead, or it stops matching:

    ```ts
    import { DatabaseUnavailableError } from '@sssb/kit/ports/errors'

    if (error instanceof DatabaseUnavailableError) {
        // error.reason: 'resuming' | 'throttled' | 'timed-out' | 'unavailable'
    }
    ```

    Repeat a read by itself if you like, and a write only when the person asks: treat a throttled or timed-out statement or
    commit as if it may have run. The wait is set on the server, in milliseconds, and checked at boot; 0 fails at once.
    Leave room for the rest of the request under the server's 30-second timeout. In `infra/app.ts`, with the construct kept
    (`const sssbApp = new SssbApp(...)`), before `app.synth()`:

    ```ts
    sssbApp.server.addEnvironment('DATABASE_RESUME_BUDGET_MS', '10000')
    ```

    **Now deletable.** Code that searches an error and its causes for AWS names, or for "is resuming", to tell that the
    database is waking up.

### Patch Changes

- 77ddaf9: ### Avatar initials skip punctuation

    **Kind.** none

    **Action.** none

    **What changed.** The user menu's avatar and the identity rows (the menu's header, the team switcher) took the first
    character of each of the first two words of a name (the first two characters of a one-word name), punctuation
    included, so `Ana (Bea) Cruz` showed `A(`. They now show the first letters of the first and last words that start with
    a letter, uppercased: `AC`. A one-word name shows one letter, where it showed two. A person with no such word shows
    the first letter (or digit) of their email.

## 0.6.1

### Patch Changes

- 7990d2d: ### Under a fixed org source, grant your own people before denying on `restricted`

    **Kind.** seam

    **Action.** optional

    **What changed.** The guide and the adopter reference now say what a fixed org source means for an app's rules.
    Everyone it signs in has the role `none` (or `restricted`), and both are restricted, so `restricted` is `true` for
    everyone and cannot tell an app's own admins from anyone else. `none` stays restricted on purpose, so nothing opens
    silently.

    **To adopt.** If you use a fixed org source (`params.auth.orgSource: 'fixed'`), check every rule in `appAbilityRules`,
    and every route or screen that reads `user.restricted`. Each must grant your own people from your own data before it
    denies on `restricted`. A check that denies on `restricted` first locks everyone out, your own admins included.

    - Key the grant on `actor.userId`, never on an email.
    - If only the person at the keyboard should have it, also check `actor.credential?.kind === 'session'`: an API token or
      an inbound email reaches your rules with the same `userId`.
    - Your rules see `none` in no org (`sameOrg` is false), so a grant scoped to the home org needs
      `defaultRole: 'restricted'`.

- 7990d2d: ### A fixed org source names its home org by the org row

    **Kind.** none

    **Action.** none

    **What changed.** Under a fixed org source, the org switcher (`listMyOrgs`) showed the home org's slug. It now shows
    the org row's name, read per call, and still shows the slug when the row is missing.

- 7990d2d: ### A person the tenant guard refuses can see why

    **Kind.** seam

    **Action.** optional

    **What changed.** Under a single tenancy, a person whose identity-provider account names another tenant (or holds a
    tenant claim that is not a slug) is refused.
    Before, they saw the sign-in form again while still signed in to the provider, with nothing saying why.

    - The auth port gains an optional `refusal()`, which answers `{ reason: 'other-tenant' }` for such a person, and null
      otherwise.
    - A new framework screen, `AccountRefused` (`@sssb/kit/components/auth/account-refused`), says the account belongs
      to another site. It offers one sign-out button, and says first that signing out also signs the person out of other
      sites that share the sign-in. Nothing signs them out on its own.
    - Its real-mode form, `RealAccountRefused` (`@sssb/kit/adapters/real/account-refused-form`), signs out through Clerk's
      client. Without that, the browser's short-lived session token would bring the same screen back.

    **To adopt.** In your sign-in page, after the `getCurrentUser` redirect, check `await auth.refusal?.()`. When it
    answers, show the screen instead of the sign-in form:

    - in real mode, `RealAccountRefused`, loaded with `import()`;
    - in simulated mode, a small client glue that renders `AccountRefused` and posts JSON to your sign-out route.

    The starter's `src/app/[locale]/signin/page.tsx` and `refused-glue.tsx` show both.

- ba4c09d: ### The Migrator runs on the RDS Data API

    **Kind.** operator

    **Action.** optional

    **What changed.** On the Data API transport (`DATABASE_TRANSPORT=data-api`) the Migrator failed on its first
    statement with `UnsupportedResultException: The result contains the unsupported data type "CHAR"`. That statement is
    Kysely's introspection, which selects `pg_class.relkind`, a one-byte `"char"` the Data API cannot return. The Data API
    dialect now gives Kysely an introspector that reads the same thing with `relkind` cast to text. The Data API emulator
    that `pnpm test:contract` runs on now refuses a result with a `"char"` column, as the Data API does, and also a
    `char(n)` column and arrays of either, which the Data API very likely refuses too (the same JDBC type, unconfirmed). So a
    statement the contract run sends that returns one fails there instead of live. Nothing changes on the `pg` transport.

    **To adopt.** If your Migrator failed this way on the Data API, upgrade `@sssb/kit`, redeploy, and invoke the Migrator
    again; it migrates from where the database stands. On the Data API transport, cast a `"char"` or `char(n)` column you
    select to text (`code::text`). The contract run checks only the statements it sends (the migrations and the isolation
    proofs), not every query your app makes.

## 0.6.0

### Minor Changes

- 91ecfc0: ### A `none` role, and reads that authorize

    **Kind.** seam

    **Action.** required

    **What changed.**

    - **A new role, `none`**, the lowest, with no standing in the org its holder is placed in. SSSB's rules let it read or
      write nothing org-scoped, never let it wield the staff org's manage-all, and hand an app's `appAbilityRules` a
      `sameOrg` that is false for it and an active org that matches none. `Role` gains `'none'`, and `hasStanding(role)` is
      exported from `@sssb/kit/core/roles`. A fixed org source (the entry "Two auth settings: where the tenant comes from,
      and where orgs come from") gives it to everyone by default. A provider membership whose role is the string `'none'`
      is now read as `none`, where it used to fall back to `guest`; SSSB never writes it, and an invitation cannot grant it.
    - **`MemberStanding`**, what the auth port's `getMember` returns, gains optional `name` and `email`, which SSSB's
      adapters always fill, so a notification can reach one known person.

    **To adopt.**

    - Code that branches on `Role` must handle `'none'`.
    - In `appAbilityRules`, grant org-scoped access through the `sameOrg` you are handed, never because a role is not some
      other role, which would grant `none` too.
    - Authorize org-scoped reads, as the starter's items GET now does (`authorize(user, orgId, 'read', …)`): a route that
      lists an org's data by the session's org alone shows it to anyone placed there.

    An app on the default auth settings sees no `none` user unless an operator writes that role on a membership.

    **Now deletable.** An app-side override that forced every user's role down to deny-by-default.

- 91ecfc0: ### Two auth settings: where the tenant comes from, and where orgs come from

    **Kind.** operator

    **Action.** optional

    **What changed.** The auth adapters, the fake and Clerk, read two settings, each validated at boot. Left
    unset, both keep today's behaviour.

    - **`AUTH_TENANCY`**: `multi` (the default) reads each user's tenant from their public metadata under
      `AUTH_TENANT_METADATA_KEY` (`tenantSlug` when unset). `single`, with `AUTH_TENANT_SLUG`, fixes the tenant for the
      deployment and changes nothing else: orgs, roles, members, invitations and notifications are the org source's. A user
      whose metadata names a different tenant is refused.
    - **`AUTH_ORG_SOURCE`**: `provider` (the default) is the identity provider's organizations and per-membership roles.
      `fixed`, with `AUTH_HOME_ORG_SLUG`, is for an app that uses the provider without its organizations, and needs a
      single tenancy. Every user the
      provider signs in is placed in that org with `AUTH_DEFAULT_ROLE`: `none` (the default) or `restricted`, and no role
      that writes. In this mode:
        - the members list is empty;
        - invitations are refused;
        - the home org is the only org;
        - a home org that is the app's staff org, with the role `restricted`, is refused at boot.

        On a provider instance shared with another product, every user of that product is placed in the home org.

    The required-environment snapshot's `auth` section says what each choice requires: `single` needs `AUTH_TENANT_SLUG`,
    and `fixed` needs `AUTH_HOME_ORG_SLUG`. The simulated world runs the same settings when its environment sets them.

    **To adopt.** Nothing, to keep today's sign-in. For one tenant per deployment, set `params.auth.tenancy` to `'single'`
    with `tenantSlug`, and insert that tenant's row. For an identity provider used without organizations, also set
    `params.auth.orgSource` to `'fixed'` with `homeOrgSlug` (and `defaultRole` if not `none`), and insert that org's row.
    Before you do, authorize every org-scoped read (the entry "A `none` role, and reads that authorize"), and grant your
    people what they need through your own rules. With a fixed org source, pass `requestedBy` when you submit a job (the
    entry "A job records who started it").

    **Now deletable.**

    - A placeholder tenant claim written into every user's identity-provider metadata.
    - An identity-provider organization created only so sign-in would place people in an org.

- a92c52a: ### A job kind can opt out of completion notifications

    **Kind.** seam

    **Action.** optional

    **What changed.** Every app job kind notified its team's admins when a job ended, on every runner (the simulated one, the in-process one and its sweep, and the CodeBuild webhook), which for a kind a schedule runs every hour is a notification, a `listMembers` call and an email attempt a day for nothing. The seam's `jobs` module may now export `jobNotify`, saying per kind when its end is notified: `'always'` (today's behaviour, and the default), `'failure'` (only a failed job, a lost one the sweep fails included) or `'never'`. A run a kind refuses makes no `listMembers` call, no in-app notification and no email attempt, on every runner. The static demo's `useDemoWorld` takes the same map as its `jobNotify` option. `JobNotify` is a type of `@sssb/kit/core/jobs`. The app guide and `/sssb:new-job` say so.

    **To adopt.** Nothing, unless you want it: an app with no `jobNotify` export behaves as before. To silence a routine kind, export the map from `src/app-config/jobs.ts`:

    ```ts
    import type { JobNotify } from '@sssb/kit/core/jobs'

    export const jobNotify: Partial<Record<AppJobKind, JobNotify>> = {
        'sweep-items': 'failure',
    }
    ```

    If the static demo starts that kind, pass the same map to `useDemoWorld({ jobNotify })`, from a module both import (the seam's `jobs` module imports every server handler, which the demo's bundle cannot carry).

    **Now deletable.** A local patch or filter that keeps a routine job's end from notifying (an edited kind allowlist, a wrapper around `notifyJobTerminal`).

- 91ecfc0: ### A job records who started it, and its end reaches them when the team has no admin

    **Kind.** migration

    **Action.** optional

    **What changed.** Framework migration `0017_job_requester` adds a nullable `requested_by` column to `jobs`.
    `submitJob` (`@sssb/kit/db/jobs`) takes an optional `requestedBy`, the submitting person's user id. A job's end still
    notifies its team's active admins; when the team has none, it now notifies the person who submitted it, while the auth
    port still gives them standing in the org. A fixed org source (`AUTH_ORG_SOURCE=fixed`) lists no members, so there a
    job's end reaches only its requester. SSSB's rules let neither of that source's roles submit a `Job`, so such a job is
    one the app's own rules let the person start. A job submitted without `requestedBy`, a scheduled run among them, still
    reaches no one when the team has no admin.

    The app guide and `/sssb:new-job` say so.

    **To adopt.** Run your migrations, as every release asks. Pass `requestedBy: user.id` to `submitJob` wherever a person
    submits a job:

    ```ts
    await submitJob(db, jobs, { tenantId, orgId, kind, payload, requestedBy: user.id })
    ```

## 0.5.0

### Minor Changes

- 9d56c29: ### The authorization scan refuses denials that cannot stop the handler, and reads Server Actions

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite's `authz-mutations` check passed handlers whose `authorize(...)` denial could
    never stop the mutation, and never read some code Next serves. It now fails:

    - `authorize` in an async callback to an iteration method (`await parse(req).ids.map(async ...)`,
      `items.forEach(async ...)`), in an async mapper to `Array.from`, and under `Promise.allSettled`, `any` or `race`;
    - `authorize` in a callback that never carries its failure, awaited or not: `setTimeout` and the other timers (also
      as `globalThis.` members or from `node:timers`), `queueMicrotask`, `process.nextTick`, `Promise.resolve`, `after()`
      from `next/server`, a `.catch`, `.finally` or listener callback, the second argument of `.then`;
    - `authorize` in a function handed to a wrapper that runs it in place, returned from inside a `try` whose `catch`
      does not rethrow (`try { return tracer.startActiveSpan('x', () => { authorize(...) }) } catch {}`);
    - an exemption whose gate call never runs (handed to a same-file function, in a lazy iterator, in a detached
      callback);
    - a Server Action that does not reach `authorize`: every export of a `'use server'` file and every function whose
      body opens with `'use server'`, anywhere under `src`, read-only ones included. No exemption applies to an action.
      A `'use server'` file exports only its actions, each declared in that file: a re-export or a non-function export
      fails, and a test or story file that carries the directive is judged too;
    - what Next serves and the scan cannot read: a `pages/api` or `src/pages/api` directory, a root-level `app/`
      directory, a file under `src/app` named `route.<ext>` other than `ts`, `tsx`, `js`, `jsx` or `mjs` (tests, stories,
      snapshots and declarations excepted), a `'use server'` file in the app outside `src`;
    - a simulated-mode opening (`if (!isSimulated) ...`) that throws anything but a global error (`Error`, `TypeError`,
      any global `...Error`) or an error imported from `@sssb/kit/ports/errors`, or that sits in a file assigning to
      `Response`, `NextResponse`, `JSON` or an `Error` global.

    It now accepts `await Promise.all(items.map(...))` (or returned) where the callback is async or returns the promise,
    `Promise.all(Object.entries(m).map(async ...))`, a `'use strict'` prologue before the simulated-mode opening, and a
    route directory reached through a symbolic link, which it reads at the path Next serves.

    **To adopt.** Run the conformance suite. For a handler it now fails, call `authorize(...)` before the mutation and
    before any `try`, on a path every request takes: after `auth.requireUser()` and the lookups that give it the org, never
    inside a condition or a loop. `await` whatever carries it:

    ```ts
    const user = await auth.requireUser()
    // ... resolve tenantId and orgId as the generated app's src/app/api/items/route.ts does ...
    authorize(user, orgId, 'update', { type: 'Item', orgId })
    await Promise.all(ids.map((id) => db.withTenant(tenantId, (trx) => archive(trx, id))))
    ```

    Give each Server Action the same call, and move a route served from `pages/api` or a root-level `app/` under
    `src/app`. Two correct shapes are still refused, with the ordinary "does not reach authorize(...)" message, which
    does not name them: `Promise.all(...).then(f)` (await the `Promise.all` and put the rest after it) and an un-awaited
    sync `forEach` on a value taken straight from an imported call (bind the array to a local first).

- 9d56c29: ### Conformance and contract checks that passed what they should have failed

    **Kind.** seam

    **Action.** required

    **What changed.**

    - The contract runner (`@sssb/kit/testing/contract`) connects through SSSB's real `pg` adapter. It built a bare
      driver pool, so a contract run saw a different driver configuration from the deployed app: a `date` column came
      back as a `Date`, where the app gets a string.
    - `conformanceSuite` refuses, while the suite file is collected, an `appDir` that is not the package the suite file
      is in. A suite pointed at another app used to run every file-reading check over that app's files and pass.
    - `i18n-parity` parses each message with the ICU parser. Text inside a plural or select branch is no longer read as
      a placeholder, so a translated branch passes, and each argument's name and type, inside branches too, and the
      rich-text tags must match between the two catalogs. A message that is valid ICU on one side only (`Press <Enter> to
send` against a valid translation) fails, naming the side. A value that is ICU on neither side, a raw string for
      `t.raw()` (markup, JSON, a template), is compared only by its `{name}` placeholders.
    - The RLS coverage proof reads each policy on its own. A table with a PERMISSIVE policy whose `USING` or
      `WITH CHECK` ignores `app.current_tenant` fails, even beside an isolating policy (permissive policies are OR-ed).
    - `real-auth-provider` follows `require('...')` and `import x = require('...')`.

    **To adopt.** Run `pnpm verify` and `pnpm test:contract`. A proof or test that compared a `date` column with a JS
    `Date` compares it with the string (`'2026-10-03'`). A catalog message the parity check now refuses is fixed in the catalog: close the tag, or quote the literal (`'<Enter>'`), on the side it names.

- 9d56c29: ### Ports refuse input they used to pass through

    **Kind.** seam

    **Action.** required

    **What changed.**

    - Email: a `to` is a bare address (`ada@example.test`) or a display name followed by one bracketed address at its
      end (`Ada Lovelace <ada@example.test>`). The real adapter and the fake both refuse anything else: blank, a comma, a
      semicolon, a control character such as a line break, `a<b@c.d>`, a trailing `(comment)`, and a quoted display name
      such as `"Ada" <ada@example.test>`. They also refuse a `subject` with a line break. The vendor reads a comma as a
      list, and the fake hid it.
      `sendTemplate` turns line breaks in a composed subject into spaces.
    - Auth: `updateProfile` refuses, in both adapters, a `name` that is not a non-blank string of at most 256
      characters (a `ForbiddenError`, a 403 through `withPortErrors`), and an unknown or empty locale before it writes
      anything. The fake stores only `name` and `locale`; it used to store the whole object it was handed. Accepting an
      invitation in the fake holds the name to the same rule.
    - Auth, real adapter: a membership or invitation with no role, or one the app does not know, is `guest` in the member list and the org switcher,
      as the session already treated it (it listed as `member`). Member, invitation and membership lists are read past
      the first hundred.
    - Jobs, in-process runner: the scheduled sweep fails a job still `queued` after five minutes ("lost: never
      started") and notifies its org. Such a job, whose `start()` failed or never ran, used to stay queued for ever.
    - Inbound email: `normalizeEmailAddress` (`@sssb/kit/core/inbound-email`) fails closed. It ignores a quoted display
      name, so a display name holding a member's address cannot supply it, and it answers `''` (no address) for a value
      it cannot read one way only: more than one `<...>`, text or a comment after the `>`, or an unbalanced bracket.
    - `ProfileScreen` requires a display name within that limit, and shows a translated error when `onSave` rejects.
      New framework keys: `profile.nameRequired`, `profile.nameTooLong`, `profile.saveError`.
    - `PeoplePicker`'s `onPick` may return `Promise<boolean | void>`; a resolved `false` or a rejection clears the
      spinner.

    **To adopt.** Send one message per recipient, and validate an address a person typed before the port sees it: the port's refusal is a plain `Error`, a 500 through `withPortErrors`. Validate a profile name in your route before the port sees it, and
    let your profile glue reject on a failed save. Before switching a deployment's `JOBS_RUNNER` from `codebuild` to
    `in-process`, let its builds finish: the sweep would fail their jobs after five minutes.

- 9d56c29: ### `sameOriginPath` is published, and the sign-in redirect uses it

    **Kind.** seam

    **Action.** optional

    **What changed.** `@sssb/kit/core/same-origin-path` is a published subpath: `sameOriginPath(value)` returns a
    same-origin path, normalised, or `null`. SSSB's real sign-in form now follows its `returnTo`, and its real accept-invite form its `redirectTo`, only through it. The
    check the starter's sign-in page shipped (`returnTo.startsWith('/') && !returnTo.startsWith('//')`) let `/\evil.example` and `/<tab>/evil.example` through, which a browser resolves to another origin: an open redirect straight after a real sign-in. `sameOriginPath` answers `null` for any whitespace, backslash or control character in the path, an unencoded space included, so a fallback replaces such a value.

    **To adopt.** In your `src/app/[locale]/signin/page.tsx`, and wherever your own code navigates to a value from the
    URL or the server, use the function's return value:

    ```ts
    import { sameOriginPath } from '@sssb/kit/core/same-origin-path'

    const target = sameOriginPath(returnTo) ?? `/${locale}/dashboard`
    ```

    **Now deletable.** A hand-written prefix test on a `returnTo`, `next` or `redirectTo` value.

### Patch Changes

- 9d56c29: ### Deployment and tooling fixes from the 0.4.0 baseline review

    **Kind.** operator

    **Action.** optional

    **What changed.**

    - The CodeBuild jobs runner passes the job's org to the build as `JOB_ORG_ID` (empty for none). Job payloads go to
      CodeBuild as plaintext, readable in its console and in CloudTrail: never put a secret or personal data in one.
    - The PostHog adapter's `capture` waits for the event to be sent, for at most two seconds, so an event is not lost
      when a Lambda freezes after its response. A slow or failed send is logged, never thrown.
    - Mailgun inbound: a token is remembered until its signature goes stale, which closes a replay window when the
      sender's clock runs ahead. The new `forgetMailgunToken` (`@sssb/kit/service-auth/mailgun`) lets a route forget a
      token whose handler failed, so the provider's retry is processed.
    - The migrator encodes the database name in its connection URL. Migration 0015's role error says SSSB.
    - Data API transport: a date before year 1 or after 9999 is accepted; an array of a type node-postgres has no
      parser for (an `enum[]`) comes back as Postgres text, as on `pg`; a string constant continued on the next line is
      read as one string.
    - `parseDbKeysetCursor` answers `invalid` for a cursor at year 0000, which the database cannot hold, so the route's 400 replaces a 500. A failed webhook enqueue after a job status commits
      is logged and no longer fails the caller. An outbound webhook's response body is cancelled once its status is read.
    - A relative `APP_DATA_DIR` works: fake storage refused every key under one. A fake analytics flag named like an `Object.prototype` member
      answers its default.
    - In a linked git worktree anywhere (a `.git` file that points into `worktrees/`), not only under
      `.claude/worktrees/`, an app's ports are derived per checkout; a checkout that is itself a worktree of a bare
      repository now gets derived ports too. `pnpm exec sssb port` prints them. Ladle's derived ports start at 61001.
    - `createTicker(...).stop()` resolves to the ticker's status, as its type said. `sssb serve-standalone` forwards
      SIGINT, SIGTERM and SIGHUP to the server and fails when the server dies on a signal.
    - The static demo: notification emails escape their copy; a held job's webhook goes to the job's own org; an actor
      completing a job emits what the server emits; Exit during a tour step stays exited; reset reseeds schedules from
      the world clock.

    **To adopt.** Nothing is required. A CodeBuild buildspec can read `JOB_ORG_ID`. An inbound-email route can call
    `forgetMailgunToken(token)` when its handler throws or answers a 5xx, as SSSB's reference app does.

## 0.4.0

### Minor Changes

- 179752d: ### The database port declares how it isolates tenants

    **Kind.** seam

    **Action.** required

    **What changed.** `DbPort` (`@sssb/kit/ports/db`) has a required, read-only `isolation`, of the new type
    `DbIsolation`. Every database adapter SSSB ships (pglite in simulated mode, node-postgres and the RDS Data API in real
    mode) declares `'rls'`: row-level security, proven by the isolation proof suite, as before. Nothing else changes for an
    app on Postgres: the same migrations, the same SQL, the same proofs and conformance checks (`rls-pglite` keeps its
    name). Inside the kit, what is specific to Postgres is now gathered as the Postgres database family, so a second
    database engine can be added beside it later.

    **To adopt.** An object you type as `DbPort` yourself, usually a test double, needs the member too, or the typecheck
    fails. Add it with the guarantee of the adapter it stands in for:

    ```ts
    const failing: DbPort = {
        isolation: 'rls',
        getDb: () => {
            throw new Error('not used')
        },
        ready: async () => {},
        migrateToLatest: async () => {},
        withTenant: async () => {
            throw new Error('refused')
        },
    }
    ```

    A double spread from SSSB's own port (`{ ...db }`) already has it, and one cast with `as unknown as DbPort` compiles
    without it, though adding it keeps the double honest.

- 7508a62: ### The invitation mail carries a link the real accept page can use

    **Kind.** seam

    **Action.** required

    **What changed.** SSSB mailed every invitee `/<locale>/accept-invite?invite=<id>`, the fake's link, in every mode. In
    real mode the accept page reads Clerk's `__clerk_ticket`, which that link never carries, so a real invitation could
    not be accepted from SSSB's mail. The link is now the auth adapter's to build: `AuthPort.createInvite` takes
    `acceptPageUrl` (the app's accept page, absolute, no query) and returns a `CreatedInvite`, a `Membership` with
    `acceptUrl`, the link to mail. The fake returns its page with `?invite=<id>`, as before; the Clerk adapter passes the
    page's path to Clerk as `redirectUrl` (a path, since a deployed request's URL names the server's own host) and returns
    Clerk's invitation URL. When the adapter returns no link, `sendOrgInvite` sends no mail of its own, and it never
    returns the link to its caller: it is the invitee's credential. `RealAcceptInviteForm` takes an optional `status`, the
    page's `__clerk_status`: `sign_in`, an invitee who already has an account, signs in by ticket rather than signing up,
    and `complete`, an invitation Clerk already accepted, only redirects. It also submits a ticket once, after Clerk has
    loaded: it used to submit it again as Clerk loaded, and twice under React's StrictMode.

    **To adopt.** If your app calls `sendOrgInvite`, its code changes nothing, but in real mode Clerk now sends invitees to
    your `/<locale>/accept-invite` page: an app that invites people needs that page, rendering `RealAcceptInviteForm` with
    `ticket` and `status` from `__clerk_ticket` and `__clerk_status`, as SSSB's showcase does. If it calls
    `auth.createInvite` itself, pass
    `acceptPageUrl` and mail the returned `acceptUrl` to the invitee only (never send it back to the inviter), sending
    nothing when it is `null`. An app-side fake or test double of the auth port returns `acceptUrl` too.

    **Now deletable.** Code that rebuilds an accept link from an invitation's id, or appends a ticket to one, after calling
    `createInvite`.

- 99fb466: ### The conformance suite checks that real-mode sign-in has its provider

    **Kind.** seam

    **Action.** required

    **What changed.** SSSB's real sign-in and invite forms (`@sssb/kit/adapters/real/sign-in-form`,
    `@sssb/kit/adapters/real/accept-invite-form`) call the auth provider's client hooks, which throw outside its
    provider, `RealAuthProviders` (`@sssb/kit/adapters/real/providers`). Only real mode loads either, so a missing
    provider showed nowhere but in a real sign-in page that failed to render. A new conformance check,
    `real-auth-provider`, follows the app's own imports from each page, layout and other rendering file under `src/app`,
    and fails one that reaches either form unless a layout or template wrapping it reaches the provider.

    **To adopt.** If your conformance suite fails `real-auth-provider`, mount the provider in your locale layout,
    `src/app/[locale]/layout.tsx`, in real mode only:

    ```tsx
    async function AuthProviders({ children }: { children: ReactNode }) {
        if (isSimulated) return children
        const { RealAuthProviders } = await import('@sssb/kit/adapters/real/providers')
        return <RealAuthProviders>{children}</RealAuthProviders>
    }
    ```

    and wrap the layout's children in `<AuthProviders>`. An app whose layout already mounts it, or that renders neither
    form, changes nothing.

    **Now deletable.** A `ClerkProvider` imported from `@clerk/nextjs` in your own layout to make real-mode sign-in work:
    `RealAuthProviders` is that provider, and keeps the vendor import inside SSSB's adapters.

- 3867cc8: ### An app that stores no files needs no S3 bucket

    **Kind.** operator

    **Action.** required

    **What changed.** The storage port is one of SSSB's optional ports, with the switch `STORAGE_PROVIDER` (`s3` or
    `none`). With `none` the port is absent: real mode no longer requires `STORAGE_BUCKET`, never loads the S3 SDK, and a
    call through the port (or a job handler's) throws an error naming the switch. `AWS_REGION` is now required only by
    what calls AWS: storage on `s3`, `JOBS_RUNNER=codebuild` and `DATABASE_TRANSPORT=data-api`. An unset switch is `s3`, so
    a deployment that sets nothing requires exactly what it did. `SssbApp` sets the switch from `params.ports.storage`, and
    with `none` builds no storage bucket, sets no `STORAGE_BUCKET` and grants the server no S3 access; with `s3` or left
    out, the bucket keeps its logical id. `SssbApp`'s `storageBucket` is therefore `Bucket | undefined`.
    `required-env.json` lists `STORAGE_PROVIDER`'s choices, and `AWS_REGION` under `JOBS_RUNNER`'s `codebuild`.

    **To adopt.** Add `storage` to the `ports` in `apps/<app>/config/params.ts`: `'s3'` if your app stores files
    (uploads, attachments, job artifacts), else `'none'`. Infra code that reads `app.storageBucket` handles `undefined`
    (TypeScript now says where). Before switching a deployed stack to `none`, copy out what its bucket holds: a
    `production: true` deployment retains the bucket outside the stack, and any other deletes it with its objects. A
    deployment that does not use `SssbApp` sets `STORAGE_PROVIDER` itself.

    **Now deletable.** A placeholder `STORAGE_BUCKET`, and a bucket created only so that real mode would start.

- 587112b: ### Object storage on any S3-compatible store: `STORAGE_PROVIDER=s3-compatible`

    **Kind.** operator

    **Action.** optional

    **What changed.** The storage port has a third choice beside `s3` and `none`: `s3-compatible`, for Cloudflare R2, MinIO
    and Backblaze B2, through the same S3 adapter. It is a choice of its own, never inferred from `s3` reading an endpoint.
    It requires `STORAGE_BUCKET`, `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY_ID`,
    `STORAGE_SECRET_ACCESS_KEY` and `STORAGE_UPLOAD_TARGET` (`post` if the store accepts a presigned POST, which
    `createUploadTarget` is, or `none` if it does not, as Cloudflare documents for R2: `createUploadTarget` then fails with
    an error that names the setting, and every other method works), and fails at boot naming each one missing. It reads
    `STORAGE_FORCE_PATH_STYLE` (`true` or `false`) when set, which MinIO needs. It does not use `AWS_REGION` or the AWS
    key pair, which Lambda reserves. `SssbApp` accepts `params.ports.storage: 's3-compatible'`, builds no storage bucket
    and grants no S3 access for it. `required-env.json` lists the choice, so this is a `minor`; an app that keeps `s3`,
    `none` or no choice requires exactly what it did and keeps its bucket's logical id. Three cutover rows are new:
    `storage-compatible-store`, `storage-compatible-credentials` and `storage-compatible-live`.

    **To adopt.** Nothing, unless you want it. To use R2, MinIO or B2: set `ports: { storage: 's3-compatible' }` in
    `apps/<app>/config/params.ts`, add the six settings to the server's environment from your infra (`app.server`; the
    key pair kept out of the repository), and work the three cutover rows. Switching a deployed stack from `s3` takes its bucket
    out of the stack (retained in production, deleted elsewhere), as `none` does: copy the objects first. A store without
    presigned POST cannot take a browser upload through `createUploadTarget` yet.

    **Now deletable.** A hand-written storage adapter, or a copy of `createS3Storage` with an endpoint, that only pointed
    SSSB's storage port at another S3-compatible store.

### Patch Changes

- 69500cb: ### The `db-role-not-superuser` cutover row covers the Data API transport

    **Kind.** operator

    **Action.** optional

    **What changed.** The cutover row `db-role-not-superuser` said "The role in `DATABASE_URL`", but a deployment on the
    Data API transport sets no `DATABASE_URL`: the role it connects as is the one the secret at `DATABASE_SECRET_ARN` holds.
    The row (`@sssb/kit/cutover/rows.json`, and its proof in SSSB's checklist) now names both, and says how to run the
    check on each: through `DATABASE_URL` on `pg`, with `aws rds-data execute-statement` and that secret on `data-api`.

    **To adopt.** If your deployment uses `data-api`, close the row by running its check through the Data API as the
    role the secret at `DATABASE_SECRET_ARN` holds. You may copy the new wording into your own checklist's row; nothing
    reads it but people.

- 99fb466: ### A real deployment without a PostHog key no longer writes to disk

    **Kind.** operator

    **Action.** optional

    **What changed.** In real mode without `POSTHOG_KEY`, the analytics port was the simulated world's fake, which writes
    each capture and reads each flag under `.data/` in the server's working directory. On Lambda that directory is the
    deployment package, which is read-only, so those calls most likely threw, and sending an invite awaits one. It is now a
    no-op: nothing is captured, and `isFlagEnabled` answers the default its caller passes, as the PostHog adapter does
    when PostHog cannot be reached. With a key, PostHog is unchanged.

    **To adopt.** Nothing to change. If your deployment sets no `POSTHOG_KEY`, its analytics calls now do nothing instead
    of touching the filesystem; if you set `APP_DATA_DIR` to a writable directory such as `/tmp` to get past this, you
    can drop it.

    **Now deletable.** An `APP_DATA_DIR` (or a placeholder `POSTHOG_KEY`) set on a real deployment only so that analytics
    calls would not fail.

## 0.3.0

### Minor Changes

- 69ffb93: ### Job handlers get the auth port, and the digest addresses real members

    **Kind.** seam

    **Action.** required

    **What changed.** A job handler's context (`JobHandler`'s second argument, `@sssb/kit/ports/jobs`) now carries `auth`,
    the auth port, for handlers that address people, and an optional `resolveLocale`, a person's own locale where the runner knows it (in a simulated world). The framework's `digest-email` handler uses it: it sends a team's
    digest to the team's first active admin (else its first active member) as `auth.listMembers` lists them, which in a
    deployment is the identity provider, instead of a person from the seed. In a deployment, a team with no active
    member gets no digest; in a simulated world the digest now also reaches accepted invitees and writes in the recipient's current profile locale, and a team with no one to address still gets the synthetic `<org>@digest.example` address. No job handler reads the seed any more, and none may.

    **To adopt.** Where your own code calls a job handler directly (a unit test, say), pass `auth` in its context beside
    `llm`: an auth port, or a stand-in typed as one. A handler of yours that addresses people asks
    `ctx.auth.listMembers(orgSlug)`, never `@sssb/app-config/seed`, which a deployment does not have.

    **Now deletable.** A recipient list or address map a handler kept so that it would not read seed people in a
    deployment.

- 474eec5: ### Real-mode sign-in: `withAuthProxy` runs Clerk's middleware around your proxy

    **Kind.** seam

    **Action.** required

    **What changed.** SSSB's Clerk auth adapter calls Clerk's `auth()`, which refuses any request Clerk's middleware did
    not see, and SSSB never ran that middleware, so in real mode every sign-in failed. The new published subpath
    `@sssb/kit/adapters/proxy` exports `withAuthProxy(proxy)`: in real mode it runs your proxy inside Clerk's
    `clerkMiddleware`, loading it with `import()` on the first request; in simulated mode it runs your proxy as it is and
    loads no Clerk code, so `pnpm dev` stays hermetic. It protects no route: each route's `authorize()` still does.

    **To adopt.** In `src/proxy.ts`, wrap your proxy and send it every API route as well as your pages. Your proxy still
    decides what each path gets; let an API route through untouched:

    ```ts
    import createMiddleware from 'next-intl/middleware'
    import { NextResponse } from 'next/server'
    import { withAuthProxy } from '@sssb/kit/adapters/proxy'
    import { routing } from '@sssb/kit/i18n/routing'

    const locales = createMiddleware(routing)

    export default withAuthProxy((request) =>
        request.nextUrl.pathname.startsWith('/api') ? NextResponse.next() : locales(request),
    )

    export const config = {
        matcher: ['/((?!api|_next|_vercel|.*\\..*).*)', '/api/:path*'],
    }
    ```

    A proxy that already runs on every path (`matcher: '/:path*'`) keeps its matcher. Clerk's middleware reads the keys the
    auth adapter needs (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`). In a deployment, also set `CLERK_JWT_KEY`
    to your Clerk instance's JWT public key (PEM, `\n` escapes accepted): Clerk does not read it itself, so the kit passes
    it on, and Clerk then checks each session without a call to Clerk's API. A value that is not a 2048-bit RSA public key
    stops the proxy at its first request. Clerk is never shown a request's `Authorization` header (users sign in by Clerk's
    session cookie), and your proxy and routes still receive it.

    **Now deletable.** A wrapper of your own that runs your proxy inside `clerkMiddleware` in real mode: an adapter that
    imports `@clerk/nextjs/server` for the proxy, the run-mode check and `import()` in `src/proxy.ts` that load it, and a
    test that mocks the run mode to reach it.

- e214c18: ### Machine callers send their credential in its own header, which CloudFront passes through

    **Kind.** operator

    **Action.** optional

    **What changed.** `withWebhookSecret` (`@sssb/kit/service-auth/webhook`) reads the shared secret from
    `x-sssb-webhook-secret`, and `verifyServiceCaller` (`@sssb/kit/service-auth/verify`) reads a service token from
    `x-sssb-service-token`, each exported as a constant (`WEBHOOK_SECRET_HEADER`, `SERVICE_TOKEN_HEADER`). The header wins
    when present; `Authorization: Bearer …` is still accepted when it is absent. The reason: `SssbApp`'s CloudFront signs
    every request it passes to the server's Function URL, and its signature replaces the `Authorization` header, so a
    credential sent there through the public host never reached the route and every such call answered 401. `pnpm tick`
    and `SssbApp`'s scheduled tick send the new header.

    **To adopt.** Every caller of your webhook and service routes that goes through your deployment's public host (a
    scheduler, a build's completion callback, a service) sends `x-sssb-webhook-secret: <secret>` or
    `x-sssb-service-token: <jwt>` instead of `Authorization: Bearer …`. A caller that reaches the server another way may
    keep `Authorization`, but the header works everywhere.

    **Now deletable.** A workaround that delivered a webhook secret or service token around CloudFront because
    `Authorization` never arrived.

- fca2628: ### Real mode requires only the optional ports your app uses

    **Kind.** operator

    **Action.** optional

    **What changed.** Each of SSSB's optional ports has a switch the server reads at boot: `LLM_PROVIDER` (`anthropic`
    or `none`), `EMAIL_PROVIDER` (`mailgun` or `none`), `INBOUND_EMAIL_PROVIDER` (`mailgun` or `none`) and `JOBS_RUNNER`
    (`codebuild`, `in-process` or `none`). A port switched to `none` is absent: real mode no longer requires its settings
    (`ANTHROPIC_API_KEY`; `MAILGUN_DOMAIN`, `MAILGUN_API_KEY`, `EMAIL_FROM`; `MAILGUN_WEBHOOK_SIGNING_KEY`;
    `JOBS_CODEBUILD_PROJECT`), never loads its SDK, and a call through it throws an error naming the switch. An unset
    switch is its first value, so a deployment that sets none requires exactly what it did. `SssbApp` sets the switches
    from a new, optional `params.ports` (`llm`, `email`, `inboundEmail`, `jobs`), and refuses a port or a value it does not
    know. `required-env.json` now also lists what each choice requires.

    **To adopt.** Add `ports` to `apps/<app>/config/params.ts`, beside `database`, with `none` for each port your app
    does not use, e.g. `ports: { llm: 'none', email: 'none', inboundEmail: 'none', jobs: 'in-process' }`; `SssbApp`
    already receives `params`. A deployment that does not use `SssbApp` sets the variables itself. Then delete the
    placeholder values you set for the ports you switched off.

    **Now deletable.** Placeholder values (`unused`, `unused-by-<app>`) set for `ANTHROPIC_API_KEY`, the Mailgun
    variables, `EMAIL_FROM` or `JOBS_CODEBUILD_PROJECT` only so that real mode would start.

- fca2628: ### Jobs and scheduled work without CodeBuild: the in-process runner and `SssbApp`'s scheduled tick

    **Kind.** operator

    **Action.** optional

    **What changed.** `JOBS_RUNNER=in-process` (`params.ports.jobs: 'in-process'`) runs each job's registered handler in
    the server, from the request or the scheduled tick that started it, records its terminal status and, for one of the app's own job kinds,
    notifies its org's admins before that call returns: no CodeBuild project and no jobs webhook route. A job shares that invocation's time limit (30
    seconds on `SssbApp`); longer work stays on `codebuild`. `SssbApp` takes a new option, `scheduledTick: { webhookSecret,
every? }`: an EventBridge rule (every five minutes unless `every` says otherwise) runs a function that reads that
    secret and invokes the server directly with a POST of `/api/webhooks/cron`, the route behind `withWebhookSecret` that
    `pnpm tick` calls in development. It goes through neither CloudFront nor the Function URL. Without the option nothing
    changes in your stack.

    **To adopt.** To run jobs without CodeBuild, set `jobs: 'in-process'` in `params.ports`. To run your scheduled work,
    pass the secret your server's `WEBHOOK_SECRET` holds (a plain string secret):

    ```ts
    new SssbApp(stack, 'Default', { ...props, scheduledTick: { webhookSecret } })
    ```

    The construct grants its function read on that secret and invoke on the server; getting the value into the server's
    `WEBHOOK_SECRET` stays yours. Close the `scheduled-tick` cutover row with its proof after the first deploy.

    **Now deletable.** A ticker of your own (an EventBridge rule and a Lambda that POSTs a route of yours with the webhook
    secret) whose route only does what a registered job kind and a `job_schedules` row would; and a route of your own that
    runs scheduled work in the server because SSSB's real jobs port started every job as a CodeBuild build.

- c650c05: ### The Simulator's People, Mail and Jobs tabs on an app's own `pnpm dev`

    **Kind.** seam

    **Action.** optional

    **What changed.** Two new published subpaths serve the Simulator panel from an app's own server. `@sssb/kit/server-lib/simulator-api` exports `simulatorApi(request, context)`, one handler for every `/api/simulator/*` call, simulated mode only (404 in a real build), with People (`summary`, `viewpoint`), Mail (`mail`, `mail/clear`, `mail/seen`) and Jobs with the world clock (`jobs`, `jobs/run-pending`, `schedules`, `clock`, `schedules/run-due`); any other path is a 404, every POST must send `content-type: application/json` (415 otherwise), a known path with the wrong method is 405, `viewpoint` answers only a path on this origin, and `mail/seen` only someone in the world. `@sssb/kit/components/simulator/simulator-host` exports `SimulatorHost`, the panel client that calls it. `SimulatorPanel` now shows a tab only when its host passes that tab's props (People always), so a host that wires every tab sees no change.

    **To adopt.** Mount the handler with one route file, `src/app/api/simulator/[...path]/route.ts`, whose `GET` and `POST` each open with the simulated-mode 404 and import the handler only after it, so the authorization scan's `simulator/` exemption holds:

    ```ts
    import { isSimulated } from '@sssb/kit/adapters/index'
    import type { SimulatorRouteContext } from '@sssb/kit/server-lib/simulator-api'

    export async function GET(request: Request, context: SimulatorRouteContext): Promise<Response> {
        if (!isSimulated) return new Response(null, { status: 404 })
        const { simulatorApi } = await import('@sssb/kit/server-lib/simulator-api')
        return simulatorApi(request, context)
    }
    // POST: the same body.
    ```

    Then render the panel around the page from `src/app/[locale]/layout.tsx`, in simulated mode only and through a dynamic import, as SSSB's starter does: `const { SimulatorHost } = await import('@sssb/kit/components/simulator/simulator-host')`, then `<SimulatorHost locale={locale}>{children}</SimulatorHost>`. An app with Simulator glue of its own (route files under `src/app/api/simulator/` and a client glue) can keep it: a route file of its own still wins for its path. Snapshots, presets, tours, the other subsystem tabs, the dev ticker and app-registered tabs are not served yet; keep your glue while you use them.

    **Now deletable.** Hand-written `src/app/api/simulator/{summary,viewpoint,mail,mail/clear,mail/seen,jobs,jobs/run-pending,schedules,clock,schedules/run-due}/route.ts` wrappers over the fake adapters, once a client glue no longer calls anything else under `/api/simulator/`.

### Patch Changes

- b28bc3b: ### SSSB's adoption guide is short, with a reference beside it

    **Kind.** none

    **Action.** none

    **What changed.** SSSB's `docs/adopting.md` is now a short guide in the order you act: generate, first boot, take out
    the starter's content, a first entity, deploy and cut over, upgrade by release. Everything else it held is in
    `docs/adopting-reference.md`. `sssb remove-items`, when it refuses, now points at the reference's "To remove the Items
    slice" for the steps by hand. A new workspace's `README.md` links both, the guide's "Upgrading by release" for
    the steps and the reference's "Upgrading, step by step" for why each is there.

- 667eae6: ### An app with no extra subject fields no longer silences a lint rule

    **Kind.** seam

    **Action.** optional

    **What changed.** `AbilitySubject` in `@sssb/kit/core/abilities` is now an intersection, `AppSubjectFields & { type; orgId?; ownerId? }`, instead of an interface that extends `AppSubjectFields`. The seam's `AppSubjectFields` may therefore be an interface, a type alias or a mapped type. An app with no fields used to declare an empty interface and suppress `@typescript-eslint/no-empty-object-type`, the one place the "empty registration is the off switch" rule was not true; `apps/starter` now writes `export type AppSubjectFields = Record<never, never>`. An app that declares an interface keeps working unchanged, and so does every caller of `AbilitySubject`.

    **To adopt.** Nothing breaks if you do nothing. If your `src/app-config/abilities.ts` carries an empty `interface AppSubjectFields {}` under an `eslint-disable-next-line @typescript-eslint/no-empty-object-type`, replace both with `export type AppSubjectFields = Record<never, never>`. Only code that wrote `interface X extends AbilitySubject` is affected, and it needs `type X = AbilitySubject & { … }` instead.

    **Now deletable.** An `eslint-disable-next-line @typescript-eslint/no-empty-object-type` above an empty `AppSubjectFields` interface.

- 3dc7b50: ### A generated app's port slot is its own, so it never says `starter`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `pnpm create @sssb` now gives the app a port slot named for its slug, at port 3700:
    `"sssb": { "port": { "name": "<slug>", "default": 3700 } }`, or `sssb-app` for a slug a slot cannot be named for. Its
    override is `<SLUG>_PORT`. The app's `dev` and `tick` scripts (`sssb dev-tick`, `sssb tick`) and its
    `playwright.config.ts` (`originForApp(__dirname)`) name no slot and read the declaration. Before, the app declared
    SSSB's built-in `starter` slot (port 3100, `STARTER_PORT`) and named it in all three. The app guide's example now shows
    a slot of the app's own. The generated README, `CLAUDE.md` and CI workflow name `pnpm exec sssb pin` where they say to
    raise SSSB's pins. In `@sssb/tools`, `sssb tick`'s usage and `sssb port`'s refusal of an app with no declaration
    lead with the app's own slot rather than SSSB's built-in ones.

    **To adopt.** Nothing is required: `"sssb": { "port": "starter" }` keeps working, on the same port. To give your app a
    slot of its own, as a new workspace's has:

    ```json
    "sssb": { "port": { "name": "<your app>", "default": 3700 } }
    ```

    in the app's `package.json` (any port from 1024 to 49151 outside SSSB's own: 3000, 3100, 3200-3599, 5439-5639,
    20000-29999, 61000-61199). Then, in its scripts, `sssb dev-tick starter -- …` becomes `sssb dev-tick -- …` and
    `sssb tick starter` becomes `sssb tick`; in `playwright.config.ts`, `originFor('starter')` becomes
    `originForApp(__dirname)`, imported from `@sssb/tools/ports`. The app's local port then moves to the default you chose,
    and its override from `STARTER_PORT` to `<YOUR_APP>_PORT`. A second app in the workspace must not take the same port.
    Refresh the app guide's copy as after any upgrade (`pnpm exec sssb guide`).

    **Now deletable.** A `starter` in an app's scripts and Playwright config, once the app declares a slot of its own.

- 69ffb93: ### A deployment loads `pg` and PostHog only when it uses them

    **Kind.** none

    **Action.** none

    **What changed.** The real ports load the `pg` driver only for the `pg` transport (`DATABASE_TRANSPORT=pg`, the default) and PostHog only when
    `POSTHOG_KEY` is set, as the Data API transport and the optional ports already did; a Data API deployment no longer
    loads `pg`. Nothing to set or change.

## 0.2.0

### Minor Changes

- 7ed3c7d: ### The authorization scan counts `authorize` only where its denial stops the handler

    **Kind.** seam

    **Action.** required

    **What changed.** The conformance suite's `authz-mutations` check counted `authorize(...)` wherever the handler's path
    reached it, even where its `ForbiddenError` could not stop the handler. Now it does not count `authorize` in these
    places:

    - In an `async` helper, or a callback, whose promise the handler neither awaits nor returns. The denial became an
      unhandled rejection, and the handler went on to mutate.
    - In an `async` callback to `forEach`, `map` or another array iteration method, even an awaited one.
    - In a callback handed to a function or wrapper defined in the route's own file. The scan does not follow a function
      through a parameter.
    - In a `try` whose `catch` does anything but rethrow, or whose `finally` can `return`, `break` or `continue`.

    A synchronous helper, a synchronous `forEach` callback, and `authorize` itself still count without `await`: they throw
    in place.

    **To adopt.** Run the conformance suite (`pnpm test:unit`). A route that now fails `authz-mutations` reaches
    `authorize` only where its denial is lost. Await the helper that authorizes, or return it:

    ```ts
    async function check(user: AuthUser, orgId: string) {
        authorize(user, orgId, 'update', { type: 'Item', orgId })
    }

    export async function POST(request: Request): Promise<Response> {
        return withPortErrors(async () => {
            // ...
            await check(user, orgId) // was: check(user, orgId)
            // ...
        })
    }
    ```

    - A callback that authorizes needs the call it is handed to awaited or returned:
      `return withPortErrors(async () => …)`, not `withPortErrors(…)` on a line of its own.
    - Write `for (const id of ids) await check(id)`, not `ids.forEach(async (id) => …)` or
      `await Promise.all(ids.map(async (id) => …))`.
    - Write `await check()`, not `await check().then(…)` or `const p = check(); await p`.
    - Let `withPortErrors` turn the denial into a 403 rather than a `catch` in the handler, or rethrow from the `catch`.
    - Move a wrapper the route defines for itself into a module of its own, or call `authorize` in the handler.

- 362056f: ### The app guide gains the cutover rule and the dev loop

    **Kind.** seam

    **Action.** required

    **What changed.** SSSB's app guide (`@sssb/kit/guide.md`) now also says what SSSB's own agent guide said only to its
    maintainers and an app author needs: anything needing real credentials is a row in the workspace's cutover checklist,
    never a blocker; scheduled work runs in dev only when something ticks it (`pnpm tick`, `DEV_TICK_SECONDS`), and the
    cron route stays behind `withWebhookSecret`; a linked worktree derives the app's ports per checkout
    (`pnpm exec sssb port`); and the workflow (`pnpm verify` before finishing, `pnpm lint:fix`, conventional commits).
    `sssb doctor` fails until the workspace's copy is refreshed.

    **To adopt.** Run `pnpm exec sssb guide` from your app and commit the diff of `.claude/sssb-guide.md`.

    **Now deletable.** Those rules copied by hand from SSSB's `CLAUDE.md` into your own.

- e574680: ### The app guide ships in `@sssb/kit`

    **Kind.** seam

    **Action.** required

    **What changed.** `@sssb/kit` ships the app guide, the rules an agent follows in your app (the seam, vendor SDKs only
    in adapters, `db.withTenant()`, `authorize(...)`, i18n, router-agnostic screens, hermetic dev, migrations, the
    conformance and contract tests), at the published subpath `@sssb/kit/guide.md`. `sssb guide` copies it into your
    repository under a hash stamp, and `sssb doctor` now fails while that copy is missing or stale. The doc-paths gate
    gained `sssb.docPaths.relativeTo`, which reads a doc's citations against a directory instead of the workspace root.

    **To adopt.** From any app, run `pnpm exec sssb guide`; it writes `.claude/sssb-guide.md` at the workspace root.
    Commit it, and import it from your own `CLAUDE.md` with a line holding `@.claude/sssb-guide.md`. The guide cites paths
    relative to an app (`src/app-config/`, `config/params.ts`), so if your `sssb.docPaths.include` reaches `.claude`, map
    the copy to your app in the root `package.json`: `"relativeTo": { ".claude/sssb-guide.md": "apps/<app>" }` inside
    `sssb.docPaths`. After each upgrade, run `pnpm exec sssb guide` again and review the diff before you commit it.

    **Now deletable.** Rules copied by hand from SSSB's `CLAUDE.md` into your own: the seam, vendor and `process.env`
    fences, tenancy, authorization, i18n, migration numbering and the test conventions the guide now states.

- b4770eb: ### An app names the cluster-wide roles its migrations create: `appRoles`

    **Kind.** seam

    **Action.** required

    **What changed.** An app whose migrations create a role of their own (beside the framework's `app_user`) now names it
    in an optional `appRoles` export of its `@sssb/app-config/db/migrations` module. The contract suite's owner pass grants a
    later owner ADMIN on exactly those roles, as it does on `app_user`, so a migration that alters such a role passes on
    every pass, not only the first. It grants on an ordinary role only: it refuses, before granting anything, a named role
    that can log in, has CREATEDB, CREATEROLE, SUPERUSER, BYPASSRLS or REPLICATION, holds a privilege on a server parameter
    (`pg_parameter_acl`), owns a database or tablespace, or is a member, at any depth, of any role but `app_user` and the
    app's other named roles (ADMIN lets the owner grant itself SET on the role and act as it and as all of those), and it
    fails when the owner's own migrations leave a named role more than ordinary. It holds `app_user`, on which every later
    owner gets ADMIN too, to the same attributes, privileges and ownerships, before granting and after the migrations:
    `app_user` may be a member of the app's named roles and of other roles ordinary in shape (another app's, on a shared
    server), never of a `pg_*` or `rds_*` role or one with any of those attributes, privileges or ownerships. A new conformance check, `app-roles`, fails a role the
    migrations create that `appRoles` does not name, a name no migration creates, and a named role or `app_user` the
    migrations leave more than ordinary, on pglite in the unit run. The owner pass's teardown now also revokes what
    its owner granted (`DROP OWNED BY`), so a migration that grants a role TO `app_user` no longer leaves the owner behind,
    and an owner it cannot drop fails the pass instead of staying on the server. An app that creates no role changes
    nothing.

    **To adopt.** If your migrations create a role, export its name beside `appMigrations`, from the module
    `@sssb/app-config/db/migrations` resolves to (`src/app-config/db/migrations.ts`, or `migrations/index.ts`):

    ```ts
    export const appRoles = ['app_maintainer'] as const
    ```

    Create the role only where it does not exist yet, as an ordinary role, and keep it one in every later migration:
    NOLOGIN, no other attribute, no privilege on a server parameter, no database or tablespace of its own, and no membership
    but `app_user` and your other named roles (granting it TO `app_user` is fine):

    ```sql
    DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_maintainer') THEN
            CREATE ROLE app_maintainer NOLOGIN;
        END IF;
    END $$
    ```

    Leave `app_user` ordinary as well: never change its attributes, give it no parameter privilege, database or tablespace, and grant
    it only your named roles.

    Then make a migration that only warned when it lacked ADMIN on its role fail again: the owner pass now gives a later
    owner that ADMIN, so a failure there is real.

    **Now deletable.** A migration that catches `permission denied` on its own role and warns instead of failing, to get
    past the contract suite's second owner pass.

- 835e887: ### The starter runs the conformance suite and doctor

    **Kind.** scaffold

    **Action.** required

    **What changed.** The starter gained `src/sssb.conformance.test.ts`, its `tests/contract/rls-contract.test.ts` calls
    `contractSuite` from `@sssb/kit/testing/contract`, and its `package.json` gained the `sssb:doctor` (`sssb doctor`) and
    `check:e2e` (`sssb check-e2e`) scripts and an `embedded-postgres` devDependency.

    **To adopt.** Copy the starter's `src/sssb.conformance.test.ts` into each app, replace the body of each app's
    `tests/contract/rls-contract.test.ts` with the starter's, and add the two scripts and the devDependency to each app's
    `package.json`. Run `pnpm exec sssb doctor` once from any app: it checks every app of the workspace.

- 835e887: ### The conformance suite, `sssb doctor` and `sssb check-e2e`

    **Kind.** seam

    **Action.** required

    **What changed.** The framework's checks that must hold for every app now ship as a suite the app calls from its own
    tree: `@sssb/kit/testing` (the authorization scan of the app's routes, i18n partition and parity, the pglite RLS
    proofs, migration order, demo presets, the seam map) and `@sssb/kit/testing/contract` (the same proofs on real
    Postgres as a non-superuser owner and as a superuser, and over the RDS Data API through its emulator). The kit no
    longer ships its seam-conformance test files. `sssb doctor`, one run for every app of the workspace, fails unless
    each singleton peer has one copy, every importer of `@sssb/kit` links its own seam, the `@sssb/*` packages share one
    version, the Vitest config a bare `vitest` would load for each app runs every unit check, and some config runs every
    contract check. It reports, without failing, any other Vitest config that runs an app's tests without the checks, a
    bare `vitest` from an app's directory that would not run its suite when the root's run is the main one, the narrowing
    flags the package.json scripts pass to vitest, and which script runs each contract config, since it cannot
    see what CI runs. Playwright specs may reach the framework only through `@sssb/kit/testing/e2e`, which ships compiled
    and seam-free, and `sssb check-e2e`, asking Playwright which files each config loads, fails a spec that reaches any
    other framework file.

    **To adopt.** In each app:

    - Add `src/sssb.conformance.test.ts` holding
      `conformanceSuite({ appDir: path.resolve(import.meta.dirname, '..'), optOut: {} })`, with `conformanceSuite` from
      `@sssb/kit/testing`. A check is left out only by name, with a reason: `optOut: { '<check id>': '<why>' }`; the ids
      are in `@sssb/kit/testing/checks.json`.
    - Make `tests/contract/rls-contract.test.ts` call `contractSuite({ port: portFor('contractPg'), optOut: {} })`, with
      `contractSuite` from `@sssb/kit/testing/contract` and `portFor` from `@sssb/tools/ports`, and add
      `embedded-postgres` to the app's devDependencies for local runs (CI can set `CONTRACT_DATABASE_URL` instead). Keep
      `test:contract` in CI: doctor proves the contract checks would run, not that CI runs them.
    - An authorization exemption of the app's own goes in `authz-exemptions.mjs` at the app's root, each entry with a
      `reason` and a `mustMatch` gate; one that matches no mutating route in the app, overlaps a framework entry, or is a prefix
      nested in another of the app's prefixes, fails.
    - In Playwright specs, import webhook-signature helpers from `@sssb/kit/testing/e2e`, not `@sssb/kit/core/…`, and
      read app constants from modules that import nothing from SSSB but types.
    - Run `sssb doctor` (once, from the workspace root) and `sssb check-e2e` (in each app) in verify and in CI, and read
      doctor's reports: if CI runs a Vitest config other than the one doctor holds to the checks, they do not run there.

    **Now deletable.** A Vitest `include` that reaches the framework's test files under `node_modules`, with the default
    `exclude` overridden to let them run; a copied real-Postgres contract harness (a `defineContractSuite` and its server
    helper); and a hand-run `readlink -f` comparison of the app's and the framework's React, Next or Mantine copies.

- 3c9d89a: ### Correction: keep the `.gitleaks.toml` entry for keel's `webhook.test.ts`

    **Kind.** scaffold

    **Action.** required

    **What changed.** v0.2.0-rc.0's notes ("Since keel 24b0589: scaffold changes to apply by hand", under `.gitleaks.toml`)
    said to remove the allowlist entry for `packages/keel/src/service-auth/webhook\.test\.ts` along with the directory.
    That was wrong for a workspace that was forked from keel: CI's gitleaks scans the whole history, not the tree
    (`gitleaks git` over a checkout with `fetch-depth: 0`), and the commits that hold that file still carry its
    placeholder secret, so a scan without the entry reports it. Deleting the directory takes the file out of the tree,
    not out of history. A workspace `pnpm create @sssb` generated has no keel history and no such entry.

    **To adopt.** Keep the entry, scoped as it was (`condition = "AND"`, the path and the one string), and say in its
    comment that it covers history only, so nobody removes it later because the file is gone. If you removed it, restore
    it:

    ```toml
    # History only: packages/keel is gone from the tree, but its webhook.test.ts and the placeholder secret below are
    # still in this repository's history, which gitleaks scans.
    [[allowlists]]
    description = "keel's webhook.test.ts WEBHOOK_SECRET fixture, in history only"
    condition = "AND"
    paths = ['''packages/keel/src/service-auth/webhook\.test\.ts''']
    regexes = ['''env-secret-abcdef0123456789''']
    regexTarget = "line"
    ```

    The rest of that item stands: give any entry of the app's own that pairs `paths` with `regexes` `condition = "AND"`.

- 2781d4a: ### Since keel 24b0589: framework migrations

    **Kind.** migration

    **Action.** required

    **What changed.** Three framework migrations, `0014` to `0016`, arrived after keel's `24b0589` and run on the
    migrator's next run. Before them comes a fix to the migrator itself: one bundled the way keel's `infra/stack.ts` did
    at `24b0589` carries the wrong app's migrations.

    **To adopt.** Deploy a migrator bundled from the app (first item) before it runs against any database, make sure the
    database is Postgres 16 or later, then run it once.

    #### The migrator runs the app's migrations only when bundled from the app (jpslav/keel#54)

    At `24b0589`, `infra/stack.ts` bundled the migrator Lambda with the repository's root `tsconfig.json`, whose
    `@app-config/*` path points at keel's test fixture, so the bundle carried the fixture's `1001_dockets`,
    `1002_dockets_due_on` and `1003_dockets_last_touched_at` and none of the app's migrations. `SssbApp` bundles it from
    the app's own `@sssb/kit` with the app's seam and fails `cdk synth` otherwise (see "Each app's deployment lives in the
    app, on the `SssbApp` construct"). A stack of the app's own passes the app's `tsconfig.json` as the migrator's
    `bundling.tsconfig` and checks the synthesized bundle with `migratorBundleProblems` from
    `@sssb/tools/assembly-checks`. If an old migrator ever ran, the database's `kysely_migration` table names
    `1001_dockets`, and it holds the fixture's tables rather than the app's.

    #### `0014_audit_credential` (jpslav/keel#34)

    Adds the nullable `credential_kind` and `credential_id` columns to `audit_events`: which credential an audited actor
    used. Earlier rows read NULL. Nothing to do.

    #### `0015_app_user_grant`, which needs Postgres 16 (jpslav/keel#53)

    Without it, on Aurora, whose master user is not a superuser, every `withTenant` failed with
    `permission denied to set role "app_user"`: the migrating role created `app_user` but could not switch to it.
    `0015` grants the migrating role `SET` on `app_user`, with `INHERIT FALSE`, and is a no-op for a superuser. It uses
    Postgres 16's `GRANT … WITH SET`, so SSSB now needs Postgres 16 or later. When the migrating role holds no ADMIN on
    `app_user` (a second owner on a cluster where another role created it), the run stops at `0015` and rolls back
    whole, and the error, which still begins `keel:`, gives the `GRANT` to run as a role that does hold it; the next run
    then migrates. A separate application role, and a restored dump, need the steps under "Operator actions".

    #### `0016_audit_detail` (jpslav/keel#58)

    Adds a nullable `detail jsonb` to `audit_events`, one `ALTER TABLE`; the table stays append-only for `app_user`.
    Nothing to do. An app's own screen that shows audit rows renders `detail` as text, never as HTML or Markdown.

    #### On the opt-in Data API transport (jpslav/keel#46)

    An app on `params.database.transport: 'data-api'` migrates every pending migration in one Data API transaction
    behind `pg_advisory_xact_lock`. The transaction dies after an hour or three idle minutes, and any statement still running at 45 seconds (waiting for
    that lock included) is cancelled (AWS's Data API limits, `packages/kit/src/adapters/real/migrate-handler.ts`); a
    migration that cannot fit runs on `pg`, from inside the VPC.

    **Now deletable.** A migrator entry in the app's own infra that names `packages/keel/src/adapters/real/migrate-handler.ts`
    with the root `tsconfig.json`.

- 2781d4a: ### Since keel 24b0589: operator actions

    **Kind.** operator

    **Action.** required

    **What changed.** What a deployer does for the changes since keel's `24b0589`: a Postgres floor, a grant a separate
    application role needs, a database transport chosen per app, the scheduled tick, and new cutover rows.

    **To adopt.**

    #### Postgres 16 or later (jpslav/keel#53)

    Framework migration `0015` needs it ("Framework migrations"). Aurora PostgreSQL 16.x meets it.

    #### A separate application role is granted the switch to `app_user` (jpslav/keel#53)

    Where the app connects as a role other than the migrating one (cutover row `db-role-not-superuser`), run this as the
    migrating role, or any role holding ADMIN on `app_user`:

    ```sql
    GRANT app_user TO <app role> WITH SET TRUE, INHERIT TRUE;
    ```

    After restoring a `pg_dump` into another cluster (roles are not in a dump, and the ledger says `0001` and `0015`
    already ran), as the migrating role: `CREATE ROLE app_user NOLOGIN;` before the restore; after it,
    `GRANT app_user TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;` and the app role's grant above; then check
    `SET LOCAL ROLE app_user` as each role.

    #### The database transport is chosen per app, before the first deploy (jpslav/keel#46, #49)

    `apps/<app>/config/params.ts` names it as `database: { transport: 'pg' }` (the default, a Lambda inside the
    database's VPC) or `'data-api'` (opt-in: the RDS Data API from Lambdas outside any VPC, with no NAT). `SssbApp`
    refuses params without it. Both Lambdas now get `DATABASE_TRANSPORT`; on `data-api`, `DATABASE_CLUSTER_ARN`,
    `DATABASE_SECRET_ARN` and `DATABASE_NAME` replace `DATABASE_URL`, and IAM on that one cluster and its secret is the
    only path to the database. Switching an existing stack does not work (the new subnets overlap the old and the
    deploy rolls back): changing shape later means a new stack and a restore from a snapshot.

    #### The scheduled tick (jpslav/keel#55)

    Point a scheduler at the app's `/api/webhooks/cron` (cutover row `scheduled-tick`), POSTing on a fixed cadence with
    `Authorization: Bearer $WEBHOOK_SECRET`. An app with no such route takes the starter's ("Scaffold changes to apply
    by hand"); without one, nothing runs SSSB's schedules or webhook deliveries in a deployment.

    #### New cutover rows (jpslav/keel#40, #46, #49, #52)

    Add to the app's cutover checklist the rows it needs, as `@sssb/kit/cutover/rows.json` lists them: `data-api` and
    `data-api-access` for an app on the Data API, and `storage-copy` and `storage-head` for an app that calls the
    storage port's `copy` or `head`. Each is proven against the real service.

    #### Logs and alerts (jpslav/keel#61; safeinsights/sssb#8)
    - A pooled `pg` connection the server ends (a failover, an idle timeout) is now logged as
      `SSSB db: a pooled database connection ended (<code>: <message>)` instead of crashing the Lambda. A metric filter
      on that text counts them.
    - Sentry 11 changes its own span names and attributes (Sentry's v11 migration guide; safeinsights/sssb#8). Check any
      Sentry dashboard or alert that filters on v10's.

- 2781d4a: ### Since keel 24b0589: scaffold changes to apply by hand

    **Kind.** scaffold

    **Action.** required

    **What changed.** What changed since keel's `24b0589` in files an adopter keeps and edits: the fork's copy of the
    framework gives way to the packages, the starter gained a cron route, and some write-once files (the gitleaks rules,
    the `LICENSE` line) moved on. `@sssb/tools`, `@sssb/eslint-plugin`, the conformance suite and the per-app infra each
    have their own entry in these notes; this one is the rest.

    **To adopt.**

    #### Replace the fork's `packages/keel` with the packages (safeinsights/sssb#6, #16)
    - Delete `packages/keel`, and every path that reaches it: tsconfig `paths` and `include` entries, Vite and Vitest
      aliases for `keel` and `@app-config`, `next.config.ts`'s next-intl request path and `transpilePackages: ['keel']`
      (the `withSssb` preset sets both), and the entries for it in `panda.config.ts`, `.ladle`, `knip.json`,
      `.jscpd.json` and CODEOWNERS.
    - Drop `"keel": "workspace:*"` from every `package.json`, and install the packages as these notes' install lines say.
    - In `pnpm-workspace.yaml`, set `dedupePeerDependents: false`, so each importer of `@sssb/kit` gets an instance that
      links its own seam, then install once from scratch (no lockfile, no `node_modules`): pnpm re-resolves under that
      setting only from scratch. `sssb doctor` advises when it is missing.

    #### The starter's scheduled-tick route (jpslav/keel#55, safeinsights/sssb#17)

    An app with no `src/app/api/webhooks/cron/route.ts` copies the starter's (`apps/starter/src/app/api/webhooks/cron/`,
    with its `route.test.ts`): `export const POST = withWebhookSecret(async () => Response.json({ ok: true, ...(await runScheduledTick()) }))`.
    A cron route of the app's own stays, wrapped by `withWebhookSecret` as the authorization scan requires. In
    development `sssb tick <slot>` POSTs it with the per-checkout dev secret, and `DEV_TICK_SECONDS=<seconds> pnpm dev`
    ticks it on a timer (opt-in); the app's `playwright.config.ts` starts its web server with
    `env: { DEV_TICK_SECONDS: '' }` so a value in the shell never reaches an e2e run.

    #### `.gitleaks.toml` (jpslav/keel#60)

    Keep the allowlist entry for `packages/keel/src/service-auth/webhook\.test\.ts` when the directory goes, and mark it
    as covering history only: CI's gitleaks scans the whole history, not the tree, and the commits that hold that file
    still carry its placeholder secret. (Corrected in v0.2.0-rc.2; v0.2.0-rc.0's notes said to remove the entry.) Give
    any entry of the app's own that pairs `paths` with `regexes` `condition = "AND"`: without it, gitleaks combines them
    with OR and exempts every finding in those paths.

    #### The `LICENSE` line (safeinsights/sssb#14)

    SSSB's copyright is now Rice University's, and the licence stays MIT. Where the app's repository keeps SSSB's notice
    for the files that came from it, the line reads `Copyright (c) 2026 Rice University`.

    #### Smaller starter changes, if the app kept a copy
    - The sign-in picker (`src/app/[locale]/signin/page.tsx`) leaves out a person with no membership instead of reading
      the role of `memberships[0]` (safeinsights/sssb#7).
    - An app that kept the showcase's Panda pipeline moves to `@pandacss/dev` 2 and runs `panda codegen --clean` once:
      Panda 2 writes `.js` instead of `.mjs` and leaves Panda 1's files behind. Panda 2 no longer implies its base
      presets, so an app that uses Panda's tokens, patterns or conditions lists `@pandacss/preset-base` and
      `@pandacss/preset-panda` in `panda.config.ts`'s `presets`
      (safeinsights/sssb#9).
    - A Simulator control for the dev ticker is the showcase's `src/app/api/simulator/ticker/` route, which answers 404
      unless `isSimulatedDevServer`, and the Jobs tab's `ticker` prop (safeinsights/sssb#19).

    #### SSSB's release machinery is SSSB's

    `.changeset/`, `.github/workflows/release.yml`, `scripts/release*.mjs` and CI's `changeset-required` and
    `release-plan` jobs release SSSB (safeinsights/sssb#10, #21); an app does not copy them. Each later release's notes are
    assembled from its changesets, and an entry marked `required` breaks an app that does nothing.

    **Now deletable.** `packages/keel`, keel's `spikes/kysely-pglite` (its `spikes/*` workspace entry and CI step), keel's
    own gates in `tests/` (`tests/lint`, `tests/tooling`, `tests/docs`, `tests/support`) and `tests/vitest.setup.ts`,
    which the conformance suite and the Vitest preset replace.

- 2781d4a: ### Since keel 24b0589: seam changes

    **Kind.** seam

    **Action.** required

    **What changed.** Everything since keel's `24b0589` that changes what an app must say or satisfy to build, from
    before changesets existed: the rename to SSSB, new peer floors, four new exports in the abilities seam, an
    authorization scan that reads each handler, lint fences that reach further, and two ports that grew. The changes
    that came with changesets of their own (`@sssb/tools`, `@sssb/eslint-plugin`, the conformance suite,
    `sssb check-fences`, an app's vendors in `package.json`) are their own entries in these notes.

    **To adopt.**

    #### The framework is `@sssb/kit`, and the seam is `@sssb/app-config` (safeinsights/sssb#6)
    - Rewrite every `keel/…` import to `@sssb/kit/…` and every `@app-config/…` to `@sssb/app-config/…`, in source,
      tests, `vi.mock` and `import()` specifiers. The seam's directory stays `apps/<app>/src/app-config`.
    - Make the seam a workspace package (`seam-workspace-package.md` has why: a `link:` is unlinked by `pnpm add`): list
      `apps/*/src/app-config` in `pnpm-workspace.yaml`'s `packages`, give `src/app-config/package.json`
      `{ "name": "<name>-app-config", "private": true, "exports": { "./db/migrations": "./db/migrations/index.ts", "./*": "./*.ts" } }`,
      plus the app's own `"type"` if its `package.json` sets one, and declare
      `"@sssb/app-config": "workspace:<name>-app-config@*"` in the app's `dependencies` (`<name>` is the app's package
      name). A seam module that is a directory or a `.tsx` file
      needs an entry of its own; the conformance suite's `seam-map` check names one that is missing.
    - Lint rule ids `keel/<rule>` are `sssb/<rule>`: rename them in `eslint-disable` comments and in the keys of
      `lint-exceptions.mjs` (a `keel/no-raw-db-handle` key stops the lint config loading, naming the file).
    - The guided tour's cursor ids are `sssb-tour-cursor` and `sssb-tour-cursor-ring`, for CSS or a test that targets
      them.

    #### Peer floors (safeinsights/sssb#8, #11, #16; jpslav/keel#36, #37, #41)
    - The app provides `@sssb/kit`'s peers: `react` `~19.3.1` (keep the app's own `react-dom` at the same version), `@types/react`
      `~19.3.0`, `next` `^16.4.6`, `next-intl` `^4.14.9`, `@mantine/core` `^9.7.3`, `kysely` `^0.29.7` (no longer a
      dependency of the kit), `typescript` `~6.0.3` and `@types/node` `^26.6.5`. `vitest` `^4.1.12` and
      `embedded-postgres` are optional peers, for the conformance and contract suites. `sssb doctor` fails while any
      singleton has two copies.
    - React 19.3 adds about 29 KB to a static demo. If `sssb check-demo-size` now fails, re-measure and raise the
      app's own number.
    - The kit depends on `@sentry/nextjs` 11. An app that wraps its Next config imports `withSentryConfig` from
      `@sentry/nextjs/config` (11 no longer exports it from the package root), and moves its own `@sentry/nextjs` to 11.
      The kit's Sentry init holds data collection at or below v10's (`SENTRY_V10_BASELINE`).

    #### The abilities seam has four new exports (jpslav/keel#34)

    `src/app-config/abilities.ts` must export these, with `NonSessionAdministration` from `@sssb/kit/core/abilities`:

    ```ts
    export type AppPersonCredentialKind = never
    export type AppMachineCredentialKind = never
    export function appMachineAbilityRules(): boolean {
        return false
    }
    export const nonSessionAdministration: NonSessionAdministration = {}
    ```

    The same change also asks:

    - An `AbilityActor` literal whose `manageAll` may be true states its session,
      `credential: { kind: 'session', id: null }`, or it no longer compiles: only a stated session wields `manageAll`.
    - Non-read actions on Membership, Org, WebhookEndpoint and AgreementAcceptance are refused to a person who states
      no session credential (a token, an email), unless `nonSessionAdministration` widens that subject. It can never
      widen it to `inbound-email`.
    - In real mode, a member whose org role is `restricted` is now restricted in their session too.
    - `OrgIdentity` is branded: only `orgIdentityForSlug` (`@sssb/kit/db/org-lookup`) makes one, so a hand-paired
      `{ id, slug }` no longer compiles. `InboundContext` gains `org`, and `InboundHandlerResult` an optional
      `credential` (`auditActorOf(actor)` from `@sssb/kit/db/audit` gives it).
    - An app with an auth adapter of its own implements `AuthPort.getMember`; a test that builds a `ServiceIdentity` by
      hand adds `keyId`.

    #### The authorization scan judges each handler (jpslav/keel#34, #59)

    The conformance suite's `authz-mutations` check reads every route with the TypeScript compiler:

    - Each exported `POST`, `PUT`, `PATCH` and `DELETE` must reach `authorize(...)` on its own path. A call in a
      string, a comment, another verb, a dead branch or a function never called no longer counts.
    - An `api/webhooks/` route is exempt only when the verb's export is itself a call to an imported
      `withWebhookSecret` (`@sssb/kit/service-auth/webhook`) or `withMailgunSignature`:
      `export const POST = withWebhookSecret(async () => …)`.
    - `api/service/` routes are no longer exempt. The handler is a call to the app's `withServiceCaller` (as in the
      showcase's `src/app/api/service/respond.ts`) and calls `authorize(...)` with the machine actor it is given.

    #### Lint fences reach further (jpslav/keel#38, #47, #51)

    Every fence covers every extension ESLint lints (`.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts` too).
    `sssb/no-raw-db-handle` covers every module under the app's `src/` (tests apart, except a route's or a screen's)
    and catches `getDb` named as a string (`Reflect.get(db, 'getDb')`). The vendor ban also holds in a type-position
    `import('…')`. Run `pnpm lint`. A module that truly needs the raw client is listed in `apps/<app>/lint-exceptions.mjs`
    with a reason, `{ 'sssb/no-raw-db-handle': [{ file: 'src/…', reason: '…' }] }`, never by editing the fences.

    #### Two ports grew (jpslav/keel#40, #52, #55)
    - `StoragePort` gains `copy(from, to, options?)` and `head(key)`; an app's own storage adapter or test double
      implements both. `NotFoundError` and the new `PreconditionFailedError` are in `@sssb/kit/ports/errors`.
    - `DbPort` gains an optional `now()`, the simulated world's clock, which audit rows take their time from. A wrapper
      around the framework's `DbPort` passes it through (a spread does).

    #### Four framework controls have new accessible names (safeinsights/sssb#18)

    The team switcher, the account menu, the Simulator pill and its Hide button are named from their visible text:
    "{team}, switch team", "{name}, account menu" (the user's name, or their email when it is blank), "Simulator, open the panel" (or "Simulator, 3 unread emails,
    open the panel") and "Hide the Simulator panel". An e2e spec that finds them by their old names needs the new ones.

    #### New, and nothing to change

    `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`) and `withWebhookSecret`; `machineActor` and
    `abilityActorFromCredential` (`@sssb/kit/authz/authorize`) for routes called by a token or a machine;
    `recordAuditEvent`'s optional `detail`, which takes codes and counts only and throws, after the mutation has
    committed, on anything shaped like a secret or an email address; `isSimulatedDevServer` (`@sssb/kit/adapters/index`);
    `JobsApp`'s optional `ticker`; and `appDb` beside `db` in an `RlsProofSuite`'s context, which an app's
    `src/app-config/db/rls-proofs.ts` should switch roles with, so the contract suite's owner pass proves its proofs as
    a non-superuser.

    **Now deletable.** Path mappings and aliases for `keel` and `@app-config` in tsconfig, Vite and Vitest configs; a
    hand-paired `{ id, slug }` org literal; and a `getDb` exception written into a root `eslint.config.mjs`.

- daa8637: ### The seam is a workspace package, so `pnpm add` keeps it linked

    **Kind.** seam

    **Action.** required

    **What changed.** An app's seam declared as `"@sssb/app-config": "link:./src/app-config"` is unlinked from the app's
    `@sssb/kit` by the next partial install for the app, `pnpm add <pkg>`, `pnpm remove <pkg>` or `pnpm update <pkg>`,
    whether run from the root with `--filter` or in the app's directory: `sssb doctor` then fails ("runs on a seam not its
    own") and typecheck fails inside the kit, and `pnpm install` does not bring it back. The seam is now a workspace
    package with a name of its own, which the app takes under the name the framework imports, and pnpm keeps that linked.
    `sssb doctor` fails an app that still declares its seam as a `link:`, even while it is linked, and says what to
    change; it also fails an app whose declared seam is another app's, and one whose `workspace:` seam names no workspace
    package, or more than one (an adopter who skips step 1 sees this).
    The conformance suite's `seam-map` check holds the seam's `package.json` to the name the app declares it by. A
    workspace `pnpm create @sssb` writes has the new form, and the plugin's commands say `pnpm --filter <app> add <pkg>`
    again.

    **To adopt.** For each app (`apps/<app>`, whose `package.json` name is `<name>`):

    1. In `pnpm-workspace.yaml`, add the seams to `packages`: `- apps/*/src/app-config`, or each app's
       `apps/<app>/src/app-config`.
    2. In `apps/<app>/src/app-config/package.json`, change `"name": "@sssb/app-config"` to `"name": "<name>-app-config"`
       (any name no other package of the workspace has; leave `exports` and `type` as they are).
    3. In `apps/<app>/package.json`, change `"@sssb/app-config": "link:./src/app-config"` to
       `"@sssb/app-config": "workspace:<name>-app-config@*"`.
    4. Run `pnpm install` and commit `pnpm-lock.yaml`, then `pnpm sssb:doctor` (or
       `pnpm exec sssb doctor --app apps/<app>`). This also repairs a seam a
       `pnpm add` already unlinked; no clean install is needed.
    5. If your `knip.json` lists `src/app-config/**` among an app's entries, knip now counts those files as the seam's own
       workspace: move them to `"apps/<app>/src/app-config": { "entry": ["**/*.ts"] }`.

    **Now deletable.** Any rule or note telling authors to edit `package.json` by hand instead of running `pnpm add`, to
    restore `pnpm-lock.yaml` after one, or to delete every `node_modules` and the lockfile to relink the seam.

### Patch Changes

- 03a2ae1: ### An app can declare a port slot of its own, and `sssb doctor` fails two apps on one slot

    **Kind.** seam

    **Action.** optional

    **What changed.** A workspace with two apps made from the starter had both on the `starter` slot, so both dev servers
    bound one port, and under Playwright's `reuseExistingServer` the second app's e2e run adopted the first app's server and
    tested the wrong app. An app now declares a slot of its own in its `package.json`, beside the string form, which works
    as before: `"sssb": { "port": { "name": "ledger", "default": 3700 } }`. The name is lowercase words joined by `-`; the
    default is an integer from 1024 to 49151 that no SSSB service's port holds (3000, 3100, 3200-3599, 5439-5639,
    20000-29999, 61000-61199). The override is `LEDGER_PORT` (`<NAME>_PORT`, `-` as `_`), and a linked worktree derives the
    port from 20000-29999, keyed on the name as well as the checkout. `sssb port`, `sssb tick`, `sssb dev-tick`,
    `sssb serve-standalone` and `sssb launch-json` read the declaration; `originForApp(__dirname)` from
    `@sssb/tools/ports` reads it for a Playwright config, and `originFor()` and `portFor()` called with no argument read it from the app
    the working directory is in. `sssb doctor` now fails an invalid
    declaration, two apps on one slot, and two slots with one default.

    **To adopt.** A workspace with one app needs nothing. A workspace with a second app declares its slot in that app's
    `package.json` (above) in place of `"port": "starter"`, and in the app: its `playwright.config.ts` calls `originForApp(__dirname)`
    instead of `originFor('starter')`, its `dev` script is `sssb dev-tick -- next dev …` (no `starter`
    before the `--`) and a `tick` script is `sssb tick` (no `starter`; the commands refuse `starter` and `showcase` in an
    app that declares a slot of its own, rather than quietly use the other app's port), and a contract test's `portFor('contractPg')` stays.
    Run `pnpm exec sssb doctor`: it fails while two apps share a slot.

    **Now deletable.** A hand-set `STARTER_PORT` or a `--port` literal in the second app's scripts that kept its dev server
    off the first app's port.

- 471e150: ### A generated workspace's README links SSSB's adoption guide, and the generated app stops calling itself a template

    **Kind.** none

    **Action.** none

    **What changed.** The `README.md` that `@sssb/create` writes now links SSSB's adoption guide (`docs/adopting.md`) and
    its reference app, both at the commit the workspace pins, says why the app sits under `apps/`, names the `UPDATE-ME`
    tags in `infra/lib/tags.ts` to replace before a deploy (they were `TEMPLATE-UPDATE-ME`), and points its "Upgrading
    SSSB" section at each release's "Upgrading to this release" commands and the guide's "Upgrading by release". The next steps the generator prints end by saying that
    `pnpm dev` runs the app. The generated app's welcome subtitle and comments no longer call it a template. The app
    guide says where to read its two worked examples, the first migration and the items route, once you have removed
    them, and the `scheduled-tick` cutover row no longer mentions two example apps.

- 7cd28e2: ### SSSB's packages are on npm, and a release is a plain version

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `@sssb/kit`, `@sssb/tools`, `@sssb/eslint-plugin`, `@sssb/cdk` and `@sssb/create` are public, and
    SSSB's release flow publishes them to npm with provenance at one version. Release candidates (`-rc.N` tarballs on a
    GitHub prerelease) end here: this release's notes carry every change since the first candidate, and later releases are
    plain `0.x.y` versions on npm only. `pnpm create @sssb` now fetches the generator from npm, and the workspace it writes
    depends on each package at `^` its version.

    **To adopt.** In each workspace package that depends on an `@sssb/*` package by a release-candidate tarball URL (or a
    `file:` path), replace the URL with the version, and drop any `overrides` you kept for them:

    ```json
    {
        "@sssb/kit": "^0.2.0",
        "@sssb/tools": "^0.2.0"
    }
    ```

    Then `pnpm install`, commit the lockfile, and run `pnpm exec sssb doctor`: it reports a workflow or plugin marketplace
    pin that is not this release's commit, and you move each pin it names. Staying on a candidate's tarballs keeps working,
    but no later release ships as tarballs.

    **Now deletable.** Tarball URLs copied from a prerelease's notes, the `sha512` checks made against them, and any
    `overrides` or `file:` paths that pointed `@sssb/*` at a downloaded tarball.

- 8e5fd17: ### A dashed slug names a database Aurora accepts

    **Kind.** none

    **Action.** none

    **What changed.** `SssbApp` names the app's database from its slug with each dash as an underscore (`acme-corp`
    becomes `acme_corp`): the cluster's default database, the server's `DATABASE_NAME` or `DATABASE_URL`, and the
    migrator's `DATABASE_NAME`, which the framework's migrate handler now prefers to the secret's `dbname` on `pg`. Aurora
    PostgreSQL's database names allow no dash, so an app with a dashed slug synthesized and then failed at deploy. A slug
    with no dash names the same database as before, so no existing deployment's database changes. A slug whose name the
    engine reserves (`user`, `select`) or that runs past 63 characters is refused at synth.
    `databaseNameFor(slug)`, exported from `@sssb/cdk`, gives the same name to infra that does not use the construct.

- 846d11d: ### Linear-time trims, and complete escaping

    **Kind.** none

    **Action.** none

    **What changed.** Trims that used regexes taking time quadratic in a long run of one character now use loops or an
    index, with the same results: the doc-path engine (`@sssb/tools/doc-paths`, `sssb check-doc-paths`) on trailing
    slashes, quotes and `,;)`; `sssb doctor` on trailing slashes in `pnpm-workspace.yaml` globs; `@sssb/create` on a git
    remote's trailing slashes; and `@sssb/eslint-plugin`'s package-edge rule on a specifier's `?query` or `#hash`.
    `contractDatabaseName` (`@sssb/kit/testing`) trims its underscores by a loop too. `sssb doctor` still fills only the
    first `*` of a tsconfig `paths` target, as TypeScript's resolver does, without `String#replace`. The app preset of
    `@sssb/eslint-plugin` also escapes a backslash when it turns a name into a glob; no app can reach that case today (an
    app directory whose name holds a backslash cannot load its `lint-exceptions.mjs`, the only place the name is used).

- 3c9d89a: ### The real S3 storage adapter is published: `@sssb/kit/adapters/real/s3-storage`

    **Kind.** seam

    **Action.** optional

    **What changed.** The storage adapter SSSB's real-mode registry builds is now published as
    `createS3Storage(options)` from `@sssb/kit/adapters/real/s3-storage`, so an app that needs storage outside SSSB's
    registry (a simulated app run against a real bucket or an S3-compatible endpoint, say) uses the same adapter rather
    than a copy. The options are `bucket` (required), and `region`, `endpoint`, `credentials` (values or a provider) and
    `forcePathStyle`, each passed to the S3 client as the AWS SDK names it; or `client`, an `S3Client` you built, used as it
    is. A `client` together with any of the four client options is refused, since they would be ignored. Left out, region
    and credentials come from the AWS SDK's own lookup. The storage port (`@sssb/kit/ports/storage`) is unchanged.

    **To adopt.** Where the app builds the storage port itself, import the factory from a module in its own
    `src/adapters/real/` (elsewhere on the app's request path SSSB's real adapters are loaded only with `import()`):

    ```ts
    import { createS3Storage } from '@sssb/kit/adapters/real/s3-storage'

    // adapters/real/ is where an app reads process.env
    const storage = createS3Storage({
        bucket: process.env.STORAGE_BUCKET as string,
        region: 'us-east-1',
        endpoint: 'http://127.0.0.1:9000', // an S3-compatible endpoint; leave out for AWS
        forcePathStyle: true, // as most S3-compatible endpoints need
    })
    ```

    `credentials` takes what the AWS SDK's `S3Client` takes, static keys or a provider such as `fromIni()` from
    `@aws-sdk/credential-providers` (a dependency of the app's own).

    **Now deletable.** A copy of SSSB's S3 storage adapter (a `StoragePort` built on `@aws-sdk/client-s3`, its presigned
    download URLs forced to `attachment`) kept in the app's `adapters/real/` because the kit did not publish one.

- 9b1dce7: ### The conformance and contract suites clean up their scratch directories under `isolate: false`

    **Kind.** none

    **Action.** none

    **What changed.** With Vitest's `isolate: false`, a later test file that ran `conformanceSuite` or `contractSuite` could
    leave behind the contract server's scratch directory, made in a `beforeAll`, so `sssb check-tmpdir-leak` failed the
    run. Each suite now registers its file's cleanup itself, after its own teardown, so its directories are removed in
    every file. A demo-presets replay that outlives its test no longer has its directory deleted under it. Nothing changes in the app: both suites are already called at a test file's top level.

- 362056f: ### The plugin enabled at the workflow's commit, and `sssb doctor` reporting both pins

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `@sssb/kit` names the commit it was released from in `dist/release.json`, and `sssb doctor` reports
    (never fails) when the commit your `.github/workflows/*.yml` pins SSSB's reusable workflow at, or the one your
    `.claude/settings.json` pins SSSB's plugin marketplace at, is not that commit, naming both, and when no plugin is
    enabled from that marketplace (naming the ones that are). A workspace
    `pnpm create @sssb` writes now has a `.claude/settings.json` that declares SSSB's marketplace (`sssb`) pinned to the
    workflow's commit and enables its plugin (`sssb@sssb`: the app-author commands as `/sssb:<command>`, and the
    `doc-steward` agent), and a `CLAUDE.md` that imports `.claude/sssb-guide.md`.

    **To adopt.** In an existing workspace, write `.claude/settings.json`:
    `{ "extraKnownMarketplaces": { "sssb": { "source": { "source": "github", "repo": "safeinsights/sssb", "ref": "<the
commit your workflow pins>" } } }, "enabledPlugins": { "sssb@sssb": true } }`. A commit `ref` needs Claude Code 2.1.324
    or later. Each person runs `claude plugin install sssb@sssb --scope project` once per clone, after trusting the folder.
    Keep a line holding `@.claude/sssb-guide.md` in your `CLAUDE.md`. On each upgrade, raise the marketplace's `ref` with
    the workflow's pin.

    **Now deletable.** Copies of SSSB's app-author commands and `doc-steward` agent kept in your own `.claude/commands/`
    and `.claude/agents/`.

## 0.2.0-rc.2

### Minor Changes

- b4770eb: ### An app names the cluster-wide roles its migrations create: `appRoles`

    **Kind.** seam

    **Action.** required

    **What changed.** An app whose migrations create a role of their own (beside the framework's `app_user`) now names it
    in an optional `appRoles` export of its `@sssb/app-config/db/migrations` module. The contract suite's owner pass grants a
    later owner ADMIN on exactly those roles, as it does on `app_user`, so a migration that alters such a role passes on
    every pass, not only the first. It grants on an ordinary role only: it refuses, before granting anything, a named role
    that can log in, has CREATEDB, CREATEROLE, SUPERUSER, BYPASSRLS or REPLICATION, holds a privilege on a server parameter
    (`pg_parameter_acl`), owns a database or tablespace, or is a member, at any depth, of any role but `app_user` and the
    app's other named roles (ADMIN lets the owner grant itself SET on the role and act as it and as all of those), and it
    fails when the owner's own migrations leave a named role more than ordinary. It holds `app_user`, on which every later
    owner gets ADMIN too, to the same attributes, privileges and ownerships, before granting and after the migrations:
    `app_user` may be a member of the app's named roles and of other roles ordinary in shape (another app's, on a shared
    server), never of a `pg_*` or `rds_*` role or one with any of those attributes, privileges or ownerships. A new conformance check, `app-roles`, fails a role the
    migrations create that `appRoles` does not name, a name no migration creates, and a named role or `app_user` the
    migrations leave more than ordinary, on pglite in the unit run. The owner pass's teardown now also revokes what
    its owner granted (`DROP OWNED BY`), so a migration that grants a role TO `app_user` no longer leaves the owner behind,
    and an owner it cannot drop fails the pass instead of staying on the server. An app that creates no role changes
    nothing.

    **To adopt.** If your migrations create a role, export its name beside `appMigrations`, from the module
    `@sssb/app-config/db/migrations` resolves to (`src/app-config/db/migrations.ts`, or `migrations/index.ts`):

    ```ts
    export const appRoles = ['app_maintainer'] as const
    ```

    Create the role only where it does not exist yet, as an ordinary role, and keep it one in every later migration:
    NOLOGIN, no other attribute, no privilege on a server parameter, no database or tablespace of its own, and no membership
    but `app_user` and your other named roles (granting it TO `app_user` is fine):

    ```sql
    DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_maintainer') THEN
            CREATE ROLE app_maintainer NOLOGIN;
        END IF;
    END $$
    ```

    Leave `app_user` ordinary as well: never change its attributes, give it no parameter privilege, database or tablespace, and grant
    it only your named roles.

    Then make a migration that only warned when it lacked ADMIN on its role fail again: the owner pass now gives a later
    owner that ADMIN, so a failure there is real.

    **Now deletable.** A migration that catches `permission denied` on its own role and warns instead of failing, to get
    past the contract suite's second owner pass.

- 3c9d89a: ### Correction: keep the `.gitleaks.toml` entry for keel's `webhook.test.ts`

    **Kind.** scaffold

    **Action.** required

    **What changed.** v0.2.0-rc.0's notes ("Since keel 24b0589: scaffold changes to apply by hand", under `.gitleaks.toml`)
    said to remove the allowlist entry for `packages/keel/src/service-auth/webhook\.test\.ts` along with the directory.
    That was wrong for a workspace that was forked from keel: CI's gitleaks scans the whole history, not the tree
    (`gitleaks git` over a checkout with `fetch-depth: 0`), and the commits that hold that file still carry its
    placeholder secret, so a scan without the entry reports it. Deleting the directory takes the file out of the tree,
    not out of history. A workspace `pnpm create @sssb` generated has no keel history and no such entry.

    **To adopt.** Keep the entry, scoped as it was (`condition = "AND"`, the path and the one string), and say in its
    comment that it covers history only, so nobody removes it later because the file is gone. If you removed it, restore
    it:

    ```toml
    # History only: packages/keel is gone from the tree, but its webhook.test.ts and the placeholder secret below are
    # still in this repository's history, which gitleaks scans.
    [[allowlists]]
    description = "keel's webhook.test.ts WEBHOOK_SECRET fixture, in history only"
    condition = "AND"
    paths = ['''packages/keel/src/service-auth/webhook\.test\.ts''']
    regexes = ['''env-secret-abcdef0123456789''']
    regexTarget = "line"
    ```

    The rest of that item stands: give any entry of the app's own that pairs `paths` with `regexes` `condition = "AND"`.

### Patch Changes

- 3c9d89a: ### The real S3 storage adapter is published: `@sssb/kit/adapters/real/s3-storage`

    **Kind.** seam

    **Action.** optional

    **What changed.** The storage adapter SSSB's real-mode registry builds is now published as
    `createS3Storage(options)` from `@sssb/kit/adapters/real/s3-storage`, so an app that needs storage outside SSSB's
    registry (a simulated app run against a real bucket or an S3-compatible endpoint, say) uses the same adapter rather
    than a copy. The options are `bucket` (required), and `region`, `endpoint`, `credentials` (values or a provider) and
    `forcePathStyle`, each passed to the S3 client as the AWS SDK names it; or `client`, an `S3Client` you built, used as it
    is. A `client` together with any of the four client options is refused, since they would be ignored. Left out, region
    and credentials come from the AWS SDK's own lookup. The storage port (`@sssb/kit/ports/storage`) is unchanged.

    **To adopt.** Where the app builds the storage port itself, import the factory from a module in its own
    `src/adapters/real/` (elsewhere on the app's request path SSSB's real adapters are loaded only with `import()`):

    ```ts
    import { createS3Storage } from '@sssb/kit/adapters/real/s3-storage'

    // adapters/real/ is where an app reads process.env
    const storage = createS3Storage({
        bucket: process.env.STORAGE_BUCKET as string,
        region: 'us-east-1',
        endpoint: 'http://127.0.0.1:9000', // an S3-compatible endpoint; leave out for AWS
        forcePathStyle: true, // as most S3-compatible endpoints need
    })
    ```

    `credentials` takes what the AWS SDK's `S3Client` takes, static keys or a provider such as `fromIni()` from
    `@aws-sdk/credential-providers` (a dependency of the app's own).

    **Now deletable.** A copy of SSSB's S3 storage adapter (a `StoragePort` built on `@aws-sdk/client-s3`, its presigned
    download URLs forced to `attachment`) kept in the app's `adapters/real/` because the kit did not publish one.

## 0.2.0-rc.1

No changes in this release.

## 0.2.0-rc.0

### Minor Changes

- 362056f: ### The app guide gains the cutover rule and the dev loop

    **Kind.** seam

    **Action.** required

    **What changed.** SSSB's app guide (`@sssb/kit/guide.md`) now also says what SSSB's own agent guide said only to its
    maintainers and an app author needs: anything needing real credentials is a row in the workspace's cutover checklist,
    never a blocker; scheduled work runs in dev only when something ticks it (`pnpm tick`, `DEV_TICK_SECONDS`), and the
    cron route stays behind `withWebhookSecret`; a linked worktree derives the app's ports per checkout
    (`pnpm exec sssb port`); and the workflow (`pnpm verify` before finishing, `pnpm lint:fix`, conventional commits).
    `sssb doctor` fails until the workspace's copy is refreshed.

    **To adopt.** Run `pnpm exec sssb guide` from your app and commit the diff of `.claude/sssb-guide.md`.

    **Now deletable.** Those rules copied by hand from SSSB's `CLAUDE.md` into your own.

- e574680: ### The app guide ships in `@sssb/kit`

    **Kind.** seam

    **Action.** required

    **What changed.** `@sssb/kit` ships the app guide, the rules an agent follows in your app (the seam, vendor SDKs only
    in adapters, `db.withTenant()`, `authorize(...)`, i18n, router-agnostic screens, hermetic dev, migrations, the
    conformance and contract tests), at the published subpath `@sssb/kit/guide.md`. `sssb guide` copies it into your
    repository under a hash stamp, and `sssb doctor` now fails while that copy is missing or stale. The doc-paths gate
    gained `sssb.docPaths.relativeTo`, which reads a doc's citations against a directory instead of the workspace root.

    **To adopt.** From any app, run `pnpm exec sssb guide`; it writes `.claude/sssb-guide.md` at the workspace root.
    Commit it, and import it from your own `CLAUDE.md` with a line holding `@.claude/sssb-guide.md`. The guide cites paths
    relative to an app (`src/app-config/`, `config/params.ts`), so if your `sssb.docPaths.include` reaches `.claude`, map
    the copy to your app in the root `package.json`: `"relativeTo": { ".claude/sssb-guide.md": "apps/<app>" }` inside
    `sssb.docPaths`. After each upgrade, run `pnpm exec sssb guide` again and review the diff before you commit it.

    **Now deletable.** Rules copied by hand from SSSB's `CLAUDE.md` into your own: the seam, vendor and `process.env`
    fences, tenancy, authorization, i18n, migration numbering and the test conventions the guide now states.

- 835e887: ### The starter runs the conformance suite and doctor

    **Kind.** scaffold

    **Action.** required

    **What changed.** The starter gained `src/sssb.conformance.test.ts`, its `tests/contract/rls-contract.test.ts` calls
    `contractSuite` from `@sssb/kit/testing/contract`, and its `package.json` gained the `sssb:doctor` (`sssb doctor`) and
    `check:e2e` (`sssb check-e2e`) scripts and an `embedded-postgres` devDependency.

    **To adopt.** Copy the starter's `src/sssb.conformance.test.ts` into each app, replace the body of each app's
    `tests/contract/rls-contract.test.ts` with the starter's, and add the two scripts and the devDependency to each app's
    `package.json`. Run `pnpm exec sssb doctor` once from any app: it checks every app of the workspace.

- 835e887: ### The conformance suite, `sssb doctor` and `sssb check-e2e`

    **Kind.** seam

    **Action.** required

    **What changed.** The framework's checks that must hold for every app now ship as a suite the app calls from its own
    tree: `@sssb/kit/testing` (the authorization scan of the app's routes, i18n partition and parity, the pglite RLS
    proofs, migration order, demo presets, the seam map) and `@sssb/kit/testing/contract` (the same proofs on real
    Postgres as a non-superuser owner and as a superuser, and over the RDS Data API through its emulator). The kit no
    longer ships its seam-conformance test files. `sssb doctor`, one run for every app of the workspace, fails unless
    each singleton peer has one copy, every importer of `@sssb/kit` links its own seam, the `@sssb/*` packages share one
    version, the Vitest config a bare `vitest` would load for each app runs every unit check, and some config runs every
    contract check. It reports, without failing, any other Vitest config that runs an app's tests without the checks, a
    bare `vitest` from an app's directory that would not run its suite when the root's run is the main one, the narrowing
    flags the package.json scripts pass to vitest, and which script runs each contract config, since it cannot
    see what CI runs. Playwright specs may reach the framework only through `@sssb/kit/testing/e2e`, which ships compiled
    and seam-free, and `sssb check-e2e`, asking Playwright which files each config loads, fails a spec that reaches any
    other framework file.

    **To adopt.** In each app:

    - Add `src/sssb.conformance.test.ts` holding
      `conformanceSuite({ appDir: path.resolve(import.meta.dirname, '..'), optOut: {} })`, with `conformanceSuite` from
      `@sssb/kit/testing`. A check is left out only by name, with a reason: `optOut: { '<check id>': '<why>' }`; the ids
      are in `@sssb/kit/testing/checks.json`.
    - Make `tests/contract/rls-contract.test.ts` call `contractSuite({ port: portFor('contractPg'), optOut: {} })`, with
      `contractSuite` from `@sssb/kit/testing/contract` and `portFor` from `@sssb/tools/ports`, and add
      `embedded-postgres` to the app's devDependencies for local runs (CI can set `CONTRACT_DATABASE_URL` instead). Keep
      `test:contract` in CI: doctor proves the contract checks would run, not that CI runs them.
    - An authorization exemption of the app's own goes in `authz-exemptions.mjs` at the app's root, each entry with a
      `reason` and a `mustMatch` gate; one that matches no mutating route in the app, overlaps a framework entry, or is a prefix
      nested in another of the app's prefixes, fails.
    - In Playwright specs, import webhook-signature helpers from `@sssb/kit/testing/e2e`, not `@sssb/kit/core/…`, and
      read app constants from modules that import nothing from SSSB but types.
    - Run `sssb doctor` (once, from the workspace root) and `sssb check-e2e` (in each app) in verify and in CI, and read
      doctor's reports: if CI runs a Vitest config other than the one doctor holds to the checks, they do not run there.

    **Now deletable.** A Vitest `include` that reaches the framework's test files under `node_modules`, with the default
    `exclude` overridden to let them run; a copied real-Postgres contract harness (a `defineContractSuite` and its server
    helper); and a hand-run `readlink -f` comparison of the app's and the framework's React, Next or Mantine copies.

- 2781d4a: ### Since keel 24b0589: framework migrations

    **Kind.** migration

    **Action.** required

    **What changed.** Three framework migrations, `0014` to `0016`, arrived after keel's `24b0589` and run on the
    migrator's next run. Before them comes a fix to the migrator itself: one bundled the way keel's `infra/stack.ts` did
    at `24b0589` carries the wrong app's migrations.

    **To adopt.** Deploy a migrator bundled from the app (first item) before it runs against any database, make sure the
    database is Postgres 16 or later, then run it once.

    #### The migrator runs the app's migrations only when bundled from the app (jpslav/keel#54)

    At `24b0589`, `infra/stack.ts` bundled the migrator Lambda with the repository's root `tsconfig.json`, whose
    `@app-config/*` path points at keel's test fixture, so the bundle carried the fixture's `1001_dockets`,
    `1002_dockets_due_on` and `1003_dockets_last_touched_at` and none of the app's migrations. `SssbApp` bundles it from
    the app's own `@sssb/kit` with the app's seam and fails `cdk synth` otherwise (see "Each app's deployment lives in the
    app, on the `SssbApp` construct"). A stack of the app's own passes the app's `tsconfig.json` as the migrator's
    `bundling.tsconfig` and checks the synthesized bundle with `migratorBundleProblems` from
    `@sssb/tools/assembly-checks`. If an old migrator ever ran, the database's `kysely_migration` table names
    `1001_dockets`, and it holds the fixture's tables rather than the app's.

    #### `0014_audit_credential` (jpslav/keel#34)

    Adds the nullable `credential_kind` and `credential_id` columns to `audit_events`: which credential an audited actor
    used. Earlier rows read NULL. Nothing to do.

    #### `0015_app_user_grant`, which needs Postgres 16 (jpslav/keel#53)

    Without it, on Aurora, whose master user is not a superuser, every `withTenant` failed with
    `permission denied to set role "app_user"`: the migrating role created `app_user` but could not switch to it.
    `0015` grants the migrating role `SET` on `app_user`, with `INHERIT FALSE`, and is a no-op for a superuser. It uses
    Postgres 16's `GRANT … WITH SET`, so SSSB now needs Postgres 16 or later. When the migrating role holds no ADMIN on
    `app_user` (a second owner on a cluster where another role created it), the run stops at `0015` and rolls back
    whole, and the error, which still begins `keel:`, gives the `GRANT` to run as a role that does hold it; the next run
    then migrates. A separate application role, and a restored dump, need the steps under "Operator actions".

    #### `0016_audit_detail` (jpslav/keel#58)

    Adds a nullable `detail jsonb` to `audit_events`, one `ALTER TABLE`; the table stays append-only for `app_user`.
    Nothing to do. An app's own screen that shows audit rows renders `detail` as text, never as HTML or Markdown.

    #### On the opt-in Data API transport (jpslav/keel#46)

    An app on `params.database.transport: 'data-api'` migrates every pending migration in one Data API transaction
    behind `pg_advisory_xact_lock`. The transaction dies after an hour or three idle minutes, and any statement still running at 45 seconds (waiting for
    that lock included) is cancelled (AWS's Data API limits, `packages/kit/src/adapters/real/migrate-handler.ts`); a
    migration that cannot fit runs on `pg`, from inside the VPC.

    **Now deletable.** A migrator entry in the app's own infra that names `packages/keel/src/adapters/real/migrate-handler.ts`
    with the root `tsconfig.json`.

- 2781d4a: ### Since keel 24b0589: operator actions

    **Kind.** operator

    **Action.** required

    **What changed.** What a deployer does for the changes since keel's `24b0589`: a Postgres floor, a grant a separate
    application role needs, a database transport chosen per app, the scheduled tick, and new cutover rows.

    **To adopt.**

    #### Postgres 16 or later (jpslav/keel#53)

    Framework migration `0015` needs it ("Framework migrations"). Aurora PostgreSQL 16.x meets it.

    #### A separate application role is granted the switch to `app_user` (jpslav/keel#53)

    Where the app connects as a role other than the migrating one (cutover row `db-role-not-superuser`), run this as the
    migrating role, or any role holding ADMIN on `app_user`:

    ```sql
    GRANT app_user TO <app role> WITH SET TRUE, INHERIT TRUE;
    ```

    After restoring a `pg_dump` into another cluster (roles are not in a dump, and the ledger says `0001` and `0015`
    already ran), as the migrating role: `CREATE ROLE app_user NOLOGIN;` before the restore; after it,
    `GRANT app_user TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;` and the app role's grant above; then check
    `SET LOCAL ROLE app_user` as each role.

    #### The database transport is chosen per app, before the first deploy (jpslav/keel#46, #49)

    `apps/<app>/config/params.ts` names it as `database: { transport: 'pg' }` (the default, a Lambda inside the
    database's VPC) or `'data-api'` (opt-in: the RDS Data API from Lambdas outside any VPC, with no NAT). `SssbApp`
    refuses params without it. Both Lambdas now get `DATABASE_TRANSPORT`; on `data-api`, `DATABASE_CLUSTER_ARN`,
    `DATABASE_SECRET_ARN` and `DATABASE_NAME` replace `DATABASE_URL`, and IAM on that one cluster and its secret is the
    only path to the database. Switching an existing stack does not work (the new subnets overlap the old and the
    deploy rolls back): changing shape later means a new stack and a restore from a snapshot.

    #### The scheduled tick (jpslav/keel#55)

    Point a scheduler at the app's `/api/webhooks/cron` (cutover row `scheduled-tick`), POSTing on a fixed cadence with
    `Authorization: Bearer $WEBHOOK_SECRET`. An app with no such route takes the starter's ("Scaffold changes to apply
    by hand"); without one, nothing runs SSSB's schedules or webhook deliveries in a deployment.

    #### New cutover rows (jpslav/keel#40, #46, #49, #52)

    Add to the app's cutover checklist the rows it needs, as `@sssb/kit/cutover/rows.json` lists them: `data-api` and
    `data-api-access` for an app on the Data API, and `storage-copy` and `storage-head` for an app that calls the
    storage port's `copy` or `head`. Each is proven against the real service.

    #### Logs and alerts (jpslav/keel#61; safeinsights/sssb#8)
    - A pooled `pg` connection the server ends (a failover, an idle timeout) is now logged as
      `SSSB db: a pooled database connection ended (<code>: <message>)` instead of crashing the Lambda. A metric filter
      on that text counts them.
    - Sentry 11 changes its own span names and attributes (Sentry's v11 migration guide; safeinsights/sssb#8). Check any
      Sentry dashboard or alert that filters on v10's.

- 2781d4a: ### Since keel 24b0589: scaffold changes to apply by hand

    **Kind.** scaffold

    **Action.** required

    **What changed.** What changed since keel's `24b0589` in files an adopter keeps and edits: the fork's copy of the
    framework gives way to the packages, the starter gained a cron route, and some write-once files (the gitleaks rules,
    the `LICENSE` line) moved on. `@sssb/tools`, `@sssb/eslint-plugin`, the conformance suite and the per-app infra each
    have their own entry in these notes; this one is the rest.

    **To adopt.**

    #### Replace the fork's `packages/keel` with the packages (safeinsights/sssb#6, #16)
    - Delete `packages/keel`, and every path that reaches it: tsconfig `paths` and `include` entries, Vite and Vitest
      aliases for `keel` and `@app-config`, `next.config.ts`'s next-intl request path and `transpilePackages: ['keel']`
      (the `withSssb` preset sets both), and the entries for it in `panda.config.ts`, `.ladle`, `knip.json`,
      `.jscpd.json` and CODEOWNERS.
    - Drop `"keel": "workspace:*"` from every `package.json`, and install the packages as these notes' install lines say.
    - In `pnpm-workspace.yaml`, set `dedupePeerDependents: false`, so each importer of `@sssb/kit` gets an instance that
      links its own seam, then install once from scratch (no lockfile, no `node_modules`): pnpm re-resolves under that
      setting only from scratch. `sssb doctor` advises when it is missing.

    #### The starter's scheduled-tick route (jpslav/keel#55, safeinsights/sssb#17)

    An app with no `src/app/api/webhooks/cron/route.ts` copies the starter's (`apps/starter/src/app/api/webhooks/cron/`,
    with its `route.test.ts`): `export const POST = withWebhookSecret(async () => Response.json({ ok: true, ...(await runScheduledTick()) }))`.
    A cron route of the app's own stays, wrapped by `withWebhookSecret` as the authorization scan requires. In
    development `sssb tick <slot>` POSTs it with the per-checkout dev secret, and `DEV_TICK_SECONDS=<seconds> pnpm dev`
    ticks it on a timer (opt-in); the app's `playwright.config.ts` starts its web server with
    `env: { DEV_TICK_SECONDS: '' }` so a value in the shell never reaches an e2e run.

    #### `.gitleaks.toml` (jpslav/keel#60)

    Remove the allowlist entry for `packages/keel/src/service-auth/webhook\.test\.ts` with the directory. Give any entry
    of the app's own that pairs `paths` with `regexes` `condition = "AND"`: without it, gitleaks combines them with OR
    and exempts every finding in those paths.

    #### The `LICENSE` line (safeinsights/sssb#14)

    SSSB's copyright is now Rice University's, and the licence stays MIT. Where the app's repository keeps SSSB's notice
    for the files that came from it, the line reads `Copyright (c) 2026 Rice University`.

    #### Smaller starter changes, if the app kept a copy
    - The sign-in picker (`src/app/[locale]/signin/page.tsx`) leaves out a person with no membership instead of reading
      the role of `memberships[0]` (safeinsights/sssb#7).
    - An app that kept the showcase's Panda pipeline moves to `@pandacss/dev` 2 and runs `panda codegen --clean` once:
      Panda 2 writes `.js` instead of `.mjs` and leaves Panda 1's files behind. Panda 2 no longer implies its base
      presets, so an app that uses Panda's tokens, patterns or conditions lists `@pandacss/preset-base` and
      `@pandacss/preset-panda` in `panda.config.ts`'s `presets`
      (safeinsights/sssb#9).
    - A Simulator control for the dev ticker is the showcase's `src/app/api/simulator/ticker/` route, which answers 404
      unless `isSimulatedDevServer`, and the Jobs tab's `ticker` prop (safeinsights/sssb#19).

    #### SSSB's release machinery is SSSB's

    `.changeset/`, `.github/workflows/release.yml`, `scripts/release*.mjs` and CI's `changeset-required` and
    `release-plan` jobs release SSSB (safeinsights/sssb#10, #21); an app does not copy them. Each later release's notes are
    assembled from its changesets, and an entry marked `required` breaks an app that does nothing.

    **Now deletable.** `packages/keel`, keel's `spikes/kysely-pglite` (its `spikes/*` workspace entry and CI step), keel's
    own gates in `tests/` (`tests/lint`, `tests/tooling`, `tests/docs`, `tests/support`) and `tests/vitest.setup.ts`,
    which the conformance suite and the Vitest preset replace.

- 2781d4a: ### Since keel 24b0589: seam changes

    **Kind.** seam

    **Action.** required

    **What changed.** Everything since keel's `24b0589` that changes what an app must say or satisfy to build, from
    before changesets existed: the rename to SSSB, new peer floors, four new exports in the abilities seam, an
    authorization scan that reads each handler, lint fences that reach further, and two ports that grew. The changes
    that came with changesets of their own (`@sssb/tools`, `@sssb/eslint-plugin`, the conformance suite,
    `sssb check-fences`, an app's vendors in `package.json`) are their own entries in these notes.

    **To adopt.**

    #### The framework is `@sssb/kit`, and the seam is `@sssb/app-config` (safeinsights/sssb#6)
    - Rewrite every `keel/…` import to `@sssb/kit/…` and every `@app-config/…` to `@sssb/app-config/…`, in source,
      tests, `vi.mock` and `import()` specifiers. The seam's directory stays `apps/<app>/src/app-config`.
    - Make the seam a workspace package (`seam-workspace-package.md` has why: a `link:` is unlinked by `pnpm add`): list
      `apps/*/src/app-config` in `pnpm-workspace.yaml`'s `packages`, give `src/app-config/package.json`
      `{ "name": "<name>-app-config", "private": true, "exports": { "./db/migrations": "./db/migrations/index.ts", "./*": "./*.ts" } }`,
      plus the app's own `"type"` if its `package.json` sets one, and declare
      `"@sssb/app-config": "workspace:<name>-app-config@*"` in the app's `dependencies` (`<name>` is the app's package
      name). A seam module that is a directory or a `.tsx` file
      needs an entry of its own; the conformance suite's `seam-map` check names one that is missing.
    - Lint rule ids `keel/<rule>` are `sssb/<rule>`: rename them in `eslint-disable` comments and in the keys of
      `lint-exceptions.mjs` (a `keel/no-raw-db-handle` key stops the lint config loading, naming the file).
    - The guided tour's cursor ids are `sssb-tour-cursor` and `sssb-tour-cursor-ring`, for CSS or a test that targets
      them.

    #### Peer floors (safeinsights/sssb#8, #11, #16; jpslav/keel#36, #37, #41)
    - The app provides `@sssb/kit`'s peers: `react` `~19.3.1` (keep the app's own `react-dom` at the same version), `@types/react`
      `~19.3.0`, `next` `^16.4.6`, `next-intl` `^4.14.9`, `@mantine/core` `^9.7.3`, `kysely` `^0.29.7` (no longer a
      dependency of the kit), `typescript` `~6.0.3` and `@types/node` `^26.6.5`. `vitest` `^4.1.12` and
      `embedded-postgres` are optional peers, for the conformance and contract suites. `sssb doctor` fails while any
      singleton has two copies.
    - React 19.3 adds about 29 KB to a static demo. If `sssb check-demo-size` now fails, re-measure and raise the
      app's own number.
    - The kit depends on `@sentry/nextjs` 11. An app that wraps its Next config imports `withSentryConfig` from
      `@sentry/nextjs/config` (11 no longer exports it from the package root), and moves its own `@sentry/nextjs` to 11.
      The kit's Sentry init holds data collection at or below v10's (`SENTRY_V10_BASELINE`).

    #### The abilities seam has four new exports (jpslav/keel#34)

    `src/app-config/abilities.ts` must export these, with `NonSessionAdministration` from `@sssb/kit/core/abilities`:

    ```ts
    export type AppPersonCredentialKind = never
    export type AppMachineCredentialKind = never
    export function appMachineAbilityRules(): boolean {
        return false
    }
    export const nonSessionAdministration: NonSessionAdministration = {}
    ```

    The same change also asks:

    - An `AbilityActor` literal whose `manageAll` may be true states its session,
      `credential: { kind: 'session', id: null }`, or it no longer compiles: only a stated session wields `manageAll`.
    - Non-read actions on Membership, Org, WebhookEndpoint and AgreementAcceptance are refused to a person who states
      no session credential (a token, an email), unless `nonSessionAdministration` widens that subject. It can never
      widen it to `inbound-email`.
    - In real mode, a member whose org role is `restricted` is now restricted in their session too.
    - `OrgIdentity` is branded: only `orgIdentityForSlug` (`@sssb/kit/db/org-lookup`) makes one, so a hand-paired
      `{ id, slug }` no longer compiles. `InboundContext` gains `org`, and `InboundHandlerResult` an optional
      `credential` (`auditActorOf(actor)` from `@sssb/kit/db/audit` gives it).
    - An app with an auth adapter of its own implements `AuthPort.getMember`; a test that builds a `ServiceIdentity` by
      hand adds `keyId`.

    #### The authorization scan judges each handler (jpslav/keel#34, #59)

    The conformance suite's `authz-mutations` check reads every route with the TypeScript compiler:

    - Each exported `POST`, `PUT`, `PATCH` and `DELETE` must reach `authorize(...)` on its own path. A call in a
      string, a comment, another verb, a dead branch or a function never called no longer counts.
    - An `api/webhooks/` route is exempt only when the verb's export is itself a call to an imported
      `withWebhookSecret` (`@sssb/kit/service-auth/webhook`) or `withMailgunSignature`:
      `export const POST = withWebhookSecret(async () => …)`.
    - `api/service/` routes are no longer exempt. The handler is a call to the app's `withServiceCaller` (as in the
      showcase's `src/app/api/service/respond.ts`) and calls `authorize(...)` with the machine actor it is given.

    #### Lint fences reach further (jpslav/keel#38, #47, #51)

    Every fence covers every extension ESLint lints (`.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts` too).
    `sssb/no-raw-db-handle` covers every module under the app's `src/` (tests apart, except a route's or a screen's)
    and catches `getDb` named as a string (`Reflect.get(db, 'getDb')`). The vendor ban also holds in a type-position
    `import('…')`. Run `pnpm lint`. A module that truly needs the raw client is listed in `apps/<app>/lint-exceptions.mjs`
    with a reason, `{ 'sssb/no-raw-db-handle': [{ file: 'src/…', reason: '…' }] }`, never by editing the fences.

    #### Two ports grew (jpslav/keel#40, #52, #55)
    - `StoragePort` gains `copy(from, to, options?)` and `head(key)`; an app's own storage adapter or test double
      implements both. `NotFoundError` and the new `PreconditionFailedError` are in `@sssb/kit/ports/errors`.
    - `DbPort` gains an optional `now()`, the simulated world's clock, which audit rows take their time from. A wrapper
      around the framework's `DbPort` passes it through (a spread does).

    #### Four framework controls have new accessible names (safeinsights/sssb#18)

    The team switcher, the account menu, the Simulator pill and its Hide button are named from their visible text:
    "{team}, switch team", "{name}, account menu" (the user's name, or their email when it is blank), "Simulator, open the panel" (or "Simulator, 3 unread emails,
    open the panel") and "Hide the Simulator panel". An e2e spec that finds them by their old names needs the new ones.

    #### New, and nothing to change

    `runScheduledTick` (`@sssb/kit/server-lib/scheduled-tick`) and `withWebhookSecret`; `machineActor` and
    `abilityActorFromCredential` (`@sssb/kit/authz/authorize`) for routes called by a token or a machine;
    `recordAuditEvent`'s optional `detail`, which takes codes and counts only and throws, after the mutation has
    committed, on anything shaped like a secret or an email address; `isSimulatedDevServer` (`@sssb/kit/adapters/index`);
    `JobsApp`'s optional `ticker`; and `appDb` beside `db` in an `RlsProofSuite`'s context, which an app's
    `src/app-config/db/rls-proofs.ts` should switch roles with, so the contract suite's owner pass proves its proofs as
    a non-superuser.

    **Now deletable.** Path mappings and aliases for `keel` and `@app-config` in tsconfig, Vite and Vitest configs; a
    hand-paired `{ id, slug }` org literal; and a `getDb` exception written into a root `eslint.config.mjs`.

- daa8637: ### The seam is a workspace package, so `pnpm add` keeps it linked

    **Kind.** seam

    **Action.** required

    **What changed.** An app's seam declared as `"@sssb/app-config": "link:./src/app-config"` is unlinked from the app's
    `@sssb/kit` by the next partial install for the app, `pnpm add <pkg>`, `pnpm remove <pkg>` or `pnpm update <pkg>`,
    whether run from the root with `--filter` or in the app's directory: `sssb doctor` then fails ("runs on a seam not its
    own") and typecheck fails inside the kit, and `pnpm install` does not bring it back. The seam is now a workspace
    package with a name of its own, which the app takes under the name the framework imports, and pnpm keeps that linked.
    `sssb doctor` fails an app that still declares its seam as a `link:`, even while it is linked, and says what to
    change; it also fails an app whose declared seam is another app's, and one whose `workspace:` seam names no workspace
    package, or more than one (an adopter who skips step 1 sees this).
    The conformance suite's `seam-map` check holds the seam's `package.json` to the name the app declares it by. A
    workspace `pnpm create @sssb` writes has the new form, and the plugin's commands say `pnpm --filter <app> add <pkg>`
    again.

    **To adopt.** For each app (`apps/<app>`, whose `package.json` name is `<name>`):

    1. In `pnpm-workspace.yaml`, add the seams to `packages`: `- apps/*/src/app-config`, or each app's
       `apps/<app>/src/app-config`.
    2. In `apps/<app>/src/app-config/package.json`, change `"name": "@sssb/app-config"` to `"name": "<name>-app-config"`
       (any name no other package of the workspace has; leave `exports` and `type` as they are).
    3. In `apps/<app>/package.json`, change `"@sssb/app-config": "link:./src/app-config"` to
       `"@sssb/app-config": "workspace:<name>-app-config@*"`.
    4. Run `pnpm install` and commit `pnpm-lock.yaml`, then `pnpm sssb:doctor` (or
       `pnpm exec sssb doctor --app apps/<app>`). This also repairs a seam a
       `pnpm add` already unlinked; no clean install is needed.
    5. If your `knip.json` lists `src/app-config/**` among an app's entries, knip now counts those files as the seam's own
       workspace: move them to `"apps/<app>/src/app-config": { "entry": ["**/*.ts"] }`.

    **Now deletable.** Any rule or note telling authors to edit `package.json` by hand instead of running `pnpm add`, to
    restore `pnpm-lock.yaml` after one, or to delete every `node_modules` and the lockfile to relink the seam.

### Patch Changes

- 8e5fd17: ### A dashed slug names a database Aurora accepts

    **Kind.** none

    **Action.** none

    **What changed.** `SssbApp` names the app's database from its slug with each dash as an underscore (`acme-corp`
    becomes `acme_corp`): the cluster's default database, the server's `DATABASE_NAME` or `DATABASE_URL`, and the
    migrator's `DATABASE_NAME`, which the framework's migrate handler now prefers to the secret's `dbname` on `pg`. Aurora
    PostgreSQL's database names allow no dash, so an app with a dashed slug synthesized and then failed at deploy. A slug
    with no dash names the same database as before, so no existing deployment's database changes. A slug whose name the
    engine reserves (`user`, `select`) or that runs past 63 characters is refused at synth.
    `databaseNameFor(slug)`, exported from `@sssb/cdk`, gives the same name to infra that does not use the construct.

- 846d11d: ### Linear-time trims, and complete escaping

    **Kind.** none

    **Action.** none

    **What changed.** Trims that used regexes taking time quadratic in a long run of one character now use loops or an
    index, with the same results: the doc-path engine (`@sssb/tools/doc-paths`, `sssb check-doc-paths`) on trailing
    slashes, quotes and `,;)`; `sssb doctor` on trailing slashes in `pnpm-workspace.yaml` globs; `@sssb/create` on a git
    remote's trailing slashes; and `@sssb/eslint-plugin`'s package-edge rule on a specifier's `?query` or `#hash`.
    `contractDatabaseName` (`@sssb/kit/testing`) trims its underscores by a loop too. `sssb doctor` still fills only the
    first `*` of a tsconfig `paths` target, as TypeScript's resolver does, without `String#replace`. The app preset of
    `@sssb/eslint-plugin` also escapes a backslash when it turns a name into a glob; no app can reach that case today (an
    app directory whose name holds a backslash cannot load its `lint-exceptions.mjs`, the only place the name is used).

- 9b1dce7: ### The conformance and contract suites clean up their scratch directories under `isolate: false`

    **Kind.** none

    **Action.** none

    **What changed.** With Vitest's `isolate: false`, a later test file that ran `conformanceSuite` or `contractSuite` could
    leave behind the contract server's scratch directory, made in a `beforeAll`, so `sssb check-tmpdir-leak` failed the
    run. Each suite now registers its file's cleanup itself, after its own teardown, so its directories are removed in
    every file. A demo-presets replay that outlives its test no longer has its directory deleted under it. Nothing changes in the app: both suites are already called at a test file's top level.

- 362056f: ### The plugin enabled at the workflow's commit, and `sssb doctor` reporting both pins

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `@sssb/kit` names the commit it was released from in `dist/release.json`, and `sssb doctor` reports
    (never fails) when the commit your `.github/workflows/*.yml` pins SSSB's reusable workflow at, or the one your
    `.claude/settings.json` pins SSSB's plugin marketplace at, is not that commit, naming both, and when no plugin is
    enabled from that marketplace (naming the ones that are). A workspace
    `pnpm create @sssb` writes now has a `.claude/settings.json` that declares SSSB's marketplace (`sssb`) pinned to the
    workflow's commit and enables its plugin (`sssb@sssb`: the app-author commands as `/sssb:<command>`, and the
    `doc-steward` agent), and a `CLAUDE.md` that imports `.claude/sssb-guide.md`.

    **To adopt.** In an existing workspace, write `.claude/settings.json`:
    `{ "extraKnownMarketplaces": { "sssb": { "source": { "source": "github", "repo": "safeinsights/sssb", "ref": "<the
commit your workflow pins>" } } }, "enabledPlugins": { "sssb@sssb": true } }`. A commit `ref` needs Claude Code 2.1.324
    or later. Each person runs `claude plugin install sssb@sssb --scope project` once per clone, after trusting the folder.
    Keep a line holding `@.claude/sssb-guide.md` in your `CLAUDE.md`. On each upgrade, raise the marketplace's `ref` with
    the workflow's pin.

    **Now deletable.** Copies of SSSB's app-author commands and `doc-steward` agent kept in your own `.claude/commands/`
    and `.claude/agents/`.
