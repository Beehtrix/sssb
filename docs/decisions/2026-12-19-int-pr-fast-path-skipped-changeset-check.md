# Correction: every integration-branch tip carries a skipped `changeset-required`, with no re-run needed

2026-12-19 · `fix/wave4-review-notes` · int-p2-wave4's review, against `2026-12-19-int-pr-fast-path.md`

The fast-path record's "Gaps this leaves" says that a RE-RUN of an integration branch's push run puts a skipped
`changeset-required` on that branch's tip, the head of its pull request into `main`. That understates it. Since the
same change made `checks.yml` run on every push to `integration` and `int-*`, one merge into such a branch, while its
pull request into `main` is open, starts two runs on the same head commit: the `pull_request` run, whose
`changeset-required` judges the pull request, and the push run, whose `changeset-required` is skipped at once
(`if: github.event_name == 'pull_request'`). Both are on the commit from the start: the review saw one pass and one
skipped on the 0.37.0 pull request's head, and on an earlier tip the push run's skipped check was created, and
completed, before any of that run's real jobs started.

A skipped check can satisfy a required one, and which of two same-named checks of one app on one commit a ruleset
reads was not established. So the gate on a pull request from an integration branch into `main` could be read from the
push run's skip. What limits it: each slice passed `changeset-required` on its own pull request into the branch, so the
exposure is a change made on the integration branch directly, or a release snapshot change, reaching `main` without its
changeset.

The fix is code, on the review's code branch: the job is created only for a pull request, under the same check name,
so a push run reports no `changeset-required` at all. This record corrects the earlier one, which stays as written.
