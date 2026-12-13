---
'@sssb/kit': patch
---

### Tour cards that show something outside the app are framed as outside it

**Kind.** seam

**Action.** optional

**What changed.** The email card and the actor card of a guided tour are drawn in an outside-the-app frame: a dashed,
striped border, an "Outside the app" badge, the place (the email's "Email", the actor's title) and one line on what plays
it in the demo. It is on by default; `outside: false` on `showEmail` or `showActor` drops it, and `outside: { placeKey,
playedByKey }` rewords the place or the line from your catalog. The email card also prints a From line when the host's
`mailFrom` is set, shows To (and From) as `Name <address>`, has a taller body (as tall as the screen leaves room for, up to 520 px, where it was 280 px) in a
wider card, and `show: { sent: false, banner: false }` on `showEmail` drops its Sent time and its "simulated email"
banner. The actor card's log sits inside the frame and its job, the app's own work, outside it. The frame's colours are
four new theme tokens, `--sssb-tour-outside-border`, `--sssb-tour-outside-stripe`, `--sssb-tour-outside-badge-bg` and
`--sssb-tour-outside-badge-fg`.

**To adopt.** Nothing is required. To name your product in the badge, override the kit's `simulator.tourOutsideBadge` in
your own `messages/en.json` and `messages/es.json`. To restyle the frame, set the four properties in your own stylesheet on
`:root` (no `!important`). To keep a card as it was, add `outside: false` to its action (an email card keeps its banner and
its Sent time unless you also pass `show`). Pass `mailFrom` to `DemoShell` and `SimulatorHost` for the From line.

**Now deletable.** A stylesheet that draws a border or a badge around the tour's email and actor cards, and any
`!important` override of them.
