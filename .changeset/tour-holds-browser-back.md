---
'@sssb/kit': patch
---

### A running tour holds the browser's Back and Forward, and asks

**Kind.** none

**Action.** none

**What changed.** While a tour runs, the browser's Back and Forward, and an address edited within the page, no longer
move the page under the tour's bar. The tour holds the move and asks first, in words that name the browser's buttons
and point to Back and Next in the bar: "Continue the tour" stays where it was, and "Leave the tour" ends the tour and
then makes the move. Where the browser will not let the page hold a move (it reloads the page, or the browser gives
the page no say), the tour stops at once and shows its derail hint, and Next or "Back to the tour" brings the page
back to the step (a replay, where the tour has a start world to build again) rather than run the step's Next on the
wrong page. A host that reloads on a Back resumes the step derailed rather than running it on the page it lands on.
The framework catalog has one new key, `simulator.tourGuardBrowserBody`, in English and Spanish; an app that
overrides the framework's catalog for another language translates it there.
