---
'@sssb/kit': minor
'@sssb/create': minor
---

### `walkTour` and the tour bar's settled signal: tour specs read a step's misses once they are all in

**Kind.** scaffold

**Action.** optional

**What changed.** The tour bar carries `data-step-settled`, the step's number once its script has run, its light has a
verdict and a switch scene is up, and absent otherwise. A step's miss count (`data-step-misses`) is 0 when the step
arrives and stays 0 until a miss lands, seconds later for a script that waits for a target that never comes, so a check
that read it on arrival passed steps that missed. `@sssb/kit/testing/e2e` now ships the walk that waits for it:
`walkTour(page, tour)` starts a tour from the Tours tab, waits on each step until it has settled, fails it naming each
miss, and reads the run report at the end, with three watchers on by default, each with its own opt-out (`watchers: {
hiddenPress, ringContrast, typingOutsideLight }`): the ghost pressing an element the viewer cannot see, a click ring (as
drawn: its colour and its two edges) with less than 3:1 against the control it lands on, and the ghost typing outside
the lit target. Its parts are exported too: `startTour`, `runTo`, `onStep`, `waitForStep`, `pressNext`,
`expectStepClean`, `expectReportClean` and `watchTour`. `/sssb:new-tour`'s gate step now writes a spec on `walkTour`
instead of copying two files from SSSB's repository. The Simulator's inbound list marks each status chip with
`data-status`, its value in every locale.

**To adopt.** If your app has tours, replace the body of `tests/demo-static/tours.spec.ts` with a loop over your tours
that calls `await walkTour(page, tour)` after `page.goto(indexUrl)`, from `@sssb/kit/testing/e2e` (`/sssb:new-tour`,
step 8, has the file). Specs about one step import `startTour(page, tour)`, `runTo`, `onStep` and `waitForStep` from
the same subpath; `startTour` takes the tour itself, not `{ id }`. Expect the walk to name misses your old gate passed:
fix them, or wait with `waitForStep` on a step an issue already names. A tour script whose `expectText` needle is UI
copy misses in your other locales: match a value instead (an `expect` on a `data-*` attribute).

**Now deletable.** A copied `tests/demo-static/support/tours.ts` (`startTour`, `onStep`, `runTo`, `expectNoMisses`) or
any helper that polls the bar's `data-step-misses` for 0; a spec's own init scripts that watch the ghost cursor's
presses, its click ring or its typing.
