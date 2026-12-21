# The static demo's world seams and the actor shell's controls, as additions an app opts into

2026-12-21 · `feat/demo-seams-and-actors` · safeinsights/sssb#1139, safeinsights/sssb#1140

Each seam is an addition that an app opts into, so an app that does nothing sees what it saw before. The choices:

- **`welcome` takes a function, not a new prop.** It is `ReactNode | ((at) => ReactNode)`, and `signedOut` is given
  the same context (`DemoShellSignedOutContext`). A function is rendered as a component, keyed apart from the
  signed-out screen's, so each may use hooks of its own. Its `signIn` runs the shell's own path, code step included,
  so the welcome route can now show the code step too.
- **`resetWorld()` answers `void | Promise<void>`, not always a promise.** A promise only when the app's `onReset`
  answers a thenable. Always answering one made `act(() => world.resetWorld())`, the pattern the kit's own tests use (and
  an app's may), asynchronous and unflushed: 22 of the kit's tests went red. A synchronous `onReset` keeps the preset
  replay starting in the same tick, as before.
- **A rejected or thrown `onReset` is the app's.** A rejection settles the reset (the world counts it done). A throw
  propagates as before, and the shell clears its busy flag first. An `onReset` that never settles keeps the Snapshots
  tab busy until a reload, as a preset replay that never drains would: an app bug, not a state to recover from.
- **The landing after a tour-ending reload reads the engine's resume marker through one new export,
  `reloadEndedATour`.** The engine itself is unchanged, since another slice of this wave changes it. The shell reads the
  marker as it first renders, before the engine's first effect clears it. A marker of a tour the app no longer
  registers is not counted, as the engine does not count it. The tour-less stand-in (`no-tours.ts`) answers false, and
  its test holds it to every value the shell imports from the engine. The starter's demo failed to build without it.
- **`signedOutPerson` is derived, not stored.** The world keeps the last id that signed out, and looks it up among the
  people it holds on each render. So it is `null` while somebody is signed in, and once that person is erased.
- **`awaitsCode(personId)` joins `DemoWorld`.** It is how the shell drops a code step that a reset (or an erasure)
  made meaningless. A reset can come from anywhere, the app's own controls included, not only from the shell's paths.
  It is a required member, like `signedOutPerson`, so an app's test double of `DemoWorld` gains both. The changeset
  says so and stays `optional`, since nothing else an app has breaks.
- **`ActorShell`'s pause is controlled or not by whether `paused` is given, and one effect applies whichever is
  rendered.** An app that stops passing `paused` leaves the loop as the shell shows it. A press reads the app's value
  as rendered, or the shell's own as it stands, so two presses in one task toggle twice. A loop tick that answers
  `held()` after a pause runs nothing, and a resume during one does not arm a second loop.
- **`ActorsApp`'s world strip is a union, `{ counts } | { summary }`, with an optional `heldLabel`.** Existing callers
  pass `{ held, counts }` unchanged. An app whose actors' work is not SSSB's jobs passes finished words, as slot titles
  already are.
