# A test that runs the TypeScript compiler is several times slower on CI than locally

2026-12-19 · `fix/flaky-ci-tests` · safeinsights/sssb#1063, safeinsights/sssb#1106

CI's unit shards run `vitest run --coverage` (V8's precise coverage), and that slows the TypeScript compiler, a large
plain-JavaScript program, by several times. Measured 2026-12-19 on an 18-core Mac, `audit-seam.test.ts`'s case that
reads the fixture's seam took 2.4 s alone, 7.8 s alone under `--coverage`, and 16.6 s under `--coverage` with 36 busy
processes beside it. On a CI shard it took 24.9 to 28.7 s, against Vitest's 20 s, and failed main's checks on two release
merge commits in a row (0.36.0 and 0.37.0). The case built two programs over the fixture's seam, and the seam imports
`@sssb/kit/core/audit-list`, so each program loaded the whole kit and its dependencies' declarations: about 3,700 files
to read one union of two literals.

The check now reads the seam file alone first, none of its imports followed, and goes to the app's whole program only
when the type reaches past the file (`decidedInFile` in `packages/kit/src/testing/conformance/audit-seam.ts`). The
fixture's case takes 0.15 s alone and 2.1 s under coverage and load. A seam whose type does reach past the file pays
for the whole program as before, with the files the seam alone read (it and the default library) parsed once.

What to take from it:

- A local run without `--coverage` says little about a test that drives the TypeScript compiler on CI. Time one under
  `--coverage` before trusting its margin (`pnpm exec vitest run --project kit <file> --coverage
--coverage.thresholds.lines=0`).
- A program follows every import of its roots, whether or not the type asked about needs them. A seam that imports the
  kit for one type costs the whole kit.

The second flake fixed on the same branch had a different cause: tests that count up to a cap in the device login's
fixed one-minute rate windows, on the real clock, starting over when a run crossed a minute. Those tests now hold
`Date` (safeinsights/sssb#1106).
