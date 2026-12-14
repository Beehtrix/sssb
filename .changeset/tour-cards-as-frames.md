---
'@sssb/kit': minor
'@sssb/create': minor
---

### Every tour card is a frame with a label in its top edge

**Kind.** seam

**Action.** required

**What changed.** Each of the tour's cards (the opening page, the switch scene, the email, job and actor cards, and the
guard's prompt) is now a thick frame round one panel, with a label in the frame's top edge, so a viewer can tell the
tour's card from the app's own dialog however the panel is coloured. The tour's own cards wear a plain frame labelled
"Guided tour" (`simulator.tourFrameLabel`). The email and actor cards wear the striped outside-the-app frame instead,
which is now the card itself rather than a box inside it: its label is the "Outside the app" badge, and the panel is
headed by the place (the email's "Email", the actor's title) with the played-by line under it. An actor card's job sits
under it in a second, plain frame. The frame never scrolls; the panel scrolls inside it, and the email's body fills
the panel. The dialog is named by the label and the heading together. `--sssb-tour-dialog-bg`, `-fg` and `-border` now
colour the panel. Three theme tokens are new: `--sssb-tour-frame-bg`, `--sssb-tour-frame-label-fg` and
`--sssb-tour-outside-frame-bg` (the two backgrounds are CSS `background` values, so stripes or an image are one value).
`--sssb-tour-outside-border` and `--sssb-tour-outside-stripe` are removed, and so is the catalog key
`simulator.tourEmailTitle` ("An email goes out"), whose heading the place replaces. The test ids an app's specs read
are kept: `tour-outside-frame`, `tour-outside-badge`, `tour-outside-place` and `tour-outside-played-by`. A stage card's
Tab stop, when it scrolls, is now its panel (`<card test id>-panel`) rather than the card. The actor card's log rows
keep their nodes as a full log drops its oldest entry, so its live region reads only the new line.

**To adopt.** An app that overrides `simulator.tourEmailTitle` in its catalog deletes that override (`i18n-partition`
fails a key the kit no longer has). An app that set `--sssb-tour-outside-border` or `--sssb-tour-outside-stripe` moves
its look to `--sssb-tour-outside-frame-bg`, for example
`--sssb-tour-outside-frame-bg: repeating-linear-gradient(135deg, #9775fa 0 10px, #b197fc 10px 20px);`. An app that
coloured the cards with `--sssb-tour-dialog-*` may set `--sssb-tour-frame-bg` and `--sssb-tour-frame-label-fg` to a
frame its own dialogs never wear. To reword the plain frame's label, override `simulator.tourFrameLabel`. A spec that
read a card's `tabindex` to see that it scrolls reads the card's panel (`[data-testid="<card>-panel"]`) instead. An actor
card whose action gives `outside: { placeKey }` is now headed by that place, and its `titleKey` is not shown (before,
the title headed the card and the place sat inside the frame): put the words the card should lead with in the place, or
drop the `placeKey` to keep the title.
