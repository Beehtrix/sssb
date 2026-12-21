# Recipe: your page layout, the same on the server and in the static demo

Your app wants its own layout: a sidebar, a different header, a nav in another place. It has two hosts that show
it. The server renders a signed-in page under `apps/<app>/src/app/[locale]/(protected)/layout.tsx`. The single-file
static demo renders the same screens through `DemoShell` (`@sssb/kit/demo-static/shell`). Write the layout twice and
the two drift. This page says how to write it once.

Both of SSSB's apps are built this way:

- **The starter** (`apps/starter`): a frame of `AppHeader`, with a nav of links in it, and the page.
- **The showcase** (`apps/showcase`): a sidebar layout with a nav column, the shape this page builds.

## 1. One frame component, two hosts

The signed-in frame is one component of your app, `apps/<app>/src/components/app-frame.tsx`, taking `AppFrameProps` from
`@sssb/kit/components/app-frame`:

| Part          | What it is                                    |
| ------------- | --------------------------------------------- |
| `appName`     | the product's name, from your catalog         |
| `homeHref`    | where the name leads: home (optional)         |
| `onHome`      | takes the name home by your router (optional) |
| `tenantName`  | the signed-in person's tenant                 |
| `nav`         | your primary nav (optional)                   |
| `bell`        | the notification bell (optional)              |
| `orgSwitcher` | the switch between the person's teams         |
| `userMenu`    | profile, security, sign out                   |
| `children`    | the page, with any banners at its top         |

The frame lays the parts out. It does not build them: each host builds them, and hands them over.

**The name links home.** `homeHref` is the address of home on the host that renders the frame, and the frame passes it
to `AppHeader`'s `homeHref`, which wraps the name in a link in the tab order
(safeinsights/sssb#663). Each host has its own home: the server's glue passes the dashboard,
`/${locale}/dashboard`, and `DemoShell` passes the welcome route, `#/`, its front door, the screen a signed-out
visitor starts from. A person's page is kept across the visit, so coming back to it from the People tab lands them where they were. Give
`DemoShell` a `homeHref` of `#/dashboard` for the same place as the server. A frame with its own header links the name
with `homeHref` itself; one that leaves it out gets no link, and the header without `homeHref` renders as it always
did. A logo with no text of its own needs `homeLabel` (from your catalog) on `AppHeader`, to name the link.

**Home without a page load.** The kit's screens know no router, so a press of the name loads the page again unless the frame
passes `onHome`: `AppHeader` calls it with `homeHref` on an ordinary press (the primary button, no modifier key), with the
browser's navigation prevented, and leaves a modifier-key or middle-button press, "open in a new tab" included, to the
browser. The server's glue passes its router's push (`(href) => router.push(href as Route)`, the cast typed routes need); the demo passes none, since its
address is a hash.

- **On the server**, the protected layout renders the frame through its client glue,
  `apps/<app>/src/app/[locale]/(protected)/frame-glue.tsx`. The glue builds the parts: the org switcher posts to your
  route, the menu loads pages or, in real mode, signs out through the provider's client (`RealUserMenu`, which
  `frameGlueProps` builds), and the bell reads the notifications routes through `useNotificationFeed`
  (`apps/starter/src/app/[locale]/(protected)/frame-glue.tsx`). It passes the page as
  `children`. The layout already
  hands JSX to a `'use client'` glue, so the authorization scan's page rules see nothing new.
- **In the static demo**, your composition root passes the same component to `DemoShell` as `frame`
  (`apps/starter/src/demo-static/app.tsx`). The shell builds the same parts from its simulated world.

Declare the frame at module level. `DemoShell` renders it as a component, and a new function each render remounts the
page.

**Which pages are framed.** The frame wraps every page of a signed-in person, SSSB's own screens included (team,
profile, personal data, security). It leaves out what the server serves outside its protected layout:

- the welcome screen: the welcome route, sign-in, and a route that is no page, as the server's not-found page is;
- accepting an invitation;
- the security page of a session pending a second factor.

The security page is framed once the session counts, on both hosts (safeinsights/sssb#543). A session pending a second
factor is kept on it, and gets it bare. On the server, the `(account)` layout renders your frame glue only when
`auth.getCurrentUser()` answers a person, returns the page bare otherwise, and never redirects; the frame's parts come
from your `frameGlueProps(user, locale)`, in `apps/<app>/src/app/[locale]/(protected)/frame-glue-props.tsx`, which the
protected layout uses too. In the demo, `DemoShell` frames it only for a session that is not pending. When that session
passes its factor on the page, the frame appears around it, which mounts the security screen again. The screen's
`continueTo` keeps its link to where the person was going across that. `DemoShell` passes it while the person is still
on the page. The server's security page passes the same-origin `returnTo` it arrives with to a signed-in person, so a
reload offers the link too; a signed-in person who arrives without one gets the screen's own link back to the app.

## 2. A sidebar

**From the generated app's frame to a sidebar.** The generated app's frame puts its nav in a row in the header. To make
it a sidebar, change `app-frame.tsx` along the lines below: the nav's links come as they are, and the frame's own
`nav` elements, a `Stack` in the sidebar and in the drawer, lay them out as a column. Leave out `bell` while your server
passes none (see "The bell" below). Add the two catalog keys the burger and the drawer's close button name themselves
with (`nav.menu` and `nav.close`, in both locales). The nav's own component, its glue and the static demo stay as they
are, and the page-frame specs find the nav's links wherever the frame puts them, at a width where it shows them.

`apps/showcase/src/components/app-frame.tsx` is a sidebar frame:

- `AppHeader` across the top. Its `nav` slot holds a `Burger`, shown below Mantine's `md` breakpoint
  (`hiddenFrom="md"`), whose accessible name comes from the catalog and which says whether the menu is open
  (`aria-expanded`).
- From `md` up, the nav in a column beside the page: a `Stack component="nav"` with its own accessible name, shown with
  `visibleFrom="md"`. The showcase's `AppNav` is its links alone, as the starter's is, so the frame decides the column.
- Below `md`, the same nav in a `Drawer` the burger opens; choosing a page closes it. A closed drawer renders nothing,
  so a hidden menu leaves no links in the tab order. It is built from `Drawer`'s parts (`Drawer.Title`, and a
  `Drawer.CloseButton` with an accessible name from the catalog) rather than its own header, which is a `header`
  element and so a second banner. It is open only below `md` (`useMatches`), so widening the window closes it, and
  the frame forgets it was open, so narrowing the window again leaves it closed.

Keep one landmark of each kind. `AppHeader` renders a `header`, and every screen of SSSB's and of the starter renders a
`main`, unless SSSB's is embedded (section 4, "Embedding SSSB's screens"). So the frame adds the `nav`, and the nav's
own component brings no landmark: it is its links alone, and the
frame wraps them in its `nav` element and lays them out. That rules out Mantine's `AppShell` here: its sections render `header`, `nav`
and `main` elements of their own, which nest with those, and an accessibility check fails a page with two mains. Its
default `fixed` mode also pins the header and sidebar to the viewport, over the Simulator panel that both hosts put
beside your page.

On a phone, `AppHeader`'s two groups wrap, so a crowded header grows a second line rather than overflow. To keep it to
one, show less below a breakpoint: a frame that builds its own header row from the parts can hide the tenant's name, or
fold the team switcher into the drawer, with `visibleFrom` and `hiddenFrom`. Those props, and Mantine's breakpoints,
work the same in both hosts, since the demo is the same React app. A top nav instead of a sidebar uses the same
pieces: the links in the header from a breakpoint up, and a burger and a drawer below it. A top nav with more links
than a narrow window holds can fold in two steps: the labels to icons, each link keeping its name in `aria-label`,
then the whole nav into a menu or that drawer.

A layout adds code to the single-file demo, which has a byte budget per app (`pnpm check:demo-size`). The showcase's
sidebar added about 9 KB. If yours tips the budget, raise it for the feature, in a commit of its own, with the reason in
`apps/<app>/DEMO-SIZE.md`.

## 3. A nav written once

The nav is a part, so it is wired per host, but it is written once. `apps/showcase/src/components/app-nav.tsx` is a
router-agnostic set of links (the frame lays them out) that names its pages (`dashboard`, `org`, `personal-data`) and takes each page's
address from its host:

```tsx
<AppNav hrefFor={(target) => `/${locale}/${target}`} />   // the server's glue
<AppNav hrefFor={(target) => `#/${target}`} />            // the static demo
```

That one line is all that differs. The starter's nav, `apps/starter/src/components/app-nav.tsx`, is the same: its links
alone, which the starter's frame wraps in a `nav` row inside `AppHeader`. They are real links (`Button component="a"`), so a page opens in a new tab and reads
as a link to a screen reader, in both hosts.

With a `frame`, `DemoShell` adds nothing to your nav. It adds the operators' "Personal data requests" entry only to a
shell with no frame. If your app has that page, offer the entry in your nav, as the server's does; the demo's world
says who may use it (`world.personalData.isOperator`).

The frame is given no route. A nav that marks the current page reads it in each host, from the pathname or from
`useHashRoute`, and passes it in as a prop. A route in `AppFrameProps` would be a path in one host and a hash in the
other.

## 4. Your pages in the demo

A page of yours under `(protected)` has its server route file. Its twin in the demo is `DemoShell`'s `appRoute`, which
returns the screen for a route, or `null` for one that is not yours. Read the route with `matchHashRoute`, from
`@sssb/kit/demo-static/hash-route`:

```tsx
appRoute={(route, person, { activeOrg }) => {
    const match = matchHashRoute('tickets/:id', route)
    if (!match) return null
    const ticket = tickets.find((t) => t.id === match.params.id && t.orgSlug === activeOrg)
    return ticket ? <TicketScreen ticket={ticket} backHref="#/dashboard" /> : <TicketNotFoundScreen backHref="#/dashboard" />
}}
```

Here `tickets` stands for your own rows, and `TicketScreen` and `TicketNotFoundScreen` for your own screens. To type an
`appRoute` of your own, `@sssb/kit/demo-static/shell` exports its third argument, `DemoShellAppRouteContext`, with
`DemoShellKit` and `DemoShellScreenOptions` for `kit`'s screens. This is the
showcase's code, nearly as it stands: `apps/showcase/src/demo-static/app.tsx` has the route (it also checks the person
may read the team's tickets, as the server's page does), `apps/showcase/src/components/ticket-screen.tsx` the screens,
and `apps/showcase/src/app/[locale]/(protected)/tickets/[id]/page.tsx` the page it is the twin of. That page authorizes
the read against the active org, reads the ticket scoped to it, and answers Next's not-found for a ticket that is
missing and for one that is another team's, so the route scopes to `activeOrg` and answers its not-found screen for
both. A ticket of another team found by its id is the leak that scoping closes (safeinsights/sssb#603). SSSB's tests of
the contract are in `packages/kit/src/demo-static/shell-frame.test.tsx`, and the showcase's own in
`apps/showcase/tests/demo-static/ticket-page.spec.ts` and `apps/showcase/tests/e2e/ticket-page.spec.ts`.

`DemoShell` calls `appRoute` in two places:

- while it renders, for a signed-in person no gate holds, after SSSB's own routes, so an app route cannot shadow them,
  but for `profile` and `security`, which it is asked first (below);
- at sign-in, from an event handler, to learn whether the person can land on the route they signed in at. The world has
  not signed them in yet at that point.

So use no hooks in it, and decide from what it is given. For a record that is missing, answer a not-found screen, not
`null`. A `null` shows the welcome screen, which is for a route that is no page at all.

Its third argument, `{ activeOrg, kit }`, is the rest of what it is given:

- `activeOrg` is the team the person acts in: the active team while the shell renders, and at sign-in the team they will
  land in, their first, as the demo's sign-in sets it. Scope a page to it as your server's page scopes to the active
  org, as the ticket page above does, so that another team's record answers not-found in the demo too.

- `kit` holds the shell's own account screens, bound to the demo's world: `kit.security(options?)` and
  `kit.profile(options?)`, each a new element. `options` are the layout keys below and `headingId`.

**The account pages.** For a signed-in person whose session counts, `appRoute` is asked first for `profile` and
`security`. Answer your own page holding the shell's screen, or `null` for the shell's own:

```tsx
appRoute={(route, person, { kit }) => {
    if (matchHashRoute('security', route)) {
        return <AccountPage>{kit.security({ headingId: ACCOUNT_HEADING_ID })}</AccountPage>
    }
    return null
}}
```

`AccountPage` stands for your own page: it brings the page's `main` and its heading (`id={ACCOUNT_HEADING_ID}`,
`tabIndex={-1}`), and renders `ScreenLayout embedded` around the screen, so the screen drops its own `main` and, given
the heading's id, its `h1`. This is the showcase's: `apps/showcase/src/components/account-page.tsx` is the page, the demo's
route is in `apps/showcase/src/demo-static/app.tsx`, and the server's security page,
`apps/showcase/src/app/[locale]/(account)/security/page.tsx`, holds `SimulatedSecurityScreen` (simulated, from `@sssb/kit/components/auth/simulated-security-screen`) or
`RealPendingSecurityScreen` (real) in the same page, so a pending session gets it bare and a signed-in person inside the
frame. Its specs check one `main`, one heading, and that focus returns to the heading after a step
(`apps/showcase/tests/demo-static/account-page.spec.ts`). A session pending a second factor always gets the shell's bare
security page, whatever `appRoute` answers. The other routes of SSSB's are not asked.

Your page may live at an address of its own instead. `routes={{ profile: 'account/me', security: 'account/security' }}`
points the shell's own links there, as hash routes (a leading `#/` is optional): the user menu's profile and security, the
step-up's link to set a factor up, the profile's link to security, and the bell's link to a copy that is ready. Answer
those routes in `appRoute` with `kit`'s screens. A session pending a second factor is still sent to `security`, the
shell's bare page.

**Embedding SSSB's screens.** SSSB's page screens are whole pages by default, each with its own `main` and `h1`. A
frame that brings its own `main` renders `ScreenLayout` (`@sssb/kit/components/screen-layout`) once, around the page,
and the screens inside drop their landmark, width and vertical padding on both hosts, the shell's own pages too:

```tsx
<ScreenLayout embedded>{children}</ScreenLayout>
```

A screen keeps its `h1` when embedded. Where your page heads it, pass the screen `headingId`, your heading's id: it
then renders no `h1`, and the security screen moves focus to your heading where it would to its own, so give the
heading `tabIndex={-1}`. `classNames`, `styles` and `bare` style the screens' parts, by `ScreenLayout` or by a screen's
own props; the app guide's UI section lists them.

**Deep links and reloads.** The demo's world lives in memory, so a reload starts signed out. Signing in at a page's
address lands on that page, as the server's `signin?returnTo=` does, when the page is SSSB's or one your `appRoute`
renders. Anywhere else the person lands on the dashboard. So `#/tickets/<id>` survives a reload for a record the seed
creates, whose id is the same on every load; a record made during the visit is gone after the reload.

`appRoute` is for signed-in pages. A public page of yours, which the server serves outside `(protected)`, has no twin
in the demo yet.

**The signed-out screen.** A signed-out visitor to any route of the demo sees the shell's people picker, with every
seeded person. To show your own screen there, as your server's sign-in page does, pass `signedOut`
(safeinsights/sssb#125):

```tsx
<DemoShell
    signedOut={({ route, signIn }) => <AppSignInScreen asked={route} onPick={signIn} />}
    …
/>
```

`AppSignInScreen` stands for your own screen. It is shown on every route but three, which keep what they show without it:

- the welcome route, `#/`;
- `signin`, which keeps the full picker, since it is where the second-factor code step is seen and tested;
- `accept-invite/…`.

`signIn(personId)` signs that person in through the shell's own path. They land on `route` when SSSB or your `appRoute`
can show it for them, and on the dashboard otherwise, as the server's `signin?returnTo=` does. A person with an
authenticator app is not signed in by the call. The shell shows its own code step in place of your screen, on the same
route, and the person lands on the route once the code is taken; its back button returns to your screen. Your screen
is rendered as a component, so it may use hooks, and it is shown without your `frame`, which wraps only the pages of a
signed-in person.

## 5. The bell

`bell` is always handed to the demo's frame, built from the world's notifications, and the starter's server glue passes
one too (safeinsights/sssb#565), so its frame renders it on both hosts. A frame that leaves the bell out leaves it out
of both; one that renders it needs the server's glue to pass one, or the demo shows a bell the server lacks.

The bell's links come from `NotificationBell`'s `hrefFor` on the server, in your glue. In the demo they come from
`DemoShell`'s `notificationHref`: a hash link for one of your kinds, `null` for none, or `undefined` to leave the kind to
SSSB.

## 6. Restyling `AppHeader`

`AppHeader` (`@sssb/kit/components/app-header`) renders plain elements with no Mantine component class. Mantine's
stylesheet is unlayered, so its classes would beat yours if your CSS sits in a layer, as the starter's does. You
restyle it without `!important`:

- `bg`, `p`, `px` and `py` replace the root's background and padding (responsive values too), and `c` sets its colour;
- `styles` sets inline styles on a part, over everything the header sets there, its flex layout included; `style` does
  the same on the root;
- `classNames` adds a class to a part. The header's look is inline, so a part your class should style is `bare`:
  `bare` drops the look from every part, and `bare={['appName']}` from that part alone.

The parts are `root`, `brand`, `appName`, `tenant` and `actions`, each marked `data-part`, with the root marked
`data-sssb-app-header`. A stylesheet can select them, and a test can too.

A frame that leaves `AppHeader` out shows the tenant's name itself. Keep `data-testid="active-tenant"` on it, because
the generated app's e2e specs read it.

## 7. Checking the two hosts

The starter's specs check the frame in both hosts with one assertion list:

- `apps/starter/tests/page-frame.ts` (`expectPageFrame`) holds the list;
- `apps/starter/tests/e2e/page-frame.spec.ts` calls it on the server;
- `apps/starter/tests/demo-static/page-frame.spec.ts` calls it in the static demo.

A change to what the frame shows changes that one list, and a host whose frame shows something else fails its spec.
The header's link has its own check, `expectHomeLink`, in the same file: the name is a link, Tab reaches it, and it goes
to the host's home.

The security page is inside the frame in both hosts for a signed-in person, so each host's page-frame spec opens it
from the user menu and finds the frame there: `apps/starter/tests/demo-static/page-frame.spec.ts` in the static demo,
and the server's spec of the same name. A session pending a second factor gets it bare in both. The static
second-factor spec (`apps/starter/tests/demo-static/second-factor-required.spec.ts`) gives the code on the security
page itself and finds the frame around it with Continue still leading where the person was going.

## What stays per host

- The wiring of each part: what the bell polls, where the menu signs out, how the nav navigates.
- Which pages exist. The demo serves all of SSSB's own pages, while your server mounts only the pages you route: the
  operators' personal-data pages, for one, are yours to mount.
- The Simulator: its panel and its first-visit hint sit beside your frame on both hosts, outside it. Placing the hint
  is safeinsights/sssb#544.
