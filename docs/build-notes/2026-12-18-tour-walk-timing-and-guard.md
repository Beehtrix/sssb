# What the settled tour walk costs, and what the e2e entry's guard allows

2026-12-18 · `feat/tour-settled-helpers` · safeinsights/sssb#920

- **Time.** Measured locally 2026-12-18, Desktop Chrome (1280 by 720) at Fast, in three full runs of the static-demo
  suite (89 specs, 4 workers): the ticket tour's walk in `tours.spec.ts` took 9.7 to 10.4 s with the settled read and
  the watchers, and the suite 1.8 to 2.7 min. The old helper's time was not measured beside it.
- **A late miss is caught.** With step 2's `expectText` pointed at a selector that does not exist, the walk failed at
  step 2 naming it (Desktop Chrome, 1280 by 720); #920 measured the old helper passing the same break;
  `apps/showcase/tests/demo-static/tour-walk.spec.ts` keeps that case (by renaming the list in the page) and a ring with
  no contrast, both expected to fail.
- **The e2e entry's guard bans references to `window`, `globalThis` and `self` in the emitted file.** Page functions
  that Playwright serializes still run in the page, so the watchers use `document`, `getComputedStyle` and a bare call
  to the exposed binding (`__sssbTourWatchFault`), which the guard does not read as a loader. Reaching `window` through
  `document.defaultView` would pass the guard and defeat its intent: do not.
- **A watcher's first false alarm was a Mantine `Switch`.** Its `data-testid` lands on the native input, which is
  visually hidden; the viewer sees the label, and a control with a visible label now counts as seen. The second came
  once, under four workers only: a press on the team switcher's menu item (`org-switcher-item-platform`) judged hidden,
  before the fault said why. Its cause was not captured; the likeliest is the dropdown's fade-in, so opacity 0 under a
  transition or an animation no longer counts, and the fault now names its reason. The three full runs after that change
  raised no fault.
