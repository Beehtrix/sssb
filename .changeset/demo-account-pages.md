---
'@sssb/kit': minor
---

### The static demo's account pages sit in your layout, and its links follow your routes

**Kind.** seam

**Action.** required

**What changed.** In the static demo (`@sssb/kit/demo-static/shell`):

- The security page is inside your `frame` for a signed-in person whose session counts, as every other signed-in page
  is. A session pending a second factor still gets it bare. When that session passes its factor on the page, the frame
  appears around it, and the screen keeps its Continue link to where the person was going.
- `appRoute` gets a third argument, `{ activeOrg, kit }`. `activeOrg` is the team the person acts in, and at sign-in
  the team they will land in. `kit.security(options?)` and `kit.profile(options?)` are the shell's own account screens,
  bound to the demo's world, for a page of yours to hold; `options` are `ScreenLayout`'s keys and `headingId`.
- For a signed-in person whose session counts, `appRoute` is asked first for `profile` and `security`; `null` shows the
  shell's own page. SSSB's other routes are still not asked, and a pending session always gets the shell's bare
  security page.
- `routes={{ profile, security }}` points the shell's links at your own pages: the user menu, the step-up's link to set
  a factor up, the profile's link to security and the bell's link to a copy that is ready.
- `SecurityScreen` (`@sssb/kit/components/auth/security-screen`), mounted with `continueTo` and no `pending`, takes the
  focus to its heading once, or to the element `headingId` names: it replaces a screen the person was using, whose
  focused field went with it.
- `AppHeader` builds its parts with the same helper as SSSB's page screens; it renders exactly as before.

**To adopt.** Check one thing: an `appRoute` that answers every route, instead of `null` for those that are not yours
(a catch-all not-found, say), now takes over `profile` and `security` too, so return `null` for them. Nothing else is
needed unless you want your own account pages in the demo. Then answer `profile` or `security` in `appRoute` with your
page holding `kit.profile()` or `kit.security()` (with `embedded` and `headingId` where your page brings its own `main`
and heading), or put them at addresses of your own and pass `routes`. Scope an app page to `activeOrg`, as your
server's page scopes to the active team. Type your `appRoute` with `DemoShellAppRouteContext`, `DemoShellKit` and
`DemoShellScreenOptions`, which `@sssb/kit/demo-static/shell` exports.
SSSB's `docs/recipes/app-layout.md`, "Your pages in the demo", has the shapes.

**Now deletable.** A page of your own in the demo that copies the shell's profile or security screen to put it in your
layout, and a frame-less security page kept only to hold its Continue link.
