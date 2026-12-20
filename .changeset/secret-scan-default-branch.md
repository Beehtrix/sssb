---
'@sssb/create': patch
---

### The generated secret scan fails a pull request when pushes to the default branch go unscanned

**Kind.** scaffold

**Action.** optional

**What changed.** The generated workflow scans pushes to `main` alone. A workspace whose default branch had another
name saw every pull request's scan pass while no push to that branch was ever scanned. `.github/scripts/secret-scan-range.sh`
now fails a pull request's scan unless the default branch is named in the gitleaks step's new `PUSH_BRANCHES`, which
repeats the workflow's `on.push.branches`. A name matches, never a pattern.

**To adopt.**

1. Copy `.github/scripts/secret-scan-range.sh` from SSSB at this release over yours.
2. In the `secret-scan` job of `.github/workflows/checks.yml`, add to the gitleaks step's `env` the branches your
   `on.push.branches` names, space-separated:

    ```yaml
    PUSH_BRANCHES: main
    ```

If your default branch is not `main`, name it in `on.push.branches` and in `PUSH_BRANCHES`. A script copied without
the variable fails every pull request's scan with `PUSH_BRANCHES is unset`.

**Now deletable.** Nothing.
