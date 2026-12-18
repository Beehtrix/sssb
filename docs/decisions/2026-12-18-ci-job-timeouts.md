# Every CI job sets `timeout-minutes`, sized from its recent runs

2026-12-18 · `ci/job-timeouts` · safeinsights/sssb#981

A job with no `timeout-minutes` runs until GitHub's default of six hours. On 2026-12-18, `actions/setup-node`'s pnpm cache
restore hung for 22 minutes in `checks.yml`'s `release-plan`, a job of about 30 seconds (run 50394002910, an earlier
attempt).

- **Sizes, from the last 25 runs of `checks.yml`** (every attempt; minutes, 95th percentile / maximum): `adoption-probe`
  16.6 / 16.6, `pack-and-consume` 9.3 / 9.3, `repo-checks` 0.8 / 0.8, `licence-scan` 0.9 / 0.9, `changeset-required`
  0.2 / 0.2, `release-plan` 0.6 / 22.5 (the hang). Each gets about twice its 95th percentile, with a floor of 10 for the
  small ones: `adoption-probe` 30, `pack-and-consume` 20, the other four 10. The generated workspace's `workspace-checks`
  (an install, knip and jscpd, no SSSB run to measure) gets 20, beside its `secret-scan`'s 30.
- **The timeouts already set stay.** Each is well above its job's maximum over the same runs (for example `e2e` 60
  against 5.8, `unit` 45 against 11.7), and `app-checks.yml`'s also serve adopters' suites, which may be larger than
  SSSB's. Lowering them buys nothing a hang would cost, since a hung step is stopped either way.
- **A reusable-workflow call takes none**, since GitHub refuses `timeout-minutes` on a job with `uses:`. The called
  jobs' timeouts apply. `tests/tooling/workflow-timeouts.test.ts` holds `checks.yml` and `app-checks.yml` to a positive
  whole timeout on every other job, and `create-generate.test.ts` holds the generated workflow to the same. Removing one
  from each was seen to fail its test, naming the job.
