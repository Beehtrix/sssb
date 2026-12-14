---
'@sssb/kit': patch
---

### A tour step that lights before its script no longer ends with its target cut off

**Kind.** none

**Action.** none

**What changed.** When a step's target is already on the page and its script only touches what is inside it, the light
comes on before the script. If the target was below the fold, the light's smooth scroll and the script's first scroll
could overlap at Slow and Normal. The later scroll cancelled the earlier one, the target ended under the tour bar, and
the step recorded `(under the tour bar)`. The script now waits for the light to settle (scrolled into view, faded in and
checked), so the one scroll brings the target and everything the script touches into view. Fast was never affected.
