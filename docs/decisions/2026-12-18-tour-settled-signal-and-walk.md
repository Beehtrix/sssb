# A tour step is read once the bar says it has settled, by a walk the kit ships

2026-12-18 · `feat/tour-settled-helpers` · safeinsights/sssb#920

The showcase's tour specs read the bar's `data-step-misses` by polling it for 0, and the count is 0 when a step arrives:
a script that waits for a target that never comes misses after its own deadline, seconds later. So the walk passed steps
that missed. An adopter kept its own walk, which waited from outside on a list of conditions (no veil, light shown,
fields typed, actor done, scene waiting, Next idle), and asked for a kit signal first and helpers on it.

- **The engine says when a step has settled, as a number.** `data-step-settled` on the bar is the 1-based step once its
  entry is over (the wait for a light that goes first, its script, the cards it put up), its light has a verdict (lit
  and checked, or given up), and a switch scene is up or missed; absent during Next's advance, a replay, the opening
  page and a press's unload wait. A step whose script pressed something that should have loaded another document, and
  whose page stayed, never settles: its script was cut at the press and its light never asked, so a walk fails on it. A
  number, not `true`, so a read can never take the step before's settle for this one's. The light reports giving up to
  whoever waits on it, so a target that never came settles its step when the light gives up, not at the wait's cap.
- **The helpers ship in `@sssb/kit/testing/e2e`, seam-free and typed against a structural page.** They take the tour
  from the spec (the entry cannot read the app's seam) and a `TourPage` that a Playwright `Page` satisfies; its page
  functions take `any`, because Playwright types their argument with its own `Unboxed<Arg>`, which no generic outside
  Playwright can match. No Playwright import, no new peer, and the build's guard unchanged but for one allowed file.
  Assertions throw `Error`s naming each miss, from `data-miss-list`, so "Show tour problems" is never needed.
- **The three watchers mean to judge only the ghost's acts.** An untrusted press or input while the bar is driving and
  no veil is up; a press the app makes synchronously inside the ghost's (a hidden file input its handler clicks) is
  skipped, and one it makes later while the bar drives is judged as the ghost's. `hiddenPress` counts a control seen
  when one of its labels is (a Mantine `Switch` puts its test id on a visually hidden input), and does not count opacity
  0 on an element whose opacity has a transition or an animation (one fading in). `ringContrast` judges the ring as
  drawn, its colour and its two edges against the control's fill, because the edges exist so that one of them clears any
  ground: judged on its colour alone, the default yellow ring would fail every white button (1.61:1). It skips a ground
  painted by an image, which it cannot measure. All three are on by default, each with its own opt-out, as the adopter
  asked.
- **Real misses the settled read found were fixed or left to their issue.** The ticket tour's step 4 matched the
  translated word "handled" with `expectText`, which the contract reserves for simulated content: it missed in `es`. It
  now expects the inbound chip's new `data-status`. Step 2's light still misses as covered below 720 px
  (safeinsights/sssb#747); the two specs that walk it there wait for it to settle without reading it (`waitForStep`).
