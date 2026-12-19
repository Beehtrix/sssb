# A script press whose page never leaves is the step's miss, and the step then settles

2026-12-19 · `fix/tour-press-miss` · safeinsights/sssb#1004

This replaces one line of `2026-12-18-tour-settled-signal-and-walk.md`, which left such a step unsettled so that a walk
would fail on it by timeout rather than pass it.

A step's script can press something the driver takes for a move to another document (a link), and the page can stay: a
204, an attachment served without `download`, a reload the viewer declines in `beforeunload`. The press ends the script
and moves the run on (`onPress` in `packages/kit/src/demo-static/tour/use-tours.tsx`), and once `OWN_MOVE_UNLOAD_MS`
has run out with the page still here, the engine now:

- **records the press as the step's miss**, naming it and how many of the script's actions after it did not run:
  `click [data-testid="app-link"] (its page never left; 1 later action(s) not run)`. The bar and the run report list
  it like any other miss, and `walkTour` fails the step naming it;
- **does not run the cut actions.** They were written for the page the press was to open; run on this one they would
  press what the author never meant, and their own misses would hide the one that matters;
- **finishes the step as a script that ended does** (`finishEntry`): its place for the derail guard and the resume
  marker, its light or its switch scene, then settled;
- **clears the mark a `beforeunload` left** on a host whose world outlives a reload, which otherwise drops every miss as
  the outgoing document's: the page did not go.

Only a run nothing has moved since the press finishes this way (`runTokenRef` one past the step's own, the press's
bump): a Next, a Back, an Exit or a remount during the wait leaves it to whatever moved it.
