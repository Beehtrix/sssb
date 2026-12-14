---
'@sssb/kit': minor
'@sssb/create': minor
---

### The tour bar alone moves a tour: no buttons in its cards

**Kind.** seam

**Action.** required

**What changed.** A tour's opening page, its switch scenes and its stage cards (email, job, actor) have no button of
their own: the tour bar's Next moves the tour on everywhere, and it says what comes next: Start on the opening page,
the step's own label where a step names one, Finish on the last step, else Next. Next is held at the width of the
tour's longest label, so Back never moves. While a card is up the focus is on the bar's Next (the cards no longer
hold it), Tab goes round the bar and the card while the card scrolls, Enter goes on and Esc asks. A press on a card or
its backdrop asks whether to leave, as a press on the page does. `TourStep.nextKey` and `TourIntro.nextKey` are new
and optional, and the kit's `simulator.tourStageContinue` is removed. The `/sssb:new-tour` command says all this.

**To adopt.** A spec of your own that presses `tour-intro-start`, `tour-scene-continue` or `tour-stage-continue`
presses `tour-next` instead:

```ts
await page.getByTestId('tour-next').click()
```

A spec that waits for a switch scene to wait for Next reads `data-waiting="true"` on its `tour-scene-reason`. If your
catalog overrides `simulator.tourStageContinue`, delete that key: `i18n-partition` fails an override of a key the kit
no longer has. To give a step's Next your own word, add `nextKey: 'namespace.key'` to the step in
`src/app-config/tours.ts` (or to `intro` for the opening page's Start), with the text in your catalog in every
language, under 20 letters so it shares a phone's bar with Exit and Back. `simulator.tourIntroHow`, the opening page's line on how
a tour works, is reworded for the bar's button: an app that overrides it rewords its own text too, which
`i18n-partition` cannot tell you, since the key is kept.

**Now deletable.** A spec helper that presses a tour card's own Start or Continue button before falling back to the
bar's Next.
