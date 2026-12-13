---
'@sssb/kit': minor
'@sssb/create': minor
---

### Tours: an opening page, switch scenes, and starting a tour from the app

**Kind.** seam

**Action.** optional

**What changed.** A tour may declare an opening page (`intro: { textKey }`), shown on its built world until the viewer
presses Start, and a step may be a switch scene (`switchTo: { person, reasonKey }`): the cast switcher shows who the
viewer becomes and why, and the cursor picks only after Next. The quick `['switchTo', person]` action stays. A new
public subpath, `@sssb/kit/demo-static/tour/start-tour`, exports `startTour(id)` and `useCanStartTour(id)`, so an app's
own page can start a tour on either host. A spotlight whose script stays inside its target now lights before the script
runs. The tour's own late navigation (a person switch whose route lands a render later) no longer shows the derail
hint. `DemoShell` and `SimulatorHost` take an optional `mailFrom` (`Name <address>`) for the email card's From line,
and `showEmail` takes new optional fields (`show`, `outside`) and `showActor` one (`outside`) for the cards' extras and their
outside-the-app frame, which this release draws (see "Tour cards that show something outside the app are framed as outside
it").

**To adopt.** Nothing is required: existing tours run as before. To use them, add `intro: { textKey: 'tours.myIntro' }`
to a tour, turn a step whose `advance` is only `[['switchTo', 'person-x']]` into
`{ textKey, switchTo: { person: 'person-x', reasonKey: 'tours.whyX' } }` (keep "press Next to" in its narration), and
add both keys to your catalogs. For a start button, `import { startTour, useCanStartTour } from
'@sssb/kit/demo-static/tour/start-tour'` and render the button only while `useCanStartTour('my-tour')` is true. Pass
`mailFrom="Your Product <support@your.domain>"` to `DemoShell` and to `SimulatorHost` to give the email card a From line.

**Now deletable.** A throwaway first step whose only job is an `advance` holding `['switchTo', …]`, and any app code that
opened the Simulator's Tours tab to start a tour for the viewer.
