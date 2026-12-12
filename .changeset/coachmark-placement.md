---
'@sssb/kit': minor
---

### An app can place the Simulator's coachmark, or turn it off on a route

**Kind.** seam

**Action.** optional

**What changed.** `SimulatorHost` (the server's Simulator) and `DemoShell` (the static demo) take an optional
`coachmark` prop for the first-visit bubble that points at the Simulator pill: `{ placement }` moves it (Mantine's
floating positions: `'top'`, `'top-start'`, `'top-end'`, `'bottom'`, `'left'` and so on), `false` shows none, and a
function of the route answers either, so an app can move it, or turn it off, on the pages where it covers its own layout
(a sidebar, a header control). The route is each host's own form: the server host passes the page's pathname as the
router holds it (`/en/dashboard`, locale prefix included, no query), and the static demo the hash route without its `#/`,
query included (`dashboard`, `tickets/T-7?tab=notes`). The function is called while the panel renders, so it takes no
hooks. Without the prop the coachmark sits where it always has, above the pill with the right edges level. Opening the
panel or dismissing the bubble still ends it for good, wherever it sat. The pill sits at the viewport's bottom-right
corner, 76 px up from the bottom edge, so `top` and `left` placements have room; a placement that would leave the screen
(every `right` one, and a `bottom` one) is moved back on, over the pill.

**To adopt.** Nothing, unless the coachmark covers part of your layout. Then pass the prop where you mount the
Simulator: `<SimulatorHost locale={locale} coachmark={{ placement: 'left' }}>` in your locale layout, and
`<DemoShell … coachmark={{ placement: 'left' }} />` in the static demo's entry. To turn it off only where it collides,
pass a function, written for each host's route form (a function cannot be passed from a server component to
`SimulatorHost`, which is a client component, so an app whose locale layout is a server component, as the starter's is,
wraps the host in a small client component of its own for this; `{ placement }` and `false` need no wrapper): `coachmark={(route) => (route.includes('/tickets') ? false : { placement: 'top-end' })}`
on the server, `coachmark={(route) => (route.startsWith('tickets') ? false : { placement: 'top-end' })}` in the
demo. The types are `CoachmarkSetting`, `CoachmarkOptions` and `CoachmarkPlacement` from
`@sssb/kit/components/simulator/simulator-panel`.

**Now deletable.** A stylesheet or script that hides or moves the `[data-testid="simulator-coachmark"]` element to keep it
off the app's own controls.
