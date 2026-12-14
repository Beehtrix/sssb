---
'@sssb/kit': minor
---

### The header's name can link home, and the static demo takes the app's own signed-out screen

**Kind.** seam

**Action.** optional

**What changed.** All of it is new and optional; an app that passes none of it renders and behaves as before, but for
the demo's header and the last item below.

- `AppHeader` takes `homeHref` and `homeLabel`. With `homeHref`, the product's name is a link to it, in the tab order,
  named by the name's own text, or by `homeLabel` for a name that is a logo. `AppFrameProps` takes `homeHref` too, for
  the frame to pass on.
- `DemoShell` takes `homeHref`, default `#/`, the welcome route, and hands it to its own header and to an app `frame`.
  So the shell's own header, the one an app with no `frame` shows, now links its name to the welcome route. Pass
  `homeHref="#/dashboard"` for the page your server's header leads to.
- `DemoShell` takes `signedOut`, a function of `{ route, signIn }` that returns the screen a signed-out visitor sees on
  any route except the welcome route, `signin` and `accept-invite/…`. Left out, they see the shell's people picker, as
  before. `signIn(personId)` signs that person in the way the picker does: they land on `route` when SSSB or your
  `appRoute` can show it, and on the dashboard otherwise. A person with an authenticator app is asked for the code in the
  shell's own step in place of your screen, on the same route, and lands on it once it is taken. Your screen may use
  hooks. `#/signin` keeps the full picker.
- The demo's People tab brings a person back to their page after a visit to the welcome route or `signin`. It used to
  bring them back to the welcome route's dashboard or to `signin` itself. A person who was never on a page still
  returns to the dashboard.

**To adopt.** Nothing is required. To link the header's name home, pass `homeHref` to your `AppHeader` from the
frame's props (`{...(homeHref === undefined ? {} : { homeHref })}` where `exactOptionalPropertyTypes` is on), and have your server's frame glue pass your dashboard's path as the frame's `homeHref`. To show your own
screen to a signed-out visitor in the demo, pass `signedOut` to `DemoShell`, and call its `signIn` from your own
sign-in control.

**Now deletable.** A hand-made link around `appName` in your frame, and a `DemoShell` wrapper that swapped the people
picker for your own screen.
