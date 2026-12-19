---
'@sssb/kit': patch
---

### A tour script press whose page never leaves is reported as the step's miss

**Kind.** none

**Action.** none

**What changed.** When a step's script presses a link and the page stays (a 204, an attachment, a declined reload), the
tour now records the press as the step's miss, naming it and how many later actions did not run, and the step settles
with its light or scene. Before, the rest of the script was dropped with no miss, and `walkTour` timed out on the step.
