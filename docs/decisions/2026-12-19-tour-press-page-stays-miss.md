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

Only a story nothing has moved since the wait began finishes this way: the run token one past the step's own (the
press's bump; a Back, an Exit or a remount moves it), no Next pressed since (an advance moves the run token only once
it lands), and no derail (the location poll marks one at once, not at its render's commit).

If the page does go after all, later than the wait (a cold server's answer), the `pagehide` takes the record back: the
marker loses the step's place and the miss, and keeps `ran`, so the new page carries on after the press as it did before
this change. It does so only when the last `navigate` the page saw is still the press's own and the run is the one the
step stayed in: a reload, the viewer's Back, the address bar or a later step's move keep the place and the miss. Where
the browser has no Navigation API, which says what kind of move a `navigate` is, the record is never taken back: a late
leave there now comes up derailed, with the miss, where before this change it carried on after the press. A leave that
late is rare, and a derailed step the viewer can bring back beats a step carried on with no way to tell it from a press
that worked.
