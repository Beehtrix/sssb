---
'@sssb/kit': minor
'@sssb/create': minor
---

### A tour's presses land early where the page stays put, and a Back replay sets typed fields at once

**Kind.** seam

**Action.** optional

**What changed.** A `click` in a step's `script` now lands a beat after its ring starts (120 ms at Normal, scaled by
the viewer's speed, the new `pressEarlyMs` in the kit's pace table, which
a tour's `pace` does not override), and the ring plays on over the result; before, every
press waited for the ring and a pause (about 1.1 s at Normal). A `click` in a step's `advance`, the Next the viewer
pressed, keeps that pause, so they register it before the page changes. The
click action takes an optional third item, `['click', selector, { lands: 'early' | 'late' }]`, which overrides either
phase for that click. Separately, a tour that replays for Back, or a Next pressed while a field is being typed, now sets
the field's whole value at once, with the one `input` event the last character sent, instead of typing it a character at a
time at a thousandth of the pace; Fast, Normal and Slow still type visibly.

**To adopt.** Nothing is needed. A tour whose script clicks a control and wants the old pause before the press may name
`{ lands: 'late' }` on that click, and an advance click that should land at once may name `{ lands: 'early' }`. An app's
own specs that wait a fixed time after a click in a script step see the result sooner now.
