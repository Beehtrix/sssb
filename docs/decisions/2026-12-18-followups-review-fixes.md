# The int-p2-followups whole-branch review's fixes

2026-12-18 · `fix/followups-review` · int-p2-followups' main pull request

The whole-branch review of int-p2-followups (Fable reviewers by area, an Opus claims pass) found four things to fix
before 0.33.0, and nine small ones.

- **The UTF-16 pass writes each entry under a neutral name and under its own path.** `gitleaks dir` 8.30.1 skips a file
  by an archive's extension whatever the config says, and the pass named each scratch file after its commit path, so
  wide text in a `.tar` or `.zip` was never read. The first fix named every file `wide.txt`; the fix's own review found
  that four of gitleaks' default rules fire only on a name of their own (`.tf`/`.hcl`, `.yaml`, `nuget.config`, `.php`),
  which that silenced. So each entry is written twice, and a finding of either copy counts, said once; it maps back to
  its commit and path by the scratch directory's index. Rejected: the neutral copy only for archive names, which would
  need a list of the names gitleaks skips, kept in step with its releases.
- **A cron tick's database alarm counts one run failing every time it tried**: two lines (the tick's two attempts) for
  each of the run's invocations, the first and Lambda's retries of it, in an hour. A cron has no one interval and runs
  rarely, so a failed run is a missed one. Rejected: one line, as first proposed, which a cron tick meeting a database
  waking from a pause (Aurora's auto-pause, after a long idle) says on most runs; and two lines whatever the retries,
  which the fix's review showed fires on a wake slow enough to fail one invocation that a retry then gets through. An
  hour keeps a run in one period; a run whose attempts straddle the hour is not counted, and the tick's errors alarm
  still reports its failure.
- **The budget's subscriber override is a required step.** 0.32.0 subscribed a placeholder address, so a stack whose
  budget alerts overrides it by index; with the notification now present only with `alerts`, that override makes a
  template CloudFormation rejects. The construct keeps emitting nothing without `alerts` (no placeholder to override
  again); the note says to remove the override and pass `alerts`.
- **The second-factor sweep's note is an operator's, optional.** It writes every user of a shared Clerk instance, with
  no switch; the note says so, and an off switch is filed.
- The stateful-id snapshot gains a `serverCode` shape, so its three log groups are pinned.
- **`alerts.emails`' address check reads in one pass** (CodeQL's `js/polynomial-redos` on the main pull request). The
  domain was `[^\s@]+\.[^\s@]+`, where a dot can go to either side, so a long run of dots took seconds (20,000 in 1.3 s,
  measured). Each label now excludes the dot that ends it. It refuses an empty label too (`a@b..com`, a trailing dot),
  which no deliverable address has; `alerts` is new in this release, so no deployed stack passes one.
