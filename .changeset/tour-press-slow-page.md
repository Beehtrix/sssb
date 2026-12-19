---
'@sssb/kit': patch
---

### A tour's script press whose page is slow to come is no longer called a miss after 15 seconds

**Kind.** none

**Action.** none

**What changed.** A step whose script presses a link to another document now waits 45 seconds for the page to go before it records the press as the step's miss, where it waited 15. A cold route on a loaded machine can take longer than 15 seconds, and `walkTour` (`@sssb/kit/testing/tour-walk`) failed such a step at once, where it used to wait out its 60-second step timeout. The bar is at rest again after 15 seconds, as before; a page that goes within the 45 resumes the step after the press.
