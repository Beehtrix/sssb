---
'@sssb/kit': patch
---

### Tour light and reach: a cut-out spotlight that fades, one scroll at most, fading cards and a foot clearance

**Kind.** seam

**Action.** optional

**What changed.** How a guided tour lights, scrolls and reaches.

- A step's `spotlight` is a hole in one dim layer, kept mounted while the tour runs, with the halo as the hole's ring.
  The target is no longer lifted (`position`, `z-index`), so it shows inside a modal, a sticky header or a transformed
  card. The light fades out and in between targets (about 180 ms, scaled by the speed control, none with reduced
  motion), and glides instead when the next target needs no scroll, both are in view and they are close (centres
  within a third of the viewport's diagonal). A spotlit target something of the app's covers is a miss, `(covered)`.
- The ghost no longer centres everything it touches. A target already in view (below a fixed or sticky header or the
  root's `scroll-padding-top`, and above the tour bar) does not scroll; otherwise there is one move, which settles
  before the cursor goes on.
- A target the tour bar mostly covers is a miss, `(under the tour bar)`, and the ghost never presses a point under the
  bar.
- While a tour runs, the bar's measured height is published on `:root` as `--sssb-tour-clearance`, and removed when the
  tour ends. The Simulator panel uses it to keep its last rows above the bar.
- The stage's cards and the guard's prompt fade in and out with their backdrop.

**To adopt.** Nothing is needed. A footer of the app's own that sticks to the bottom of the viewport would now make a
tour step that presses something in it a miss; let it sit above the bar while a tour runs:

```css
.app-footer {
    bottom: var(--sssb-tour-clearance, 0px);
}
```

A static-demo spec that waited for `tour-spotlight` to appear can keep doing so: it is visible while something is lit,
and for the fade after a light goes out (at presentation speed). To wait for a step's own light, wait for
`data-shown="true"`, which it carries once the light is fully up.

**Now deletable.** A stylesheet that raises a spotlit element's `z-index` or its stacking context so a tour's halo is
not dimmed, and a tour step that adds a `scrollTo` or `scrollTop` only to undo the ghost's centring.
