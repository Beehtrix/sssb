---
description: Add a scripted Simulator walkthrough (tour) registered through the app-config seam
argument-hint: <the story the tour tells>
---

Write a Simulator tour for: $ARGUMENTS

**The app** is the directory the workspace root `package.json` lists in `sssb.apps` (with more than one, the one
the request names, or ask). Paths below are relative to that directory; run `pnpm` scripts from the workspace root.
SSSB's reference app is cited by URL, where `<ref>` is the commit your project's Claude Code settings pin the `sssb`
marketplace to (in SSSB's own repository, read its local showcase app instead).

A tour is a scripted walkthrough: a ghost cursor drives the REAL screens while a bar narrates, so the single-file
demo (`pnpm build:demo-static` builds it) can be watched instead of read about. The _engine_ is the framework's
(`@sssb/kit/demo-static/tour/contracts` and `@sssb/kit/demo-static/tour/use-tours`, with the Simulator's Tours tab);
each tour is app content. A tour runs from the Tours tab on both of a generated app's Simulators: on its own `pnpm dev`
(SSSB's host) and in the static demo.

1. **Register** in `src/app-config/tours.ts`: add a `TourDefinition` (`@sssb/kit/demo-static/tour/contracts`) with
   `id`, `titleKey`, `summaryKey`, usually `snapshot: 'reset'` or the id of a demo preset (`presets` in
   `src/app-config/presets.ts`, written with `/sssb:new-preset`) when the story should open mid-shift. Both work on
   every host. A saved snapshot's name does not: snapshots are saved on a server, through the Snapshots tab on
   `pnpm dev`; the static demo's Snapshots tab saves none, and such a tour fails the `file://` walkthrough gate. Then its
   steps. An app with no tours renders no Tours tab at all, so an empty `tours` is a real off-switch.

    **With the first tour, build the engine into the static demo.** If your `vite.demo.config.ts` calls
    `staticDemoConfig({ appDir: __dirname, tours: false })` (an app generated with it does), the engine is left out of
    the single-file demo while `tours` is empty. Remove `tours: false` in the same change, and delete
    `tests/demo-static/no-tours.spec.ts` if you have it, which holds the engine out. A tour registered while the option is set fails the static demo as it renders, with an error
    naming the option.

2. **Narration** goes in the APP catalog (`messages/en.json` and `messages/es.json`, a `tours` namespace listed in
   `APP_NAMESPACES` in `src/app-config/messages.ts`), referenced by FULLY-QUALIFIED key (`tours.myTourStep1`). Both
   locales, key-identical (the conformance suite holds it). `<b>` works (next-intl rich text): bold the one term per
   step that matters. Typed content (an email subject the tour types) is simulated DATA, not UI copy: it stays in
   one language, like the seed.
3. **Pacing is the craft**, and these rules make a tour watchable rather than a screencast:
    - **Every submission goes in `advance`**, never in `script`: the world changes when the viewer presses Next.
      Form-filling and typing go in `script`, and the narration says "read it, then press Next to send it".
    - **One idea per step**, 1 to 3 sentences, 8 to 20 steps. An aftermath (the row appearing, the delivery
      landing) gets its OWN step.
    - **Navigate by clicking real nav**, so a viewer learns how they would get there themselves.
    - **`spotlight` at most one target per step.** It lights after the step's script finishes, so it can point at
      something the script had to go and reveal. When the target is already on screen and everything the script
      touches is inside it (a form the script fills), it lights first instead, so the viewer watches the typing in the
      light; that is automatic.
    - **Open with an opening page** for a tour a newcomer starts cold: `intro: { textKey }` on the tour shows its title,
      summary, cast, length and your text, with a line on how a tour works, and waits for the bar's Next, which says
      Start (`intro: { textKey, nextKey }` gives it your own word). Back from step 1 returns to it.
    - **The bar alone moves a tour**: no stage card has a button (the guard's prompt keeps its two). `nextKey: 'namespace.key'` on a step makes the bar's Next say
      what it does there ("Send the request"); without it Next says Next, and Finish on the last step. Keep a label
      under 20 letters, in every language: at 390 px Exit, Back and Next share one row, and Next is as wide as the
      tour's longest label on every step. A spec moves the tour with `tour-next`.
    - End with "everything you just watched is yours to click now".
4. **Drive targets**: reuse the `data-testid` already on the element; those are role-named and stable. Add
   `data-tour="…"` ONLY where nothing stable exists, naming the ROLE, not the styling (a testid that carries a row
   id differs between the server and the static twin). The Simulator's own controls are driven with
   `['panel', tab]`, which expands the panel if collapsed and is idempotent. A Mantine combobox keeps its closed
   dropdowns mounted (hidden), so scope an option to the open one:
   `'[data-combobox-option][value="x"]:not([style*="display: none"] *)'`.
    - **When a click lands.** A `click` in a step's `script` lands early, a beat after its ring starts (120 ms at
      Normal), and the ring plays on over the result; a `click` in an `advance` lands late, after the ring and a pause
      (about 1.1 s at Normal), so the viewer registers it before the page changes. `lands: 'early'` or `'late'` as a
      click's third element (`['click', selector, { lands: 'early' }]`) overrides that for one click. The rest after a click (`pace.clickRestMs`) counts from the press either
      way. While a tour replays for Back, or the viewer presses Next mid-type, a `type` action sets the whole value at
      once.
5. **Assert as you go**: `['expect', sel]` and `['expectText', sel, text]` turn the tour into a test. Put one after
   every beat that produced something.
6. **Show what the world did, over the app**, rather than sending the viewer into the Simulator panel. A tour may
   declare a `cast` (seed person ids, each with a `roleKey`), the `tabs` it uses and the job kinds it is about
   (`focus: { jobs }`); then:
    - **Becoming someone is a step of its own**: `switchTo: { person: 'person-…', reasonKey: 'namespace.key' }` on a
      step (the switch scene). The cast switcher comes up with that person picked, its heading naming them, and your
      reason under it, and waits; on Next the cursor picks the tile and the switch runs through the Simulator's own path.
      The heading is the kit's "You start as {name}" on the tour's first step and "Next, you are {name}" on a later one;
      `titleKey: 'namespace.key'` gives it your own words, with `{name}` the name on the tile. Give the step a `nextKey`
      ("Become Dana") and have its narration name it. A switch step has no `spotlight` and no card. Prefer it: a viewer
      learns who they become, and why.
    - A cast member's tile shows their name, their part (`roleKey`) and, only where you set `showEmail: true` on them,
      their address; on a screen under 600px the tiles are rows. The opening page lists the cast the same way.
    - `['switchTo', 'person-…']` (in `advance` only) is the quick switch, for one inside an `advance` beside other work.
    - `['showEmail', { to: 'person-…', subject: '…' }]` shows an email the world sent: `to` a seed person id or an
      address, `subject` a piece of its subject (simulated data, like typed content). `show: { sent: false }` drops its
      time and `show: { banner: false }` its "simulated email" cue. Its From line is the `mailFrom` your app passes to
      `DemoShell` and to `SimulatorHost` (`Name <address>`); without it there is none.
    - `['showJob', 'kind']` shows a job of that kind, live, in the viewer's tenant and, if it belongs to a team, one
      of theirs; follow it with `['expect', '[data-testid="tour-stage-job"][data-status="completed"]']` to wait for
      its end.
    - `['showActor', { actor: 'id', titleKey: 'namespace.key', job: 'kind' }]` shows one of the app's actors
      (`src/app-config/actors.ts`, titled from the app catalog) at work, and the job it works. The tour holds that
      actor from its start until the card is up, so the card sees the work begin, and no step before the card may wait
      on that actor's work (put such a wait after the `showActor`). With `job`, the card shows the actor's
      entries about that job (and any noted entry about no job, such as an error); without it, its work from its first entry about a job until it next finds
      nothing to do. Follow it with `['expect', '[data-testid="tour-stage-actor"][data-done="true"]']` to wait until
      that work is done, on either host. An actor built on `serviceTick` or `builderTick` tags its entries already;
      your own actor's log entries can carry `job` (the job's id) and `idle: true` the same way, and one that tags
      nothing shows its noted entries, and reports done only when its card's `job` ends.
    - Every card is a frame round one panel, with a label in its top edge, so a viewer never takes it for your app's own
      dialog: the opening page, the switch scene, the job card and the guard's prompt wear the tour's plain frame,
      labelled "Guided tour" (override the kit's `simulator.tourFrameLabel` to reword it). The email and actor cards show
      something outside the product, so they wear the striped outside frame instead: its label is the "Outside the app"
      badge, and the panel is headed by the place (the email card's "Email", the actor card's title) with a line on what
      plays it in the demo. An actor card's job sits under it in a second, plain frame. `outside: { placeKey, playedByKey }`
      on the action rewords the place or the line from your catalog (an actor card's place IS its heading: with a
      `placeKey`, its `titleKey` is not shown, so give the place the words you want there), and `outside: false` gives the card
      the plain frame. To name your product in the badge, override the kit's `simulator.tourOutsideBadge` in your own
      catalog. The frame never scrolls: on a small screen the panel scrolls inside it.

    A show action takes only a row its step's own Next made (Back shows the same one again), so put it in the step
    right AFTER the Next that caused it; one that never arrives is a miss, and so is one the engine cannot tell apart
    (a step whose Next reset the world). Its card stays up until the step ends (Next takes it down before
    the step's `advance` runs), and a step with a card has no `spotlight` (that is a miss too).

    `hideSimulator: true` hides the Simulator's pill while the tour runs, for a tour told through these cards: the tour
    bar's Simulator button opens the panel, and a `panel` action still works through it.

    While a tour runs, a shield keeps the viewer's clicks and keys off the app and the Simulator panel: a click on the
    element the step's Next would click counts as Next, and so does a click in the light of a show-only step (a
    `spotlight`, and no `advance` or `switchTo`), but on a link, button or other control inside that light, which gets
    the click as the tour's own presses do (a `click` event, not a pointer press); any other click (on a card or its backdrop too, or a field in the light) asks whether to leave, Enter is
    Next and Esc offers to leave. A control in a show-only light that changes the world without moving the page (a
    Delete, a create) does so under the tour, which carries on and may miss later: light no such control on a
    show-only step. While a card is up the focus is on the bar's Next. A test of your own that clicks the app while a tour runs must leave the tour first (`tour-exit`).

    **Start a tour from your own page** (a "Take the tour" button): `startTour(id)` and `useCanStartTour(id)` from
    `@sssb/kit/demo-static/tour/start-tour`. Show the button only while `useCanStartTour` answers true: that is only on
    a page with a simulated host's Simulator, never in a real deployment, where `startTour` does nothing.

    **React to a tour from your own code**: `useRunningTour()` from `@sssb/kit/demo-static/tour/running-tour` reads the
    running tour (`{ id, step, total }`, `step` 0 on its opening page, or null), and `DemoShell`'s
    `onTourEnd({ tourId, finished })` hears its end, after the commit that ends it, so it may `startTour` the next one.
    The tour bar carries the running tour's id as `data-tour-id`. Never read the engine's sessionStorage marker or watch
    its bar for these: they change between releases.

    **Back** returns one step. It builds the tour's start world again (its `snapshot`) and replays the tour to that
    step, every script and every `advance`, at full speed under a "Going back…" veil, so the step's targets are there
    again whatever the steps after it did (a closed panel, a toggled row, a submission). A replay to a late step takes as
    long as the world takes to catch up (an actor finishing its job). A tour with no `snapshot` cannot replay: its Back
    goes back to where the step began and runs its script again, and only to a step whose Next changes nothing; across
    any other Next it is off. Give every tour a `snapshot`. A replay re-sends what the tour's Nexts send (its mail, its
    jobs), in the rebuilt world, as the first pass did.

7. **Reload safety.** On the server host (the Simulator on `pnpm dev`) a snapshot restore, a feature-flag flip and a
   person switch all reload the page. The engine resumes from a sessionStorage marker written at the `advance`
   boundary, so anything that reloads belongs in `advance`. A `script` whose own navigation remounts the page carries
   on after the actions it had run, and so does the page a script's link loads (a link the app does not take over ends
   the script on the page it leaves, so wait there with an `expect` for what the next action needs); after any other
   reload, or once the page has moved, the script runs from the top, so anything in a `script` must still be safe to
   re-run. In the static demo the world lives in the page: while a tour runs the browser asks before a reload, and a
   reload made anyway ends the tour, with a notice, rather than resuming it in a fresh world. Writing tours this way
   from the start costs nothing in either.
8. **The gate**: a static-demo spec that walks EVERY registered tour to its last step from `file://`, as a viewer does,
   and fails the step that misses. The app was generated without one, because it had no tours: with your first, create
   `tests/demo-static/tours.spec.ts` (in place of `tests/demo-static/no-tours.spec.ts`):

    ```ts
    import path from 'node:path'
    import { test } from '@playwright/test'
    import { walkTour } from '@sssb/kit/testing/e2e'
    import { tours } from '../../src/app-config/tours'

    const indexUrl = `file://${path.resolve(__dirname, '../../dist-demo/index.html')}`

    for (const tour of tours) {
        test(`tour "${tour.id}" runs to its end, missing nothing`, async ({ page }) => {
            // 45 s a step: Playwright's own 30 s per test is too little for a long tour on a busy runner.
            test.setTimeout(tour.steps.length * 45_000)
            await page.goto(indexUrl)
            await walkTour(page, tour)
        })
    }
    ```

    It reads your registry, so it needs no editing for later tours. On CI it runs with at most 2 workers, or tours
    starve and miss their targets: the generated app's `playwright.demo.config.ts` sets
    `...(process.env['CI'] ? { workers: 2 } : {})`; keep it, or add it to a config written before it. Run it with
    `pnpm build:demo-static && pnpm e2e:demo-static`. `walkTour` starts the tour from the Tours tab at Fast, waits on
    each step until the bar says it has SETTLED (its script has run, its light has a verdict, a switch scene is up),
    then reads its misses once and fails naming each; at the end it reads the run report. A step's own checks go in its
    `onStep` option, which runs on each settled step before Next. It also installs three watchers, each on by default, which fail the step on what a
    miss count cannot see: the ghost pressing an element the viewer cannot see (`hiddenPress`), a click ring with less
    than 3:1 against the control it lands on (`ringContrast`), and the ghost typing outside the lit target
    (`typingOutsideLight`). The ring is judged as drawn, its colour and its two edges, against the control's background
    colour (a control painted with an image is skipped). Turn a watcher off only with a reason you write beside it:
    `walkTour(page, tour, { watchers: { ringContrast: false } })`. A spec about one step uses the parts:
    `startTour(page, tour)`, `runTo(page, step)`, `onStep(page, step)` (settled, nothing missed, no watcher's fault),
    `waitForStep(page, step)` (settled, nothing read, for a step an issue already names), `expectStepClean(page)` and
    `expectReportClean(page)`, all from `@sssb/kit/testing/e2e`. A viewer is shown none of a tour's misses (a target it
    did not find): they would only see a tour that looks broken. The bar always carries `data-step-misses` (the current
    step's count) and the report `data-misses` (the run's), and beside each count `data-miss-list` names every miss on a
    line of its own (`step 6: spotlight [data-testid="row"] (covered)`), which is what the walk reads. The count is 0
    when a step arrives and stays 0 until a miss lands, seconds later for a script that waits for a target that never
    comes, so read it only once the bar's `data-step-settled` is the step's number (the walk does). Neither names a miss
    on screen until you turn on the Tours tab's **Show tour problems** (kept in the browser). Turn it on while you write
    a tour: the bar then names what the step did not find, in a strip above it, and the report lists everything. A
    target the step did find but could not bring into view says what covered it: "(under the tour bar)", "(under a fixed
    header)" or "(under a fixed footer)", the app's own bars counted. While a tour runs, the browser's Back and Forward
    ask the viewer first, so a spec that presses them sees the guard prompt (`tour-guard`) rather than another page.
    While the tour moves the page, the tour bar (`data-testid="tour-bar"`) carries `data-driving="true"`: through a
    step's wait for its light, its script, Next's advance, a Back replay and a press that loads another document. A spec
    that clicks the page waits for the step to settle first (`waitForStep`), which comes after `data-driving` clears and
    after the light's verdict.

9. **Make the bar look like the app** with the tour's theme tokens: custom properties you set in the app's own stylesheet
   (on `:root`, say), without `!important`. A property you leave unset takes the tour's own default:
    - the bar: `--sssb-tour-bar-bg`, `--sssb-tour-bar-fg`, `--sssb-tour-bar-muted`, `--sssb-tour-bar-border`, and
      `--sssb-tour-bar-height` (default `76px`), the bar's whole height on every step. A longer narration scrolls inside
      it, and what a step says besides the narration (the derail hint, a miss) sits in a strip above it. The page keeps
      that much clear under the bar, so size it for two lines of narration and no more (on a screen narrower than 720px
      the narration takes a row of its own above the buttons, and the bar grows to hold both);
    - the bar's status lines: `--sssb-tour-status-warn` (the derail hint), `--sssb-tour-status-bad` (a miss) and
      `--sssb-tour-status-ok` (a clean run), set with the bar's colours, since they are drawn on it;
    - the page: `--sssb-tour-scrim` (the dim behind a spotlight), `--sssb-tour-halo` (the ring on the target) and
      `--sssb-tour-cursor-ring` (the click's ring);
    - the dialogs and cards: `--sssb-tour-dialog-bg`, `--sssb-tour-dialog-fg`, `--sssb-tour-dialog-muted` and
      `--sssb-tour-dialog-border` (the panel inside each card's frame), `--sssb-tour-tile-bg` (the cast switcher's tiles),
      `--sssb-tour-accent` (the pick's edge and the "Now" on the current person's tile), `--sssb-tour-banner-bg` with
      `--sssb-tour-banner-fg` (the simulated-email banner);
    - the dim behind the cards: one backdrop, held from one card to the next and coloured by the kind on top:
      `--sssb-tour-scene-backdrop` (the opening page and a switch scene), `--sssb-tour-card-backdrop` (the email, job
      and actor cards) and `--sssb-tour-dialog-backdrop` (the guard's prompt, and the "Going back…" veil). A scene's or a
      card's left unset takes `--sssb-tour-dialog-backdrop` if you set that, else the kit's own (the scene darker);
    - the frames round the cards: `--sssb-tour-frame-bg` (the tour's plain frame) with `--sssb-tour-frame-label-fg`
      (its label), and `--sssb-tour-outside-frame-bg` (the outside-the-app frame, stripes by default) with
      `--sssb-tour-outside-badge-bg` and `--sssb-tour-outside-badge-fg` (its "Outside the app" badge). The two frame
      backgrounds are CSS `background` values, so a gradient or an image is one value. Pick a frame that your own dialogs
      never wear, so a viewer can tell the tour's card from your app asking something of them.

10. **Pace.** The viewer picks Slow, Normal or Fast on the Tours tab (and on the tour bar, on a screen wide enough).
    A tour that should read slower or quicker than the kit's Normal sets its own, in milliseconds at Normal:
    `pace: { clickRestMs, typeCharMs, dwellMs }` on the tour (the rest after each click, each typed character, and how
    long a card or the switcher's result stays; 1,100, 40 and 900 by default). The viewer's speed still scales it.

11. **Watch it yourself** at presentation speed (in the static demo, Simulator → Tours → Start, Speed at Normal) before
    calling it done. A tour
    that passes CI can still be unreadable; the fast run proves the selectors, your eyes prove the story. Then check
    the demo size budget (`pnpm check:demo-size`): the first tour brings the engine back into the demo, tens of
    kilobytes, so raise the number if it asks, as `DEMO-SIZE.md` says. Finish with `pnpm verify`.
