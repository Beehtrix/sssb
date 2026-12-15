---
'@sssb/kit': patch
'@sssb/create': patch
---

### A tour's light waits out a closing dialog, a Back replay runs at the page's pace, and every miss is named

**Kind.** seam

**Action.** optional

**What changed.** Three changes to the static demo's guided tour:

- A step's light no longer counts its target as covered while something of the app's over it is on its way out, such as
  the overlay of a dialog the Next before closed, still fading out. It looks again every frame, for 1.5 s at most, and
  records the miss only if the target is still covered then. Before, a Back replay could reach such a light within the
  dialog's exit and record `(covered)` for a target the viewer would see a moment later.
- A Back replay no longer waits on the engine's 60 ms polls. While it replays, a wait for a target, a text or a read of
  the host's world ends at the page's next change, with the 60 ms poll as a backstop. A Back over the reference app's
  fifteen-step tour went from about 7.4 s to 4.4 s; most of what is left is an actor's own job. At Slow, Normal and Fast
  the tour is paced as before.
- The tour bar and the run report carry `data-miss-list` beside their counts (`data-step-misses`, `data-misses`): every
  miss on a line of its own, with its step, `step 6: spotlight [data-testid="row"] (covered)`. It is there whether or
  not "Show tour problems" is on, and no viewer sees it.

**To adopt.** Nothing is needed. An app's own specs that go Back run faster. A spec that checks the miss count can check
the list instead, so that a failure says what missed:

```ts
await expect(page.getByTestId('tour-bar')).toHaveAttribute('data-miss-list', '')
await expect(page.getByTestId('tour-report')).toHaveAttribute('data-miss-list', '')
```

**Now deletable.** A test's init script that shortens the page's `setTimeout` calls to speed up Back; a spec's step that
turns "Show tour problems" on only to learn which target a step missed.
