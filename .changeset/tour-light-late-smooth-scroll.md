---
'@sssb/kit': patch
---

### A tour's light no longer reports a target below the fold as missed when the scroll to it starts late

**Kind.** none

**Action.** none

**What changed.** On a slow or busy machine, the smooth scroll that brings a step's target into view can begin a few
hundred milliseconds after the tour asks for it. The tour used to take the still frames before it for the end of the
scroll, judge the target where it still was, below the fold, and record it as missed (`… (under the tour bar)`), though
the target came into view a moment later. A smooth scroll now counts as started only once the target has moved. One
that shows no movement within half a second is not waited for: the tour jumps to where it was going and judges the
target there, as it already did for a scroll still under way at its time limit.

The light's hole also ends at the top of a footer the app pins above the tour bar. A lit target taller than the room
above such a footer used to take the footer into the hole, lit at full brightness inside the halo as if it were part of
the step; now the footer stays dimmed, and the halo rounds the hole's foot there. A target painted over the footer
(a menu that opens over it), or wholly under it, keeps its whole hole.

**Now deletable.** Code that makes an app's sticky footer static while a tour runs, so the light's hole does not take
it in.
