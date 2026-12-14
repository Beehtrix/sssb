---
'@sssb/kit': patch
---

### The tour bar keeps a keyboard's place, and a held Enter runs one step

**Kind.** none

**Action.** none

**What changed.** Fixes from the review of this release's tour changes, with no change to the API:

- The tour bar gives the focus back to the control the viewer was on (Next, or Back after a replay) once the tour is at rest, when it was lost: its press had disabled it, or a step's script typed in the app and let go. A keyboard or screen-reader user no longer has to start again from the page. If that control is gone or still disabled, Next takes the focus.
- A held Enter on Next runs one step, not step after step.
- Esc on the bar offers to leave the tour whether or not a card is up, as it does on the page.
- The report's Dismiss takes the focus when "Leave the tour" was pressed by keyboard while the prompt fades.
- `data-driving` stays on the bar while a script's press loads another document, so a spec that waits for it to clear does not read the outgoing page as at rest. If the document never comes (a 204, a download, a declined `beforeunload`), it clears after 15 seconds.
- The opening page never shows `data-driving` from a step that is still unwinding.
