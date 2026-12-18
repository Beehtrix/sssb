# The int-p2-followups whole-branch review's fixes

2026-12-18 · `fix/followups-review` · int-p2-followups' main pull request

The whole-branch review of int-p2-followups (Fable reviewers by area, an Opus claims pass) found four things to fix
before 0.33.0, and nine small ones.

- **The UTF-16 pass's scratch files take one neutral name.** `gitleaks dir` 8.30.1 skips a file by an archive's
  extension whatever the config says, and the pass named each scratch file after its commit path, so wide text in a
  `.tar` or `.zip` was never read. The name kept the default path allowlist applying, but the pass has run under the
  second pass's config, which has none, since that config arrived; a finding maps back to its commit and path by the
  scratch directory's index. Rejected: planting the canary at an archive-named path as well, which proves nothing once
  no scratch file carries a commit's name.
- **A cron tick's database alarm counts two lines in an hour.** A cron has no one interval, and runs rarely, so one
  failed tick is a missed run. Rejected: one line, as first proposed, which a cron tick that meets a database waking
  from a pause (Aurora's auto-pause, after a long idle) says on most runs. Two lines are one tick's two attempts both
  failing; an hour keeps them in one period.
- **The budget's subscriber override is a required step.** 0.32.0 subscribed a placeholder address, so a stack whose
  budget alerts overrides it by index; with the notification now present only with `alerts`, that override makes a
  template CloudFormation rejects. The construct keeps emitting nothing without `alerts` (no placeholder to override
  again); the note says to remove the override and pass `alerts`.
- **The second-factor sweep's note is an operator's, optional.** It writes every user of a shared Clerk instance, with
  no switch; the note says so, and an off switch is filed.
- The stateful-id snapshot gains a `serverCode` shape, so its three log groups are pinned.
