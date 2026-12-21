---
'@sssb/kit': minor
'@sssb/create': minor
---

### Seams in the static demo's world and the Simulator's actors for an app's demo of its own

**Kind.** seam

**Action.** required

**What changed.** An app with a static demo of its own no longer needs a copy of the demo's state to work around it,
and an app whose actors simulate a counterparty of its own no longer stacks its own panel over the Actors tab:

- `world.markNotificationsRead(ids?)` marks read the signed-in person's notices that `ids` names; without ids, every one,
  as the bell's open does.
- After a reload that ended a tour, the static demo lands on the welcome page, not on the tour's address. The tour's
  address asked a signed-out viewer to sign in.
- `useDemoWorld({ onReset })` may answer a promise, for an app world that takes a while to rebuild. `world.resetWorld()`
  then answers one, settled once the app's rows are back (`void | Promise<void>`: a synchronous `onReset` answers
  nothing, as before). A preset's load replays only after it, a tour that starts from a reset waits for it, and the
  Snapshots tab shows the world busy meanwhile.
- `DemoShell`'s `welcome` may be a function, rendered as a component, given `DemoShellSignedOutContext`: who just signed
  out (`signedOutPerson`, also `world.signedOutPerson`) and a `signIn` through the shell's path, its code step
  included, which the shell drops once the world asks that person no code (`world.awaitsCode`: after a reset, say).
  `signedOut` is given the same context, `signedOutPerson` added.
- `ActorShell`'s `tick` is told `{ manual }`: `true` for a Step the operator pressed, `false` for the loop's own tick
  (`ActorTickContext`, from `@sssb/kit/components/simulator/actor-runtime`). `startPaused` is optional now (default
  false).
- `ActorShell` takes a controlled `paused` with `onPausedChange`: a pause the app holds over every shell shows as
  paused, with Step, not as held, and Pause and Resume ask the app.
- `ActorsApp` takes a `header` above the world strip, a slot's `work` in its card under the process UI, and a world
  strip in the app's words: `world={{ held, summary, heldLabel }}` in place of the jobs' `counts`.

**To adopt.** If you keep a test double of `DemoWorld` of your own, add `signedOutPerson: null` and
`awaitsCode: () => false` to it: it fails to typecheck until it has them. Nothing else, to keep what you have. To use
one, pass it: a `welcome` of `({ signedOutPerson, signIn }) => …`; an `onReset` that answers your world's rebuild;
`markNotificationsRead([id])`; `tick: async (log, { manual }) => …`; `paused` and `onPausedChange` on each `ActorShell`;
`header` on `ActorsApp`, a slot's `work` in its entry of `slots`, and `summary` in `ActorsApp`'s `world`
(`world={{ held, summary, heldLabel }}`). The guide's `ui` topic and `/sssb:new-actor` (`@sssb/create` pins the
plugin) name them.

**Now deletable.** An app's own copy of the demo's state kept to work around it:

- per-notice read flags beside the world's notifications;
- a redirect to the welcome page after a reload that ended a tour;
- a spare world, with a loading page, kept while its own reset runs;
- a wrapper around `world.signOut` that remembers who signed out, for a "back as …";
- a tick that infers a Step from whether `held()` was asked;
- holding every actor through `held` to pause them all;
- a panel stacked above the Actors tab for an actor's work or a header of its own.
