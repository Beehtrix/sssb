# Pack and consume's generated shape runs each gate once a pass

2026-12-19 · `ci/pack-and-consume-once`

The generated shape (`pnpm pack-and-consume --shape generated`, CI's `adoption-probe`) ran the workspace's gates two or
three times a pass. `pnpm verify` ran them all; then the unit and contract suites ran again with Vitest's JSON reporter,
so the conformance tests could be counted; then `sssb ci lint-typecheck-unit` ran lint, typecheck and the unit suite a
third time; then `sssb ci synth`, `pnpm knip` and `pnpm jscpd` repeated verify's. The `remove-items` pass repeated
verify and the held runs again. The repeats were deliberate (the old `OWN_STEP_GATES`: "verify naming them is not verify
running them"), and they bought proof by running everything twice. The maintainer decided to stop paying for it twice.

Decisions:

- **`pnpm verify` runs once a pass, whole, and is the run every check reads.** A `pnpm` shim, first on PATH for the run,
  sees every pnpm command line verify's scripts make (concurrently's `pnpm:<script>` and `pnpm <script>` are pnpm
  command lines), records the ones made at the workspace root, and hands each to the real pnpm with `exec`. For the
  unit script(s) and the contract script it adds Vitest's JSON report (`--reporter=default --reporter=json
--outputFile.json=…`, passed through `sssb check-tmpdir-leak` as the old held runs passed it), so the run verify makes
  is the run the conformance check counts. This keeps "the workspace's own gates as an adopter runs them" literally: the
  command is `pnpm verify`, its concurrently group and `&&` chain run as written, and not one generated file changes.
  The rejected alternatives: running verify's scripts one by one (the old `--skip-build-and-e2e` path) loses verify's
  own glue, which an adopter does run; and a report hook in `sssb check-tmpdir-leak` would ship code to adopters for the
  sake of this script.
- The held runs' reporter options replace the Vitest config's `reporters`. The generated configs set none, so
  `--reporter=default` is what an adopter's run prints, plus the report file; a generator that set its own reporters
  would have them replaced here, as the old held runs did.
- **What the record shows is checked, not only the exit code.** Every gate's script that `verifyGateProblems` says
  verify reaches must appear in the record, and none twice (`verifyRunProblems`): the static reading is now confirmed by
  the run, and a verify that runs a suite twice fails. A shim that never saw a command line (a pnpm that put itself
  ahead of it on PATH) leaves an empty record and fails every gate a script meets, and every held run, so it cannot pass
  vacuously. A held script that
  wrote no report fails by name.
- **`sssb ci lint-typecheck-unit` runs under the shim with every root script skipped.** Its own in-process checks
  (`check-fences` per app and `--packages`, one `doctor` walk, `check-e2e` per app) run for real: they are the reusable
  workflow's own code path for checks verify also runs through its scripts (`check:fences`, `sssb:doctor`,
  `check:e2e`), and they read files and list tests rather than run a suite. The root scripts it would run (lint,
  typecheck, its unit script) are recorded, and each must be one this pass ran (`jobRunProblems`). The same holds for
  the generated workflow's own job (`pnpm knip`, `pnpm jscpd`), read from its `checks.yml`. If the job's unit script is
  not verify's (`heldUnitScripts` names both), it runs once on its own, held the same way.
- **Synth runs in verify, and `sssb ci synth` is held to it.** `sssb ci synth --filter <the workflow's selector>` runs
  under the shim, which skips its one filtered synth run (`pnpm --filter <selector> … run synth`); its own checks run
  (every package the selector matches has a synth script, and one matches), and every package it would synthesize
  must be one verify's synth script synthesized, by pnpm's own listing of both filters. A first draft skipped verify's
  synth instead; review found that left an adopter's `pnpm verify` unproved if its filter stopped matching while the
  workflow's selector still did.
- **The `remove-items` pass runs the same verify (held the same way) and `sssb ci synth` (held to it)**, and no longer re-runs the
  unit, contract, knip and jscpd gates after it. `--skip-build-and-e2e` runs verify whole too, with the shim skipping its
  e2e and static-demo scripts, so a gate verify runs inline is no longer left out of that mode.
- The multi-app shape already ran its unit and contract suites once each (`unitTests` and `contractTests`, the script's
  own steps, not an adopter's verify), and is unchanged.
- Still run more than once, knowingly: `check-fences`, `doctor` and `check-e2e` run in verify's scripts and again in the
  CI job's in-process form (different entry points, a few seconds, no test suite); `sssb doctor` also runs in the pins
  check and after each partial install, which check other things. The `remove-items` default mode's typecheck and lint
  run over a different tree.

The shim is a `/bin/sh` script, for CI's Linux runners and the maintainers' Macs; it does not run on Windows.

Measured locally (Apple silicon, `--shape generated`, full run; the machine was shared, so whole-run times swing):
before, green in 625 s with a log of 2,172 lines (122,567 bytes); after, green in 251 s with 2,019 lines (113,859
bytes). The steps this removes took 186 s of the before run's first pass (the held unit run 61 s, the held contract run
50 s, `sssb ci lint-typecheck-unit` 73 s against 6 s now, knip and jscpd 2 s), and the `remove-items` pass dropped its
second unit and contract runs (140 s before, 92 s after). A second baseline run of the old code failed on a Playwright
dev-server timeout under the same load, as one after run did in its second pass: that timeout is the machine's, not
this change's. The PR's CI run gives the comparison on GitHub's runners.
