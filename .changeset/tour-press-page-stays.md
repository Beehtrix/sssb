---
'@sssb/kit': patch
---

### A tour script press whose page never leaves is reported as the step's miss

**Kind.** seam

**Action.** optional

**What changed.** When a step's script presses a link and the page stays (a 204, an attachment, a declined reload), the
tour now records the press as the step's miss, naming it and how many later actions did not run, and the step settles
with its light or scene, once 15 seconds have passed with no new page. Before, the rest of the script was dropped with
no miss, and `walkTour` timed out on the step. A link with a `download` attribute is a download, which the tour does
not wait on, and is no miss.

**To adopt.** Nothing, unless one of your tours' scripts presses a link answered with a 204 or an attachment, whose
step now shows a miss on the tour bar and in the run report: give the link a `download` attribute if it downloads, or
end the step's script before the press.
