---
'@sssb/kit': patch
---

### A Next whose advance loads another document enters the next step there; an email card shows the whole body

**Kind.** none

**Action.** none

**What changed.** When a press in a step's `advance` starts loading another document (a form's submit, a plain link,
or a handler that assigns the location after a request, before the next step's script presses anything), the page that
loads now enters the next step instead of coming up derailed. The tour waits for the page to go before it enters the next step, with the bar still driving; a page that
never goes (a 204) enters the step after 15 seconds, as a script's press already waits. The email card's body is no
longer cut off: its frame grows to the whole email, which the card's panel scrolls, and a layout wider than the panel
is scaled down to fit. The frame reports its size through a script of the card's own, under a policy that runs none of
the email's scripts; an email the card cannot frame that way, and a host page whose Content-Security-Policy refuses
inline scripts, keep the plain frame. A tour engine that unmounts no longer sets its state afterwards.
