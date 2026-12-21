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
  another start takes over (read as an end: the issue says only "when the tour ends", and an app that waits for one
  should hear that it was replaced). Not told: a start cancelled while its world was built (no tour ran), an engine
  idled by another mount (the tour goes on there), and a page back from the back-forward cache whose tour ended on a
  later page load, or whose static demo world a later page load replaced (that page load ended it and was told).
- **It is `DemoShell`'s only.** Nothing asked for it on the server's `SimulatorHost`, and it could only be passed where
  an app renders the host from a client glue (the starter renders it from its locale layout, a server component,
  which cannot hand it a function); an app there reads `useRunningTour`.
- **A show-only step is one with a `spotlight` and nothing for Next to do** (no `advance`, or an empty one, and no
  `switchTo`): the issue's "a light and no advance action", where a switch scene's switch is an advance of its own. A step whose Next does something keeps today's rule: only a click on its
  advance target is Next.
- **"A control inside the light keeps its own click" means the control gets the click**, through the shield, as the
  ghost presses (`el.click()`): links, buttons, `summary`, checkboxes and radios, and their ARIA roles. Only a control
  strictly inside the light: the lit element itself is the light, a control or not. A field inside the light (a text
  input, a select, a textarea, an editable region) is neither: the keyboard guard holds what the viewer would type into
  it, so a click there asks, as a click off the light does. A label is its control's: forwarded where that is a
  control (a switch whose input is hidden behind its track), a field where it is one, the light otherwise. A click is
  taken only at rest (the light up, the entry over, no prompt, no replay, not derailed); before that it asks, as before.
- **The click is judged on what the viewer sees.** The light is the element the spotlight is on (which it keeps while
  that element stays in the page, though another may come to match the selector first), else the selector's first
  match, never any match. The point is judged on the app's topmost element there, under the tour's own layers: an app
  layer over the light (the Simulator panel, a toast, a menu) is off the light, so a click on it asks rather than
  pressing what lies under it.
- **What a forwarded click opens is the viewer's to use.** A menu's dropdown or a dialog is portaled outside the light,
  and Mantine puts every portal into one node the page already has. So the engine watches what the page gains for a
  second after each forwarded click (a `MutationObserver` on the body), and a control or field in that is judged as in
  the light; anything else there asks. What the page gains later in the step (an actor's toast, a timer's dialog) is
  not the click's doing, and is not counted, nor is a shared portal node itself, only what it holds or gains within that second:
  Mantine creates its node with the page's first overlay, and every later overlay lands in it. A rerender elsewhere on
  the page within that second counts too; it is the click's doing as much as a menu is. The keyboard guard still holds Escape, so a menu opened this way is closed
  by its own trigger or one of its items, and the shield still takes a click outside it, so it does not close on that.
- **A move the forwarded click makes is the viewer's.** The derail guard takes a move within one poll (400 ms) of the
  tour's own last move for the tour's own late move (safeinsights/sssb#527), and a viewer who clicks a link as soon as
  the step settles lands inside that window: the showcase's static-demo spec caught the step's place being moved to the
  ticket the link opened. The forwarded click clears that window first, as `derailNow` does, so the bar says the page
  is off the tour's path and offers the way back.
- **The bar carries `data-tour-id`,** the running tour's id, on the opening page too.
- **Left as they are**, each an edge the reviews found: a control inside the light that calls `history.back()` makes a
  traverse the navigation guard holds and asks about, as it would hold the browser's Back; a light whose target takes
  no pointer (`pointer-events: none`) is passed through by the hit test, so a click on it asks; and an engine that
  remounts while the last step's Next runs ends the tour with no end told (the resume marker is already cleared there,
  as before this change), filed as safeinsights/sssb#1144.
