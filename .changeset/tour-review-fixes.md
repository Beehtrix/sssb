---
'@sssb/kit': patch
---

### The tour bar keeps a keyboard's place, and a held Enter runs one step

**Kind.** none

**Action.** none

**What changed.** Fixes from the review of this release's tour changes, with no change to the API:

- The tour bar gives the focus back to the button the viewer was on (Next, or Back after a replay) when pressing it had disabled it. A keyboard or screen-reader user on a step with no card no longer has to start again from the page.
- A held Enter on Next runs one step, not step after step.
- Esc on the bar offers to leave the tour whether or not a card is up, as it does on the page.
- The report's Dismiss takes the focus when "Leave the tour" was pressed by keyboard while the prompt fades.
- `data-driving` stays on the bar while a script's press loads another document, so a spec that waits for it to clear does not read the outgoing page as at rest.
- The opening page never shows `data-driving` from a step that is still unwinding.
