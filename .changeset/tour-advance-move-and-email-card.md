---
'@sssb/kit': patch
---

### A Next whose advance loads another document enters the next step there; an email card shows the whole body

**Kind.** none

**Action.** none

**What changed.** When a press in a step's `advance` starts loading another document (a form's submit, a plain link),
the tour now waits for the page to go before it enters the next step, so the page that loads enters that step instead of
coming up derailed. The bar stays driving meanwhile; a page that never goes (a 204, a download) enters the step after
15 seconds, as a script's press already waits. The email card's body is no longer cut off: its frame grows to the whole
email, which the card's panel scrolls, and a layout wider than the panel is scaled down to fit. The frame reports its
size through a script the card adds, and the frame's own policy still runs none of the email's scripts. A host page
whose Content-Security-Policy refuses inline scripts keeps the plain fill. A tour engine that unmounts no longer leaves a
timer that sets its state 15 seconds later.
