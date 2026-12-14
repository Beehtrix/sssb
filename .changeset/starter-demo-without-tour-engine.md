---
'@sssb/create': patch
---

### The starter's static demo leaves the tour engine out, and its budget is 1070000

**Kind.** scaffold

**Action.** optional

**What changed.** The starter registers no tours, so its `vite.demo.config.ts` now passes `tours: false` to
`staticDemoConfig`, and its static demo falls from 1041379 to 969019 bytes. A new spec,
`tests/demo-static/no-tours.spec.ts`, holds the engine out of the file and checks the demo still runs with no Tours
tab. The demo-size budget, the argument of `check:demo-size` in the app's `package.json`, is re-based down to 1070000,
and `DEMO-SIZE.md`'s rule for it is now room for an app's own screens (about 100 KB over what the starter measures),
below the build with the Mantine pruning taken out (1110600 bytes), so the number still fails if that pruning stops.

**To adopt.** If your app registers no tours, add `tours: false` to the `staticDemoConfig({ … })` call in your
`vite.demo.config.ts`, and copy `tests/demo-static/no-tours.spec.ts` from a newly generated app. Then, if you want the
budget to keep guarding the pruning, set the number in your `package.json` to what `pnpm check:demo-size` measures plus
the room you want, below what your demo measures with the pruning taken out, and note it under "Changes" in your
`DEMO-SIZE.md`. An app with tours changes nothing.
