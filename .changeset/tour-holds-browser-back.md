---
'@sssb/kit': patch
---

### A running tour holds the browser's Back and Forward, and asks

**Kind.** none

**Action.** none

**What changed.** While a tour runs, the browser's Back and Forward, and an address edited within the page, no longer
move the page under the tour's bar. The tour holds the move and asks first, in words that name the browser's buttons
and point to Back and Next in the bar: "Continue the tour" stays where it was, and "Leave the tour" ends the tour and
then makes the move. Where the browser gives the page no say in a move within it, the tour stops at once and shows
its derail hint, and Next or "Back to the tour" brings the page back to the step (a replay, where the tour has a start
world to build again) rather than run the step's Next on the wrong page. Where a Back loads another page (a host whose
pages reload), the tour comes up derailed on that page rather than running the step there, and recovers the same way.
A browser without the Navigation API keeps the old behaviour: the move happens, and the tour notices it and shows its
derail hint. The framework catalog has one new key, `simulator.tourGuardBrowserBody`, in English and Spanish; an app
that overrides `simulator.tourGuardBody` in its own catalog may want to override this one too.
