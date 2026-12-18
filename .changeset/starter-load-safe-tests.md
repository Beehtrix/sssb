---
'@sssb/kit': patch
'@sssb/create': patch
'@sssb/tools': patch
---

### The generated app's own tests no longer fail on a slow or loaded machine

**Kind.** scaffold

**Action.** optional

**What changed.** Three of the generated app's own tests failed under load, each looking like the adopter's bug. Its
e2e specs pressed the user menu once, right after a navigation, and waited: before React hydrates the page a press
reaches nothing, so the wait ran out. They now call `openUserMenu(page)` from `tests/page-frame.ts`, which presses again
until the menu opens. The cron route's unit test now wakes the simulated database before timing the tick, whose
deadline a cold wake used to spend. The conformance suite's RLS proof check now gets 60 seconds instead of 30, and
`conformanceSuite` takes `timeoutMs`, the least time each test of a check that sets its own timeout gets (the checks
that migrate a database, and the demo presets'), for a slower machine; every other check keeps your Vitest
`testTimeout`.

**To adopt.** If your app kept the starter's specs, copy `openUserMenu` into your `tests/page-frame.ts` and replace each
`await page.getByTestId('user-menu').click()` with `await openUserMenu(page)`. In
`src/app/api/webhooks/cron/route.test.ts`, make the `beforeAll` that sets `APP_DATA_DIR` then,
after setting it (the simulated database reads it when first used), `await (await import('@sssb/kit/adapters/fake/db')).fakeDb.ready()`,
with a hook timeout of 120 000 ms. Where a conformance
check times out on your machine, pass `timeoutMs` to `conformanceSuite` in `src/sssb.conformance.test.ts`.

**Now deletable.** Retries or long `waitForTimeout` calls added to e2e specs to get past a user-menu press that did
nothing, and a conformance opt-out taken only because a check timed out.
