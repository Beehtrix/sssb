---
'@sssb/kit': minor
'@sssb/create': minor
---

### Read the running tour, hear its end, and a click in a show-only step's light is Next

**Kind.** seam

**Action.** required

**What changed.** Three additions to the guided tour engine:

- A new subpath, `@sssb/kit/demo-static/tour/running-tour`, exports `useRunningTour()`: the tour the page is running,
  `{ id, step, total }` as the tour bar shows it (`step` is 0 while the tour's opening page is up), or null. It loads
  no part of the engine and answers null in a real build, so the conformance suite's `simulated-only` check lets a
  real build import it, as it does `start-tour`. It reads the same on both simulated hosts, and the tour bar carries
  the running tour's id as `data-tour-id` on both.
- The static demo's `DemoShell` takes `onTourEnd({ tourId, finished })` (`TourEnd`, from the same subpath; the server's
  `SimulatorHost` does not), told after the commit that
  ends a tour: `finished` is true for Next on its last step, and false for Exit, Leave, a reload that took the world
  with it, and another tour started over it.
- On a show-only step (one with a `spotlight`, and no `advance` or `switchTo`), a viewer's click in the light is Next,
  on both hosts, where it used to ask whether to leave. A link, button or other control inside the light gets the
  click, as the tour's own presses do (a `click` event, not a pointer press), and so does one in a menu or dialog that
  the click opens within a second; a field inside it still asks. A move the control makes within the page takes it
  off the tour's path, and the bar offers the way back; a control that changes the world without moving (a Delete)
  does so under the tour, which carries on, so a show-only step lights no such control.
  SSSB's `/sssb:new-tour` command (`@sssb/create` pins the plugin) says so.

**To adopt.** If a spec of yours clicks inside a show-only step's light to see the guard's prompt, click outside the
light instead: that click is now Next. If a show-only step of yours lights a control that changes the world (a Delete,
a create), light a narrower target. To use the additions, replace code that reads the engine's sessionStorage marker or watches the tour bar with
`import { useRunningTour } from '@sssb/kit/demo-static/tour/running-tour'` in a component, and carry on after a tour
with `<DemoShell onTourEnd={({ tourId, finished }) => { if (finished && tourId === 'first') startTour('second') }} … />`
(`startTour` from `@sssb/kit/demo-static/tour/start-tour`). SSSB's guide, topic `ui`, has the details.

**Now deletable.** An app's own reading of the tour engine's sessionStorage resume marker, a watcher on the tour bar's
DOM to learn its tour or step, and a handler that takes a click on a lit element off the tour's shield to count it as
Next.
