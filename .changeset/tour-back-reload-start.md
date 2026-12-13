---
'@sssb/kit': patch
'@sssb/create': patch
---

### Tour Back replays across a Next that changed the world, and a static demo's reload ends a tour

**Kind.** seam

**Action.** optional

**What changed.** Back works on every step of a tour now:

- To a step whose Next changes nothing, Back returns to where that step began and runs its script again.
- To a step whose Next changed the world, Back builds the tour's start world again (its `snapshot`) and replays the
  tour to that step at full speed, under a "Going back…" veil.
- A tour with no `snapshot` cannot replay, so Back is off across such a Next.

A static demo's reload while a tour runs is asked about first, and one made anyway ends the tour with a notice instead
of resuming its step in a fresh world. A start that is building its world shows "Preparing…" with Exit, and gives up
after 90 seconds, recording the miss. A remount part-way through a step's script carries on after the actions already
run, rather than running the script again. `useTours` takes `worldSurvivesReload` (default `true`; `DemoShell` passes
`false`).

**To adopt.** Give each tour in `src/app-config/tours.ts` a `snapshot` (`'reset'` or a demo preset's id), so Back can
replay it: a tour without one keeps Back only across Nexts that change nothing. A host of your own that mounts
`useTours` over a world kept in the page passes `useTours({ worldSurvivesReload: false })`. `/sssb:new-tour` describes
both.
