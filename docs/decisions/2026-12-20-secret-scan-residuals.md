# The secret scan's last blind spots: a renamed default branch, the diff read whole, and its own files unowned

2026-12-20 · `fix/secret-scan-blind-spots` · safeinsights/sssb#902

safeinsights/sssb#902's four gaps were closed or decided by #914, #935 and #941 (their records are 2026-12-18's
`gitleaks-defaults-free-pass` and `secret-scan-utf16-retarget`, and the frozen decision log's entries on #902). What
remained on the issue were the residuals #935's reviews left. This branch closes three of them, and answers the
issue's open questions.

- **Where each "done when" stands.** A file `.gitattributes` marks `-diff` or `binary`, and a secret added in a merge
  commit (an octopus's included), each fail the scan in SSSB and in a generated workspace, and passed before:
  `tests/tooling/secret-scan-range.test.ts` runs the workflow's own line, and the line without its log options, over
  one repository holding both, against gitleaks 8.30.1 where it is on the PATH; `tests/tooling/create-generate.test.ts`
  holds the generated step's line to SSSB's. The default path allowlist is not only written down but read: the second
  pass (#941). The range script stays a file, as the maintainer accepted on 2026-12-18; this branch makes the review
  that guards it, and the rest of what the job runs, one a pull request cannot skip (below).
- **The open questions.** _Does a `dir` pass belong in the job or in `sssb check-gitleaks`?_ Neither: a `gitleaks dir`
  over the checked-out tree reads only what survives to the last commit, so the log options (`--text --no-textconv
--no-ext-diff --no-renames --diff-merges=first-parent`) closed both gaps for every commit instead, and no `dir` pass
  was added. _Does `--diff-merges` output parse under 8.30.1?_ Yes: gitleaks reads the first-parent diff of a merge as
  any commit's, which the test above runs wherever 8.30.1 is installed.
- **A renamed default branch fails a pull request's scan.** A generated workflow scans pushes to `main` alone. A
  workspace whose default branch is `trunk` saw every pull request's scan green while no push to `trunk`, a direct one
  included, was ever scanned. The range script now fails a pull request's run unless the default
  branch is named in `PUSH_BRANCHES`, which each workflow sets to what its `on.push.branches` names (SSSB's
  `main integration int-*`, a generated one's `main`), and the tests hold each value to its own trigger. A name, never
  a pattern, matches: GitHub's filter globs (`*` stops at `/`) are not bash's, and the list is read into an array so a
  pattern is never globbed against the checkout's files. Rejected: a push trigger on every branch with each job
  conditioned on the default branch, since a skipped job on a pull request's head SHA reads as passing to a required
  check; reading the trigger from the workflow file inside the script, a second parser of the workflow for one value.
  An adopter who renames the default branch renames it in both places, and the failure says so.
- **The wide-text pass reads the diff as git writes it.** It read the whole `git log -p` into one buffer (221 MB for
  SSSB's history, measured on #935) with a 4 GiB cap, so a large enough history would fail the push scan for good. It
  now parses the stream a line at a time (`wideTextOf`), holding at once only the longest line and the runs found.
  Measured on SSSB's history, old and new back to back on one heavily loaded machine: each pair took as long as each
  other (about 8 s in one pair, 54 to 60 s in another), and the peak resident memory fell by half or more (628 MB to 164 MB in one
  measurement, 631 MB to 306 MB in another: it depends on when the collector runs).
  Rejected: writing the diff to a scratch file and reading it in chunks, which moves the size from memory to the
  runner's disk.
- **Every file the job takes from a pull request's tree has a code owner.** A `pull_request` run takes the workflow,
  the range script, `.gitleaks.toml` with its cases, `.nvmrc` and every module of `sssb check-gitleaks` from the pull
  request's head, so a pull request that edits one can switch the scan off for itself and pass. Of those, SSSB's
  `CODEOWNERS` owned only `.github/workflows/`: not the range script, not `CODEOWNERS` itself, not the check's modules,
  not `.gitleaks.toml`, where an entry for the pull request's own value passes the probe's shape check. It now owns
  `.github/`, `CODEOWNERS` and each of those files, and the `require-pr` ruleset on the default branch requires code
  owners' review. `tests/tooling/secret-scan-owners.test.ts` derives the list from the job (each `bash` and `node` it
  runs, its `--config`, the files its steps' `with` inputs name, the modules those load and the files they name beside
  them, by literal specifiers), fails a file no entry owns (it failed on `main`'s `CODEOWNERS`), and fails a `.github/CODEOWNERS` or
  `docs/CODEOWNERS`, either of which GitHub would read in the root file's place. Left unowned on purpose: what makes the
  check fail closed when changed, not pass (`pnpm-workspace.yaml`, which finds the root; `packages/tools/package.json`,
  whose `type` Node reads). The root `package.json` is no input either: setup-node reads its `packageManager` only
  for a package-manager cache, which the job now turns off as the generated job did. A generated workspace already had both halves: its `CODEOWNERS` owns every path, and its
  job fetches `@sssb/tools` from the registry. Rejected: running the default branch's copy of the check in SSSB's job.
  The workflow that runs it comes from the pull request, so it closes nothing review does not; the head's workflow
  passes flags the default branch's copy may not know yet (as `--range` was on #935); and a copy run from outside the
  checkout reads the committed `defaults.gitleaks.toml` as a finding (it matched one, measured), since it no longer
  knows that file is its own.
- **What owner review does not cover, for the maintainer to decide.** The rulesets are settings, which this branch
  does not change. On `integration` and `int-*` no pull request or review is required, so a change there to a file the
  scan runs is reviewed first in the integration branch's pull request into `main`, among everything else it brings,
  and that pull request's own scan runs the changed file. On `main`, `require-pr` keeps an approval through later pushes
  (`dismiss_stale_reviews_on_push` and `require_last_push_approval` are off), so a push after the approval that changes
  one is not reviewed again. In a generated workspace `PUSH_BRANCHES` is kept beside `on.push.branches` by hand: a
  workspace that names a renamed default branch in the first alone passes its pull requests' scans with its pushes
  still unscanned, and only SSSB's tests hold the two together.
- **Stale runs.** The pull requests open into a non-default branch when #935 changed the range have all merged; no
  open pull request targets anything but `main` today.
- **Still not read, and written down** (`docs/adopting-reference.md`): a compressed file (gzip; a stored zip or tar is
  read), a value in a file name, a commit message or an author, which gitleaks does not read, a Git LFS object
  (the diff holds only its pointer), a submodule's contents, and an encoding gitleaks does not decode (a
  reversed or rot13 string, say; base64 and hex are decoded).
