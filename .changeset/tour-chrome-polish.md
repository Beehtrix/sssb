---
'@sssb/kit': patch
---

### Tour chrome: step-scoped misses, theme tokens, a fixed-height bar, a steady cast switcher and a guarded page

**Kind.** seam

**Action.** optional

**What changed.** Fixes to the guided tour's overlay.

- A viewer no longer sees a tour's misses (a target it did not find). The bar names only the current step's, and only
  while the Tours tab's new "Show tour problems" switch is on (off by default, kept in the browser like the speed); the run
  report then says only that the tour finished. The bar always carries `data-step-misses` and the report
  `data-misses`, which is what a CI walkthrough reads.
- The tour's colours are CSS custom properties, `--sssb-tour-<name>`, each with a default of the tour's own:
  the bar (`bar-bg`, `bar-fg`, `bar-muted`, `bar-border`), the scrim, the halo, the cursor's ring, the dialogs and
  cards (`dialog-bg`, `dialog-fg`, `dialog-muted`, `dialog-border`, `dialog-backdrop`, `tile-bg`, `accent`) and the
  simulated-email banner (`banner-bg`, `banner-fg`).
- The bar has one height, `--sssb-tour-bar-height` (76px): a longer narration scrolls inside it, the derail hint and
  the author's miss lines sit in a strip above it, and the page keeps that much clear under it, plus 24px.
- While a tour runs, the app and the Simulator panel are hidden from assistive technology (`aria-hidden`, the tour's own
  controls outside it), and an `accesskey` chord the page declares is held, as other keys are.
- The job card says a job's status in the Jobs tab's words.
- The cast switcher's tiles keep their size when the cursor picks one, and an address wraps at its `@` and dots rather
  than mid-word.

**To adopt.** Nothing is needed. To restyle the tour, set the properties in the app's own stylesheet, without
`!important`:

```css
:root {
    --sssb-tour-bar-bg: #0b3d2e;
    --sssb-tour-bar-height: 88px;
}
```

A static-demo spec that counts the bar's `tour-miss` elements to fail on a missing target now finds none, because a
viewer's bar no longer lists them, so it passes without checking anything until it is changed: assert `data-step-misses="0"` on `tour-bar` at each step instead, and keep
`data-misses="0"` on `tour-report` at the end. Turn on "Show tour problems" while writing a tour to see what a step did
not find.

**Now deletable.** A stylesheet that overrides the tour's inline colours with `!important` selectors on the bar's
`data-testid`, and a spec that reads the `tour-miss` elements to count misses.
