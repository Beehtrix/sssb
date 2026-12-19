# A fast path for pull requests into integration branches, and a full run on each push to one

2026-12-19 · `ci/int-pr-fast-path` · pull requests into `int-*` branches waited on CI, and a merge into one ran none

A wave of slices lands on an integration branch (`integration`, `int-*`) one pull request at a time, and each waited
9.7 to 12.5 minutes for `checks`, on two jobs above all: `adoption-probe` (9.6 to 12.3 minutes) and `pack-and-consume` (6.7 to
8.7), on three such runs of 2026-12-19 (GitHub Actions runs 50530588143, 50531265215 and 50539232611).
Meanwhile `checks.yml` ran on `pull_request` and on a push to `main` only, so the tree two green pull requests made
together on an integration branch was never checked until the pull request from that branch into `main`: one such break
was caught by hand on 2026-12-19. Decisions:

- **Into an integration branch, the two whole-workspace jobs take a fast path.** `.github/scripts/int-pr.sh` answers
  whether the run is a pull request whose base is `integration` or `int-` followed by anything but a `/`: the branches
  the "integration and int-*" ruleset covers (its `*` matches no `/`), compared exactly, case and all. On true,
  `adoption-probe` and `pack-and-consume` run only a step that says they skipped, as on the docs-only fast path, so both
  still RUN and report a conclusion under their own names: they are required checks on `int-*`, and a required check
  that never reports holds the pull request for good, while a job skipped whole would report a pass it never earned.
  Each job decides for itself after its checkout, never by waiting on another job (a job that needs a failed job is
  skipped, which reads as a pass). The script failing fails the job: red, never fast.
- **Everything else still runs before the merge**: lint and typecheck, both unit shards, the contract tests, every e2e
  shard, both static demos, synth, knip and jscpd, the licence scan, and the cheap gates (release-plan, secret-scan,
  changeset-required). That is what a slice usually breaks. The static demos were weighed and kept: the longest takes
  4.6 to 5.1 minutes, under the first unit shard's 6.7 to 9.7, so skipping them would save runner time but not a minute of
  waiting; and they are the one check before the merge of what a slice's new route or screen does in the `file://` build. Skipping them would also need a new
  input on the reusable workflow, which adopters call. synth and the licence scan took 0.5 to 0.6 minutes.
- **Every push to `main`, `integration` or an `int-*` branch takes no fast path** (`on.push.branches`): every check runs in
  full but `changeset-required`, which judges only a pull request, and on an integration branch the rehearsal. So each merge
  into an integration branch is proved on the merged tree. Rejected: a merge queue, which needs a settings change and
  serializes the wave.
- **A push run is never cancelled, and has a run of its own per branch and commit.** The concurrency group of a push is
  `ref@sha`, and `cancel-in-progress` is false for a push. The group was the commit alone: an integration branch is cut
  at `main`'s release commit, so that branch's first push would have shared a group with `main`'s run on the same commit
  and cancelled it, and release.yml refuses to release on a cancelled run (`waitForChecks` in `scripts/release.mjs`). A pull request's newer push still cancels its
  older run (its group is the pull request's ref).
- **A push to an integration branch rehearses no release**, for the reason a pull request into one does not
  (safeinsights/sssb#720): nothing merged there is released, and the pull request from the branch into `main` rehearses
  with every changeset of the branch. The `changes` job says so in its summary. An empty ref still rehearses, as an
  empty answer does.
- **Coverage stays on a push to `main` only**, and so do the tested tarballs `pack-and-consume` keeps as the run's
  artifact (a release candidate reads them from `main`'s run, never an integration branch's).
- **Pull requests into `main`, and pushes to `main`, are unchanged**: no fast path but the docs-only one, the rehearsal
  included.
  release.yml's gate reads only `main`'s push runs (`branch=main&event=push`), so an integration branch's run on the
  same commit is never mistaken for it.

**What this trades.** A break that only `adoption-probe` or `pack-and-consume` catches (the packed framework as an
adopter installs it, a generated workspace's own gates) now shows up after the merge, red on the integration branch's
push run, not on the slice's pull request. Whoever merges into the integration branch watches those runs and fixes
forward; the pull request from the branch into `main` runs both jobs again before anything reaches `main`. Time saved:
the slowest required job on a pull request into an integration branch drops from `adoption-probe`'s 9.6 to 12.3 minutes to
the first unit shard's 6.7 to 9.7, and each such run spends 18 to 20 fewer runner minutes (the two jobs' times on the runs
above). A measured figure waits for the first such run.

**Gaps this leaves** (safeinsights/sssb#1090). A required check is judged on the head commit, by name, and a commit
can carry runs from several contexts:

- GitHub runs nothing when a pull request's base is changed, so a pull request opened into an integration branch and
  then retargeted at `main`, with no new push, keeps the fast path's passing `adoption-probe` and `pack-and-consume`.
  Re-running the run does not help: a re-run is of the original event (GitHub's docs: the same commit and ref), judged
  on the base the pull request had then. Push a commit (or close and reopen the pull
  request) after retargeting one at `main`. The same holds today for `changeset-required` and the rehearsal, which also
  read the base.
- A head commit that is also the head of a pull request into an integration branch (a stacked `int-x` into `int-y`
  beside `int-x` into `main`) gets a fast-path run too, and re-running that run after the pull request into `main` went
  red puts newer passes of the two jobs on the commit. Likewise a re-run of an integration branch's push run puts a
  skipped `changeset-required` on that branch's tip, the head of its pull request into `main`.
- What limits all three: `main`'s ruleset requires the branch to be up to date, which forces a new run whenever `main`
  has moved since; and `main`'s push run, which release.yml waits for, runs both jobs in full, so a release is never cut
  on a skipped check. What is lost is `main` going red after such a merge, not a release.
- Rejected for now: a workflow on the pull request's `edited` activity with jobs under the two required names. A job
  whose `if` is false still reports a check, concluded skipped, which satisfies a required check, so every title or body
  edit would put a passing `adoption-probe` on the head commit. Giving such a job a computed name (the required one only
  on a base change) may avoid that, but whether the computed name is the check's has to be tried on a live pull request,
  which this change could not do.
