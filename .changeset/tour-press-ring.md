---
'@sssb/kit': patch
---

### The tour's press ring shows on a button of its own colour, and sits on the point pressed

**Kind.** none

**Action.** none

**What changed.** The ring a tour's cursor draws when it presses used to be one colour, so it vanished on a button of
that colour, and it was centred 16 px down and to the right of the point, with the arrow's tip a few pixels off it as
well. The ring now has a white outer edge and, inside it, the arrow's dark, so one of them shows on any background, for
any `--sssb-tour-cursor-ring` colour the app sets. The ring's middle and the arrow's tip are both on the point pressed.
The edges are not a token: an app sees the ring's look change (two thin edges), and no setting for them.
