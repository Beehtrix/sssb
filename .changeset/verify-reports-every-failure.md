---
'@sssb/create': patch
---

### `pnpm verify` reports every check that failed, not only the first

**Kind.** scaffold

**Action.** optional

**What changed.** The generated workspace's `verify` ran its parallel checks (typecheck, lint, the unit tests, knip,
jscpd, the fences, doctor, the e2e-import check, the synth) under concurrently's `--kill-others-on-fail`: the first
to fail stopped the rest, so a second failure showed only after the first was fixed and `verify` run again, and a
stopped check printed `exited with code SIGTERM`, which reads as interrupted rather than failed. Every check now runs
to the end; `verify` still fails when any one does, and the steps after the group (the contract tests, e2e, the static
demo) still stop at the first that fails. A red run takes as long as the slowest check, as a green one already did.
SSSB's `/sssb:verify` command says so, and that a check that did not run or was stopped is unknown, not passed.

**To adopt.** Delete `--kill-others-on-fail` from the `concurrently` call at the start of your root `package.json`'s
`verify` script.

**Now deletable.** A second `pnpm verify` run made only to see whether another check fails too.
