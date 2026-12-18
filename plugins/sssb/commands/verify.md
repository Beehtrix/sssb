---
description: Run the full verification gate (typecheck, lint, unit, e2e) and fix what fails
---

From the workspace root, run `pnpm verify`. If anything fails, fix it and re-run until green. If Playwright
complains about a missing browser, run `pnpm --filter './apps/*' exec playwright install chromium` once (Playwright
is each app's dependency, not the workspace root's), then retry. Report what failed and what you changed.

The checks of its first, parallel group (typecheck, lint, the unit tests, knip, doctor and the others) all run to the
end, so a red run lists every one that failed: fix them all before you run it again. The steps after that group (the
contract tests in a generated workspace, the e2e suites, the static demo) run only once the group is green, and stop at
the first that fails, so a step that did not run is unknown, not passed. A check that ends `exited with code` and a signal
(`SIGTERM`, `SIGINT`) was stopped before it finished, by a `verify` from before SSSB stopped doing so or from outside:
its result is unknown too. A check that hangs now holds the run open until you stop it.

A generated workspace's `pnpm verify` runs the contract tests (the real-Postgres RLS proofs) too; SSSB's own
repository's does not. **If you touched a migration or anything under an app's `src/app-config/db/`, make sure
`pnpm test:contract` ran**, and after renumbering or renaming a migration, wipe the app's local `.data/` first.
