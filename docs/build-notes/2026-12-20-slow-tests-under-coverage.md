# Which unit cases are near their timeout on main's coverage run, measured against CI's own numbers

2026-12-20 · `fix/slow-tests-under-coverage` · safeinsights/sssb#1107

safeinsights/sssb#1107 listed five cases at 85% or more of Vitest's 20 s default on `main`'s push run (V8 coverage on),
"with no explicit timeout found in the file". That was wrong for four of the five: the three `tools-doctor` cases carry
`E2E_TIMEOUT` (120 s), the display-name case in `create-generate.test.ts` carried 90 s, and `adopter-config.test.ts`'s
`CHILD_TIMEOUT` is 120 s. They are 15 to 20% of their limits on CI. The numbers the issue quoted were right, the margin it
read from them was not, and the cases that failed releases were different ones.

## How the real ratios were read

Vitest 4.1 keeps each case's timeout on its task (`test.task.timeout`, which `vi.setConfig` and a project's `testTimeout`
both set). A reporter that writes `duration / timeout` for every case gives the ratio directly, with none of the
guessing that a grep for `, 60_000)` needs:

```js
// onTestRunEnd(testModules): for each module, for each of module.children.allTests(), read test.task.result.duration
// and test.task.timeout.
```

Run over the whole suite with `--coverage`, on a machine with a load average of 40 to 54 (three other sessions running
`pnpm verify`), every case was two to ten times its CI figure, so that ranking says which cases cost most, not how close
to failing they are. The fair figures are CI's own: its logs list every case over 5 s (`slowTestThreshold`), and joined to
each case's timeout they give the ratio on the machine that fails. From the two shards of `main`'s run for 0.37.0:

| case                                                    | CI           | limit       | ratio       |
| ------------------------------------------------------- | ------------ | ----------- | ----------- |
| audit-seam: reads SSSB's fixture (the failure)          | 26.0 s       | 20 s        | 130%        |
| audit-seam: every audit verb has a plain label          | 15.1 s       | 20 s        | 75%         |
| one-locale: audit-seam's verb label check               | 13.2 s       | 20 s        | 66%         |
| tour lifecycle: waits for a host that has just reloaded | 11.7 s       | 20 s        | 58%         |
| every other case the logs name (over 5 s, 59 of them)   | up to 21.1 s | 20 to 120 s | 33% or less |

The first three are one cause, fixed by safeinsights/sssb#1108 (the check reads the seam alone). Measured alone under
`--coverage` afterwards: the fixture case 0.76 s (was 7.8 s), the verb label case in `one-locale.test.ts` 1.3 s.

## What this change does

- **`use-tours-lifecycle.test.tsx`** drives the tour engine in real time (the driver's waits, a host's people arriving
  1.5 to 2 s late). The case above is 3.1 s alone without coverage and 11.7 s on CI: the cost is the wait, not code to
  trim. Half of the file's cases (49 of 97) already named 30 to 60 s each, an explicit limit always winning; the other 48
  now take the file's, `vi.setConfig({ testTimeout: 60_000 })` (the case above is 20% of it on CI), where they had the 20 s
  default. `vi.setConfig` beats a `--testTimeout` given on the command
  line, which is how the case was found (a sweep at 10 s failed it and the cases after it, which depend on its cleanup).
- **`create-generate.test.ts`'s display-name case** put eight names through a generation and a Prettier pass each in one
  case: 5.5 s alone under coverage, 17 s on CI, and a limit that had to be sized for the sum. It is one case per name
  now (0.7 s each alone under coverage), so a name added costs a case, not the others' margin.

`tools-doctor.test.ts`, `adopter-config.test.ts` and `check-fences.test.ts` are left as they were: each case spawns a
child process (a doctor run, a Vitest run, ESLint) that does not run under the parent's coverage (`NODE_V8_COVERAGE` is not
in the test's environment, checked), so what they cost is the work and the load, and their limits are 5 to 10 times their
CI time.

## What the sweep found and this change leaves

The first test of every file that uses the simulated database pays pglite's `initdb`: 4.0 to 4.4 s alone on a loaded
laptop, against 0.16 s to open a copy of an initialised directory. It is the case that goes over 20 s first when the
machine is busy (19 to 25 s at load 54), and 5 to 6 s (27%) on CI. Wiring a template into the fake database for every
Vitest project is its own change: safeinsights/sssb#1111. A listing of cases over half their timeout in the coverage run,
which would have named all of the above before a release did, is safeinsights/sssb#1112 (it belongs in `sssb ci`, since a
reporter on a command line replaces the config's).

What to take from it:

- Read a case's margin from CI's figure and its effective timeout, never from a local run: a local run without load says
  little about a test that runs the TypeScript compiler on CI, and one with load says little in the other direction.
- A timeout in a file is invisible to a grep that looks for the default: ask the task (`test.task.timeout`).
