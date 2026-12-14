---
'@sssb/kit': minor
'@sssb/create': minor
---

### One backdrop held between tour cards, coloured by their kind, and a switch scene that says who is next

**Kind.** seam

**Action.** required

**What changed.** The tour's cards share one backdrop (`data-testid="tour-stage-backdrop"`), held from one card to the
next while the next thing on stage is a card too, so the page no longer comes back up between two cards in a row. It
takes the kind of the card on top: `--sssb-tour-scene-backdrop` (new) behind the opening page and a switch scene,
`--sssb-tour-card-backdrop` (new) behind the email, job and actor cards, and `--sssb-tour-dialog-backdrop` behind the
guard's prompt, which over a card no longer adds a second dim. A scene's or a card's backdrop left unset takes
`--sssb-tour-dialog-backdrop` where the app set it, so an app that set only that one sees what it saw; with none set,
the kit's defaults dim a scene more than a card. A change of kind is a fade of the colour. Cards fade in over 320 ms
and out over 240 ms at Normal (none at Fast or under reduced motion), and the ghost cursor waits for a card to go
before it moves. A card's own `<card>-backdrop` layer still takes the presses around the card, but paints nothing. A
switch scene's heading now names the person once: "You start as {name}" on the tour's first step, "Next, you are
{name}" after, or the scene's own `TourSwitchScene.titleKey` (new, given `{name}`); the catalog keys
`simulator.tourCastTitle` and `simulator.tourCastNext` are removed, and `tourSceneFirst` and `tourSceneNext` are new. A
cast member's address shows only where `TourCastMember.showEmail` (new) is set, on the scene and the opening page.
The pick has a solid accent edge and the others are faded (a grey avatar, muted words), and under 600 px the tiles are
rows. A target the bar still covers is called a miss sooner: the driver's looks again at it jump rather than scroll.

**To adopt.** An app that overrides `simulator.tourCastTitle` or `simulator.tourCastNext` in its catalog deletes the
override (`i18n-partition` fails a key the kit no longer has), and words its scenes with `titleKey` instead. A tour
whose cast's addresses mattered sets `showEmail: true` on those members. An app that wants a scene and a card dimmed
differently sets `--sssb-tour-scene-backdrop` and `--sssb-tour-card-backdrop`; one that set
`--sssb-tour-dialog-backdrop` alone keeps its look. A spec that read the dim's colour or blur from a card's
`<card>-backdrop` (`tour-guard-backdrop`, say) reads `[data-testid="tour-stage-backdrop"]` instead. With every change of this release, the tour adds about 10 kB to
a static demo that includes it (SSSB's own grew from about 1149854 to 1159529 bytes): an app whose
`check:demo-size` budget is close to its demo's size may need to raise it, by its own rule.
