---
'@sssb/kit': minor
---

### A new `simulated-only` check, and the demo fill takes an app's own secrets and plays the product that keeps them

**Kind.** seam

**Action.** required

**What changed.**

- **Default look.** In a simulated world, the demo fill beside a secret field is now a stand-in for the product the
  person would keep the secret in: "In Ana's authenticator app", or "password manager". It says plainly that it is
  the demo's stand-in, outside the app. The secret is masked, with Show, Copy and Fill, and a value with line breaks
  (a PEM key) keeps them.
- **App kinds.** An app's own secret can now use it. Make a kind named `app:<name>` with `defineDemoFillKinds`, from
  the new subpath `@sssb/kit/components/demo-fill/app-kinds`. Each kind has an `entry` from the app's simulated
  world, and an optional `save` that keeps a secret the person was just given for a later fill in the same visit.
  Hand the kinds to `SimulatorHost` and `DemoShell` as `demoFill`.
- **Save offer.** `<DemoFill … offerToSave={value} />` offers to save a new secret.
- **Own frame.** `frame` draws the control in a frame of the app's own.
- **New check.** The new conformance check `simulated-only` fails a routing file under `src/app`, `src/proxy`,
  `src/middleware`, `src/instrumentation*`, or a seam module SSSB loads (the top of `src/app-config`, and its
  `db/migrations`, `db/rls-proofs` and `db/schema`), that reaches a simulated-only module of SSSB's by a static import:
  `@sssb/kit/components/simulator/*`, `@sssb/kit/demo-static/*` (but its `tour/start-tour` slot and its contracts)
  or `@sssb/kit/components/demo-fill/app-kinds`.

**To adopt.**

- **If `simulated-only` fails**, load the module it names with `import()` behind `isSimulated`, from a module of its
  own, as the locale layout loads `SimulatorHost`.
- **To fill a secret of your own:**
    1. Define its kind: `defineDemoFillKinds({ 'app:<name>': { keeper: 'password-manager', entry, save } })`.
    2. Pass the kinds to the Simulator from a client glue of your own, since the generated app has none: a
       `'use client'` module (`src/app/[locale]/simulator-glue.tsx`, say) that imports the kinds and `SimulatorHost`
       and renders `<SimulatorHost locale={locale} nonce={nonce} demoFill={kinds}>`. The locale layout's
       `SimulatorChrome` then loads that glue with `import()` behind `isSimulated`, where it loads `SimulatorHost`
       now. Never pass `demoFill` from the layout itself: the kinds hold functions, which cannot cross from a server
       layout to the client host, and a static import of their module there fails `simulated-only`. A kind's `entry`
       on the server asks a route of your own under `src/app/api/simulator/`, which opens with the simulated-mode 404.
    3. Pass them from your static demo too: `<DemoShell demoFill={kinds}>`.
    4. Render `<DemoFill secret={{ kind: 'app:<name>' }} onFill={…} />` beside the field.
    5. Render `<DemoFill secret={{ kind: 'app:<name>' }} offerToSave={value} />` where the person is given a new one.
- **For your own frame**, pass `frame={(parts) => …}`, and keep `parts.heading` and `parts.standIn` in it.
- **For two controls of one kind on a page**, give each a `testId`; its buttons are then `<testId>-fill`, `-save`,
  `-show` and `-copy`.

**Now deletable.**

- A stand-in of your own for a password manager or an authenticator app, written for your demo.
- Its route-plumbing and its save state, once its kinds are passed to the hosts.
