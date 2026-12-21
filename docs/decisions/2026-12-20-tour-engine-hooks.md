# What an app reads of the tour engine, and what a click in a show-only light does

2026-12-20 · `feat/tour-engine-hooks` · safeinsights/sssb#1133

An app that carried on after a tour, or changed a view while one ran, read the engine's sessionStorage resume marker
and watched the bar's DOM. Both are internals. safeinsights/sssb#1133 asked for published names, and for a click on a
show-only step's light to count as Next. What was decided, where the issue left it open:

- **`useRunningTour()` is its own subpath, `@sssb/kit/demo-static/tour/running-tour`,** beside `start-tour`, on the
  same terms: it pulls in no part of the engine, answers null outside a simulated host, and is a real-build slot of
  the conformance suite's `simulated-only` check. The engine publishes into a module of its own
  (`running-registry.ts`), as it registers its starter, so the subpath carries only the hook and its types.
- **`step` is the number the bar shows**: 1 to `total`, and 0 while the tour's opening page is up, as the bar counts
  0 / N there. Not the engine's 0-based index.
- **The hook can read null for a moment while a host remounts the engine** (the old engine clears its slot as it
  unmounts, and the new one publishes once it has resumed). Holding the slot across an unmount would leave it stale
  where nothing mounts again. So the end of a tour is `onTourEnd`, never the hook going null, and the guide says so.
- **`onTourEnd({ tourId, finished })` is told after the commit that ends the tour,** so an app may `startTour` the
  next one from it and the engine takes it as a start from rest. `finished` is true only for Next (Finish) on the last
  step. False: Exit, Leave from the guard's prompt, a reload that took a static demo's world with it, and a tour that
  another start takes over (the issue's "end" includes being replaced, so an app that waits for one hears it). Not
  told: a start cancelled while its world was built (no tour ran), an engine idled by another mount (the tour goes on
  there), and a page back from the back-forward cache whose tour ended on a later page (that page was told, and this one
  cannot say how it ended).
- **It is `DemoShell`'s only.** The server's `SimulatorHost` is rendered from the locale layout, a server component,
  which cannot hand it a function; an app there reads `useRunningTour`. Nothing asked for it yet.
- **A show-only step is one with a `spotlight` and nothing for Next to do** (no `advance`, or an empty one, and no
  `switchTo`), as the issue defined it. A step whose Next does something keeps today's rule: only a click on its
  advance target is Next.
- **"A control inside the light keeps its own click" means the control gets the click**, through the shield, as the
  ghost presses (`el.click()`): links, buttons, `summary`, checkboxes and radios, and their ARIA roles. Only a control
  strictly inside the light: the lit element itself is the light, a control or not. A field inside the light (a text
  input, a select, a textarea, an editable region) is neither: the keyboard guard holds what the viewer would type into
  it, so a click there asks, as a click off the light does. A click is taken only at rest (the light up, the entry
  over, no prompt, no replay, not derailed); before that it asks, as before.
- **A move the forwarded click makes is the viewer's.** The derail guard takes a move within one poll (400 ms) of the
  tour's own last move for the tour's own late move (safeinsights/sssb#527), and a viewer who clicks a link as soon as
  the step settles lands inside that window: the showcase's static-demo spec caught the step's place being moved to the
  ticket the link opened. The forwarded click clears that window first, as `derailNow` does, so the bar says the page
  is off the tour's path and offers the way back.
- **The bar carries `data-tour-id`,** the running tour's id, on the opening page too.
