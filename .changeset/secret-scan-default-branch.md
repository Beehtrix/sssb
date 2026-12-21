---
'@sssb/create': patch
---

### The generated secret scan fails a pull request when pushes to the default branch go unscanned

**Kind.** scaffold

**Action.** optional

**What changed.** The generated workflow scans pushes to `main` alone. A workspace whose default branch had another
name saw every pull request's scan pass while no push to that branch was ever scanned. `.github/scripts/secret-scan-range.sh`
now fails a pull request's scan unless the default branch is named in `PUSH_BRANCHES`, a new variable of the
`secret-scan` job's gitleaks step, which you keep equal to the workflow's `on.push.branches` by hand. A name matches,
never a pattern. The generated README and the generator's closing steps now say `git init -b main`, since a plain
`git init` names the first branch `master` where git's `init.defaultBranch` is unset.

**To adopt.**

1. Copy `.github/scripts/secret-scan-range.sh` from SSSB at this release over yours.
2. In the `secret-scan` job of `.github/workflows/checks.yml`, add to the gitleaks step's `env` the branches your
   `on.push.branches` names, space-separated:

    ```yaml
    PUSH_BRANCHES: main
    ```

Make both changes in one commit: the script without the variable fails every pull request's scan with
`PUSH_BRANCHES is unset`. If your default branch is not `main`, name it in `on.push.branches` and in `PUSH_BRANCHES`.
Named in `PUSH_BRANCHES` alone, the pull requests' scans pass while pushes to it still go unscanned, and nothing in
your workspace checks that the two lists agree (safeinsights/sssb#1128).
