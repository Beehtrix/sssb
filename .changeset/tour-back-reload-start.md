---
'@sssb/kit': patch
'@sssb/create': patch
---

### Tour Back replays across a Next that changed the world, and a static demo's reload ends a tour

**Kind.** seam

**Action.** optional

**What changed.** Back works on every step of a tour now. It builds the tour's start world again (its `snapshot`) and
replays the tour to the step before, at full speed under a "Going back…" veil, so that step's targets are there again
whatever the steps after it did. A tour with no `snapshot` cannot replay: its Back returns to where the step began and
runs its script again, and only to a step whose Next changes nothing; across any other Next it is off.

A static demo's reload while a tour runs is asked about first, and one made anyway ends the tour with a notice instead
of resuming its step in a fresh world. A start that is building its world shows "Preparing…" with Exit, and gives up
after 90 seconds, recording the miss. A remount part-way through a step's script carries on after the actions already
run, rather than running the script again, and so does the page a script's link loads on a server host (a link the app
does not take over now ends the script on the page it leaves). `useTours` takes `worldSurvivesReload` (default `true`;
`DemoShell` passes `false`).

**To adopt.** Give each tour in `src/app-config/tours.ts` a `snapshot` (`'reset'` or a demo preset's id), so Back can
replay it: a tour without one keeps Back only across Nexts that change nothing. A script step that follows a link with
more actions should wait there with an `expect` for what its next action needs, since on a server host the rest of the
script runs on the page the link loads. A host of your own that mounts `useTours` over a world kept in the page passes
`useTours({ worldSurvivesReload: false })`. `/sssb:new-tour` describes all three.
