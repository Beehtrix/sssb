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
