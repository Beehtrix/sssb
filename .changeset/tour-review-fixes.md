---
'@sssb/kit': patch
'@sssb/create': patch
---

### Tour fixes from a whole-branch review: takeovers, reloads, Back, the light, and keyboard and screen-reader reach

**Kind.** seam

**Action.** optional

**What changed.**

- `startTour` stops the tour already running before it builds the new one's world.
- On a server host, a Next whose press reloads the page no longer records misses from the page being replaced, so
  a slow reload no longer fails a correct tour's walkthrough.
- Back no longer returns, on a tour with no start world, into a step that showed an actor at work.
- The spotlight follows its target when the app replaces the lit node.
- A stage card's Continue sits above the tour bar.
- On a screen narrower than 720px the bar gives its narration a row of its own above the buttons.
- The narration and the "Going back…" and "Preparing…" statuses are announced.
- Tab stays among the tour's own controls.
- An app's `accesskey` attributes are set aside while a tour runs, and given back after.
- Focus is no longer left on a disabled button, or dropped to the page when a card's button goes.
- A reader gets an email card's body as text.
- Three new theme tokens: `--sssb-tour-status-warn`, `--sssb-tour-status-bad` and `--sssb-tour-status-ok` (the derail
  hint, a miss, a clean run).

**To adopt.** Nothing is needed. An app that sets a light `--sssb-tour-bar-bg` also sets the three status tokens, so
those lines stay readable on its bar.
