# SSSB app guide: UI

Read this before writing a screen, a page, copy, the theme, the page frame, times, or legal text. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- No hard-coded UI strings: all copy goes through next-intl, accessible names, placeholders, titles and alt text
  included (`sssb/no-jsx-literals`, `sssb/no-literal-a11y-copy`). The app's namespaces live in `messages/<locale>.json`, one
  per locale it serves (below); the framework ships its own catalog, and the two are composed wherever messages load, with
  `composeMessages` from `@sssb/kit/i18n/messages` (the static demo's `src/demo-static/messages.ts`, through
  `staticDemoMessages` from `@sssb/kit/demo-static/entry`): the app's over the
  framework's. The composed catalogs stay key- and placeholder-identical.
- The languages the app serves are the identity seam's `locales` and `defaultLocale` (`src/app-config/identity.ts`),
  chosen from those SSSB ships copy in (`SUPPORTED_LOCALES`, `@sssb/kit/core/locale`): `LOCALES`, `DEFAULT_LOCALE` and
  `isLocale` from the same module follow them, in routing, the auth adapters and the Simulator (pass `LOCALES` to
  `ProfileScreen`'s `locales`). Write the locales as strings in the seam, importing only the type `Locale` from
  `@sssb/kit/core/locale`: that module reads the seam as it loads, so a value imported from it there is not yet
  defined. Without the exports the app serves every supported locale, defaulting to the first. A set that is empty,
  names a locale twice or one SSSB ships no copy in, or a default outside it, fails to load. Each locale served needs
  the app's catalog for it (and an entry in the static demo's `src/demo-static/messages.ts`), and the conformance suite
  checks the catalogs of those it serves; with one locale the profile screen shows no language field and the Simulator
  no language switch. A locale a person's account or the seed names that the app does not serve reads as the default.
- To change the framework's copy (the sign-in screen's subtitle, the team switcher's label), put the key in your own
  catalog under its framework namespace, `"auth": { "signInSubtitle": "…" }`, in every locale: your message wins on the
  server, in emails, in a person's copy of their data and in the static demo. An override names a message the
  framework's catalog has, and may leave out the framework's arguments and tags but use no other, nor format one as a
  value it is not (a date as plain text); the conformance
  suite's `i18n-partition` check holds it there, and names an override whose key an upgrade renamed or removed.
- The deployment's theme tokens (primary color, radius) are `config/theme.ts`, held in `params.ui.theme` and exported
  by the identity seam as `themeTokens`. A tenant whose seed record sets its own keeps them (`themePrimaryColor`,
  `themeRadius`), and the conformance suite's `theme-tokens` check fails a seed token SSSB does not take. Never fork
  `getTenantTheme` to change either. SSSB's invitation and notification emails draw their button in the same theme,
  as a signed-out page renders it. The rest of its theme is SSSB's: text on a filled control, a link and an outline,
  light or subtle control clears WCAG AA's 4.5:1 in every color, and 7:1 as text where the reader's system asks for more
  contrast. Render it through `ThemeProvider` (`@sssb/kit/components/theme-provider`), never Mantine's provider, which
  writes none of SSSB's text colors (the `theme-provider` check). Anything else of your own (a palette, the text colors
  in `other.sssbText`, Mantine's other settings) goes in the identity seam's optional `themeOverride` export, plain data
  `getTenantTheme` merges over SSSB's, never in the layout (a `cssVariablesResolver` of your own is passed to
  `ThemeProvider`, which merges it over SSSB's, and to `DemoShell` as `themeProvider`, since the static demo's shell
  renders the provider itself, with the signed-in person's tenant's theme): the `theme-contrast` check holds every theme the app renders (the
  deployment's and each seed tenant's, with your override, in the light scheme) to those minimums, and names the control
  that falls short. Opt out of it only with a reason. Theme parts that are functions or class maps (a
  `variantColorResolver`, a component's `vars` or `styles` function, `classNames`) cannot cross from the layout to the
  provider as data, and do not belong in a seam module, which the server and the proxy load too (a component's `extend`
  is a client reference there). Define them once in a `'use client'` module of your own and pass them as
  `themeFunctions`: to `ThemeProvider` from a client glue the locale layout renders with its theme, and to `DemoShell`
  as `themeProvider={{ themeFunctions }}`; the provider merges them over the theme (a `styles` function over SSSB's
  styles for that component). Pass the same object to the conformance suite as `themeFunctions`, and your own variants'
  names as `themeVariants`: the `theme-contrast` check then judges your resolver's colours, Mantine's variants and
  yours in every colour. Keep colors and shades in `themeOverride`, which the text colors are derived from. SSSB's theme shows the hand cursor over Mantine's clickable controls
  (`cursorType: 'pointer'`); `themeOverride: { cursorType: 'default' }` gives Mantine's arrow back.
- Your own overlays in the static demo (a toast region, a floating help button) go in `DemoShell`'s `overlays`, one
  node rendered inside its theme provider on every screen. Layers by z-index: Mantine's own at 100 to 400 (app, modal,
  popover, overlay); the Simulator (pill, panel, coachmark) and the demo badge at 1000; a running tour at 1100 to 1300.
  Keep yours below 1000, so the Simulator and a tour stay on top.
- The static demo's world has seams for a demo of your own, so it needs no copy of its own state. `DemoShell`'s
  `welcome` may be a function, rendered as a component, told who just signed out (`signedOutPerson`) and given a
  `signIn`, as `signedOut` is, for a "back as …"; a reload that ended a tour lands on it. `useDemoWorld({ onReset })`
  may answer a promise, for a world of yours that takes a while to rebuild: `resetWorld()` then answers one, and a
  preset's load, a tour that starts from a reset and the Snapshots tab wait for it. `markNotificationsRead(ids)` reads
  the notices it names, and every one without ids.
- A component of yours that reacts to a guided tour reads it with `useRunningTour()`
  (`@sssb/kit/demo-static/tour/running-tour`): `{ id, step, total }` as the tour bar shows it (`step` is 0 on the
  tour's opening page), or null, on both simulated hosts, and null in a real build, which the import is safe in. It may
  read null for a moment while a host remounts the engine, so carry on after a tour from `DemoShell`'s
  `onTourEnd({ tourId, finished })`, which runs after the commit that ends it (`finished` only for Next on the last
  step) and may `startTour` the next one, never from the hook going null. Never read the engine's sessionStorage or
  watch its bar instead; the bar carries the running tour's id as `data-tour-id` for your specs and styles, once the
  tour runs (while its world is being prepared the bar is up without it, and `useRunningTour()` reads null). On a
  show-only step (a `spotlight`, and no `advance` or `switchTo`), a click in the light is Next, and a link, button or
  other control inside the light gets the click, as the tour's own presses do (a `click` event, not a pointer press,
  so a control that acts on `pointerdown` or checks `isTrusted` does nothing), and so does one in a menu or dialog
  that the click opens within a second; a field asks, since the tour holds the keyboard. A move the control makes
  within the page takes it off the tour's path, and the bar offers the way back; one that leaves the page is asked
  about first in the static demo, as a reload is there. A control that changes the world without moving (a Delete, a create) changes it under the tour, which carries on and may miss later: light no such control on a show-only step.
- Screens are router-agnostic: they live in `src/components`, and the files under `src/app` are thin wrappers with no
  logic, so the `file://` static demo still builds.
- The signed-in page frame (the header, a sidebar, whatever surrounds the page) is one component,
  `src/components/app-frame.tsx`, taking `AppFrameProps` (`@sssb/kit/components/app-frame`). The protected layout
  renders it through its client glue, `src/app/[locale]/(protected)/frame-glue.tsx`, and the static demo passes it to
  `DemoShell` as `frame`. Change the layout there, never in one host. Each host wires the parts it hands over, so a part
  is written once and wired twice: a nav, say, is one router-agnostic component of links that takes a function from a
  page to its address, which the glue answers with a server path (`/${locale}/<page>`) and the static demo with a hash
  route (`#/<page>`), passing it as `nav`. The name goes home without loading the page when the glue passes its router's push as `onHome`. A frame that leaves `AppHeader` out keeps `data-testid="active-tenant"` on the tenant's name. A page of yours under
  `(protected)` gets its twin in the demo through `DemoShell`'s `appRoute` (read the route with `matchHashRoute`, from
  `@sssb/kit/demo-static/hash-route`).
- Entries of your own in SSSB's user menu (Settings, a page of your app's) and a touch size for the frame's controls go
  in `FrameControlsProvider` (`@sssb/kit/components/frame-controls`), never in a person menu of your own: SSSB's menu
  keeps its sign-out, which in real mode ends the session in the identity provider's client too. Wrap the frame in it
  in both hosts, the protected layout's client glue around `AppFrame` and the static demo around `DemoShell`, with the
  same node: `<FrameControlsProvider userMenuItems={<MenuItems hrefFor={…} />} size="touch">`. The entries are Mantine
  `Menu.Item`s from a `'use client'` module of yours, shown before Sign out; a router-agnostic component taking
  `hrefFor`, as the nav does, serves both hosts. The provider reaches the user menu the server builds in real mode
  (`RealUserMenu`), whose props are written on the server, where the functions your entries take cannot be. `size: 'touch'` gives the user menu's trigger
  and rows and the notification bell's button a 44 px hit area; `UserMenu` and `RealUserMenu` also take `items` and
  `size` as props, and `NotificationBell` takes `size`, a prop winning over the provider.
- SSSB's page screens (`SecurityScreen`, `ProfileScreen`, `OrgScreen`, `AuditListScreen`, `PersonalDataRequestsScreen`,
  `PersonalDataHeldNoticeScreen`) are whole pages by default, each with its own `main` and `h1`. A frame that brings its
  own `main` renders `ScreenLayout` (`@sssb/kit/components/screen-layout`) once, around the page, in
  `src/components/app-frame.tsx`: `embedded` drops the screens' landmark, width and vertical padding on both hosts,
  and keeps their `h1`. `classNames` and `styles` style each part (`ScreenPart`: `root`, `heading`, `card`, `table`,
  `button`, and buttons by weight, `primaryButton`, `secondaryButton` and `dangerButton`), which carries `data-part`
  (a button's names both, `[data-part~="dangerButton"]`); `bare` drops the cards' border, padding and radius, leaving
  only the defaults of Mantine's Card stylesheet for your `card` class to replace, and buttons take their look from
  your Mantine theme. Parts reach the six screens' own cards and buttons, not the sections they hold from elsewhere (the
  profile's notification, agreement and personal-data sections, the team screen's webhook endpoints card, the security
  screen's set-up, confirm-identity and backup-code steps), which keep Mantine's look. Each screen takes the same keys
  as props, a prop winning. Where your page heads a screen itself, pass the screen `headingId`, your heading's id, and give that heading
  `tabIndex={-1}`: the screen renders no `h1`, and the security screen moves focus to yours where it would to its own.
- Times are shown in the display time zone, with the zone's short name; storage stays UTC. The zone is the person's
  own, else their team's, else `params.ui.timeZone` (an IANA name, which `SssbApp` passes as `DISPLAY_TIME_ZONE`, the
  one `pnpm dev` reads); with none set, every time renders as before. SSSB's notices name their days in the zone of
  whoever reads them: the bell in its reader's, an email or SMS in its recipient's team's, else the deployment's (a
  person's own zone lives on their account, which a deployment reads only in their session; the simulated world reads
  it). Schedule summaries keep UTC, and an app's own notification copy formats its own values. The locale layout renders `DisplayTimeZone` (`@sssb/kit/server-lib/display-time-zone`) inside
  `NextIntlClientProvider`, around everything that shows a time, and the static demo gives `DisplayTimeZoneProvider`
  (`@sssb/kit/components/time-zone`) a zone of its own, never by importing `config/params.ts`, which would put every
  parameter in its bundle. A component of your own formats an instant with `formatInstant` (`@sssb/kit/core/time-zone`)
  and `useDisplayTimeZone()`, or with next-intl's `useFormatter()` (for a person who chose their browser's zone, an
  outer provider's `formats`, `now` and `onError` do not reach it). A person sets theirs where `ProfileScreen` is given
  `initial.timeZone`, saved by sending the screen's values to `auth.updateProfile` as they are (`''`, "none of my own",
  clears it); an org admin sets the team's through a route of yours that authorizes `update` on the `Org` and calls
  `setOrgTimeZone` (`@sssb/kit/db/org-time-zone`), as `OrgTimeZoneCard` expects. Under a fixed org source the ordinary
  rule admits no one to update the `Org`: authorize on a subject of your own.
- Terms, privacy notice and copyright are yours: their text, any pages or settings for them, and the footer, in your own
  layout. SSSB's sign-in and invitation screens take them as an optional `legal` node, shown below the card: pass it
  wherever you render `SignInScreen`, `AcceptInviteScreen`, `AcceptInviteShell` or `AcceptInvitationPage`, in every branch of the page, and to
  `DemoShell` in your static demo. Make it a `'use client'` component, since a page
  may render one without authorizing, with its copy and accessible names from your catalog. Nothing renders without it.
- Client glue calls the app's routes through `useKitFetch()` (`@sssb/kit/components/kit-fetch`) in place of `fetch`,
  and the frame glue renders its `WakingNotice` once. A read (a GET or HEAD, or a write the call marks
  `{ repeatable: true }`) is asked again after a 503 `database-unavailable` (a paused database resuming), a 502, 504 or
  408, a dropped connection (twice in a row at most, and never while the browser is offline), or an attempt cut at 32
  seconds (past the 30 a server function may run; `attemptTimeoutMs` changes it; the attempt after a cut may run twice
  as long, within what is left of the 70 seconds, so at the default cut a read the server takes more than about 37 seconds to answer still
  fails), waiting the answer's `Retry-After`, for up to 70 seconds in all: so a read whose connection fails offline
  throws at once, one whose connection fails three times in a row throws after the back-off's two waits (1 and 2
  seconds, if nothing was retried first), and any read ends by 70 seconds; the notice shows once a read has taken 3
  seconds, slow or retried. A write not marked repeatable, or whose body is a stream,
  is sent once and never cut, since a write that failed may have happened. A 401 sends the person to the security page
  (`second-factor-required`) or to sign in (any other), with `returnTo`. Every other answer, and the last one, comes
  back to the caller as `fetch`'s would; a connection that keeps failing throws its last error.
