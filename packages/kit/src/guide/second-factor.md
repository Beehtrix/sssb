# SSSB app guide: Second factor

Read this before touching sign-in, the security page, the second-factor setting, or an action that must ask for a recent second factor. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- A person's second factor is `user.secondFactor` (`AuthUser`). Read it with `hasSecondFactor(user)` from
  `@sssb/kit/core/second-factor`, which reads an absent field as no factor and never counts backup codes alone. Setting
  one up, removing it and renewing backup codes go through a `SecondFactorClient` (`@sssb/kit/ports/second-factor`),
  which acts only on the signed-in person and asks for a fresh proof before a removal or a renewal, and before a
  set-up by a person who already holds a factor (a phone: a code texted to it, or a backup code). That set-up proof is
  asked in the page: someone holding a stolen session who calls the identity provider's own API is stopped only by the
  provider (cutover row `auth-second-factor`). The security page
  (`src/app/[locale]/(account)/security/page.tsx`) reads only the session and passes the person's `secondFactor` through
  to the screen, so by the page rules (the authorization topic) it needs no `authorize`.
- A deployment requires a second factor of sessions with `params.auth.secondFactor`: `'off'` (the default), `'all'`, or
  `{ some: { orgs?, roles?, people? } }` (`people: true` asks the app's own `secondFactorRequiredFor`, exported from the
  abilities seam). Under `some` a person any of whose teams matches any scope is covered in every team of theirs, and
  standing in the operator org always covers. A mistyped org slug matches nobody, so it covers nobody: check the slugs.
  Under a multi tenancy a slug is not tenant-qualified, so it covers the team of that name in every tenant; and `roles`
  matches the person's role in a team, never the restricted flag (`user.restricted`) alone.
  The auth port enforces it on the server, from the session itself: a covered session that has not passed one is nobody
  to the app. `auth.getCurrentUser()` answers null and `auth.requireUser()` throws `SecondFactorRequiredError`, which
  `src/app/api/respond.ts` answers 401 `{ error: 'second-factor-required' }` (checked before `AuthRequiredError`, which
  it extends), with which a client can send the person to the security page rather than to sign in. In real mode a
  browser's `fetch` from such a session has been seen to answer 401 `unauthorized` instead, while a navigation gets
  `second-factor-required`: read either 401 as a refusal. The generated app's glue calls its routes through
  `useKitFetch` (`@sssb/kit/components/kit-fetch`, UI topic), which sends the browser on a 401 `second-factor-required`
  to the security page, and on any other 401 to sign in, which routes a pending session on to the security page, each
  with `returnTo` the page the person was on. A call of your own that skips it fails until the next navigation.
- What such a session still reaches: sign-in, accept-invite, sign-out, the security page, the identity provider's own
  browser API and, in simulated mode, the Simulator's enrolment routes. The security page stays out of `(protected)`, reads `auth.pendingSecondFactor()` (which
  answers who the person is and what they have set up, nothing to authorize with), and sits under no layout that
  redirects: the conformance suite's `second-factor-page` check holds it there. Its `(account)` layout may frame it for
  a person who is signed in (`auth.getCurrentUser()` answers one) and leaves it bare for a pending session; once that
  session counts, the frame appears around a page that mounts again, so the page passes a signed-in person's
  same-origin `returnTo` to the screen as `continueTo`, which offers it as Continue. The sign-in page sends a person whose
  `auth.refusal()` says `second-factor-required` to it, with `returnTo`. Once they have an authenticator app there, a
  code from it (the step-up's check, `SecondFactorClient.verify()`) lets them continue in the same session where the
  identity provider then counts it (Clerk does, with no new sign-in: cutover row `auth-second-factor`), with signing in
  again as the fallback.
- Before an action that outlives the session or reaches what a stolen session should not (minting a personal token,
  approving a command-line sign-in (SSSB's `approveCliLoginPOST` does), granting someone a role, sending an invitation,
  creating a webhook endpoint), ask
  for a recent second factor on the route's own path, after `authorize(...)`, where the deployment requires one of the
  person: `if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })`, with
  `requireRecentSecondFactor` from `@sssb/kit/server-lib/second-factor`. It throws `SecondFactorStepUpError`
  (`@sssb/kit/ports/errors`) unless the session passed a second factor that recently. Called without the guard it is
  the stricter choice: it asks every person on that route for a recent factor, the setting off included, and sends one
  with no authenticator app to set one up first. Nothing holds your own routes to it: SSSB's own handlers step up only
  team management (the teams-and-audit topic), personal data (below), minting a personal token, approving a command-line
  sign-in or a device login (the callers-and-tokens topic) and registering a webhook endpoint (the vendors-and-environment
  topic). `src/app/api/respond.ts` already answers it, through the kit's
  `mapPortError`, with 403 `{ error: 'second-factor-step-up', maxAgeMinutes, enrol }` (`enrol` is true for
  a person with no authenticator app: nothing set up, or a phone alone, which a step-up cannot ask for): add no mapping
  of your own for it (an error of your own goes in `mapPortErrors`, before the kit's). Make the call from the browser through
  `useSecondFactorStepUp` (`@sssb/kit/components/auth/second-factor-step-up`), which asks for a code on SSSB's own dialog
  and makes the call once more. Its client is the security page's: `useRealSecondFactorClient()` from
  `@sssb/kit/adapters/real/security-form` in real mode, `simulatedSecondFactorClient()` in simulated mode. Where the
  real client must be loaded with `import()` (a component that also serves simulated mode), render
  `RealSecondFactorClientBridge` from the same module and keep the client it hands back, as `useStepUp`
  (`@sssb/kit/components/auth/step-up`) does: the generated app's glue calls it with `simulated` from the server and
  the locale, which picks the client and points a person with no authenticator app at `/<locale>/security`. SSSB's own personal-data helpers ask for one in the last ten minutes wherever the deployment requires a second
  factor of the caller: asking for a copy and downloading it, and asking for, approving and resuming an erasure. A
  download is a navigation, which shows no dialog: have its route answer a `?check` request with
  `stepUpForPersonalData(user)` alone and a 204, after the same lookup and `authorize` as the download
  (`@sssb/kit/server-lib/personal-data-routes`), and let the browser navigate only after that 204, made through the
  hook's `run`.
- A step-up proves only that the session passed a check recently, never that the factor is the person's own. That is
  the identity provider's to keep: Clerk asks a session for a check of its strongest factor, made within its
  reverification window (10 minutes by default), before it adds or removes a second factor, a passkey, an email address
  or an external account, or sets a password. Outside the window someone holding only a stolen session cannot add their
  own authenticator app; inside it they can change the account's factors and password, so keep the window at or below
  the smallest `maxAgeMinutes` your routes ask for. Clerk has it on for new applications, and an existing one
  activates it on the dashboard's Updates page: confirm it on each instance before you go live (cutover
  row `auth-second-factor`). The real auth adapter logs `SSSB auth: Clerk reverification is off` when the instance says
  so: alert on it.
- Credentials with no session, personal tokens and inbound mail, are not covered by the setting or by the step-up. A
  personal token records whether the session that minted it had passed a second factor of the person's own; one that had not is revoked
  on its next use once the setting requires a factor of its person (its list says `second-factor`), so turning the
  setting on reaches tokens minted before it. A token your own login issues carries the mark only if you pass
  `secondFactor` to `issuePersonalToken` (the callers-and-tokens topic).
- An account with no factor set up is protected only once its owner sets one up: whoever holds its password can sign
  in as pending and enrol first.
- A simulated world models an authenticator app (each code good once, one step ahead of the clock), backup codes, the
  lockout after five wrong codes, the session's record of when it last passed a second factor, and the identity
  provider's reverification window as SSSB models Clerk's: a person with no second factor whose session last proved
  their first factor (its sign-in, or a password since) more than 10 minutes ago proves their password before setting
  one up, and a removal or a renewal asks a code every time. Each simulated person has a password for that step alone
  (sign-in asks none); `SIMULATED_REVERIFICATION_MINUTES` on the dev server sets another window. It is a step to walk,
  not a protection: the demo fill holds the password, and a long window turns the step off. It does not model a phone and its
  texted codes, an emailed code for a new device, a passkey, Clerk's two-step `multi_factor` check, or Clerk's own
  lockout, and the levels it asks are SSSB's model, not measured: walk those live (cutover row `auth-second-factor`).
  Its secret fields carry the demo fill: a stand-in for the person's authenticator app or password manager ("In Ana's
  authenticator app"), which says it is the demo's, outside the app, and holds what the simulated person would type (the
  app's current code, a backup code they wrote down, the set-up's code, their password) behind Show, Copy and Fill. A real build renders and ships none of it.
  A secret field of your own renders the same slot beside its input,
  `<DemoFill secret={{ kind: 'authenticator-code' }} onFill={(value) => setCode(value)} />` from
  `@sssb/kit/components/demo-fill`, which renders nothing outside a simulated world; a secret of your own is a kind of
  your own (the simulator topic). A tour step that needs a code presses Fill (`demo-fill-<kind>`).
