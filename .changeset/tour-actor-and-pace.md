---
'@sssb/kit': minor
'@sssb/create': patch
---

### Tour actor card and pace: an actor held until its card is up, one piece of work, a done signal, and Slow, Normal or Fast

**Kind.** seam

**Action.** required

**What changed.** The guided tour's actor card, how it matches a job, and its pace.

- An actor a tour's `showActor` names is held (its autonomous ticks wait) from the tour's start until its card is up,
  on either host, so the card sees the work from its start. `ActorShell` asks the tour before each autonomous tick, and
  shows "held" while it waits.
- The card shows one piece of work: with `job`, the actor's entries about that job (and any noted entry about no job,
  such as an error); without, its work from its first entry about a job until it next finds nothing to do.
  `ActorLogEntry` (and the entry `ActorLog` takes) gains two optional tags, `job` (the job's id) and `idle`, which
  `serviceTick` and `builderTick` set. An actor whose entries carry neither shows its noted entries, with `job` or
  without.
- The card carries `data-done="true"` once its job has ended, or once a card with no job has seen the actor go idle
  after working.
- `showJob` and `showActor`'s `job` take a job in the viewer's tenant and, if it belongs to a team, one of theirs, never
  another tenant's or another team's of the same kind.
- The viewer's Fast switch is now a Slow / Normal / Fast control, on the Tours tab and on the tour bar (on a screen at
  least 480 px wide). A viewer who had Fast on still has it.
- Normal is slower: 700 ms before a click and 1,100 after it (from 500 and 720), 40 ms a typed character (from 26),
  and 900 ms for a card or the switcher's result to stay (from 600 and 700). A switch scene's pick no longer waits for
  the viewer to see the switcher, which has been up since its step began.
- A tour can set its own pace: `pace: { clickRestMs, typeCharMs, dwellMs }` on `TourDefinition`.

**To adopt.** A tour holds every actor a later step shows in a card from the tour's start (and again between two cards
of the same actor) until that card is up, so no step before an actor's card may wait on that actor's work: move such a
wait into the card's own step, after the `showActor`. The kit's catalog drops `simulator.toursFastLabel` and
`simulator.tourBarFast` for `simulator.toursSpeedLabel` and `simulator.tourSpeedFast`: an app that overrode either in
its own catalog renames the key, or the conformance suite's `i18n-partition` check fails it. To wait for an actor card's work in a script, replace a wait on the job card's status
with

```ts
;['expect', '[data-testid="tour-stage-actor"][data-done="true"]']
```

An app's own actor shows one piece of work once its log entries carry `job: <job id>` on each hop and `idle: true` on
the entry that says it found nothing to do. A spec that turned the tour bar's Fast switch off by pressing
`tour-bar-fast` presses `tour-bar-speed-normal` now (`tour-fast` and `tour-bar-fast` remain the Fast options).

**Now deletable.** A `pause` placed before a `showActor` so the actor's first call lands after its card opens, and a
wait on `[data-testid="tour-stage-job"][data-status="completed"]` inside an actor card's step.
