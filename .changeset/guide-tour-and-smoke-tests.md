---
'@sssb/kit': patch
'@sssb/create': patch
---

### Guide: CI limits for tour specs, and a smoke test per locale

**Kind.** scaffold

**Action.** optional

**What changed.** The app guide's tests topic says to run the static demo's tour specs with at most 2 workers on CI, to
budget a tour test 45 s a step, and to keep a smoke test that renders every component in each locale.

The generated app's `playwright.demo.config.ts` now sets that `workers` line.

**To adopt.** Add `...(process.env['CI'] ? { workers: 2 } : {})` to your `playwright.demo.config.ts`, and give each tour test
`test.setTimeout(tour.steps.length * 45_000)`, as `/sssb:new-tour` now writes it.
