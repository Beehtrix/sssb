# @sssb/create

## 0.39.0

### Minor Changes

- Seams in the static demo's world and the Simulator's actors for an app's demo of its own
- Read the running tour, hear its end, and a click in a show-only step's light is Next

### Patch Changes

- Guide: CI limits for tour specs, and a smoke test per locale
- The app guide and the commands say what an agent trial tripped on
- A generated app gives its operators a team of their own, and records a new item on the audit trail
- The generated app offers its teams outbound webhook endpoints
- Fixes to the static demo's tours, token revocation and the secret-scan report

The release notes: https://github.com/safeinsights/sssb/blob/v0.39.0/docs/releases/v0.39.0.md

## 0.38.0

### Patch Changes

- The generated secret scan fails a pull request when pushes to the default branch go unscanned
- The generated app declares its personal token cap

The release notes: https://github.com/safeinsights/sssb/blob/v0.38.0/docs/releases/v0.38.0.md

## 0.37.0

### Minor Changes

- The simulated world leaves out every optional port the app declares `none`, as its deployment does
- SMS is sent through a channel the app supplies, and offered only where the app lists it
- Three of the generated app's specs follow its declared storage

### Patch Changes

- The simulated world ages audit rows out by the period your server seam declares

The release notes: https://github.com/safeinsights/sssb/blob/v0.37.0/docs/releases/v0.37.0.md

## 0.36.0

### Patch Changes

- The generated `knip.json` no longer ignores `@sssb/app-config`

The release notes: https://github.com/safeinsights/sssb/blob/v0.36.0/docs/releases/v0.36.0.md

## 0.35.0

### Minor Changes

- `sssb package-server` and `sssb check-server` build and check the server's deployable zip
- `walkTour` and the tour bar's settled signal: tour specs read a step's misses once they are all in

### Patch Changes

- `config/params.ts` declares how long the audit trail is kept
- `config/params.ts` declares the server's time limit
- The generated `workspace-checks` job times out after 20 minutes

The release notes: https://github.com/safeinsights/sssb/blob/v0.35.0/docs/releases/v0.35.0.md

## 0.34.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.34.0/docs/releases/v0.34.0.md

## 0.33.0

### Minor Changes

- The secret scan reads the paths gitleaks' default rules skip
- The secret scan reads text stored as UTF-16, and a pull request from the default branch

### Patch Changes

- Hooks and job handlers reach the app's own ports through `context.app`
- `sssb check-gitleaks` proves a value that spans lines, and checks its own cases file
- The generated app's locale layout passes the request's CSP nonce on
- The generated secret scan survives a slow github.com
- The doc steward writes a decision or a build note where the repository keeps them
- The generated app's glue calls its routes through the kit's client fetch
- Theme functions on both hosts, and an overlays slot in the static demo

The release notes: https://github.com/safeinsights/sssb/blob/v0.33.0/docs/releases/v0.33.0.md

## 0.32.0

### Minor Changes

- The conformance suite fails an audit verb with no label in some locale
- The secret scan proves its allowlist: `sssb check-gitleaks`
- The app guide is a short core your agents always load, with topic files they read on demand
- A server-only seam module, and the people directory's rule on it
- A recurring app job is declared in `teamSchedules`, and runs for every team in a deployment

### Patch Changes

- An app chooses the languages it serves
- Fence messages and the generated app cite SSSB's guide, not documents a workspace does not have
- A gitleaks allowlist entry names the value and the rule, never a path, and `gitleaks:allow` skips nothing
- The starter's dashboard glue keeps a row added while the first page loads, once
- A job handler notifies through `ctx.notify`
- An API index of `@sssb/kit`, and a README in each package
- The session routes, the Simulator route and their client glue come from the kit
- An app with no notification kinds exports no notification copy
- The generated `CLAUDE.md` lists SSSB's commands, and three new ones cover the first day, upgrades and routes
- The secret scan reads files marked `-diff`, renamed files, and merge commits
- SSSB's packages cite nothing a workspace cannot open
- The Simulator has an LLM tab: which fixture answered each model call
- The generated app's own tests no longer fail on a slow or loaded machine
- The generated app shows its people the notifications SSSB sends them
- The generated app's tests name its seed people in one file
- The static demo re-themes when the signed-in person's tenant changes
- The guide states three rules an agent had to guess
- The generated app's specs press a user-menu item as one step that is tried again whole
- `pnpm verify` reports every check that failed, not only the first

The release notes: https://github.com/safeinsights/sssb/blob/v0.32.0/docs/releases/v0.32.0.md

## 0.31.0

### Minor Changes

- `SssbApp`'s database refuses connections without TLS
- A workspace's own packages keep an app's fences: `configs.package` and `sssb check-fences --packages`
- An inbound email address names its tenant, and mail is filed only in that tenant
- `@electric-sql/pglite` is a peer, 0.5 or 0.6
- A stack deploy no longer puts the server's placeholder back over its live code
- The layout and the static demo render SSSB's `ThemeProvider`

The release notes: https://github.com/safeinsights/sssb/blob/v0.31.0/docs/releases/v0.31.0.md

## 0.30.0

### Minor Changes

- `authorize` judges a signed-in person only in their session's active org
- The conformance suite checks each notification kind's label and copy in every locale

### Patch Changes

- A synth prints no bundle summary, and a generated workspace's jscpd names its clones without printing them

The release notes: https://github.com/safeinsights/sssb/blob/v0.30.0/docs/releases/v0.30.0.md

## 0.29.1

### Patch Changes

- A tour's light waits out a closing dialog, a Back replay runs at the page's pace, and every miss is named

The release notes: https://github.com/safeinsights/sssb/blob/v0.29.1/docs/releases/v0.29.1.md

## 0.29.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.29.0/docs/releases/v0.29.0.md

## 0.28.0

### Minor Changes

- The header's name can go home through the app's router, and a demo page can leave out the security screen's link
- One backdrop held between tour cards, coloured by their kind, and a switch scene that says who is next
- The tour bar alone moves a tour: no buttons in its cards
- Every tour card is a frame with a label in its top edge
- A tour's presses land early where the page stays put, and a Back replay sets typed fields at once

### Patch Changes

- A Back replay through a link ends on a server host, and the tour bar says while the tour is moving the page

The release notes: https://github.com/safeinsights/sssb/blob/v0.28.0/docs/releases/v0.28.0.md

## 0.27.0

### Minor Changes

- The starter frames the security page for a person who is signed in

### Patch Changes

- The starter's static demo leaves the tour engine out, and its budget is 1070000
- The starter's header name links home

The release notes: https://github.com/safeinsights/sssb/blob/v0.27.0/docs/releases/v0.27.0.md

## 0.26.2

### Patch Changes

- The starter's static-demo budget is 1150000
- A tour's Next keeps an open menu open, and a derail is said, focused and recovered from cleanly

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.2/docs/releases/v0.26.2.md

## 0.26.1

### Patch Changes

- `/sssb:new-notification-kind` names the label the preferences grid shows

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.1/docs/releases/v0.26.1.md

## 0.26.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.26.0/docs/releases/v0.26.0.md

## 0.25.0

### Minor Changes

- Tour actor card and pace: an actor held until its card is up, one piece of work, a done signal, and Slow, Normal or Fast
- Tours: an opening page, switch scenes, and starting a tour from the app

### Patch Changes

- The starter's static-demo budget is 1130000
- Tour Back replays across a Next that changed the world, and a static demo's reload ends a tour
- Tour fixes from a whole-branch review: takeovers, reloads, Back, the light, and keyboard and screen-reader reach

The release notes: https://github.com/safeinsights/sssb/blob/v0.25.0/docs/releases/v0.25.0.md

## 0.24.0

### Patch Changes

- The generated app's page frame, one component in both hosts
- The generated app's frame owns its nav landmark
- The generated app's nav links to its team page

The release notes: https://github.com/safeinsights/sssb/blob/v0.24.0/docs/releases/v0.24.0.md

## 0.23.0

No changes in this release.

The release notes: https://github.com/safeinsights/sssb/blob/v0.23.0/docs/releases/v0.23.0.md

## 0.22.1

### Patch Changes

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

### Patch Changes

- 3be51fb: ### The generated app declares no SMS and no webhook endpoints

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's `src/app-config/notifications.ts` exports
    `notificationChannels = ['in_app', 'email']`, and its `src/app-config/webhooks.ts` exports `webhookEndpoints = false`,
    so its static demo no longer offers SMS preferences or a webhook endpoints card, which its server never had, and its
    Simulator has no Messages tab: `tests/e2e/simulator.spec.ts` now expects none.

    **To adopt.** Add the two exports as the seam-change entry describes, unless the app sends SMS or offers endpoints.
    With `notificationChannels` set without SMS, a Simulator spec that expects the `simulator-tab-messages` tab expects
    none instead.

- 6b1f199: ### The static demo's catalog is a module with a test

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's static demo builds its catalog in `src/demo-static/messages.ts` with
    `composeMessages`, and `src/demo-static/messages.test.ts` proves that every message of the app's catalog, an override
    of a framework message included, is what the demo serves.

    **To adopt.** Move the `MESSAGES` constant out of `src/demo-static/main.tsx` into `src/demo-static/messages.ts`,
    written as `composeMessages({ framework: enFramework, app: enApp })` for each locale, import it in `main.tsx`, and copy
    the test from a newly generated app.

- b20aee3: ### The generated app has a team page, and accepts the invitations it sends

    **Kind.** scaffold

    **Action.** optional

    **What changed.**

    - The starter now has a team page at `/<locale>/org` (`src/app/[locale]/(protected)/org/`) and its routes under
      `src/app/api/org/`. Every member of a team sees its members and pending invitations. Its managers invite people,
      change roles, remove members, withdraw invitations and rename the team.
    - An invitation's link lands on the starter's accept page, `/<locale>/accept-invite`
      (`src/app/[locale]/accept-invite/page.tsx`), which renders SSSB's. Its simulated accept route is
      `src/app/api/auth/accept-invite/route.ts`.
    - The starter's header does not link the team page yet: open it by its URL, or link it from your navigation.

    **To adopt.**

    - Copy the starter's `src/app/[locale]/(protected)/org/` directory and its `src/app/api/org/` routes into your app.
    - Unless your app already accepts invitations, copy `src/app/[locale]/accept-invite/page.tsx` and
      `src/app/api/auth/accept-invite/route.ts` too.
    - Link the team page from your navigation.

    **Now deletable.**

    - A team page of your own that only lists members and invites.
    - A hand-written accept-invitation page that resolves the invitation and posts the name.

## 0.21.0

### Minor Changes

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

## 0.20.2

### Patch Changes

- 0e5f0d7: ### The generated app's personal-data routes re-export the kit's, and its `respond.ts` maps errors with the kit

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's five personal-data routes are one line each, and its `src/app/api/respond.ts`
    maps port errors with `mapPortError` and re-exports `readJsonObject` from `@sssb/kit/server-lib/route-respond`, which
    also ships `requireUuidParam` for a route with an `[id]` segment.

    **To adopt.** In `src/app/api/respond.ts`, keep your `withPortErrors` opening with the cross-site guard's two lines,
    map your own errors first, then call the kit's `mapPortError`. Delete your own `InvalidPayloadError` and `readJsonObject`
    when you do and import the kit's: a bad body that throws your class is not mapped by `mapPortError`, and becomes a 500.

    ```ts
    import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'
    import { mapPortError } from '@sssb/kit/server-lib/route-respond'
    export { readJsonObject, requireUuidParam } from '@sssb/kit/server-lib/route-respond'
    ```

    The generated app re-exports only `readJsonObject`: keep `requireUuidParam` in yours while routes of your own import it
    from `respond.ts`.

    **Now deletable.** In `respond.ts`, the port-error mapping lines `mapPortError` covers, and local copies of
    `readJsonObject`, `requireUuidParam` and `InvalidPayloadError`.

## 0.20.1

### Patch Changes

- 9330e5a: ### The starter's `jobs` parameter points at the guide's rule on long jobs

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The comment on `ports.jobs` in `config/params.ts` now says that under the in-process runner a job a
    schedule or a retry starts runs inside the scheduled tick, and points at the app guide's job rules.

    **To adopt.** Optionally copy the comment into your app's `config/params.ts`. Nothing else changes.

    **Now deletable.** Nothing.

## 0.20.0

No changes in this release.

## 0.19.0

### Minor Changes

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

No changes in this release.

## 0.17.0

No changes in this release.

## 0.16.0

### Patch Changes

- 6d28507: ### The dev sign-in asks for a second factor's code

    **Kind.** scaffold

    **Action.** optional

    **What changed.** A generated app's `src/app/api/auth/dev-signin/route.ts` passes an optional `{ code, kind }` through to `devSignIn` and answers anything but a completed sign-in with a non-2xx status: 401 `{ status: 'needs-second-factor', factors }`, 401 `{ status: 'refused', reason }` for a code that was not taken, 429 for too many wrong codes. `src/app/[locale]/signin/picker-glue.tsx` reads the challenge with `pickerChallenge` and wires `PeoplePicker`'s `onVerify` to the same route, so a person who has set up an authenticator signs in with a code from it or a backup code.

    **To adopt.** Before the people of your simulated world can set up a second factor, copy both files from SSSB's repository at your release, or make the same change in your own: in the route, read `code` (a string of at most 64 characters) and `kind` (`'authenticator'` or `'backup'`) from the body, pass `{ code, kind }` as `devSignIn`'s second argument, return `{ ok: true }` only for `status: 'complete'`, and return the result itself otherwise, with status 429 for `too-many-attempts` and 401 for the rest; in the glue, resolve `onPick` with `pickerChallenge(await response.json()) ?? false` when the response is not ok (`pickerChallenge` answers `null` for a body that is not a challenge, which `onPick` does not take), and pass an `onVerify` that posts `{ personId, code, kind }` and answers `true` on success, `'too-many-attempts'` on a 429 and `false` otherwise. Until you do, such a person's pick goes on to the page it was going to, still signed out: never signed in without a code.

## 0.15.0

### Patch Changes

- 0037343: ### The starter's profile page, and its personal-data routes

    **Kind.** scaffold

    **Action.** optional

    **What changed.** A generated app has a profile page (`/<locale>/profile`, linked from the user menu) with a "Your data"
    card, and the routes behind it under `src/app/api/personal-data/`: the person's own view, asking for a copy, downloading
    it, asking to be erased with their address typed in full, and cancelling an erasure they started. `respond.ts` answers a
    request found in another state than it needs (`PreconditionFailedError`) with 409, and gains `requireUuidParam`.

    **To adopt.** An app generated before this release copies `src/app/api/personal-data/`, the profile page under
    `src/app/[locale]/(protected)/profile/`, `src/components/profile-screen.tsx` and the two additions to
    `src/app/api/respond.ts` from SSSB's repository at your release, and links the page from its user menu (`onProfile`, or
    `profileHref` on `RealUserMenu`). The copy's ready email links to that page, and needs `PUBLIC_ORIGIN` set on the server to
    carry a link.

    **Now deletable.** A hand-written profile page that only offered erasure or a copy of a person's data.

- 6ae3252: ### The starter labels the sections of a person's copy

    **Kind.** scaffold

    **Action.** optional

    **What changed.** A generated app's catalogs have a `personalDataSections` namespace with the title and description of
    its Items section, which a person's copy of their data shows.

    **To adopt.** An app generated before this release adds the namespace for its own sections (the seam changeset says
    how).

- 4530aa2: ### The starter's personal-data inventory

    **Kind.** scaffold

    **Action.** optional

    **What changed.** A generated app now has `src/app-config/personal-data.ts`, the inventory the new required seam module
    asks for: a person may erase themselves after a 14-day hold (with no notices, as the app has no operator screen), and may ask for a copy of their
    data; Items' creator becomes an unlinked token. `sssb remove-items` empties its `tables` with the Items slice.

    **To adopt.** An app generated before this release writes the module itself (the seam changeset says how). To start
    from the starter's, copy `src/app-config/personal-data.ts` from SSSB's repository at your release and classify your
    own tables in it.

## 0.14.0

No changes in this release.

## 0.13.0

### Minor Changes

- c041b9a: ### The starter's cron route answers through `scheduledTickResponse`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's `src/app/api/webhooks/cron/route.ts` is
    `withWebhookSecret(() => scheduledTickResponse())`, which answers a tick whose database could not be reached, or which
    could not finish, with a 503 and `Retry-After` (the operator entry on the tick says when). Its `route.test.ts` checks
    `wakeMs` in the answer and a 503 for a database that cannot be reached.

    **To adopt.** Apply the route's one-line change and the test's new case by hand, as the operator entry's "To adopt"
    shows.

## 0.12.0

### Patch Changes

- c154c3b: ### `/sssb:new-actor` no longer lists the webhook-secret route among a builder actor's calls

    **Kind.** none

    **Action.** none

    **What changed.** The plugin's `/sssb:new-actor` command says a completion-webhook actor posts each pending build's own
    completion token, from `/api/simulator/actors/builds`, rather than the shared secret from
    `/api/simulator/webhook-secret`, which the job-completion webhook now refuses.

## 0.11.0

### Minor Changes

- da5aa54: ### The starter's routes refuse cross-site and non-JSON mutations

    **Kind.** scaffold

    **Action.** required

    **What changed.** The starter's `withPortErrors` (`src/app/api/respond.ts`) now
    takes the request and runs `refuseCrossSite` first, every route passes its request to it, and `refuseNonJson` is gone.
    A workspace generated before this release has the old `withPortErrors`, which the conformance suite's
    `authz-mutations` check now fails on every mutating route.

    **To adopt.** Apply the `@sssb/kit` entry's "To adopt" to `src/app/api/respond.ts` and to each route under `src/app`
    that calls `withPortErrors` (`auth/org`, `auth/signout`, `auth/dev-signin` and `items` in a generated app, and every
    route of your own). In `auth/signout/route.ts` and `auth/dev-signin/route.ts`, drop the `refuseNonJson` call: in the
    dev sign-in, `if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })` stays the first line and
    `return withPortErrors(request, async () => …)` follows it. SSSB's repository has both files at this release, under
    `apps/starter/src/app/api/`.

    **Now deletable.** `refuseNonJson` in `src/app/api/respond.ts`.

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

## 0.10.1

### Patch Changes

- cbd4f1d: ### A generated app's e2e budgets fit its production build on CI

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated app's e2e suite ran on CI against its production build with the budgets sized for
    `next dev`, where every route compiles on its first hit: 60 s a test, 15 s an assertion, and up to 45 s for a page to
    hydrate or reload. A hang waited out the whole of that before it failed. On a production build (`E2E_BUILD=1`, which
    SSSB's reusable workflow sets) a test now gets 15 s and an assertion 10 s, over four times what SSSB's own copy of this
    suite needed in five CI runs, and the Simulator spec's waits for hydration and for the reload after a reset take the
    assertion budget. Under `next dev`, locally, every budget is what it was.

    **To adopt.** In `apps/<app>/playwright.config.ts`, where the config already reads `E2E_BUILD`, change the `expect`
    line, and give the project its own test budget (leave the top-level `timeout: 60_000` as it is: `sssb remove-items`
    matches the lines around it):

    ```ts
    expect: { timeout: E2E_BUILD ? 10_000 : 15_000 },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] }, timeout: E2E_BUILD ? 15_000 : 60_000 }],
    ```

    Measure your own suite before you copy the numbers: a spec of yours that waits for real work (a job, an email) needs a
    budget of its own, at least three times what it takes on CI.

## 0.10.0

### Minor Changes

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

- 9694e30: ### The cron route's test checks the tick's answer by the fields it needs

    **Kind.** scaffold

    **Action.** required

    **What changed.** The scheduled tick's answer gains fields in this release (`deferred`, `stoppedBy`, a `retries` part, and
    `deferred` and `stoppedBy` under `deliveries`). A workspace generated before it has a test,
    `apps/<app>/src/app/api/webhooks/cron/route.test.ts`, that compares that answer whole with `toEqual`, so it fails once
    the packages are upgraded, and with it `pnpm test:unit`, `pnpm verify` and the workspace's `sssb / lint-typecheck-unit`
    check. The starter's test now compares it with `toMatchObject`, by the fields the test relies on, so a field a later
    release adds no longer fails it.

    **To adopt.** In that file, in the test named "with the shared secret it runs SSSB's tick and says what it did", change
    the one `toEqual` that checks the response body to `toMatchObject`:

    ```ts
    expect(await response.json()).toMatchObject({
        ok: true,
        spawned: expect.any(Number),
        failed: 0,
        deliveries: { delivered: expect.any(Number), failed: expect.any(Number), dead: expect.any(Number) },
    })
    ```

    Leave the other test's `toEqual({ error: 'unauthorized' })` as it is: that answer is meant to stay exactly that.

    **Now deletable.** A hand-edited expected object kept up to date with each release's tick fields.

### Patch Changes

- aa98b12: ### The header's sign-out ends the session in the browser too, in real mode

    **Kind.** scaffold

    **Action.** optional

    **What changed.** In real mode the user menu's sign-out revoked the session on Clerk's server only, so the browser kept
    its short-lived session token and the page reached next could still show the person signed in for up to a minute. The
    starter's protected layout and header glue now use the kit's new real-mode menu, `RealUserMenu` (its own entry, "A
    real-mode user menu that signs out in the browser", says what it does), in real mode, and keep the existing menu in
    simulated mode.

    **To adopt.** In `src/app/[locale]/(protected)/layout.tsx`, load the menu in real mode and hand it to the header glue:

    ```tsx
    let userMenu: ReactNode = null
    if (!isSimulated) {
        const { RealUserMenu } = await import('@sssb/kit/adapters/real/user-menu')
        userMenu = <RealUserMenu user={menuUser} signedOutHref={`/${locale}`} />
    }
    ```

    Pass `profileHref` too if your menu offers a profile page. In the header glue, take a `userMenu?: ReactNode` prop and
    render `{userMenu ?? <UserMenu ... />}`, keeping the existing menu for simulated mode.

- 895c5d3: ### The secret scan reads a pull request's own commits, not every branch

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The generated `checks.yml`'s `secret-scan` job passed gitleaks no range, so it read every branch on the
    remote: one branch's secret-like string failed the scan on every other open pull request. It now reads a pull request's
    own commits (a commit it added and deleted again included) and, on a push to `main`, `main`'s whole history. A new root
    file, `.github/scripts/secret-scan-range.sh`, picks the range from the event.

    **To adopt.** Copy `.github/scripts/secret-scan-range.sh` from SSSB's repository at this release into the same path in
    your workspace, then change the `gitleaks` step of your `checks.yml`'s `secret-scan` job to hand gitleaks the range:

    ```yaml
    - name: gitleaks (pinned binary; gitleaks-action requires a license key for organization repositories)
      env:
          EVENT_NAME: ${{ github.event_name }}
          BASE_SHA: ${{ github.event.pull_request.base.sha }}
          HEAD_SHA: ${{ github.event.pull_request.head.sha }}
      run: |
          # ... the download, the digest check and the unpack, as before ...
          range=$(bash .github/scripts/secret-scan-range.sh)
          ./gitleaks git --redact --config .gitleaks.toml --log-opts="${range:?}"
    ```

    Keep the `range=` line on its own: a failed script then stops the step, where inside the gitleaks command it would not
    and gitleaks would run with no range. The script refuses any event but `pull_request` and `push`; if your workflow runs on
    another, add its range to the script.

    **Now deletable.** An allowlist entry in `.gitleaks.toml` that exists only to silence a finding on another branch.

- 913c4ed: ### A generated app's e2e runs against a production build on CI

    **Kind.** scaffold

    **Action.** optional

    **What changed.** SSSB's reusable workflow sets `E2E_BUILD=1` on its e2e job, but the app the generator writes ignored
    it and ran its e2e against `next dev`, so CI never ran `next build` for it: a change that breaks the production build
    (a client-only hook in a server component, say) passed every check. The generated app now has `build:e2e` and
    `start:e2e` scripts, and its `playwright.config.ts` builds and serves the production build when `E2E_BUILD=1`, with a
    longer server start-up budget for the build. Locally, with the flag unset, the suite stays on `next dev`.

    **To adopt.** In an existing workspace, add two scripts to `apps/<app>/package.json`, under its `"scripts"`:

    ```json
    {
        "scripts": {
            "build:e2e": "NEXT_TELEMETRY_DISABLED=1 E2E_BUILD=1 APP_MODE=simulated next build",
            "start:e2e": "E2E_BUILD=1 APP_MODE=simulated sssb serve-standalone"
        }
    }
    ```

    and in `apps/<app>/playwright.config.ts`, branch the web server on the flag:

    ```ts
    const E2E_BUILD = process.env['E2E_BUILD'] === '1'
    // in webServer:
    command: E2E_BUILD ? 'pnpm run build:e2e && pnpm run start:e2e' : 'pnpm dev',
    timeout: E2E_BUILD ? 180_000 : 120_000,
    ```

- 148ce42: ### `withPortErrors` answers an LLM provider that is unavailable for now with a 503

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `src/app/api/respond.ts` maps `LlmUnavailableError` (a provider rate limit, an overloaded provider, or an LLM call past its deadline) to a 503 with `Retry-After`, instead of rethrowing it as a 500.

    **To adopt.** In your `withPortErrors`, before the final `throw error`, importing `LlmUnavailableError` from `@sssb/kit/ports/errors`:

    ```ts
    if (error instanceof LlmUnavailableError) {
        console.warn(`llm unavailable (${error.reason}): ${error.message}`)
        return Response.json(
            { error: 'llm-unavailable', reason: error.reason },
            { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
        )
    }
    ```

## 0.9.1

No changes in this release.

## 0.9.0

### Minor Changes

- f4d90ee: ### The starter's Simulator spec checks every tab its server serves

    **Kind.** scaffold

    **Action.** required

    **What changed.** The starter's `tests/e2e/simulator.spec.ts` now expects the Mail, Messages, Events, Jobs, Hooks,
    Errors and Snapshots tabs (and no Actors or Tours tab), and asks the Errors tab for the server's scrubbed event. Its
    route file's comment names every framework tab.

    **To adopt.** The tabs arrive with `@sssb/kit` on the route file and `SimulatorHost` you already mount, and with them
    your app's own `tests/e2e/simulator.spec.ts`, as the generator wrote it, fails on its line expecting no Hooks tab:
    `await expect(page.getByTestId('simulator-tab-hooks')).toHaveCount(0)`. Delete that line, or replace the spec's first
    test with the starter's at this release.

    **Now deletable.** A Simulator glue of the app's own, with its `api/simulator/<path>/route.ts` files, kept only to
    reach Events, Messages, inbound mail, Hooks or Errors on `pnpm dev`. For a glue that adds an app's own tab or the dev
    ticker control, see the entry for `SimulatorHost`'s `extraTabs` in this release.

### Patch Changes

- 27d0a99: ### Corrections from the release review

    **Kind.** none

    **Action.** none

    **What changed.** SSSB's plugin commands `/sssb:new-actor` and `/sssb:a11y-review` now describe the `pnpm dev`
    Simulator panel as this release builds it: `SimulatorHost` takes an app's own tabs (`extraTabs`), and a generated
    app's panel has every framework tab but Actors, and Tours until the app registers one. The starter's Simulator route
    comment names Tours. A comment in `@sssb/cdk`'s viewer-request function no longer says `clientAddress` reads
    `X-Forwarded-For`. Two client races in the Simulator host that this release added, never released, are fixed: a poll
    of the dev ticker no longer overwrites a start or stop, and the Snapshots tab's refreshes no longer land out of order.

- 07e44c6: ### The starter's Simulator spec resets the world through the panel

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `tests/e2e/simulator.spec.ts` gains a test that holds every job with the
    `jobs-held` flag from the Snapshots tab, sees the Jobs tab say so, then resets the world from the same tab and sees
    the flag back where the seed has it, from the server and on the tab. Its route file's comment names the Snapshots tab beside People, Mail and Jobs.

    **To adopt.** Nothing is needed for the tab itself: it arrives with `@sssb/kit` on the route file and `SimulatorHost`
    you already mount. To keep the gate, copy the new `the world knobs` block (its test and the `afterEach` that turns
    `jobs-held` off again) and its two helpers (`stampDocument`, `waitForReload`) from the starter's
    `tests/e2e/simulator.spec.ts` at this release. Reset, presets and tours now run on your `pnpm dev`, so a
    tour or preset written with `/sssb:new-tour` or `/sssb:new-preset` can be watched there as well as in the static demo.

    **Now deletable.** A Simulator glue component of the app's own, kept beside SSSB's host only to reach reset,
    snapshots, flags, agreements, presets or tours on `pnpm dev`, with the per-path `api/simulator/<path>/route.ts` files
    it called (`reset`, `snapshots`, `flags`, `agreements`, `presets`). The host serves the other framework tabs in this
    release too, and takes an app's own tabs (`extraTabs`): their entries say what else of such a glue goes.

## 0.8.0

### Minor Changes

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

- 8909e3c: ### `withPortErrors` answers a database that is unavailable for now with a 503

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `src/app/api/respond.ts` maps `DatabaseUnavailableError` to a 503 with `Retry-After`,
    instead of rethrowing it as a 500.

    **To adopt.** In your `withPortErrors`, before the final `throw error`, importing `DatabaseUnavailableError` from
    `@sssb/kit/ports/errors`:

    ```ts
    if (error instanceof DatabaseUnavailableError) {
        console.warn(`database unavailable (${error.reason}): ${error.message}`)
        return Response.json(
            { error: 'database-unavailable', reason: error.reason },
            { status: 503, headers: { 'retry-after': String(error.retryAfterSeconds) } },
        )
    }
    ```

## 0.6.1

### Patch Changes

- 7990d2d: ### The starter's sign-in page tells a refused person why, and its sign-out takes JSON only

    **Kind.** scaffold

    **Action.** optional

    **What changed.**

    - `src/app/[locale]/signin/page.tsx` asks the auth port whether the signed-in person is refused. If they are, it shows
      the refused-account screen instead of the sign-in form: `RealAccountRefused` in real mode, and a new
      `refused-glue.tsx` in simulated mode.
    - `src/app/api/auth/signout/route.ts` now refuses a request that is not JSON (`refuseNonJson`, 415). A page on a sibling
      subdomain, which the browser sends the session cookie with, could otherwise sign a person out with no click. The
      header's sign-out and the new glue send `content-type: application/json`.
    - `page.test.tsx` and `route.test.ts` pin both.

    **To adopt.** Copy the sign-in page's refusal branch if you run a single tenancy. Copy the sign-out route's
    `refuseNonJson` check, and the JSON header on every caller of that route, whatever your settings.

## 0.6.0

### Minor Changes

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

### Patch Changes

- e93d7ed: ### Shipped comments describe no particular adopter

    **Kind.** none

    **Action.** none

    **What changed.** Two comments in shipped source, one in the CDK construct and one in the generator's template, now speak of adopters in general. No behaviour changes.

- dd8e783: ### The starter declares its auth settings, and authorizes its reads

    **Kind.** scaffold

    **Action.** optional

    **What changed.**

    - The starter's `config/params.ts` has an `auth` entry, `tenancy: 'multi'` and `orgSource: 'provider'`. Its comment
      says what `'single'` and `'fixed'` do, and what a shared identity provider means for them.
    - Its items GET (`src/app/api/items/route.ts`) now authorizes the read, with `authorize(…, 'read', …)` on the `Item`
      subject, as its writes always did. So a person placed in the org without standing (the role `none`) reads nothing
      there. `src/app/api/items/route.test.ts` pins it: a restricted member reads, and `none` is refused.

    **To adopt.** Add the same `auth` entry to your own `config/params.ts` if you want the choices written down; leaving it
    out keeps the defaults. Add the same `authorize(…, 'read', …)` call to each of your own org-scoped reads. That matters
    before you turn a fixed org source on: the entry "A `none` role, and reads that authorize" says why.

## 0.5.0

### Patch Changes

- 9d56c29: ### The plugin's commands describe the Simulator a generated app has

    **Kind.** none

    **Action.** none

    **What changed.** The plugin's commands no longer say a generated app has no Simulator on `pnpm dev`. Since 0.3.0 it
    has SSSB's host there, with the People, Mail and Jobs tabs; it has no Hooks, Snapshots or Tours tab and takes no
    app-registered tab (Actors), which remain the static demo's or a reference-style glue of your own. Raise the plugin
    pin with the release.

- 9d56c29: ### Starter and generated-workflow fixes to apply by hand

    **Kind.** scaffold

    **Action.** optional

    **What changed.** A workspace generated from this release has these; an existing one applies them by hand, reading
    each file in SSSB's repository at this release (`apps/starter`).

    - `src/app/[locale]/signin/page.tsx` and `signin/picker-glue.tsx` take their `returnTo` through `sameOriginPath`
      (the entry "`sameOriginPath` is published"): the old check was an open redirect. The picker glue's `onPick` also
      returns its fetch and resolves `false` on a refusal, which needs this release's `PeoplePicker`.
    - `src/proxy.ts`: the matcher's excluded prefixes end at a slash (`api(?:/|$)`, `_next/`, `_vercel/`) and the API
      branch matches `/api` or `/api/...`, so a page named like `/apiary` reaches the proxy and the auth provider's
      middleware.
    - `src/app/api/respond.ts` gains `readJsonObject` and `refuseNonJson`. `POST /api/items` and `POST /api/auth/org`
      answer 400, not 500, on a body that is not a JSON object or a field of the wrong type, and `POST /api/auth/org`
      answers 401 to a signed-out caller before it reads the body. `POST /api/auth/dev-signin` (simulated mode only)
      answers 415 to a request that is not `application/json`, so another site's page cannot sign a developer in, and
      400 to a body that is not a JSON object or whose `personId` is not a non-empty string.
    - The Items card keeps the typed title and shows `items.addError` (new, in both catalogs) when a create fails. It
      takes three files: `src/components/items-card.tsx`, the message key, and
      `src/app/[locale]/(protected)/dashboard/dashboard-glue.tsx`, whose `onAdd` must reject on a response that is not
      ok; without that the card still clears the draft.
    - `playwright.demo.config.ts` forbids `test.only` on CI.
    - The generated `.github/workflows/checks.yml`: its secret-scan job checks the gitleaks download's sha256 before
      running it, and its own checkouts set `persist-credentials: false`. SSSB's reusable workflow (`app-checks.yml`)
      does the same on every job, which reaches a workspace when it raises its workflow pin; its jobs take no steps of
      yours, so nothing of yours loses the token.

    **To adopt.** Copy the changed lines from the named files. For the secret scan, copy the download, `sha256sum -c -`
    and `tar -xzf` lines from SSSB's `.github/workflows/checks.yml`. `sssb remove-items` still takes the Items slice out
    of an app generated from this release.

## 0.4.0

### Patch Changes

- 3867cc8: ### The starter declares that it stores no files

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `config/params.ts` `ports` entry has `storage: 'none'`, since the starter stores no
    files. A workspace generated from now on deploys with no storage bucket and needs no `STORAGE_BUCKET`.

    **To adopt.** Add `storage` to the `ports` in your own `config/params.ts`: `'s3'` if your app stores files, else
    `'none'` (the entry "An app that stores no files needs no S3 bucket" says what each does to a deployed stack).

- 99fb466: ### The starter's layout mounts the auth provider in real mode

    **Kind.** none

    **Action.** none

    **What changed.** The starter's `src/app/[locale]/layout.tsx` rendered SSSB's real sign-in form without the provider
    its hooks need, so real-mode sign-in in a generated app failed to render. It now mounts `RealAuthProviders` in real
    mode, loaded with `import()` so that simulated mode and `pnpm dev` load none of it.

    **To adopt.** The entry "The conformance suite checks that real-mode sign-in has its provider" gives the change to
    make in your own layout, and its check tells you whether you need it.

## 0.3.0

### Minor Changes

- 474eec5: ### A generated app's proxy runs through `withAuthProxy`

    **Kind.** scaffold

    **Action.** required

    **What changed.** The starter's `src/proxy.ts` wraps its locale routing in `withAuthProxy` from
    `@sssb/kit/adapters/proxy`, and its matcher now also sends it every `/api` route (passed through untouched), so real
    mode's sign-in works in a generated app. A new `src/proxy.test.ts` checks which paths reach the proxy and what it does
    with a page and an API route.

    **To adopt.** Make your `src/proxy.ts` the one the kit changeset "Real-mode sign-in: `withAuthProxy` runs Clerk's
    middleware around your proxy" shows, and copy the starter's `src/proxy.test.ts` if you want the gate.

### Patch Changes

- b28bc3b: ### SSSB's adoption guide is short, with a reference beside it

    **Kind.** none

    **Action.** none

    **What changed.** SSSB's `docs/adopting.md` is now a short guide in the order you act: generate, first boot, take out
    the starter's content, a first entity, deploy and cut over, upgrade by release. Everything else it held is in
    `docs/adopting-reference.md`. `sssb remove-items`, when it refuses, now points at the reference's "To remove the Items
    slice" for the steps by hand. A new workspace's `README.md` links both, the guide's "Upgrading by release" for
    the steps and the reference's "Upgrading, step by step" for why each is there.

- 667eae6: ### The generated workspace installs without the eslint 10 peer warning

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The first `pnpm install` of a generated workspace printed "Issues with peer dependencies found", because `eslint-plugin-react` and `eslint-plugin-jsx-a11y`, which `@sssb/eslint-plugin`'s preset loads, declare eslint 9 as their highest peer while the preset and the workspace run eslint 10. No release of either lists eslint 10 yet. The generated `pnpm-workspace.yaml` now carries a `peerDependencyRules.allowedVersions` entry for exactly those two plugins, with a comment that says why and when to delete it.

    **To adopt.** Nothing breaks if you do nothing; the warning is the only symptom. To silence it in an existing workspace, add this to `pnpm-workspace.yaml`, then delete it once `pnpm peers check` shows both plugins declare eslint 10:

    ```yaml
    peerDependencyRules:
        allowedVersions:
            'eslint-plugin-react>eslint': '10'
            'eslint-plugin-jsx-a11y>eslint': '10'
    ```

    **Now deletable.** Nothing.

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

- b6a652f: ### The root's Vitest configs read `sssb.apps`, and `sssb doctor` reports a knip config gap

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `@sssb/tools/vitest` exports `workspaceAppProjects({ root, options? })`: an `appTestProject` for each
    app the root package.json's `sssb.apps` names (else every `apps/<name>`), in that order, with `options(appDir)` passed
    to each. The two Vitest configs `@sssb/create` writes call it instead of keeping an `APPS` list, so `sssb.apps` is the
    one list of a workspace's apps. `sssb doctor` reports (never fails) an app, or an app's seam package, that the root's
    knip config (`knip.json`, `knip.jsonc`, `.knip.json` or `.knip.jsonc`) gives no workspace of its own, and a root
    `@sssb/create` that knip would call unused.

    **To adopt.** Optional: a workspace that keeps its `APPS` lists keeps working, and `sssb doctor` still fails a config
    that stops running an app's conformance suite. To read `sssb.apps` instead, in `vitest.config.ts`:

    ```ts
    import { workspaceAppProjects } from '@sssb/tools/vitest'

    // in place of: projects: await Promise.all(APPS.map((app) => appTestProject({ appDir: at(`./apps/${app}`) })))
    projects: await workspaceAppProjects({ root: at('.') }),
    ```

    and in `vitest.contract.config.ts`, the same projects narrowed to the contract tests:

    ```ts
    projects: (await workspaceAppProjects({ root: at('.') })).map((project) => ({
        ...project,
        test: { ...project.test, environment: 'node', include: ['tests/contract/**/*.test.ts'] },
    })),
    ```

    then delete the `APPS` constant from both. Options an app's project took (`env`, `alias`, `testTimeout`) go in
    `options: (appDir) => ({ … })`.

    **Now deletable.** An `APPS` list in a root Vitest config that repeats the apps `sssb.apps` already names.

- b6a652f: ### `sssb add-app <slug>` writes a second app into your workspace

    **Kind.** none

    **Action.** none

    **What changed.** `pnpm exec sssb add-app <slug>` writes a new app under `apps/<slug>/` from SSSB's starter, renamed as
    `pnpm create @sssb` renames your first app (its slug, session cookie, package names, seam package and display name,
    `--name "<Name>"`), taking each `@sssb` package as your first app takes it, on a port slot of its own (named for the
    slug, its default the first free one from 3700 up; `--slot <name>` and `--port <port>` choose them), with scripts and a
    Playwright config that read that slot, and names it in the root's `sssb.apps`. It prints what is left to you: the
    root's `dev`, `tick` and `start` scripts and the CI workflow's `synth`, which name one app on purpose. The starter comes
    from the `@sssb/create` installed at the workspace root, which exports the code as `@sssb/create/add-app`; no SSSB
    package depends on another, so the command says how to install it when it is missing.

    **To adopt.** Nothing to do. For a second app: `pnpm add -D -w @sssb/create@<your @sssb version>`, then
    `pnpm exec sssb add-app <slug>`, `pnpm install` and `pnpm exec sssb doctor`, which names anything the workspace still
    needs (a Vitest config that keeps its own list of apps, the new app's `knip.json` entries, a root `@sssb/create` knip
    would call unused: remove it once your apps are written). `pnpm jscpd` fails while the new app is still the starter;
    make the apps your own, or ignore `apps/<slug>/src/**` in `.jscpd.json` until you have.

- 9940da2: ### `sssb remove-items` takes the starter's Items slice out in one step

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The first thing every adopter does is take out the starter's example Items slice by hand, over about fifteen files. `pnpm exec sssb remove-items` does it: the card, the route, the query, the ability, the `items` catalog namespace, the dashboard's glue and the static demo's card, the specs that name it, and the paging proofs; the Simulator's e2e spec stays, so the app still has one for `sssb check-e2e`. The migrations are the one thing it will not guess at. A database records each migration it runs, and the migrator refuses to start when a recorded one is gone from the code, so without `--drop-migrations` the command leaves `1001_items`, `1002_items_keyset_index`, `ItemsTable` and the `items` RLS proofs registered; with it, they go too, and the app is left with `AppSubjectType = never`, an empty `appMigrations`, an empty proofs body and `AppTables = Record<never, never>`. `--dry-run` lists what it would do. It computes every edit first and refuses, naming each file and changing nothing, when one is not what the starter wrote. The starter's proxy test now uses `/projects` for its sample paths, so nothing is left to name Items. The generated README now points at it, and `@sssb/tools` ships the two diffs it applies (`src/remove-items/*.patch`).

    **To adopt.** Nothing, if your app already removed Items. In a workspace you have just generated, run `pnpm exec sssb remove-items --dry-run --drop-migrations`, then without `--dry-run`, delete `apps/<app>/.data`, and number your first table `1001_<name>`. Where a database has already run the migrations, run it without `--drop-migrations`. An app that edited the Items files or has its own migrations after `1002` is refused by design: finish by hand from SSSB's `docs/adopting-reference.md`, "To remove the Items slice".

    **Now deletable.** A hand sweep over the Items slice's files.

- fca2628: ### The starter declares the optional ports it uses

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `config/params.ts` has a `ports` entry: `llm: 'none'`, `email: 'mailgun'`,
    `inboundEmail: 'none'` and `jobs: 'in-process'`, since the starter makes no model call, has no inbound email route and
    no jobs webhook route. A workspace generated from now on deploys without an Anthropic key, an inbound signing key or a
    CodeBuild project.

    **To adopt.** Copy the `ports` entry into your own `config/params.ts`, beside `database`, and set each port to what
    your app uses (the entry "Real mode requires only the optional ports your app uses" lists the values).

- 667eae6: ### The starter's items list pages, as the app guide requires

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `GET /api/items` returned every row, which broke the guide's rule that a list that can grow pages through `@sssb/kit/db/keyset` and made the example an adopter copies the wrong one. It now answers one page: it parses `?cursor=` with `parseDbKeysetCursor` and answers 400 `{ "error": "invalid-cursor" }` when it is `invalid`, clamps `?limit=` on the server, and orders by the primitive's fixed `created_at`, `id`, newest first. The response gains `nextCursor`. The query moves to `src/domain/db/items.ts` (`listItems`), migration `1002_items_keyset_index` adds the index the walk needs, the items card shows "Show older items" while a next page exists, and `src/app-config/db/rls-proofs.ts` proves a cursor from another team or tenant cannot widen a page.

    **To adopt.** Nothing breaks if you do nothing; a route that never reads a cursor still works. To page a list of your own, copy the pattern: the route in `src/app/api/items/route.ts`, the query in `src/domain/db/items.ts`, the index migration (a separate migration for a table that already exists, or the index in the create migration for a new one), and the proofs at the end of `src/app-config/db/rls-proofs.ts`. The card and the dashboard glue show the "load more" side.

    **Now deletable.** A hand-rolled `LIMIT`/`OFFSET` or an unbounded `.execute()` behind a list route.

- c650c05: ### A generated app has the Simulator on its own `pnpm dev`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter mounts SSSB's Simulator server host with `src/app/api/simulator/[...path]/route.ts` and renders the panel from `src/app/[locale]/layout.tsx` in simulated mode, so a generated app's `pnpm dev` (and its simulated builds) has the People, Mail and Jobs tabs, the world clock included. Until now the panel was only in its static demo. A new e2e spec, `tests/e2e/simulator.spec.ts`, signs in through the panel and opens its tabs.

    **To adopt.** Copy the route file and the `SimulatorChrome` component and its use from the starter's `src/app/[locale]/layout.tsx` (the kit changeset "The Simulator's People, Mail and Jobs tabs on an app's own `pnpm dev`" shows both), and the spec if you want the gate.

## 0.2.0

### Minor Changes

- ddadf65: ### `@sssb/tools` is a peer of `@sssb/cdk`, so tarballs install with no `overrides`

    **Kind.** scaffold

    **Action.** required

    **What changed.** `@sssb/cdk` takes `@sssb/tools` as a peer at its own version instead of depending on it, so no SSSB
    package depends on another. A release candidate's tarballs now install by URL as the notes say with pnpm 11's default
    `blockExoticSubdeps` on and no `overrides`: before, the notes' `overrides` made pnpm refuse `@sssb/tools` as an exotic
    subdependency (`ERR_PNPM_EXOTIC_SUBDEP`), and without them pnpm looked for it on npm. The release notes' install
    lines and `pnpm create @sssb --sssb <dir>` no longer write `overrides`, and the starter's `infra/package.json` declares
    `@sssb/tools` beside `@sssb/cdk`. `SssbApp` refuses to synth beside an `@sssb/tools` that is not its own version
    (pnpm only warns about a peer at another version).

    **To adopt.** In every package that depends on `@sssb/cdk` (each app's `infra/package.json`), add `@sssb/tools` at the
    same release (the same tarball URL, or `file:` path, as your other packages use for it). Then delete the `@sssb/*`
    entries from `overrides` in `pnpm-workspace.yaml` (the whole block if nothing else is in it) and any
    `blockExoticSubdeps: false` you set for SSSB's tarballs, run `pnpm install`, and commit the lockfile.

    **Now deletable.** A `blockExoticSubdeps: false` setting kept only for SSSB's tarballs, and `overrides` that map
    `@sssb/*` packages to their tarballs.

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

- 7a1c762: ### `sssb doctor` works from a workspace's root, with no `--app`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `sssb doctor` with no `--app` failed at the root of a generated workspace ("does not resolve
    @sssb/kit"), because that root takes no framework, though the generated files, the README among them, tell
    people to run `pnpm exec sssb doctor`. Doctor checks the whole workspace from any of its apps, so with no `--app` it now
    starts from the working directory when that resolves `@sssb/kit` (an app, as before), and at a workspace root that does
    not, from the workspace's first app (`sssb.apps`, else `apps/*`), saying so in its first line. An explicit `--app` is
    never replaced. The generated root script is now `sssb:doctor`: `sssb doctor`.

    **To adopt.** Nothing is required: the `--app apps/<name>` form still works. In a workspace generated before this,
    `"sssb:doctor": "sssb doctor --app apps/<name>"` in the root `package.json` may become `"sssb:doctor": "sssb doctor"`, so
    the script, `pnpm exec sssb doctor` and the documentation agree.

    **Now deletable.** An `--app` argument you added to `sssb doctor` only to get it to run from the root.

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

- 79b0e06: ### `@sssb/create`: a new app workspace in one command

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `pnpm create @sssb <dir>` (`npm create @sssb <dir> -- …`) writes a new SSSB app workspace: the
    starter under `apps/<slug>/`, its `infra/` included, renamed to the app's slug and display name; the workspace's
    config on SSSB's presets (Vitest, the tsconfig base, the ESLint plugin) with its own knip, jscpd, gitleaks, Prettier,
    commitlint and husky setup; the seam a workspace package (`<slug>-app-config`) the app takes as `@sssb/app-config`, with an
    `exports` map covering every seam module the framework imports; `allowBuilds`, `dedupePeerDependents: false` and `sssb.apps`; the owner files from `--repo` and
    `--owner`; `docs/cutover-checklist.md` with the framework's rows; `.claude/sssb-guide.md`, the app guide as `sssb guide` writes
    it; and `.github/workflows/checks.yml`, which calls SSSB's reusable workflow pinned to a commit. Its `pnpm verify` runs
    what that CI runs, but the secret scan. `--sssb <dir>` depends on packed tarballs instead of published versions.
    The starter's comments and one static-demo test title no longer name SSSB's showcase, "the starter", paths into
    SSSB's `spikes/`, build notes or decision log, or the framework's paths in SSSB's repository unqualified, so they read
    true in the generated workspace. They still cite SSSB's ADRs by number.

    **To adopt.** Nothing for an existing workspace; the starter's reworded comments are yours to take or leave. A new
    one starts with `pnpm create @sssb <dir> --repo <owner/name> --owner <@handle>`, then `git init`, `pnpm install` and
    `pnpm verify`, and requires the check `sssb / all-checks` on its default branch.

- 80e311a: ### The starter typechecks its `infra/`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `infra/` has a `tsconfig.json` of its own (it extends the app's, takes Node's types
    and includes `infra/**/*.ts`), and the app's `typecheck` script runs it after the app's own program:
    `next typegen && tsc --noEmit && tsc --noEmit -p infra`. The deployment's code was checked only by `synth` before; it
    stays out of the app's program, so `next build` does not typecheck the CDK's declarations.

    **To adopt.** Copy the starter's `infra/tsconfig.json` into each `apps/<app>/infra/`, and append
    `&& tsc --noEmit -p infra` to each app's `typecheck` script. A workspace whose root `typecheck` fans out over
    `apps/*` reaches it with no other change.

## 0.2.0-rc.2

### Minor Changes

- ddadf65: ### `@sssb/tools` is a peer of `@sssb/cdk`, so tarballs install with no `overrides`

    **Kind.** scaffold

    **Action.** required

    **What changed.** `@sssb/cdk` takes `@sssb/tools` as a peer at its own version instead of depending on it, so no SSSB
    package depends on another. A release candidate's tarballs now install by URL as the notes say with pnpm 11's default
    `blockExoticSubdeps` on and no `overrides`: before, the notes' `overrides` made pnpm refuse `@sssb/tools` as an exotic
    subdependency (`ERR_PNPM_EXOTIC_SUBDEP`), and without them pnpm looked for it on npm. The release notes' install
    lines and `pnpm create @sssb --sssb <dir>` no longer write `overrides`, and the starter's `infra/package.json` declares
    `@sssb/tools` beside `@sssb/cdk`. `SssbApp` refuses to synth beside an `@sssb/tools` that is not its own version
    (pnpm only warns about a peer at another version).

    **To adopt.** In every package that depends on `@sssb/cdk` (each app's `infra/package.json`), add `@sssb/tools` at the
    same release (the same tarball URL, or `file:` path, as your other packages use for it). Then delete the `@sssb/*`
    entries from `overrides` in `pnpm-workspace.yaml` (the whole block if nothing else is in it) and any
    `blockExoticSubdeps: false` you set for SSSB's tarballs, run `pnpm install`, and commit the lockfile.

    **Now deletable.** A `blockExoticSubdeps: false` setting kept only for SSSB's tarballs, and `overrides` that map
    `@sssb/*` packages to their tarballs.

## 0.2.0-rc.1

### Patch Changes

- 7a1c762: ### `sssb doctor` works from a workspace's root, with no `--app`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `sssb doctor` with no `--app` failed at the root of a generated workspace ("does not resolve
    @sssb/kit"), because that root takes no framework, though the generated files, the README among them, tell
    people to run `pnpm exec sssb doctor`. Doctor checks the whole workspace from any of its apps, so with no `--app` it now
    starts from the working directory when that resolves `@sssb/kit` (an app, as before), and at a workspace root that does
    not, from the workspace's first app (`sssb.apps`, else `apps/*`), saying so in its first line. An explicit `--app` is
    never replaced. The generated root script is now `sssb:doctor`: `sssb doctor`.

    **To adopt.** Nothing is required: the `--app apps/<name>` form still works. In a workspace generated before this,
    `"sssb:doctor": "sssb doctor --app apps/<name>"` in the root `package.json` may become `"sssb:doctor": "sssb doctor"`, so
    the script, `pnpm exec sssb doctor` and the documentation agree.

    **Now deletable.** An `--app` argument you added to `sssb doctor` only to get it to run from the root.

## 0.2.0-rc.0

### Minor Changes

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

- 79b0e06: ### `@sssb/create`: a new app workspace in one command

    **Kind.** scaffold

    **Action.** optional

    **What changed.** `pnpm create @sssb <dir>` (`npm create @sssb <dir> -- …`) writes a new SSSB app workspace: the
    starter under `apps/<slug>/`, its `infra/` included, renamed to the app's slug and display name; the workspace's
    config on SSSB's presets (Vitest, the tsconfig base, the ESLint plugin) with its own knip, jscpd, gitleaks, Prettier,
    commitlint and husky setup; the seam a workspace package (`<slug>-app-config`) the app takes as `@sssb/app-config`, with an
    `exports` map covering every seam module the framework imports; `allowBuilds`, `dedupePeerDependents: false` and `sssb.apps`; the owner files from `--repo` and
    `--owner`; `docs/cutover-checklist.md` with the framework's rows; `.claude/sssb-guide.md`, the app guide as `sssb guide` writes
    it; and `.github/workflows/checks.yml`, which calls SSSB's reusable workflow pinned to a commit. Its `pnpm verify` runs
    what that CI runs, but the secret scan. `--sssb <dir>` depends on packed tarballs instead of published versions.
    The starter's comments and one static-demo test title no longer name SSSB's showcase, "the starter", paths into
    SSSB's `spikes/`, build notes or decision log, or the framework's paths in SSSB's repository unqualified, so they read
    true in the generated workspace. They still cite SSSB's ADRs by number.

    **To adopt.** Nothing for an existing workspace; the starter's reworded comments are yours to take or leave. A new
    one starts with `pnpm create @sssb <dir> --repo <owner/name> --owner <@handle>`, then `git init`, `pnpm install` and
    `pnpm verify`, and requires the check `sssb / all-checks` on its default branch.

- 80e311a: ### The starter typechecks its `infra/`

    **Kind.** scaffold

    **Action.** optional

    **What changed.** The starter's `infra/` has a `tsconfig.json` of its own (it extends the app's, takes Node's types
    and includes `infra/**/*.ts`), and the app's `typecheck` script runs it after the app's own program:
    `next typegen && tsc --noEmit && tsc --noEmit -p infra`. The deployment's code was checked only by `synth` before; it
    stays out of the app's program, so `next build` does not typecheck the CDK's declarations.

    **To adopt.** Copy the starter's `infra/tsconfig.json` into each `apps/<app>/infra/`, and append
    `&& tsc --noEmit -p infra` to each app's `typecheck` script. A workspace whose root `typecheck` fans out over
    `apps/*` reaches it with no other change.
