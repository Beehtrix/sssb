# The demo fill takes an app's own secrets, and plays the product that keeps them

2026-12-19 · `feat/demo-fill-app-secrets` · the plan to close the gaps between simulated mode and real mode, slice 4b

This builds on `2026-12-19-demo-fill.md` (slice 4a), and replaces three of its choices: the provider that took no
source from an app, the "Demo:" button, and a fill with nothing to show, copy or save.

**Why.** An app built on SSSB keeps a secret of its own that a person holds outside it, an encryption key. Its demo
had already built a stand-in for the password manager that keeps that key, on its own unlock and key screens. It
fills the key into the unlock field and offers to save a key the person just created. It shows and copies the key,
which can be a multi-line PEM block. It sits in a frame that says it stands for something outside the app. SSSB's fill
could replace none of it: the value is the app's, which only the app's world holds; it needs a save as well as a fill;
and it needs to look like the app's frame. A second stand-in, written app by app, would drift from SSSB's.

**App kinds, and why not through a seam module.** An app registers kinds of its own, named `app:<name>`, so none can
stand for one of SSSB's (`authenticator-code`, `backup-code`, `setup-code`, `password`). Each kind has the shape SSSB's
own kinds now have, `DemoFillSource`:

- a keeper, the product a real person would hold the secret in: `'authenticator-app'` or `'password-manager'`;
- `entry(secret)`, what the person holds now: the session's own person, or `secret.person` where a field names one;
- an optional `save(secret, value)`, which keeps a secret just handed over, so a later `entry` in the same visit
  finds it.

The kinds reach SSSB as props on the two simulated hosts: `SimulatorHost`'s `demoFill` on a server, and
`DemoShell`'s `demoFill` in the static demo. `DemoFillProvider` merges them with SSSB's own sources. 4a's provider took
no source from an app, for one reason: a source handed over by a field would live in a module every real build loads.
Host props keep that reason. On a server the app passes its kinds from a `'use client'` glue that the locale layout
loads with `import()` behind `isSimulated`, as it already hands the host its own Simulator tabs (`extraTabs`). In the
static demo it passes them from its static entry. Rejected: an `@sssb/app-config/*` export. A seam module is bundled
into modules a real build loads (the simulator seam is read by the fake analytics adapter), so the app's demo code
would ride into every real build; and a seam module cannot reach the static demo's in-memory world, where a static
`entry` must read. Each host's entry is written once, by the app: a server's asks a route of its own under
`src/app/api/simulator/` (404 outside a simulated world); a static demo's reads its world.

`defineDemoFillKinds`, from a new published subpath, `@sssb/kit/components/demo-fill/app-kinds`, makes the value the
hosts take, a branded type that nothing else makes short of a cast. It checks each name, keeper and function, and the
provider checks again, dropping any entry that is not `app:<name>` with a keeper SSSB names, so a cast or plain
JavaScript cannot stand an app's entry in for one of SSSB's kinds. Importing it also marks the module that defines an
app's demo sources, which is what lets a check find that module.

**Save, then fill.** A field offers to keep a new secret with `<DemoFill secret={…} offerToSave={value} />`. The control
offers that only for a kind whose source can `save`. Today none of SSSB's own kinds saves: its codes come from the
world's identity provider. The simulated password of slice 4 will be the first that does: its `entry` will be the
person's password, and its `save` will keep the one they set.

**Show, Copy and Fill.** In fill mode the person's entry is masked until Show. Show, Copy and Fill each ask the source
afresh: an authenticator's code changes, and a secret may have been saved since. A value with line breaks, such as a
PEM key, is shown with them, and Fill hands it over unchanged. One action runs at a time, a save included: a new value offered while one is being kept waits
for it. Save reads "Saved" only while the value offered is the one it kept, so a new value offers Save again. An answer
that arrives after the field has gone is dropped. What the source cannot give is said in a status line: nothing saved,
no new code yet, or a failure, and a shown value it can no longer give (a spent code) is hidden.

**SSSB's default framing: a stand-in named for the product it plays, not a "Demo:" button.** The control is headed
"In Ana's authenticator app" (or "password manager"). Under the heading, one line says it is a demo stand-in, outside
this app, and that a real person would use their own. It sits in the striped frame the tour's cards wear for things
outside the product (`outside-frame-bg`), so an app that themes the tour's frame themes this one too. Reasons:

- It says what the control is: something the person would hold, not part of the product.
- It is the frame SSSB already uses for the world outside the app.
- An app's own stand-in, and SSSB's beside it on the same page, read as one thing.

Rejected: keeping the "Demo:" button for SSSB's codes. It said "demo", but not what a real person would use instead.
Either way, the copy names no panel; a test holds both catalogs to that, and to a stand-in line that says "demo".

**An app's own frame.** `frame` takes the control's parts (`DemoFillParts`): the heading, the stand-in line, the body,
and an id for labelling. The app draws them in a frame of its own, such as its own "outside this app" frame. It keeps
the heading and the stand-in line, which say what plays the keeper. A page can hold more than one control of a kind (an
offer to save a key, then a field that unlocks with it), which a spec or a tour step must tell apart, so `testId` gives
each its own ids (`<testId>-fill`, `-save`, `-show`, `-copy`, `-value`, `-status`, `-frame`). Without it the ids are
4a's, the Fill button's `demo-fill-<kind>` among them.

**The guard, on the app's side.** 4a's kit test reads the kit's own import graph. A new conformance check,
`simulated-only` (`packages/kit/src/testing/conformance/simulated-only.ts`), reads the app's. It starts from the files a
real build loads:

- every routing file under `src/app`, and `src/proxy`, `src/middleware` and `src/instrumentation*`, which Next loads;
- the seam modules SSSB's own real-build code loads by name: every module at the top of `src/app-config`, and
  `db/migrations`, `db/rls-proofs` and `db/schema`. A deeper file there, such as a preset operation's static half,
  which only the static demo loads, is judged only if one of these reaches it.

It follows the app's own imports, and fails if a file so reached loads a simulated-only module:

- `@sssb/kit/components/simulator/*`;
- `@sssb/kit/demo-static/*`, except `tour/start-tour` (a slot made for a real build) and the contract modules, which
  hold only types;
- `@sssb/kit/components/demo-fill/app-kinds`, which every module defining an app's kinds imports.

An `import()` is not followed, since it is how a module is kept to simulated mode. It cannot read whether that
`import()` sits behind `isSimulated`, a type import written with only inline `type` names under
`verbatimModuleSyntax`, a path alias but `@/`, or a workspace package, and its comment says so. Both of SSSB's apps pass. Its first run on the showcase flagged
`start-tour`, which is the reason for the exception above. It was seen to fail: a static import of `SimulatorHost` in
the starter's locale layout turned the starter's suite red, naming the layout, and it went green once restored. The
kit's own test now counts `app-kinds` too. A re-export of it from the sign-in code step turned that test red.

**No caller in SSSB's apps.** Neither of SSSB's apps has a secret of its own that a person keeps: a support desk has
none. Rather than invent one, the kit's tests exercise the whole interface:

- both modes;
- save, then fill;
- a PEM value;
- an app's frame;
- the name checks;
- SSSB's kinds beside an app's.

The app that asked for it is the first caller.
