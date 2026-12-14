---
'@sssb/kit': patch
---

### A tour card's foot no longer covers its content, and an actor's log keeps its size

**Kind.** none

**Action.** none

**What changed.** Three faults in the tour's stage cards are fixed. The Continue row of a card taller than the screen now
reaches the card's lower edge, so the last lines of the content no longer show beneath it. The email card's frame leaves
the tour bar's room clear, so a message that fits does not scroll the card on a 900 px high screen. An actor's card no
longer grows as its log fills: the log is a box of its own height from the first moment (about 200 px, less on a short
screen), the job's timeline under it too, and each follows its newest line unless the viewer has scrolled up to read.
Both boxes can be focused and scrolled with the keyboard.
