---
'@sssb/kit': patch
---

### A tour judges what is in view around an app's own fixed or sticky bars

**Kind.** none

**Action.** none

**What changed.** A tour's ghost and its light decide whether their target is in view by the band between what is pinned
to the top and to the bottom of the viewport. Two things now count right. A fixed or sticky header painted under the
layer the target sits in (a full-screen layer over a sticky header) no longer hides anything of it, so a control near
the top of that layer is pressed rather than recorded as a miss. And an app's own fixed footer, or a sticky one that
sticks to the bottom, sitting above the tour bar at `--sssb-tour-clearance` now ends the band, as does `scroll-padding-bottom` on the
root: a target under it is scrolled clear of it before the tour presses or lights it. A target that still cannot be seen
is a miss named for what covers it: `(under the tour bar)`, `(under a fixed header)` or `(under a fixed footer)`.
