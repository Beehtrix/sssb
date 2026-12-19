# What the settled tour walk costs, and what the e2e entry's guard allows

2026-12-18 · `feat/tour-settled-helpers` · safeinsights/sssb#920

- **Time.** Measured locally 2026-12-18, Desktop Chrome at Fast: the ticket tour's walk in `tours.spec.ts` took 9.4 to
  9.8 s with the settled read and watchers, against 3.8 s for a run that failed early; the whole static-demo suite (89
  specs, 4 workers) took 2.7 min. The wait is the light's verdict after each script, about a second and a half at most
  for a target that is there.
- **A late miss is caught.** With step 2's `expectText` pointed at a selector that does not exist, the walk failed at
  step 2 naming it (Desktop Chrome, 1280 by 720), where the old helper passed it; `apps/showcase/tests/demo-static/tour-walk.spec.ts`
  keeps that case (by renaming the list in the page) and a ring with no contrast, both expected to fail.
- **The e2e entry's guard bans references to `window`, `globalThis` and `self` in the emitted file.** Page functions
  that Playwright serializes still run in the page, so the watchers use `document`, `getComputedStyle` and a bare call
  to the exposed binding (`__sssbTourWatchFault`), which the guard does not read as a loader. Reaching `window` through
  `document.defaultView` would pass the guard and defeat its intent: do not.
- **A watcher's first false alarm was a Mantine `Switch`.** Its `data-testid` lands on the native input, which is
  visually hidden; the viewer sees the label. The second, under four workers only, was a menu item pressed as its
  dropdown's fade-in began (opacity 0 with a transition). Both are now judged as seen.
