---
'@sssb/tools': patch
---

### The reusable workflow can shard the unit tests, run lint and typecheck beside them, and skip coverage

**Kind.** scaffold

**Action.** optional

**What changed.** SSSB's reusable workflow (`.github/workflows/app-checks.yml`) takes three inputs. `unit-shards`
(1 to 8, default 1) splits the unit tests into that many Vitest shards, each on a runner of its own and named
`unit (<i>/<n>)`, and a `unit-merge` job merges their reports, with the coverage run's coverage, into one. It also
moves lint, typecheck, `sssb check-fences`, `sssb doctor` and `sssb check-e2e` into a `lint-typecheck` job beside the
tests; `split-lint-typecheck: true` makes that move alone. `all-checks` judges the jobs the inputs ask for and expects
the others skipped, so `sssb / all-checks` still fails unless every one of them ran and passed. A third input, `coverage`
(default true), set to false runs the root's `test:unit` where `test:coverage` would have run, sharded or not. A caller
that sets none of them runs the one `lint-typecheck-unit` job it always did, with coverage, and sees three more jobs
reported as skipped. Behind
them, `sssb ci lint-typecheck-unit` takes `--only lint-typecheck` or `--only unit [--shard <i>/<n>]`, and
`--no-coverage`; `sssb ci merge-unit --shards <n> [--no-coverage]` is new.

**To adopt.** Nothing, to keep one job with coverage. When the unit tests are your pull requests' longest job, raise
the workflow pin to this release and pass `unit-shards: 2` (or more) in your call's `with:`, and, if nothing gates on
coverage, `coverage: ${{ github.event_name == 'push' }}` to keep it for pushes only. Sharding assumes the root's
`test:coverage` or `test:unit` script runs Vitest, and a shard reports through Vitest's default reporter (with
`github-actions` on GitHub) and its blob reporter, whatever `reporters` your config sets. A ruleset that requires
`sssb / lint-typecheck-unit` by name, rather than `sssb / all-checks`, then sees it skipped, which GitHub counts as
passing, so it no longer guards the tests: require `sssb / all-checks` instead.
